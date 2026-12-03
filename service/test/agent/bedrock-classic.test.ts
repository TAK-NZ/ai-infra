import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InvokeAgentCommand } from '@aws-sdk/client-bedrock-agent-runtime';
import { AgentTimeoutError, MSG_UNAVAILABLE, describeFailure } from '../../src/agent/agent-client.js';
import { BedrockClassicAgentClient, LOOP_EXCEEDED_TEXT, sanitiseSessionId } from '../../src/agent/bedrock-classic.js';

const encode = (text: string) => new TextEncoder().encode(text);

async function* completion(events: object[]) {
  for (const event of events) yield event;
}

function returnControl(invocationId: string, calls: Array<{ actionGroup: string; function: string; parameters: Array<{ name: string; value: string }> }>) {
  return { returnControl: { invocationId, invocationInputs: calls.map((functionInvocationInput) => ({ functionInvocationInput })) } };
}

function stub(responses: Array<() => unknown>) {
  const inputs: Array<Record<string, unknown>> = [];
  return {
    inputs,
    client: {
      send: async (command: InvokeAgentCommand) => {
        assert.ok(command instanceof InvokeAgentCommand);
        inputs.push(command.input as unknown as Record<string, unknown>);
        const next = responses[Math.min(inputs.length - 1, responses.length - 1)]!;
        return next();
      },
    },
  };
}

const base = { region: 'us-west-2', agentId: 'DVZVXNLGEU', agentAliasId: 'ALIAS12345' };

