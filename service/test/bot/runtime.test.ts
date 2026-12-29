import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { AgentTimeoutError, MSG_UNAVAILABLE } from '../../src/agent/agent-client.js';
import { BotSupervisor, type SupervisorTiming } from '../../src/bot/supervisor.js';
import type { ResolvedBot } from '../../src/config/load.js';
import type { LimitsConfig } from '../../src/config/schema.js';
import { createLogger, silentLogger, type Logger } from '../../src/log.js';
import type { CertStore, StoredCredentials } from '../../src/tak/cert-store.js';
import { parseEvent } from '../../src/tak/cot.js';
import { enroll as realEnroll, type EnrollOptions, type EnrollResult } from '../../src/tak/enroll.js';
import { makeBot } from '../helpers/bots.js';
import { chatEvent } from '../helpers/events.js';
import { FakeAgent, type AgentScript } from '../helpers/fake-agent.js';
import { FakeTakServer, type GroupEntry } from '../helpers/fake-tak.js';

const FAST: Partial<SupervisorTiming> = {
  presenceInitialDelayMs: 20,
  presenceIntervalMs: 60,
  groupRecheckMs: 100,
  reconnectMinMs: 40,
  reconnectMaxMs: 160,
  enrollRetryMinMs: 40,
  enrollRetryMaxMs: 160,
};

const TEAM_1: GroupEntry[] = [{ name: 'Team 1', direction: 'IN', active: true }];

class MemoryStore implements CertStore {
  value: StoredCredentials | undefined;
  async load(): Promise<StoredCredentials | undefined> {
    return this.value;
  }
  async save(credentials: StoredCredentials): Promise<void> {
    this.value = credentials;
  }
}

interface Harness {
  tak: FakeTakServer;
  agent: FakeAgent;
  supervisor: BotSupervisor;
  readyChanges: boolean[];
  /** Events the fake server received, parsed */
  events(type?: string): Array<{ xml: string; type: string; uid: string }>;
}

const running: Harness[] = [];

async function start(options: { log?: Logger; groups?: GroupEntry[]; bot?: Partial<ResolvedBot>; limits?: LimitsConfig; agent?: AgentScript; rejectEnrollments?: number; store?: CertStore; enroll?: (options: EnrollOptions) => Promise<EnrollResult> } = {}): Promise<Harness> {
  const tak = await FakeTakServer.start({ groups: options.groups ?? TEAM_1 });
  tak.rejectEnrollments = options.rejectEnrollments ?? 0;
  const agent = new FakeAgent(options.agent);
  const readyChanges: boolean[] = [];
  const supervisor = new BotSupervisor({
    bot: makeBot(options.bot),
    limits: options.limits,
    tak: { host: 'localhost', cotPort: tak.cotPort, enrollPort: tak.enrollPort, apiPort: tak.apiPort, enrollmentCaPem: tak.ca.join('\n') },
    store: options.store ?? new MemoryStore(),
    enroll: options.enroll,
    passwords: { get: async () => 'secret' },
    agent,
    log: options.log ?? silentLogger,
    timing: FAST,
    onReadyChange: (ready) => readyChanges.push(ready),
  });
  const harness: Harness = {
    tak,
    agent,
    supervisor,
    readyChanges,
    events: (type) => tak.received.map((xml) => ({ xml, ...parseEvent(xml) })).filter((e) => type === undefined || e.type === type),
  };
  running.push(harness);
  supervisor.start();
  return harness;
}

async function ready(h: Harness): Promise<void> {
  await FakeTakServer.until(() => h.supervisor.ready && h.tak.clientCount > 0, 8000, 'the bot to be ready');
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
  for (const h of running.splice(0)) {
    await h.supervisor.stop();
    await h.tak.stop();
  }
});

