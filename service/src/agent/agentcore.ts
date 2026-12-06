import { createHash } from 'node:crypto';
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand } from '@aws-sdk/client-bedrock-agentcore';
import { AgentTimeoutError, type AgentClient, type AgentRequest } from './agent-client.js';
import { MARKER_TOOL } from '../bot/markers.js';
export const AGENT_CALL_TIMEOUT_MS = 60_000;
/** Above the call timeout so the call timeout is the one that fires */
export const AGENT_HTTP_REQUEST_TIMEOUT_MS = AGENT_CALL_TIMEOUT_MS + 10_000;
export function sanitiseSessionId(sessionId: string): string {
  return sessionId.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/** A marker the runtime queued while it answered */
interface QueuedMarker {
  type?: unknown;
  callsign?: unknown;
  lat?: unknown;
  lon?: unknown;
  iconsetpath?: unknown;
}

interface RuntimeAnswer {
  text: string;
  markers: QueuedMarker[];
}

export interface AgentCoreOptions {
  region: string;
  /** `arn:aws:bedrock-agentcore:<region>:<account>:runtime/<id>` */
  agentRuntimeArn: string;
  /** The runtime endpoint. DEFAULT follows the latest version. */
  qualifier?: string | undefined;
  /** Replaces the SDK client, for tests */
  client?: Pick<BedrockAgentCoreClient, 'send'>;
  callTimeoutMs?: number;
}

/** A runtime session id is 33 to 256 characters of letters, digits, `-` and `_`, starting with a letter or digit */
export function runtimeSessionId(sessionId: string): string {
  const digest = createHash('sha256').update(sessionId).digest('hex').slice(0, 32);
  return `s-${sanitiseSessionId(sessionId).slice(0, 150)}-${digest}`;
}

function parseAnswer(raw: string): RuntimeAnswer {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error('the agent runtime sent an answer that is not JSON');
  }
  if (typeof body !== 'object' || body === null || typeof (body as { text?: unknown }).text !== 'string') {
    throw new Error('the agent runtime sent an answer without text');
  }
  const { text, markers } = body as { text: string; markers?: unknown };
  return { text, markers: Array.isArray(markers) ? (markers as QueuedMarker[]) : [] };
}

function markerParams(marker: QueuedMarker): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(marker)) {
    if (typeof value === 'string' || typeof value === 'number') params[key] = String(value);
  }
  return params;
}

function failureReport(result: string): string | undefined {
  try {
    const parsed = JSON.parse(result) as { status?: unknown; report?: unknown };
    return parsed.status === 'success' ? undefined : String(parsed.report ?? 'Unable to create marker');
  } catch {
    return 'Unable to create marker';
  }
}

/**
 * The RELAY agent in AgentCore Runtime over InvokeAgentRuntime. The runtime runs the whole tool loop
 * and answers `{text, markers}`. The markers it queued are sent by the bot, to the requester only, after
 * the answer; a marker the bot cannot send adds a line to the reply.
 */
export class AgentCoreAgentClient implements AgentClient {
  private readonly client: Pick<BedrockAgentCoreClient, 'send'>;
  private readonly callTimeoutMs: number;

  constructor(private readonly options: AgentCoreOptions) {
    this.callTimeoutMs = options.callTimeoutMs ?? AGENT_CALL_TIMEOUT_MS;
    this.client =
      options.client ??
      new BedrockAgentCoreClient({
        region: options.region,
        requestHandler: { requestTimeout: AGENT_HTTP_REQUEST_TIMEOUT_MS, connectionTimeout: 10_000 },
      });
  }

  async invoke(request: AgentRequest): Promise<string> {
    const answer = parseAnswer(await this.call(request));
    const failures: string[] = [];
    for (const marker of answer.markers) {
      const report = failureReport(await request.onToolCall({ name: MARKER_TOOL, params: markerParams(marker) }));
      if (report !== undefined) failures.push(report);
    }
    return failures.length === 0 ? answer.text : `${answer.text}\n⚠ ${failures.join('; ')}`;
  }

  /** One InvokeAgentRuntime call, limited to the call timeout from the request to the last byte */
  private async call(request: AgentRequest): Promise<string> {
    // A normal timer, cleared when the call ends: AbortSignal.timeout() does not keep the event loop alive on Node 22
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.callTimeoutMs);
    const signal = controller.signal;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new AgentTimeoutError(`agent call timed out after ${this.callTimeoutMs} ms`));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const read = async (): Promise<string> => {
      const response = await this.client.send(
        new InvokeAgentRuntimeCommand({
          agentRuntimeArn: this.options.agentRuntimeArn,
          runtimeSessionId: runtimeSessionId(request.sessionId),
          qualifier: this.options.qualifier ?? 'DEFAULT',
          contentType: 'application/json',
          accept: 'application/json',
          payload: new TextEncoder().encode(JSON.stringify({ prompt: request.text })),
        }),
        { abortSignal: signal },
      );
      if (!response.response) throw new Error('the agent runtime sent no answer');
      return response.response.transformToString('utf-8');
    };
    const reading = read();
    // The abort branch wins the race on timeout; keep a late rejection of the read from being unhandled
    reading.catch(() => {});
    try {
      return await Promise.race([reading, aborted]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }
}
