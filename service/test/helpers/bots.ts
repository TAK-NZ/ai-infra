import type { ResolvedBot } from '../../src/config/load.js';

export function makeBot(overrides: Partial<ResolvedBot> = {}): ResolvedBot {
  return {
    botName: 'RELAY',
    callsign: 'RELAY-2',
    enabled: true,
    agentType: 'agentcore',
    latitude: -41.2865,
    longitude: 174.7762,
    groups: ['Team 1'],
    groupName: 'Purple',
    role: 'HQ',
    cotType: 'a-f-G-U-C-I',
    region: 'ap-southeast-2',
    agentRuntimeArn: 'arn:aws:bedrock-agentcore:ap-southeast-2:123456789012:runtime/relay_Test-AbCdEfGhIj',
    serviceAccount: 'svc-test',
    passwordSecretName: 'TAK-Demo-AiInfra/bots/password/svc-test',
    certSecretName: 'TAK-Demo-AiInfra/bots/cert/svc-test',
    ...overrides,
  };
}
