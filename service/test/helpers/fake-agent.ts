import type { AgentClient, AgentRequest } from '../../src/agent/agent-client.js';

export type AgentScript = (request: AgentRequest, attempt: number) => Promise<string> | string;

/** An agent that answers from a script and records every request */
export class FakeAgent implements AgentClient {
  readonly requests: AgentRequest[] = [];

  constructor(private readonly script: AgentScript = (request) => `echo: ${request.text}`) {}

  async invoke(request: AgentRequest): Promise<string> {
    this.requests.push(request);
    return this.script(request, this.requests.length);
  }
}