describe('chat handling', () => {
  it('sends delivered and read receipts before a DM reply addressed to uid0', async () => {
    const h = await start({ agent: () => 'pong' });
    await ready(h);
    h.tak.push(chatEvent({ remarks: 'ping', uid0: 'ANDROID-1234', sourceId: 'SOURCE-9' }));
    await h.tak.waitFor((xml) => xml.includes('>pong<'));

    const types = h.events().map((e) => e.type).filter((t) => t.startsWith('b-t-f'));
    assert.deepEqual(types, ['b-t-f-d', 'b-t-f-r', 'b-t-f']);
    const reply = h.events('b-t-f')[0]!.xml;
    assert.match(reply, /<marti><dest uid="ANDROID-1234"\/><\/marti>/);
    assert.match(reply, /senderCallsign="RELAY-2"/);
    assert.match(h.events('b-t-f-d')[0]!.xml, /messageId="msg-1"/);
    assert.match(h.events('b-t-f-r')[0]!.xml, /<chatgrp uid0="RELAY-2" uid1="ANDROID-1234"/);
  });

  it('also answers chat addressed to the dashed form of the callsign', async () => {
    const h = await start({ bot: { callsign: 'Relay Bot' }, agent: () => 'hi' });
    await ready(h);
    h.tak.push(chatEvent({ dest: 'Relay-Bot' }));
    await h.tak.waitFor((xml) => xml.includes('>hi<'));
    h.tak.push(chatEvent({ dest: 'Relay Bot' }));
    await FakeTakServer.until(() => h.events('b-t-f').length === 2, 3000, 'second reply');
  });

  it('answers a CloudTAK direct message that is addressed by uid only', async () => {
    const h = await start({ agent: () => 'from cloudtak' });
    await ready(h);
    h.tak.push(chatEvent({ dest: 'RELAY-2', addressBy: 'uid', uid0: 'ANDROID-CloudTAK-chris@example.org', senderCallsign: 'Chris' }));
    await h.tak.waitFor((xml) => xml.includes('>from cloudtak<'));
    const types = h.events().map((e) => e.type).filter((t) => t.startsWith('b-t-f'));
    assert.deepEqual(types, ['b-t-f-d', 'b-t-f-r', 'b-t-f']);
    assert.match(h.events('b-t-f')[0]!.xml, /<marti><dest uid="ANDROID-CloudTAK-chris@example.org"\/><\/marti>/);
    assert.match(h.events('b-t-f-r')[0]!.xml, /<marti><dest uid="ANDROID-CloudTAK-chris@example.org"\/><\/marti>/);
  });
  it('answers a direct message from which TAK Server removed the marti destination', async () => {
    const h = await start({ agent: () => 'no marti' });
    await ready(h);
    h.tak.push(chatEvent({ stripMarti: true, addressBy: 'uid', uid0: 'ANDROID-CloudTAK-chris@example.org', senderCallsign: 'Chris', eventUid: 'GeoChat.ANDROID-CloudTAK-chris@example.org.RELAY-2.f99a' }));
    await h.tak.waitFor((xml) => xml.includes('>no marti<'));
    const types = h.events().map((e) => e.type).filter((t) => t.startsWith('b-t-f'));
    assert.deepEqual(types, ['b-t-f-d', 'b-t-f-r', 'b-t-f']);
  });
  it('does not answer a group chat that lists the bot as one of the members', async () => {
    const h = await start();
    await ready(h);
    h.tak.push(chatEvent({ dest: 'RELAY-2', addressBy: 'uid', chatId: 'some-group-id', eventUid: 'GeoChat.ANDROID-1234.some-group-id.g1', remarks: 'to the group' }));
    h.tak.push(chatEvent({ remarks: 'real' }));
    await h.tak.waitFor((xml) => xml.includes('echo:'));
    await h.supervisor.idle();
    assert.equal(h.agent.requests.length, 1);
    assert.equal(h.events('b-t-f-d').length, 1);
  });
  it('ignores other callsigns, b-t-f-s events, its own events and non-chat events', async () => {
    const h = await start();
    await ready(h);
    h.tak.push(chatEvent({ dest: 'SOMEONE-ELSE' }));
    h.tak.push(chatEvent({ type: 'b-t-f-s' }));
    h.tak.push(chatEvent({ uid0: 'RELAY-2', eventUid: 'GeoChat.RELAY-2.RELAY-2.x' }));
    h.tak.push('<event version="2.0" uid="a" type="a-f-G"><point lat="1" lon="2"/><detail/></event>');
    // a valid chat last, so once it is answered the earlier ones were skipped
    h.tak.push(chatEvent({ remarks: 'real' }));
    await h.tak.waitFor((xml) => xml.includes('echo:'));
    await h.supervisor.idle();
    assert.equal(h.agent.requests.length, 1);
    assert.equal(h.events('b-t-f-d').length, 1);
  });

  it('sends the session id as botName:senderUid with sourceID winning over uid0', async () => {
    const h = await start({ agent: () => 'ok' });
    await ready(h);
    h.tak.push(chatEvent({ sourceId: 'WINTAK-9', uid0: 'ANDROID-1234' }));
    await h.tak.waitFor((xml) => xml.includes('>ok<'));
    h.tak.push(chatEvent({ uid0: 'ANDROID-777' }));
    await FakeTakServer.until(() => h.agent.requests.length === 2, 3000, 'two requests');
    assert.deepEqual(h.agent.requests.map((r) => r.sessionId), ['RELAY:WINTAK-9', 'RELAY:ANDROID-777']);
  });

  it('decodes remarks exactly once before they reach the agent', async () => {
    const h = await start({ agent: () => 'ok' });
    await ready(h);
    h.tak.push(chatEvent({ remarks: 'a -&gt; b' }));
    h.tak.push(chatEvent({ remarks: 'x &amp;lt; y' }));
    await FakeTakServer.until(() => h.agent.requests.length === 2, 3000, 'two requests');
    assert.deepEqual(h.agent.requests.map((r) => r.text), ['[User: Alice] a -> b', '[User: Alice] x &lt; y']);
  });

  it('adds the position only when both coordinates are non-zero', async () => {
    const h = await start({ agent: () => 'ok' });
    await ready(h);
    h.tak.push(chatEvent({ lat: '-41.28', lon: '174.77' }));
    h.tak.push(chatEvent({ lat: '-41.28', lon: '0.0' }));
    h.tak.push(chatEvent({ lat: '0.0', lon: '0.0' }));
    await FakeTakServer.until(() => h.agent.requests.length === 3, 3000, 'three requests');
    assert.deepEqual(h.agent.requests.map((r) => r.text), ['[User: Alice, Location: -41.28, 174.77] hello', '[User: Alice] hello', '[User: Alice] hello']);
  });

  it('logs each agent call with the agent type and the time, and not the question or the answer', async () => {
    const lines: string[] = [];
    const h = await start({ log: createLogger('info', {}, (line) => lines.push(line)), bot: { agentType: 'agentcore' }, agent: () => 'a secret answer' });
    await ready(h);
    h.tak.push(chatEvent({ remarks: 'a secret question', uid0: 'ANDROID-1234', sourceId: 'SOURCE-9' }));
    await h.tak.waitFor((xml) => xml.includes('a secret answer'));
    const call = lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((entry) => entry.message === 'Agent replied')!;
    assert.equal(call.agentType, 'agentcore');
    assert.equal(call.attempt, 1);
    assert.equal(call.replyChars, 'a secret answer'.length);
    assert.equal(typeof call.durationMs, 'number');
    assert.ok(!lines.some((line) => line.includes('a secret question') || line.includes('a secret answer')));
  });
  it('logs a failed agent call with the agent type and the time', async () => {
    const lines: string[] = [];
    const h = await start({ log: createLogger('info', {}, (line) => lines.push(line)), agent: () => { throw new Error('boom'); } });
    await ready(h);
    h.tak.push(chatEvent({ remarks: 'ping', uid0: 'ANDROID-1234', sourceId: 'SOURCE-9' }));
    await h.tak.waitFor((xml) => xml.includes('boom'));
    const failures = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.message === 'Agent call failed');
    assert.equal(failures.length, 2);
    assert.equal(failures[0]!.agentType, 'agentcore');
    assert.equal(typeof failures[0]!.durationMs, 'number');
  });
  it('retries a failed agent call once', async () => {
    const h = await start({
      agent: (_request, attempt) => {
        if (attempt === 1) throw new Error('transient');
        return 'second try';
      },
    });
    await ready(h);
    h.tak.push(chatEvent());
    await h.tak.waitFor((xml) => xml.includes('second try'));
    assert.equal(h.agent.requests.length, 2);
  });

  it('replies with the failure text after the second failure', async () => {
    const h = await start({ agent: () => { throw new Error('boom'); } });
    await ready(h);
    h.tak.push(chatEvent());
    await h.tak.waitFor((xml) => xml.includes('Error while talking to bot: boom'));
    assert.equal(h.agent.requests.length, 2);
  });

  it('replies with the unavailable text on a timeout', async () => {
    const h = await start({ agent: () => { throw new AgentTimeoutError(); } });
    await ready(h);
    h.tak.push(chatEvent());
    await h.tak.waitFor((xml) => xml.includes('Bot unavailable'));
    assert.ok(MSG_UNAVAILABLE.startsWith('⚠'));
  });

  it('sends one marker addressed to the requester with the callsign escaped', async () => {
    const h = await start({
      agent: async (request) => {
        const result = await request.onToolCall({ name: 'create_tak_map_marker', params: { type: 'a-f-G', callsign: 'Alpha "1" & <co>', lat: '-41.2', lon: '174.7', iconsetpath: 'x/y' } });
        const ignored = await request.onToolCall({ name: 'create_tak_map_marker', params: { type: 'nonsense', callsign: 'No', lat: '1', lon: '2' } });
        const unknown = await request.onToolCall({ name: 'other', params: {} });
        return `${result}|${ignored}|${unknown}`;
      },
    });
    await ready(h);
    h.tak.push(chatEvent({ sourceId: 'WINTAK-9', uid0: 'ANDROID-1234' }));
    const reply = await h.tak.waitFor((xml) => xml.includes('Unknown function: other'));
    assert.match(reply, /Invalid CotType: nonsense/);
    assert.match(reply, /Unknown function: other/);

    const markers = h.events('a-f-G');
    assert.equal(markers.length, 1);
    assert.match(markers[0]!.xml, /callsign="Alpha &quot;1&quot; &amp; &lt;co&gt;"/);
    assert.match(markers[0]!.xml, /<marti><dest uid="WINTAK-9"\/><\/marti>/);
    assert.match(markers[0]!.xml, /iconsetpath="x\/y"/);
  });
});

