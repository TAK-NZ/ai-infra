import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CotFramer,
  MAX_EVENT_BYTES,
  botUidFor,
  buildChat,
  buildMarker,
  buildPresence,
  buildReceipt,
  escapeAttr,
  extractChat,
  isAddressedToBot,
  redactChatXml,
  parseEvent,
  resolveCotType,
  type BotIdentity,
} from '../../src/tak/cot.js';
import { chatEvent } from '../helpers/events.js';

const BOT: BotIdentity = { callsign: 'RELAY-2', latitude: -41.2865, longitude: 174.7762, groupName: 'Purple', role: 'HQ', cotType: 'a-f-G-U-C-I' };
const BOT_UID = botUidFor(BOT.callsign);

describe('CotFramer', () => {
  it('emits events that arrive split across chunks', () => {
    const framer = new CotFramer();
    const xml = chatEvent();
    const cut = 90;
    assert.deepEqual(framer.push(Buffer.from(xml.slice(0, cut))).events, []);
    assert.deepEqual(framer.push(Buffer.from(xml.slice(cut))).events, [xml]);
  });

  it('emits concatenated events, self-closing events and skips an XML declaration', () => {
    const framer = new CotFramer();
    const a = chatEvent({ remarks: 'one' });
    const b = '<event version="2.0" uid="ping" type="t-x-c-t" how="m-g"><point lat="0" lon="0"/></event>';
    const c = '<event version="2.0" uid="x>y" type="t-x-d-d"/>';
    const result = framer.push(Buffer.from(`<?xml version="1.0"?>\n${a}${b}${c}`));
    assert.deepEqual(result.events, [a, b, c]);
    assert.equal(result.overflow, false);
  });

  it('keeps multi-byte characters intact when a chunk splits them', () => {
    const framer = new CotFramer();
    const xml = chatEvent({ remarks: 'héllo ✓' });
    const bytes = Buffer.from(xml);
    const cut = bytes.indexOf(Buffer.from('é')) + 1;
    framer.push(bytes.subarray(0, cut));
    assert.deepEqual(framer.push(bytes.subarray(cut)).events, [xml]);
  });

  it('drops an event that declares a DOCTYPE or ENTITY and keeps framing', () => {
    const drops: string[] = [];
    const framer = new CotFramer((reason) => drops.push(reason));
    const evil = '<event version="2.0" uid="e" type="b-t-f"><!DOCTYPE x [<!ENTITY a "b">]><detail/></event>';
    const good = chatEvent();
    assert.deepEqual(framer.push(Buffer.from(evil + good)).events, [good]);
    assert.equal(drops.length, 1);
    const before = framer.push(Buffer.from('<!DOCTYPE foo [<!ENTITY a "b">]>' + good));
    assert.deepEqual(before.events, [good]);
    assert.equal(drops.length, 2);
  });

  it('reports overflow and discards the buffer when one event exceeds 1 MiB', () => {
    const framer = new CotFramer();
    const head = Buffer.from('<event version="2.0" uid="big" type="b-t-f"><detail>');
    const filler = Buffer.alloc(MAX_EVENT_BYTES, 'a');
    const result = framer.push(Buffer.concat([head, filler]));
    assert.equal(result.overflow, true);
    assert.deepEqual(result.events, []);
    // the framer recovers on the next event
    const good = chatEvent();
    assert.deepEqual(framer.push(Buffer.from(good)).events, [good]);
  });

  it('does not treat <events as an event start', () => {
    const framer = new CotFramer();
    const good = chatEvent();
    assert.deepEqual(framer.push(Buffer.from(`<events/>${good}`)).events, [good]);
  });
});

