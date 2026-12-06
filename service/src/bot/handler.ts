import { describeFailure, type AgentClient } from '../agent/agent-client.js';
import type { Logger } from '../log.js';
import {
  CotParseError,
  botUidFor,
  buildChat,
  buildReceipt,
  extractChat,
  isAddressedToBot,
  parseEvent,
  type BotIdentity,
  type ChatInfo,
  type ParsedEvent,
} from '../tak/cot.js';
import type { Limits } from './limits.js';
import { MARKER_TOOL, createMarker } from './markers.js';
import { sessionIdFor } from './session.js';

export const AGENT_ATTEMPTS = 2;

export interface ChatHandlerDeps {
  /** Config bot name. Part of the session id. */
  botName: string;
  bot: BotIdentity;
  agent: AgentClient;
  /** Returns false when nothing was sent (not connected or not ready) */
  send: (xml: string) => boolean;
  isReady: () => boolean;
  /** `classic` or `agentcore`, for the log line of each agent call */
  agentType?: string;
  limits: Limits;
  log: Logger;
  now?: () => Date;
}

/**
 * Port of the legacy plugin's chat handling. Chat to the bot's callsign gets delivered and
 * read receipts at once. The agent runs off the receive path with two attempts and the reply
 * goes back as a DM to the sender's device uid.
 */
export class ChatHandler {
  private readonly botUid: string;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(private readonly deps: ChatHandlerDeps) {
    this.botUid = botUidFor(deps.bot.callsign);
  }

  /** Resolves when every running agent call has finished */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight]);
  }

  handle(xml: string): void {
    let event: ParsedEvent;
    try {
      event = parseEvent(xml);
    } catch (error) {
      if (error instanceof CotParseError) this.deps.log.debug('Ignored unparseable event', { reason: error.message });
      else this.deps.log.warn('Failed to parse event', { error: (error as Error).message });
      return;
    }
    this.handleEvent(event);
  }

  handleEvent(event: ParsedEvent): void {
    const { bot, log } = this.deps;
    if (!this.deps.isReady()) return;
    if (event.type.toLowerCase() !== 'b-t-f') return;
    const chat = extractChat(event, this.botUid);
    if (!chat) {
      log.debug('Chat ignored: no remarks', { eventUid: event.uid, detailElements: Object.keys(event.detail) });
      return;
    }
    if (!isAddressedToBot(chat, bot.callsign, this.botUid)) {
      log.debug('Chat ignored: not addressed to the bot', {
        eventUid: event.uid,
        destCallsigns: chat.destCallsigns,
        destUids: chat.destUids,
        chatId: chat.chatId,
        recipientUid: chat.recipientUid,
        uidRecipient: chat.uidRecipient,
        detailElements: Object.keys(event.detail),
      });
      return;
    }
    if (chat.senderUid === this.botUid || chat.replyUid === this.botUid) return;
    if (chat.replyUid === '') {
      log.warn('Chat has no sender uid to reply to', { messageId: chat.messageId });
      return;
    }

    const decision = this.deps.limits.check(chat.senderUid);
    if (!decision.allowed) {
      log.info('Chat refused by a limit', { senderUid: chat.senderUid });
      if (decision.notify) this.deps.send(buildChat(chat, decision.reply, bot, this.deps.now?.()));
      return;
    }

    log.info('Chat received', { senderUid: chat.senderUid, senderCallsign: chat.senderCallsign, messageId: chat.messageId });
    this.deps.send(buildReceipt(chat, bot, 'b-t-f-d', this.deps.now?.()));
    this.deps.send(buildReceipt(chat, bot, 'b-t-f-r', this.deps.now?.()));

    const run = this.answer(chat).finally(() => this.inFlight.delete(run));
    this.inFlight.add(run);
  }

  private async answer(chat: ChatInfo): Promise<void> {
    const { agent, bot, log } = this.deps;
    let reply: string | undefined;
    let failure: unknown;
    const agentType = this.deps.agentType ?? 'unknown';
    for (let attempt = 1; attempt <= AGENT_ATTEMPTS && reply === undefined; attempt++) {
      const started = Date.now();
      try {
        reply = await agent.invoke({
          sessionId: sessionIdFor(this.deps.botName, chat.senderUid),
          text: contextualMessage(chat),
          onToolCall: async (call) =>
            call.name === MARKER_TOOL
              ? createMarker(call.params, { destUid: chat.senderUid, send: this.deps.send, ...(this.deps.now ? { now: this.deps.now } : {}) })
              : JSON.stringify({ status: 'error', report: `Unknown function: ${call.name}` }),
        });
        log.info('Agent replied', { agentType, attempt, durationMs: Date.now() - started, replyChars: reply.length });
      } catch (error) {
        failure = error;
        log.error('Agent call failed', { agentType, attempt, attempts: AGENT_ATTEMPTS, durationMs: Date.now() - started, error: (error as Error).message });
      }
    }
    reply ??= describeFailure(failure);
    try {
      if (!this.deps.send(buildChat(chat, reply, bot, this.deps.now?.()))) log.warn('Reply not sent: not connected');
    } catch (error) {
      log.error('Failed to send the reply', { error: (error as Error).message });
    }
  }
}

/** `[User: <callsign>, Location: <lat>, <lon>] <text>`, with the position only when both are non-zero */
export function contextualMessage(chat: Pick<ChatInfo, 'senderCallsign' | 'senderUid' | 'lat' | 'lon' | 'text'>): string {
  const user = chat.senderCallsign ?? chat.senderUid;
  if (chat.lat !== 0 && chat.lon !== 0) return `[User: ${user}, Location: ${chat.lat}, ${chat.lon}] ${chat.text}`;
  return `[User: ${user}] ${chat.text}`;
}