describe('limits', () => {
  it('does nothing when no limit is set', async () => {
    const h = await start({ agent: () => 'ok' });
    await ready(h);
    for (let i = 0; i < 6; i++) h.tak.push(chatEvent());
    await FakeTakServer.until(() => h.agent.requests.length === 6, 5000, 'six requests');
  });

  it('blocks a sender over the per-minute limit with one reply and no agent call', async () => {
    const h = await start({ limits: { perSenderPerMinute: 2 }, agent: () => 'ok' });
    await ready(h);
    for (let i = 0; i < 4; i++) h.tak.push(chatEvent());
    await h.tak.waitFor((xml) => xml.includes('Too many messages'));
    await sleep(150);
    await h.supervisor.idle();
    assert.equal(h.agent.requests.length, 2);
    assert.equal(h.events('b-t-f').filter((e) => e.xml.includes('Too many messages')).length, 1);
    // another sender is not affected
    h.tak.push(chatEvent({ uid0: 'OTHER-1' }));
    await FakeTakServer.until(() => h.agent.requests.length === 3, 3000, 'other sender');
  });

  it('stops calling the agent once the daily budget is used', async () => {
    const h = await start({ limits: { maxAgentCallsPerDay: 1 }, agent: () => 'ok' });
    await ready(h);
    h.tak.push(chatEvent());
    h.tak.push(chatEvent({ uid0: 'OTHER-1' }));
    await h.tak.waitFor((xml) => xml.includes('daily limit'));
    await h.supervisor.idle();
    assert.equal(h.agent.requests.length, 1);
  });
});