describe('BedrockClassicAgentClient', () => {
  it('sends agent, alias and a sanitised session id and joins the text chunks', async () => {
    const { client, inputs } = stub([() => ({ completion: completion([{ chunk: { bytes: encode('Hel') } }, { chunk: { bytes: encode('lo ✓') } }]) })]);
    const agent = new BedrockClassicAgentClient({ ...base, client: client as never });
    const text = await agent.invoke({ sessionId: 'RELAY:ANDROID abc/1', text: 'hi', onToolCall: async () => '' });
    assert.equal(text, 'Hello ✓');
    assert.equal(inputs[0]!.agentId, 'DVZVXNLGEU');
    assert.equal(inputs[0]!.agentAliasId, 'ALIAS12345');
    assert.equal(inputs[0]!.sessionId, 'RELAY-ANDROID-abc-1');
    assert.equal(inputs[0]!.inputText, 'hi');
    assert.equal(inputs[0]!.sessionState, undefined);
  });

  it('keeps multi-byte characters that are split across chunks', async () => {
    const bytes = encode('é');
    const { client } = stub([() => ({ completion: completion([{ chunk: { bytes: bytes.subarray(0, 1) } }, { chunk: { bytes: bytes.subarray(1) } }]) })]);
    const agent = new BedrockClassicAgentClient({ ...base, client: client as never });
    assert.equal(await agent.invoke({ sessionId: 's1', text: 'x', onToolCall: async () => '' }), 'é');
  });

  it('defaults the alias to TSTALIASID', async () => {
    const { client, inputs } = stub([() => ({ completion: completion([]) })]);
    await new BedrockClassicAgentClient({ region: 'r', agentId: 'DVZVXNLGEU', client: client as never }).invoke({ sessionId: 's1', text: 'x', onToolCall: async () => '' });
    assert.equal(inputs[0]!.agentAliasId, 'TSTALIASID');
  });

  it('runs tools on RETURN_CONTROL and sends the results back, with knowledge base settings on every round', async () => {
    const calls = [{ actionGroup: 'tak', function: 'create_tak_map_marker', parameters: [{ name: 'type', value: 'a-f-G' }, { name: 'lat', value: '1' }] }];
    const { client, inputs } = stub([
      () => ({ completion: completion([returnControl('inv-1', calls)]) }),
      () => ({ completion: completion([{ chunk: { bytes: encode('Marker added') } }]) }),
    ]);
    const seen: Array<{ name: string; params: Record<string, string> }> = [];
    const agent = new BedrockClassicAgentClient({ ...base, knowledgeBaseIds: ['KB00000001', 'KB00000002'], knowledgeBaseResults: 12, client: client as never });
    const text = await agent.invoke({
      sessionId: 's1',
      text: 'add a marker',
      onToolCall: async (call) => {
        seen.push(call);
        return '{"status":"success"}';
      },
    });
    assert.equal(text, 'Marker added');
    assert.deepEqual(seen, [{ name: 'create_tak_map_marker', params: { type: 'a-f-G', lat: '1' } }]);
    assert.equal(inputs.length, 2);

    const kb = [
      { knowledgeBaseId: 'KB00000001', retrievalConfiguration: { vectorSearchConfiguration: { numberOfResults: 12 } } },
      { knowledgeBaseId: 'KB00000002', retrievalConfiguration: { vectorSearchConfiguration: { numberOfResults: 12 } } },
    ];
    assert.deepEqual(inputs[0]!.sessionState, { knowledgeBaseConfigurations: kb });
    assert.equal(inputs[1]!.inputText, '');
    assert.deepEqual(inputs[1]!.sessionState, {
      invocationId: 'inv-1',
      returnControlInvocationResults: [{ functionResult: { actionGroup: 'tak', function: 'create_tak_map_marker', responseBody: { TEXT: { body: '{"status":"success"}' } } }}],
      knowledgeBaseConfigurations: kb,
    });
  });

  it('sends no knowledge base configuration without both settings', async () => {
    const { client, inputs } = stub([() => ({ completion: completion([]) })]);
    await new BedrockClassicAgentClient({ ...base, knowledgeBaseResults: 5, client: client as never }).invoke({ sessionId: 's1', text: 'x', onToolCall: async () => '' });
    await new BedrockClassicAgentClient({ ...base, knowledgeBaseIds: ['KB00000001'], client: client as never }).invoke({ sessionId: 's1', text: 'x', onToolCall: async () => '' });
    assert.equal(inputs[0]!.sessionState, undefined);
    assert.equal(inputs[1]!.sessionState, undefined);
  });

  it('stops after 5 rounds of tool calls', async () => {
    const calls = [{ actionGroup: 'tak', function: 'f', parameters: [] }];
    const { client, inputs } = stub([() => ({ completion: completion([returnControl('inv', calls)]) })]);
    const agent = new BedrockClassicAgentClient({ ...base, client: client as never });
    assert.equal(await agent.invoke({ sessionId: 's1', text: 'x', onToolCall: async () => '{}' }), LOOP_EXCEEDED_TEXT);
    assert.equal(inputs.length, 5);
  });

  it('times out a call that does not answer', async () => {
    const { client } = stub([() => new Promise(() => {})]);
    const agent = new BedrockClassicAgentClient({ ...base, callTimeoutMs: 30, client: client as never });
    await assert.rejects(agent.invoke({ sessionId: 's1', text: 'x', onToolCall: async () => '' }), AgentTimeoutError);
  });

  it('times out a stream that stalls after the first chunk', async () => {
    const stalled = async function* () {
      yield { chunk: { bytes: encode('part') } };
      await new Promise(() => {});
    };
    const { client } = stub([() => ({ completion: stalled() })]);
    const agent = new BedrockClassicAgentClient({ ...base, callTimeoutMs: 30, client: client as never });
    await assert.rejects(agent.invoke({ sessionId: 's1', text: 'x', onToolCall: async () => '' }), AgentTimeoutError);
  });

  it('builds a real SDK client without a stub', () => {
    assert.ok(new BedrockClassicAgentClient(base));
  });

  it('sanitises session ids', () => {
    assert.equal(sanitiseSessionId('a:b c/d_e-f'), 'a-b-c-d_e-f');
  });
});

describe('describeFailure', () => {
  it('maps timeouts and connection errors to the unavailable text', () => {
    assert.equal(describeFailure(new AgentTimeoutError()), MSG_UNAVAILABLE);
    const timeout = new Error('x');
    timeout.name = 'TimeoutError';
    assert.equal(describeFailure(timeout), MSG_UNAVAILABLE);
    assert.equal(describeFailure(new Error('wrapper', { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) })), MSG_UNAVAILABLE);
  });

  it('shows the root cause for other failures', () => {
    assert.equal(describeFailure(new Error('outer', { cause: new Error('Access denied') })), 'Error while talking to bot: Access denied');
    assert.equal(describeFailure(undefined), 'Error while talking to bot: undefined');
  });
});
