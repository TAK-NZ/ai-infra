import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InvokeAgentRuntimeCommand } from '@aws-sdk/client-bedrock-agentcore';
import { AgentTimeoutError, describeFailure, MSG_UNAVAILABLE } from '../../src/agent/agent-client.js';
import { AgentCoreAgentClient, runtimeSessionId, sanitiseSessionId } from '../../src/agent/agentcore.js';

const ARN = 'arn:aws:bedrock-agentcore:ap-southeast-2:453572736517:runtime/relay_Demo-MqF77XD05K';
const base = { region: 'ap-southeast-2', agentRuntimeArn: ARN };

function answer(body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { runtimeSessionId: 'x', contentType: 'application/json', response: { transformToString: async () => text } };
}

function stub(respond: () => unknown) {
  const inputs: Array<Record<string, unknown>> = [];
  return {
    inputs,
    client: {
      send: async (command: InvokeAgentRuntimeCommand) => {
        assert.ok(command instanceof InvokeAgentRuntimeCommand);
        inputs.push(command.input as unknown as Record<string, unknown>);
        return respond();
      },
    },
  };
}

const noTools = async (): Promise<string> => assert.fail('no tool call expected');

describe('sanitiseSessionId', () => {
  it('replaces every character that is not a letter, a digit, - or _', () => {
    assert.equal(sanitiseSessionId('a:b c/d_e-f'), 'a-b-c-d_e-f');
  });
});
describe('runtimeSessionId', () => {
  it('is 33 to 256 characters of letters, digits, dash and underscore, starting with a letter or digit', () => {
    for (const input of ['a', 'RELAY:ANDROID abc/1', '-x', 'é'.repeat(400), '']) {
      const id = runtimeSessionId(input);
      assert.match(id, /^[A-Za-z0-9][A-Za-z0-9_-]{32,255}$/, input);
    }
  });
  it('is the same for the same session and differs for sessions that sanitise alike', () => {
    assert.equal(runtimeSessionId('a:b'), runtimeSessionId('a:b'));
    assert.notEqual(runtimeSessionId('a:b'), runtimeSessionId('a/b'));
  });
});

describe('AgentCoreAgentClient', () => {
  it('sends the prompt as JSON to the runtime endpoint and returns the text', async () => {
    const { client, inputs } = stub(() => answer({ text: 'Hello ✓', markers: [], tools: ['search_knowledge_base'] }));
    const text = await new AgentCoreAgentClient({ ...base, client: client as never }).invoke({ sessionId: 'RELAY:ANDROID abc/1', text: 'hi', onToolCall: noTools });
    assert.equal(text, 'Hello ✓');
    assert.equal(inputs[0]!.agentRuntimeArn, ARN);
    assert.equal(inputs[0]!.qualifier, 'DEFAULT');
    assert.equal(inputs[0]!.contentType, 'application/json');
    assert.equal(inputs[0]!.runtimeSessionId, runtimeSessionId('RELAY:ANDROID abc/1'));
    assert.deepEqual(JSON.parse(new TextDecoder().decode(inputs[0]!.payload as Uint8Array)), { prompt: 'hi' });
  });

  it('uses another endpoint when one is configured', async () => {
    const { client, inputs } = stub(() => answer({ text: 'x' }));
    await new AgentCoreAgentClient({ ...base, qualifier: 'live', client: client as never }).invoke({ sessionId: 's', text: 'x', onToolCall: noTools });
    assert.equal(inputs[0]!.qualifier, 'live');
  });

  it('sends each queued marker through the marker tool of the bot, in order', async () => {
    const { client } = stub(() =>
      answer({
        text: 'Marker added',
        markers: [
          { type: 'a-f-G', callsign: 'One', lat: '-41.1', lon: '174.2', iconsetpath: 'u/F/i.png' },
          { type: 'a-h-G', callsign: 'Two', lat: -41.2, lon: 174.3 },
        ],
      }),
    );
    const calls: Array<{ name: string; params: Record<string, string> }> = [];
    const text = await new AgentCoreAgentClient({ ...base, client: client as never }).invoke({
      sessionId: 's',
      text: 'x',
      onToolCall: async (call) => {
        calls.push(call);
        return JSON.stringify({ status: 'success', report: 'ok' });
      },
    });
    assert.equal(text, 'Marker added');
    assert.deepEqual(calls.map((c) => c.name), ['create_tak_map_marker', 'create_tak_map_marker']);
    assert.deepEqual(calls[0]!.params, { type: 'a-f-G', callsign: 'One', lat: '-41.1', lon: '174.2', iconsetpath: 'u/F/i.png' });
    assert.deepEqual(calls[1]!.params, { type: 'a-h-G', callsign: 'Two', lat: '-41.2', lon: '174.3' });
  });

  it('adds a line to the reply for a marker the bot could not send', async () => {
    const { client } = stub(() => answer({ text: 'Marker added', markers: [{ type: 'nonsense', callsign: 'x', lat: '1', lon: '2' }] }));
    const text = await new AgentCoreAgentClient({ ...base, client: client as never }).invoke({
      sessionId: 's',
      text: 'x',
      onToolCall: async () => JSON.stringify({ status: 'failure', report: 'Invalid CotType: nonsense' }),
    });
    assert.equal(text, 'Marker added\n⚠ Invalid CotType: nonsense');
  });

  it('fails with a message of its own for an answer that is not the contract', async () => {
    for (const body of ['not json', { nope: 1 }, { text: 5 }, '[]']) {
      const { client } = stub(() => answer(body));
      await assert.rejects(new AgentCoreAgentClient({ ...base, client: client as never }).invoke({ sessionId: 's', text: 'x', onToolCall: noTools }), /agent runtime sent/);
    }
    const { client } = stub(() => ({ contentType: 'application/json' }));
    await assert.rejects(new AgentCoreAgentClient({ ...base, client: client as never }).invoke({ sessionId: 's', text: 'x', onToolCall: noTools }), /no answer/);
  });

  it('passes an error of the service on, so the chat shows the cause', async () => {
    const failing = { send: async () => { throw Object.assign(new Error('Access denied'), { name: 'AccessDeniedException' }); } };
    await assert.rejects(new AgentCoreAgentClient({ ...base, client: failing as never }).invoke({ sessionId: 's', text: 'x', onToolCall: noTools }), /Access denied/);
  });

  it('times out with the error the chat turns into "Bot unavailable"', async () => {
    const hanging = { send: () => new Promise(() => {}) };
    const agent = new AgentCoreAgentClient({ ...base, client: hanging as never, callTimeoutMs: 20 });
    await assert.rejects(agent.invoke({ sessionId: 's', text: 'x', onToolCall: noTools }), (error: unknown) => {
      assert.ok(error instanceof AgentTimeoutError);
      assert.equal(describeFailure(error), MSG_UNAVAILABLE);
      return true;
    });
  });
});
