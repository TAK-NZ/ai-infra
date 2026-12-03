export interface ToolCall {
  name: string;
  params: Record<string, string>;
}

export interface AgentRequest {
  sessionId: string;
  text: string;
  /** Runs a tool the agent asked for and returns the JSON text to hand back to it */
  onToolCall(call: ToolCall): Promise<string>;
}

/** Talks to an agent. The Bedrock Classic implementation can be replaced by an AgentCore one. */
export interface AgentClient {
  /** Resolves with the agent's reply text. Rejects when the agent cannot be reached or fails. */
  invoke(request: AgentRequest): Promise<string>;
}

export const MSG_UNAVAILABLE = '⚠ Bot unavailable — no response received. Try again shortly.';

const CONNECTION_CODES = new Set(['ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
const TIMEOUT_NAMES = new Set(['TimeoutError', 'AbortError', 'AgentTimeoutError', 'RequestTimeout', 'RequestTimeoutException']);

/** The agent did not answer within the per-call limit */
export class AgentTimeoutError extends Error {
  constructor(message = 'agent call timed out') {
    super(message);
    this.name = 'AgentTimeoutError';
  }
}

/**
 * Text that is safe to show in a chat window. Timeouts and connection failures get the
 * standard "Bot unavailable" text. Other failures show the root cause message.
 */
export function describeFailure(failure: unknown): string {
  let root: unknown = failure;
  const seen = new Set<unknown>();
  for (let current: unknown = failure; current instanceof Error && !seen.has(current); current = current.cause) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (TIMEOUT_NAMES.has(current.name) || (typeof code === 'string' && CONNECTION_CODES.has(code))) return MSG_UNAVAILABLE;
    root = current;
  }
  const detail = root instanceof Error ? root.message || root.name : String(root);
  return `Error while talking to bot: ${detail}`;
}