describe('parseEvent and extractChat', () => {
  it('reads chat fields', () => {
    const chat = extractChat(parseEvent(chatEvent()), BOT_UID);
    assert.ok(chat);
    assert.deepEqual(chat.destCallsigns, ['RELAY-2']);
    assert.deepEqual(chat.destUids, []);
    assert.equal(chat.senderCallsign, 'Alice');
    assert.equal(chat.senderUid, 'ANDROID-1234');
    assert.equal(chat.replyUid, 'ANDROID-1234');
    assert.equal(chat.messageId, 'msg-1');
    assert.equal(chat.text, 'hello');
  });

  it('reads a chat that is addressed by uid (CloudTAK) and records the chat id', () => {
    const chat = extractChat(parseEvent(chatEvent({ addressBy: 'uid' })), BOT_UID);
    assert.ok(chat);
    assert.deepEqual(chat.destCallsigns, []);
    assert.deepEqual(chat.destUids, ['RELAY-2']);
    assert.equal(chat.chatId, 'RELAY-2');
  });
  it('decides when a chat is addressed to the bot', () => {
    const dm = (opts: Parameters<typeof chatEvent>[0]) => extractChat(parseEvent(chatEvent(opts)), BOT_UID)!;
    assert.equal(isAddressedToBot(dm({}), 'RELAY-2', BOT_UID), true);
    assert.equal(isAddressedToBot(dm({ addressBy: 'uid' }), 'RELAY-2', BOT_UID), true);
    assert.equal(isAddressedToBot(dm({ addressBy: 'uid', chatId: 'group-1', eventUid: 'GeoChat.ANDROID-1234.group-1.abc' }), 'RELAY-2', BOT_UID), false);
    assert.equal(isAddressedToBot(dm({ dest: 'OTHER', addressBy: 'uid' }), 'RELAY-2', BOT_UID), false);
    assert.equal(isAddressedToBot(dm({ dest: 'OTHER' }), 'RELAY-2', BOT_UID), false);
  });
  it('redacts the message text and the position but keeps every other element for the debug log', () => {
    const xml = chatEvent({ remarks: 'secret message', lat: '-41.2', lon: '174.7', sourceId: 'SRC-1' });
    const out = redactChatXml(xml);
    assert.equal(out.includes('secret message'), false);
    assert.match(out, /<remarks sourceID="SRC-1" time="[^"]+" to="RELAY-2">\[14 chars\]<\/remarks>/);
    assert.equal(out.includes('-41.2'), false);
    assert.equal(out.includes('174.7'), false);
    assert.match(out, /<point lat="\[redacted\]" lon="\[redacted\]"\/>/);
    assert.match(out, /<chatgrp /);
    assert.match(out, /<marti><dest callsign="RELAY-2"\/><\/marti>/);
  });
  it('cuts a very long event for the log', () => {
    const out = redactChatXml(`<event>${'x'.repeat(10000)}</event>`);
    assert.ok(out.length < 6100);
    assert.ok(out.endsWith('...[cut]'));
  });
  it('uses remarks sourceID for the sender and uid0 for the reply', () => {
    const chat = extractChat(parseEvent(chatEvent({ sourceId: 'WINTAK-9' })), BOT_UID);
    assert.equal(chat?.senderUid, 'WINTAK-9');
    assert.equal(chat?.replyUid, 'ANDROID-1234');
  });

  it('falls back to the event uid and to the GeoChat uid segment', () => {
    const chat = extractChat(parseEvent(chatEvent({ uid0: null, eventUid: `GeoChat.DEVICE-7.${BOT_UID}.xyz` })), BOT_UID);
    assert.equal(chat?.senderUid, `GeoChat.DEVICE-7.${BOT_UID}.xyz`);
    assert.equal(chat?.replyUid, 'DEVICE-7');
  });

  it('decodes remarks exactly once', () => {
    assert.equal(extractChat(parseEvent(chatEvent({ remarks: 'a -&gt; b' })), BOT_UID)?.text, 'a -> b');
    assert.equal(extractChat(parseEvent(chatEvent({ remarks: '&amp;lt;' })), BOT_UID)?.text, '&lt;');
    assert.equal(extractChat(parseEvent(chatEvent({ remarks: 'Tom &amp; Jerry &lt;3' })), BOT_UID)?.text, 'Tom & Jerry <3');
  });

  it('returns undefined without remarks', () => {
    const noRemarks = chatEvent().replace(/<remarks.*<\/remarks>/, '');
    assert.equal(extractChat(parseEvent(noRemarks), BOT_UID), undefined);
  });
  it('recognises a DM after TAK Server removed the marti destination', () => {
    const chat = extractChat(parseEvent(chatEvent({ stripMarti: true, addressBy: 'uid' })), BOT_UID)!;
    assert.deepEqual(chat.destCallsigns, []);
    assert.deepEqual(chat.destUids, []);
    assert.equal(isAddressedToBot(chat, 'RELAY-2', BOT_UID), true);
    const byEventUid = extractChat(parseEvent(chatEvent({ stripMarti: true, chatId: 'unrelated' })), BOT_UID)!;
    assert.equal(isAddressedToBot(byEventUid, 'RELAY-2', BOT_UID), true);
  });
  it('does not take a group chat for a DM when only uid1 or the destination names the bot', () => {
    const group = (opts: Parameters<typeof chatEvent>[0]) =>
      extractChat(parseEvent(chatEvent({ chatId: 'group-1', eventUid: 'GeoChat.ANDROID-1234.group-1.abc', ...opts })), BOT_UID)!;
    assert.equal(isAddressedToBot(group({ stripMarti: true }), 'RELAY-2', BOT_UID), false);
    assert.equal(isAddressedToBot(group({ addressBy: 'uid' }), 'RELAY-2', BOT_UID), false);
  });

  it('reads the position', () => {
    const event = parseEvent(chatEvent({ lat: '-41.28', lon: '174.77' }));
    assert.equal(event.lat, -41.28);
    assert.equal(event.lon, 174.77);
  });

  it('rejects DOCTYPE and malformed input', () => {
    assert.throws(() => parseEvent('<!DOCTYPE a><event uid="a" type="b"/>'));
    assert.throws(() => parseEvent('<nothing/>'));
    assert.throws(() => parseEvent('<event type="b"/>'));
  });
});