describe('startup check', () => {
  it('sends nothing while a group is missing, becomes ready when it appears, and loses readiness when it is removed', async () => {
    const h = await start({ groups: [] });
    await FakeTakServer.until(() => h.tak.clientNames.length >= 2, 8000, 'a reconnect while not ready');
    assert.equal(h.supervisor.ready, false);
    h.tak.push(chatEvent());
    await sleep(250);
    assert.deepEqual(h.tak.received, []);
    assert.equal(h.agent.requests.length, 0);

    h.tak.groups = TEAM_1;
    await ready(h);
    await h.tak.waitFor((xml) => xml.includes('uid="RELAY-2"'));

    const connectionsBefore = h.tak.clientNames.length;
    h.tak.groups = [{ name: 'Team 1', direction: 'IN', active: false }];
    await FakeTakServer.until(() => !h.supervisor.ready, 5000, 'readiness to be lost');
    await FakeTakServer.until(() => h.tak.clientNames.length > connectionsBefore, 5000, 'a reconnect');
    assert.equal(h.supervisor.ready, false);
    const settled = h.tak.received.length;
    h.tak.push(chatEvent());
    await sleep(250);
    assert.equal(h.tak.received.length, settled);
    assert.deepEqual(h.readyChanges, [true, false]);
  });

  it('is not ready when only some of the groups are held', async () => {
    const h = await start({ bot: { groups: ['Team 1', 'Team 2'] } });
    await FakeTakServer.until(() => h.tak.clientNames.length >= 2, 8000, 'a reconnect');
    assert.equal(h.supervisor.ready, false);
    assert.deepEqual(h.tak.received, []);
  });

  it('retries a rejected enrollment with backoff and then connects', async () => {
    const h = await start({ rejectEnrollments: 1 });
    await ready(h);
    assert.equal(h.tak.enrollments.length, 1);
    assert.ok(h.tak.clientNames.includes('svc-test'));
  });
});

