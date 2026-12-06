import { asList, demoConfig, roleStatements, synth, testStyleConfig } from '../__helpers__/stack-fixtures';
import { applyContextOverrides } from '../../lib/utils/context-overrides';
import { validateBotConfig } from '../../lib/utils/validation';
import { mockDemoConfig } from '../__fixtures__/mock-configs';

const RUNTIME_ID = 'relay_Demo-MqF77XD05K';

describe('bot role and AgentCore runtimes', () => {
  it('allows InvokeAgentRuntime on the listed runtimes and their endpoints only', () => {
    const { template } = synth(testStyleConfig({ bedrock: { region: 'ap-southeast-2', agentRuntimeIds: [RUNTIME_ID], knowledgeBaseIds: [] } }), 'us-west-2');
    const statement = roleStatements(template, 'BotServiceBotTaskRole').find((s) => (s as { Sid?: string }).Sid === 'InvokeConfiguredAgentRuntimes')!;
    expect(asList(statement.Action)).toEqual(['bedrock-agentcore:InvokeAgentRuntime']);
    const resources = JSON.stringify(statement.Resource);
    // The runtime is in the Bedrock region, not the region of the stack
    expect(resources).toContain(`:bedrock-agentcore:ap-southeast-2:`);
    expect(resources).toContain(`:runtime/${RUNTIME_ID}"`);
    expect(resources).toContain(`:runtime/${RUNTIME_ID}/runtime-endpoint/*`);
    expect(resources).not.toContain('runtime/*');
  });

  it('adds nothing and does not warn about the agent when only runtimes are listed', () => {
    const { app, template } = synth(demoConfig({ bedrock: { region: 'ap-southeast-2', agentIds: [], agentRuntimeIds: [RUNTIME_ID], knowledgeBaseIds: [] } }), 'ap-southeast-2');
    const actions = roleStatements(template, 'BotServiceBotTaskRole').flatMap((s) => asList(s.Action));
    expect(actions).toContain('bedrock-agentcore:InvokeAgentRuntime');
    expect(actions).not.toContain('bedrock:InvokeAgent');
    const messages = app.synth().stacks.flatMap((s) => s.messages).map((m) => m.entry.data as string);
    expect(messages.some((m) => /cannot invoke any agent/.test(m))).toBe(false);
  });

  it('has no runtime statement when none is listed', () => {
    const { template } = synth(demoConfig({ bedrock: { region: 'ap-southeast-2', agentIds: [], agentRuntimeIds: [], knowledgeBaseIds: [] } }), 'ap-southeast-2');
    const actions = roleStatements(template, 'BotServiceBotTaskRole').flatMap((s) => asList(s.Action));
    expect(actions.filter((a) => a.startsWith('bedrock-agentcore:'))).toEqual([]);
  });

  it('allows every runtime of a name with `-*`, on the runtime and its endpoints', () => {
    const { template } = synth(testStyleConfig({ bedrock: { region: 'ap-southeast-2', agentRuntimeIds: ['relay_Demo-*'], knowledgeBaseIds: [] } }), 'us-west-2');
    const statement = roleStatements(template, 'BotServiceBotTaskRole').find((s) => (s as { Sid?: string }).Sid === 'InvokeConfiguredAgentRuntimes')!;
    const resources = JSON.stringify(statement.Resource);
    expect(resources).toContain(':runtime/relay_Demo-*"');
    expect(resources).toContain(':runtime/relay_Demo-*/runtime-endpoint/*');
    expect(() => validateBotConfig(testStyleConfig({ bedrock: { agentRuntimeIds: ['relay_Demo-*'] } }))).not.toThrow();
  });

  it('validates the runtime ids', () => {
    expect(() => validateBotConfig(demoConfig({ bedrock: { agentRuntimeIds: [RUNTIME_ID] } }))).not.toThrow();
    for (const bad of ['*', 'relay_Demo*', '-*', 'relay_Demo-**', 'relay_Demo', 'relay Demo-MqF77XD05K', 'relay_Demo-short', '1relay-MqF77XD05K']) {
      expect(() => validateBotConfig(demoConfig({ bedrock: { agentRuntimeIds: [bad] } }))).toThrow(/agent runtime id/);
    }
  });

  it('takes the list from the context', () => {
    const appWith = (values: Record<string, unknown>) => ({ node: { tryGetContext: (key: string) => values[key] } }) as never;
    expect(applyContextOverrides(appWith({ bedrockAgentRuntimeIds: `${RUNTIME_ID}, other_one-AbCdEfGhIj` }), mockDemoConfig).bedrock?.agentRuntimeIds).toEqual([RUNTIME_ID, 'other_one-AbCdEfGhIj']);
    expect(applyContextOverrides(appWith({ bedrockAgentRuntimeIds: '' }), mockDemoConfig).bedrock?.agentRuntimeIds).toEqual([]);
    expect(applyContextOverrides(appWith({}), mockDemoConfig).bedrock?.agentRuntimeIds).toBeUndefined();
  });
});