describe('builders', () => {
  const now = new Date('2025-03-04T05:06:07.890Z');
  const replyTo = { replyUid: 'ANDROID-1234', senderCallsign: 'Alice', messageId: 'msg-1' };

  it('builds a DM addressed by marti dest uid, with UTC times and the legacy template', () => {
    const xml = buildChat(replyTo, 'Tom & <Jerry> 😀 ok ', BOT, now, 'id-1');
    assert.match(xml, /uid="GeoChat\.RELAY-2\.ANDROID-1234\.id-1"/);
    assert.match(xml, /time="2025-03-04T05:06:07Z"/);
    assert.match(xml, /stale="2025-03-04T17:06:07Z"/);
    assert.match(xml, /<marti><dest uid="ANDROID-1234"\/><\/marti>/);
    assert.match(xml, /<chatgrp id="ANDROID-1234" uid1="ANDROID-1234" uid0="RELAY-2"\/>/);
    assert.match(xml, />Tom &amp; &lt;Jerry&gt; {2}ok<\/remarks>/);
    assert.doesNotThrow(() => parseEvent(xml));
  });

  it('replaces spaces in the bot uid but keeps the callsign', () => {
    const xml = buildChat(replyTo, 'x', { callsign: 'Relay Bot' }, now, 'id');
    assert.match(xml, /uid0="Relay-Bot"/);
    assert.match(xml, /senderCallsign="Relay Bot"/);
  });

  it('builds delivered and read receipts', () => {
    const delivered = buildReceipt(replyTo, BOT, 'b-t-f-d', now);
    const read = buildReceipt(replyTo, BOT, 'b-t-f-r', now);
    assert.equal(parseEvent(delivered).type, 'b-t-f-d');
    assert.equal(parseEvent(read).type, 'b-t-f-r');
    assert.match(delivered, /messageId="msg-1"/);
    assert.match(delivered, /<chatgrp uid0="RELAY-2" uid1="ANDROID-1234" id="ANDROID-1234"\/>/);
    assert.match(delivered, /<marti><dest uid="ANDROID-1234"\/><\/marti>/);
    assert.match(read, /<marti><dest uid="ANDROID-1234"\/><\/marti>/);
  });

  it('builds presence with group, role and CoT type, stale after 30 s', () => {
    const xml = buildPresence(BOT, now);
    const event = parseEvent(xml);
    assert.equal(event.type, 'a-f-G-U-C-I');
    assert.equal(event.uid, 'RELAY-2');
    assert.match(xml, /stale="2025-03-04T05:06:37Z"/);
    assert.match(xml, /<__group name="Purple" role="HQ"\/>/);
    assert.match(xml, /<marti archive="false"\/>/);
    assert.match(xml, /lat="-41.2865" lon="174.7762"/);
  });

  it('escapes attributes in markers and addresses them', () => {
    const xml = buildMarker({ type: 'a-f-G', callsign: 'A "quoted" <x> & y', lat: -41.5, lon: 174.5, iconsetpath: 'a/b"c', destUid: 'DEV&1' }, now, 'm-1');
    const event = parseEvent(xml);
    assert.equal(event.uid, 'm-1');
    assert.match(xml, /callsign="A &quot;quoted&quot; &lt;x&gt; &amp; y"/);
    assert.match(xml, /iconsetpath="a\/b&quot;c"/);
    assert.match(xml, /<marti><dest uid="DEV&amp;1"\/><\/marti>/);
    assert.match(xml, /stale="2025-03-04T17:06:07Z"/);
  });

  it('omits icon and destination when not given', () => {
    const xml = buildMarker({ type: 'a-f-G', callsign: 'x', lat: 1, lon: 2 }, now, 'm');
    assert.doesNotMatch(xml, /usericon|marti/);
  });

  it('escapeAttr removes characters XML cannot carry', () => {
    assert.equal(escapeAttr('a\u0001b'), 'ab');
  });

  it('resolves marker types', () => {
    assert.equal(resolveCotType('a-f-G'), 'a-f-G');
    assert.equal(resolveCotType('hostile ground'), 'a-h-G');
    assert.equal(resolveCotType('UNKNOWN_AIR'), 'a-u-A');
    assert.equal(resolveCotType('tank'), undefined);
    assert.equal(resolveCotType('a-f-G"><x'), undefined);
  });
});