describe('certificate save', () => {
  it('does not enroll again when saving the issued certificate fails', async () => {
    class FlakyStore extends MemoryStore {
      failures = 2;
      attempts = 0;
      async save(credentials: StoredCredentials): Promise<void> {
        this.attempts++;
        if (this.failures > 0) {
          this.failures--;
          throw new Error('access denied');
        }
        await super.save(credentials);
      }
    }
    const store = new FlakyStore();
    const h = await start({ store });
    await ready(h);
    assert.equal(store.attempts, 3);
    assert.equal(h.tak.enrollments.length, 1);
    assert.ok(store.value);
  });
});
describe('certificate enrollment identity', () => {
  it('enrolls with the bot UID as clientUid and stores it', async () => {
    const store = new MemoryStore();
    const h = await start({ store, bot: { callsign: 'Relay Bot' } });
    await ready(h);
    assert.equal(h.tak.enrollments.length, 1);
    assert.equal(h.tak.enrollments[0]!.clientUid, 'Relay-Bot');
    assert.equal(store.value?.clientUid, 'Relay-Bot');
  });
});
describe('certificate that cannot be read', () => {
  it('is not kept: the next attempt enrolls again and the bot connects', async () => {
    let calls = 0;
    const enroll = async (options: EnrollOptions): Promise<EnrollResult> => {
      calls++;
      const issued = await realEnroll(options);
      return calls === 1 ? { ...issued, certPem: 'not a certificate' } : issued;
    };
    const h = await start({ enroll });
    await ready(h);
    assert.equal(calls, 2);
  });
});
describe('presence', () => {
  it('announces the bot with its group, role and CoT type once ready', async () => {
    const h = await start();
    await ready(h);
    await FakeTakServer.until(() => h.events('a-f-G-U-C-I').length >= 2, 3000, 'two presence events');
    const xml = h.events('a-f-G-U-C-I')[0]!.xml;
    assert.match(xml, /<__group name="Purple" role="HQ"\/>/);
    assert.match(xml, /callsign="RELAY-2"/);
  });
});
