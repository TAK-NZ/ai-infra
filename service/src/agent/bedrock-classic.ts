import {
  BedrockAgentRuntimeClient,
  InvokeAgentCommand,
  type InvocationResultMember,
  type InvokeAgentCommandInput,
  type KnowledgeBaseConfiguration,
  type ReturnControlPayload,
  type SessionState,
} from '@aws-sdk/client-bedrock-agent-runtime';
import { AgentTimeoutError, type AgentClient, type AgentRequest } from './agent-client.js';

export const AGENT_CALL_TIMEOUT_MS = 60_000;
/** Above the call timeout so the call timeout is the one that fires */
export const AGENT_HTTP_REQUEST_TIMEOUT_MS = AGENT_CALL_TIMEOUT_MS + 10_000;
export const MAX_TOOL_ROUNDS = 5;
export const LOOP_EXCEEDED_TEXT = 'Error: tool call loop exceeded';
const DEFAULT_ALIAS = 'TSTALIASID';

export interface BedrockClassicOptions {
  region: string;
  agentId: string;
  agentAliasId?: string | undefined;
  /** Knowledge bases attached to the agent that `knowledgeBaseResults` applies to */
  knowledgeBaseIds?: string[] | undefined;
  knowledgeBaseResults?: number | undefined;
  /** Replaces the SDK client, for tests */
  client?: Pick<BedrockAgentRuntimeClient, 'send'>;
  callTimeoutMs?: number;
}

export function sanitiseSessionId(sessionId: string): string {
  return sessionId.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/** Bedrock Agents Classic over InvokeAgent, with the RETURN_CONTROL tool loop */
export class BedrockClassicAgentClient implements AgentClient {
  private readonly client: Pick<BedrockAgentRuntimeClient, 'send'>;
  private readonly callTimeoutMs: number;

  constructor(private readonly options: BedrockClassicOptions) {
    this.callTimeoutMs = options.callTimeoutMs ?? AGENT_CALL_TIMEOUT_MS;
    this.client =
      options.client ??
      new BedrockAgentRuntimeClient({
        region: options.region,
        requestHandler: { requestTimeout: AGENT_HTTP_REQUEST_TIMEOUT_MS, connectionTimeout: 10_000 },
      });
  }

  /**
   * `knowledgeBaseResults` applies to one request, so the configuration goes on every
   * call of a RETURN_CONTROL loop. Undefined when there is nothing to send.
   */
  private knowledgeBaseConfigurations(): KnowledgeBaseConfiguration[] | undefined {
    const { knowledgeBaseResults, knowledgeBaseIds } = this.options;
    if (knowledgeBaseResults === undefined || !knowledgeBaseIds || knowledgeBaseIds.length === 0) return undefined;
    return knowledgeBaseIds.map((knowledgeBaseId) => ({
      knowledgeBaseId,
      retrievalConfiguration: { vectorSearchConfiguration: { numberOfResults: knowledgeBaseResults } },
    }));
  }

  private sessionState(extra: SessionState = {}): SessionState | undefined {
    const knowledgeBaseConfigurations = this.knowledgeBaseConfigurations();
    const state: SessionState = { ...extra, ...(knowledgeBaseConfigurations ? { knowledgeBaseConfigurations } : {}) };
    return Object.keys(state).length > 0 ? state : undefined;
  }

  async invoke(request: AgentRequest): Promise<string> {
    const sessionId = sanitiseSessionId(request.sessionId);
    let sessionState = this.sessionState();
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const input: InvokeAgentCommandInput = {
        agentId: this.options.agentId,
        agentAliasId: this.options.agentAliasId ?? DEFAULT_ALIAS,
        sessionId,
        inputText: round === 0 ? request.text : '',
        ...(sessionState ? { sessionState } : {}),
      };
      const { text, returnControl } = await this.runCall(input);
      if (!returnControl) return text;

      const results: InvocationResultMember[] = [];
      for (const invocation of returnControl.invocationInputs ?? []) {
        const call = invocation.functionInvocationInput;
        if (!call) continue;
        const params: Record<string, string> = {};
        for (const parameter of call.parameters ?? []) {
          if (parameter.name !== undefined) params[parameter.name] = parameter.value ?? '';
        }
        const body = await request.onToolCall({ name: call.function ?? '', params });
        results.push({
          functionResult: {
            actionGroup: call.actionGroup,
            function: call.function,
            responseBody: { TEXT: { body } },
          },
        });
      }
      sessionState = this.sessionState({
        ...(returnControl.invocationId ? { invocationId: returnControl.invocationId } : {}),
        returnControlInvocationResults: results,
      });
    }
    return LOOP_EXCEEDED_TEXT;
  }

  /** One InvokeAgent call, limited to the call timeout from the request to the last chunk */
  private async runCall(input: InvokeAgentCommandInput): Promise<{ text: string; returnControl: ReturnControlPayload | undefined }> {
    // A normal timer, cleared when the call ends. AbortSignal.timeout() does not keep the event loop alive
    // on Node 22, so a call that never answers would leave nothing to wake the process (and a test) up.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.callTimeoutMs);
    const signal = controller.signal;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new AgentTimeoutError(`agent call timed out after ${this.callTimeoutMs} ms`));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const read = async (): Promise<{ text: string; returnControl: ReturnControlPayload | undefined }> => {
      const response = await this.client.send(new InvokeAgentCommand(input), { abortSignal: signal });
      const decoder = new TextDecoder();
      let text = '';
      let returnControl: ReturnControlPayload | undefined;
      for await (const event of response.completion ?? []) {
        if (event.chunk?.bytes) text += decoder.decode(event.chunk.bytes, { stream: true });
        if (event.returnControl) returnControl = event.returnControl;
      }
      return { text: text + decoder.decode(), returnControl };
    };
    const reading = read();
    // The abort branch wins the race on timeout; keep a late rejection of the read from being unhandled.
    reading.catch(() => {});
    try {
      return await Promise.race([reading, aborted]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }
}
