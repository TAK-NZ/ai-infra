import { randomUUID } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';

/** One CoT event larger than this is dropped and the connection buffer is discarded */
export const MAX_EVENT_BYTES = 1024 * 1024;

const DOCTYPE_PATTERN = /<!DOCTYPE|<!ENTITY/i;
const END_TAG = Buffer.from('</event>');
const NEED_MORE = -2;
const NOT_FOUND = -1;

export interface FramerResult {
  events: string[];
  /** True when the buffer grew past MAX_EVENT_BYTES and was discarded. The caller should drop the connection. */
  overflow: boolean;
}

/**
 * Splits a TCP byte stream into complete top-level `<event .../>` or `<event>...</event>`
 * documents. Handles split chunks, concatenated events and a leading XML declaration.
 * Events that declare a DOCTYPE or ENTITY are dropped before they reach a parser.
 */
export class CotFramer {
  private buffer: Buffer = Buffer.alloc(0);

  constructor(private readonly onDrop: (reason: string) => void = () => {}) {}

  push(chunk: Buffer): FramerResult {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const events: string[] = [];
    let overflow = false;
    for (;;) {
      const start = this.findEventStart();
      if (start < 0) {
        // Nothing usable yet. Keep a possible partial "<event" tail.
        const keepFrom = start === NEED_MORE ? this.lastEventCandidate() : this.buffer.lastIndexOf('<');
        this.discard(keepFrom < 0 ? this.buffer.length : keepFrom);
        break;
      }
      if (start > 0) this.discard(start);
      const end = this.findEventEnd();
      if (end < 0) break;
      const raw = this.buffer.subarray(0, end);
      this.buffer = this.buffer.subarray(end);
      if (raw.length > MAX_EVENT_BYTES) {
        this.onDrop('event larger than limit');
        this.buffer = Buffer.alloc(0);
        overflow = true;
        break;
      }
      const xml = raw.toString('utf8');
      if (DOCTYPE_PATTERN.test(xml)) {
        this.onDrop('event contains a DOCTYPE or ENTITY declaration');
        continue;
      }
      events.push(xml);
    }
    if (this.buffer.length > MAX_EVENT_BYTES) {
      this.onDrop('buffered data larger than limit');
      this.buffer = Buffer.alloc(0);
      overflow = true;
    }
    return { events, overflow };
  }

  /** Drop `count` leading bytes, reporting a declaration found in them */
  private discard(count: number): void {
    if (count <= 0) return;
    if (DOCTYPE_PATTERN.test(this.buffer.subarray(0, count).toString('utf8'))) {
      this.onDrop('data before an event contains a DOCTYPE or ENTITY declaration');
    }
    this.buffer = this.buffer.subarray(count);
  }

  private lastEventCandidate(): number {
    return this.buffer.lastIndexOf('<event');
  }

  /** Index of the next `<event` followed by whitespace, `>` or `/`; NEED_MORE when the tail is ambiguous */
  private findEventStart(): number {
    let from = 0;
    for (;;) {
      const index = this.buffer.indexOf('<event', from);
      if (index < 0) return NOT_FOUND;
      const next = this.buffer[index + 6];
      if (next === undefined) return NEED_MORE;
      if (next === 0x20 || next === 0x09 || next === 0x0a || next === 0x0d || next === 0x3e || next === 0x2f) return index;
      from = index + 1;
    }
  }

  /** Exclusive end of the event at the start of the buffer, or -1 when it is incomplete */
  private findEventEnd(): number {
    let quote = 0;
    for (let i = 6; i < this.buffer.length; i++) {
      const byte = this.buffer[i]!;
      if (quote !== 0) {
        if (byte === quote) quote = 0;
      } else if (byte === 0x22 || byte === 0x27) {
        quote = byte;
      } else if (byte === 0x3e) {
        if (this.buffer[i - 1] === 0x2f) return i + 1;
        const close = this.buffer.indexOf(END_TAG, i + 1);
        return close < 0 ? -1 : close + END_TAG.length;
      }
    }
    return -1;
  }
}

export interface ParsedEvent {
  uid: string;
  type: string;
  how: string;
  lat: number;
  lon: number;
  detail: Record<string, unknown>;
}

export class CotParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CotParseError';
  }
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  processEntities: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
});

type Node = Record<string, unknown>;

function asNode(value: unknown): Node | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Node) : undefined;
}

function attr(node: unknown, name: string): string | undefined {
  const value = asNode(node)?.[`@_${name}`];
  return typeof value === 'string' ? value : undefined;
}


function toNumber(value: string | undefined): number {
  const parsed = value === undefined ? 0 : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Parse one framed CoT event. Throws CotParseError when it is not a usable event. */
export function parseEvent(xml: string): ParsedEvent {
  if (DOCTYPE_PATTERN.test(xml)) throw new CotParseError('DOCTYPE and ENTITY declarations are not accepted');
  let root: unknown;
  try {
    root = parser.parse(xml);
  } catch (error) {
    throw new CotParseError(`not well-formed XML: ${(error as Error).message}`);
  }
  const event = asNode(asNode(root)?.event);
  if (!event) throw new CotParseError('no event element');
  const uid = attr(event, 'uid');
  const type = attr(event, 'type');
  if (!uid || !type) throw new CotParseError('event has no uid or type');
  const point = asNode(event.point);
  return {
    uid,
    type,
    how: attr(event, 'how') ?? '',
    lat: toNumber(attr(point, 'lat')),
    lon: toNumber(attr(point, 'lon')),
    detail: asNode(event.detail) ?? {},
  };
}

export interface ChatInfo {
  eventUid: string;
  /** Callsigns the message was sent to (`marti/dest@callsign`). ATAK and WinTAK address a DM this way. */
  destCallsigns: string[];
  /** Uids the message was sent to (`marti/dest@uid`). CloudTAK addresses a DM this way. */
  destUids: string[];
  /** The chat room id (`__chat@id`, else `chatgrp@id`): the recipient's uid in a DM, a room or group id otherwise */
  chatId: string | undefined;
  /** The second member of the chat group (`chatgrp@uid1`): the recipient's uid in a DM */
  recipientUid: string | undefined;
  /** The recipient segment of a `GeoChat.<sender>.<recipient>.<message id>` event uid */
  uidRecipient: string | undefined;
  senderCallsign: string | undefined;
  /** Session and marker identity: remarks sourceID, then uid0, then the event uid */
  senderUid: string;
  /** Where DMs and receipts go: uid0, falling back to the sender segment of the GeoChat event uid */
  replyUid: string;
  messageId: string;
  text: string;
  lat: number;
  lon: number;
}

/** The bot's uid is its callsign with spaces replaced by dashes (legacy rule) */
export function botUidFor(callsign: string): string {
  return callsign.replace(/ /g, '-');
}

function replyUidFor(uid0: string | undefined, eventUid: string, botUid: string): string {
  if (uid0 && uid0 !== botUid) return uid0;
  if (eventUid.startsWith('GeoChat.')) {
    const end = eventUid.lastIndexOf(`.${botUid}.`);
    if (end > 'GeoChat.'.length) return eventUid.substring('GeoChat.'.length, end);
    const parts = eventUid.split('.', 4);
    if (parts.length >= 2 && parts[1]) return parts[1];
  }
  return uid0 ?? '';
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
}
/** The recipient segment of `GeoChat.<sender>.<recipient>.<message id>`, when the bot's uid is that segment */
function recipientSegment(eventUid: string, botUid: string): string | undefined {
  if (!eventUid.startsWith('GeoChat.')) return undefined;
  return eventUid.includes(`.${botUid}.`) ? botUid : undefined;
}
/**
 * Chat fields of a `b-t-f` event, or undefined when it has no remarks. TAK Server removes the
 * `marti` destination when it delivers a chat to a streaming client, so the destination lists can
 * be empty: a DM is then recognised by the chat room id, the second chat group member or the event uid.
 */
export function extractChat(event: ParsedEvent, botUid: string): ChatInfo | undefined {
  const remarks = event.detail.remarks;
  if (remarks === undefined) return undefined;
  const dests = asList(asNode(event.detail.marti)?.dest);
  const destCallsigns = dests.map((d) => attr(d, 'callsign')).filter((v): v is string => v !== undefined);
  const destUids = dests.map((d) => attr(d, 'uid')).filter((v): v is string => v !== undefined);
  const chat = asNode(event.detail.__chat);
  const chatgrp = asNode(chat?.chatgrp);
  const uid0 = attr(chatgrp, 'uid0');
  const sourceId = attr(remarks, 'sourceID');
  const text = typeof remarks === 'string' ? remarks : String(asNode(remarks)?.['#text'] ?? '');
  return {
    eventUid: event.uid,
    destCallsigns,
    destUids,
    chatId: attr(chat, 'id') ?? attr(chatgrp, 'id'),
    recipientUid: attr(chatgrp, 'uid1'),
    uidRecipient: recipientSegment(event.uid, botUid),
    senderCallsign: attr(chat, 'senderCallsign'),
    senderUid: sourceId ? sourceId : uid0 ? uid0 : event.uid,
    replyUid: replyUidFor(uid0, event.uid, botUid),
    messageId: attr(chat, 'messageId') ?? event.uid,
    text,
    lat: event.lat,
    lon: event.lon,
  };
}

const MAX_LOGGED_XML = 6000;
/**
 * A chat event for the debug log: the message text is replaced by its length and the position by
 * a marker, every other element and attribute stays, so a reader can see what TAK Server adds to a
 * delivered message. The result is cut at 6000 characters.
 */
export function redactChatXml(xml: string): string {
  const redacted = xml
    .replace(/(<remarks\b[^>]*>)([\s\S]*?)(<\/remarks>)/g, (_m, open: string, text: string, close: string) => `${open}[${text.length} chars]${close}`)
    .replace(/(<point\b)[^>]*?(\/?>)/g, '$1 lat="[redacted]" lon="[redacted]"$2');
  return redacted.length > MAX_LOGGED_XML ? `${redacted.slice(0, MAX_LOGGED_XML)}...[cut]` : redacted;
}
/**
 * True when the chat is a direct message to this bot.
 * - ATAK and WinTAK address a DM with `dest callsign`, when TAK Server leaves it in.
 * - CloudTAK addresses a DM with `dest uid`, and TAK Server may remove the destination on delivery. A DM
 *   carries the recipient's uid as the chat room id, as the second chat group member and in the event uid.
 * A group chat that lists the bot as a member has a group or room id there, so it does not match.
 */
export function isAddressedToBot(chat: ChatInfo, callsign: string, botUid: string): boolean {
  if (chat.destCallsigns.some((c) => c === callsign || c === botUid)) return true;
  if (chat.chatId === botUid || chat.uidRecipient === botUid) return true;
  // uid1 is only a recipient when there is no chat room id: a group chat lists members as uid1, uid2, ...
  return chat.chatId === undefined && chat.recipientUid === botUid;
}
// ---------------------------------------------------------------------------
// Builders

export interface BotIdentity {
  callsign: string;
  latitude: number;
  longitude: number;
  groupName: string;
  role: string;
  cotType: string;
}

/** Characters XML 1.0 does not allow (lone control characters and the non-characters) */
// eslint-disable-next-line no-control-regex -- the point is to match control characters
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const NON_BMP = /[\u{10000}-\u{10FFFF}]/gu;

export function stripNonBmp(text: string): string {
  return text.replace(NON_BMP, '');
}

export function escapeXml(text: string): string {
  return text.replace(INVALID_XML_CHARS, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** For attribute values in double quotes */
export function escapeAttr(value: string | number): string {
  return escapeXml(String(value)).replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** CoT time without milliseconds, UTC */
export function cotTime(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function after(date: Date, ms: number): Date {
  return new Date(date.getTime() + ms);
}

const HOUR_MS = 3_600_000;
const POINT = '<point lat="0.0" lon="0.0" hae="9999999.0" ce="9999999.0" le="9999999.0"/>';

/** A DM from the bot to the sender of `replyTo` */
export function buildChat(
  replyTo: Pick<ChatInfo, 'replyUid' | 'senderCallsign'>,
  text: string,
  bot: Pick<BotIdentity, 'callsign'>,
  now: Date = new Date(),
  messageId: string = randomUUID(),
): string {
  const src = escapeAttr(botUidFor(bot.callsign));
  const dst = escapeAttr(replyTo.replyUid);
  const dstCallsign = escapeAttr(replyTo.senderCallsign ?? replyTo.replyUid);
  const time = cotTime(now);
  const stale = cotTime(after(now, 12 * HOUR_MS));
  const body = escapeXml(stripNonBmp(text).trim());
  const msg = escapeAttr(messageId);
  return (
    `<event version="2.0" uid="GeoChat.${src}.${dst}.${msg}" type="b-t-f" how="h-g-i-g-o" time="${time}" start="${time}" stale="${stale}">` +
    POINT +
    `<detail><__chat parent="RootContactGroup" messageId="${msg}" senderCallsign="${escapeAttr(bot.callsign)}" chatroom="${dstCallsign}" id="${dst}">` +
    `<chatgrp id="${dst}" uid1="${dst}" uid0="${src}"/></__chat>` +
    `<remarks time="${time}" to="${dst}">${body}</remarks>` +
    `<link relation="p-p" type="a-f-G-U-C-I" uid="${src}"/>` +
    `<marti><dest uid="${dst}"/></marti></detail></event>`
  );
}

/** Delivered (`b-t-f-d`) or read (`b-t-f-r`) receipt for a received chat */
export function buildReceipt(
  original: Pick<ChatInfo, 'replyUid' | 'senderCallsign' | 'messageId'>,
  bot: Pick<BotIdentity, 'callsign'>,
  type: 'b-t-f-d' | 'b-t-f-r',
  now: Date = new Date(),
): string {
  const src = escapeAttr(botUidFor(bot.callsign));
  const dst = escapeAttr(original.replyUid);
  const dstCallsign = escapeAttr(original.senderCallsign ?? original.replyUid);
  const id = escapeAttr(original.messageId);
  const time = cotTime(now);
  const stale = cotTime(after(now, 12 * HOUR_MS));
  return (
    `<event version="2.0" uid="${id}" type="${type}" how="h-g-i-g-o" time="${time}" start="${time}" stale="${stale}">` +
    POINT +
    `<detail><__chatreceipt parent="RootContactGroup" groupOwner="false" messageId="${id}" chatroom="${dstCallsign}" id="${dst}" senderCallsign="${escapeAttr(bot.callsign)}">` +
    `<chatgrp uid0="${src}" uid1="${dst}" id="${dst}"/></__chatreceipt>` +
    `<link uid="${src}" type="a-f-G-U-C-I" relation="p-p"/>` +
    `<marti><dest uid="${dst}"/></marti></detail></event>`
  );
}

/** The bot's presence beacon (self report of position, group and role), stale after 30 s */
export function buildPresence(bot: BotIdentity, now: Date = new Date()): string {
  const uid = escapeAttr(botUidFor(bot.callsign));
  const type = escapeAttr(bot.cotType);
  const time = cotTime(now);
  const stale = cotTime(after(now, 30_000));
  return (
    `<event version="2.0" uid="${uid}" type="${type}" how="m-g" time="${time}" start="${time}" stale="${stale}">` +
    `<point lat="${escapeAttr(bot.latitude)}" lon="${escapeAttr(bot.longitude)}" hae="9999999.0" ce="9999999.0" le="9999999.0"/>` +
    `<detail><contact callsign="${escapeAttr(bot.callsign)}" endpoint="*:-1:stcp"/>` +
    `<__group name="${escapeAttr(bot.groupName)}" role="${escapeAttr(bot.role)}"/>` +
    `<takv device="Server" platform="TAK Server" os="Linux - 0" version="5.0"/>` +
    `<link relation="p-p" type="${type}" uid="${uid}"/><marti archive="false"/></detail></event>`
  );
}

export interface MarkerSpec {
  /** Full CoT type such as `a-f-G` */
  type: string;
  callsign: string;
  lat: number;
  lon: number;
  iconsetpath?: string | undefined;
  /** Device uid the marker is routed to */
  destUid?: string | undefined;
}

export function buildMarker(marker: MarkerSpec, now: Date = new Date(), uid: string = randomUUID()): string {
  const time = cotTime(now);
  const stale = cotTime(after(now, 12 * HOUR_MS));
  const icon = marker.iconsetpath ? `<usericon iconsetpath="${escapeAttr(marker.iconsetpath)}"/>` : '';
  const dest = marker.destUid ? `<marti><dest uid="${escapeAttr(marker.destUid)}"/></marti>` : '';
  return (
    `<event version="2.0" uid="${escapeAttr(uid)}" type="${escapeAttr(marker.type)}" how="m-g" time="${time}" start="${time}" stale="${stale}">` +
    `<point lat="${escapeAttr(marker.lat)}" lon="${escapeAttr(marker.lon)}" hae="9999999.0" ce="9999999.0" le="9999999.0"/>` +
    `<detail><contact callsign="${escapeAttr(marker.callsign)}"/><archive/>${icon}${dest}</detail></event>`
  );
}

// ---------------------------------------------------------------------------
// Marker types

export const COT_TYPES: Readonly<Record<string, string>> = {
  HOSTILE_GROUND: 'a-h-G',
  FRIENDLY_GROUND: 'a-f-G',
  NEUTRAL_GROUND: 'a-n-G',
  UNKNOWN_GROUND: 'a-u-G',
  HOSTILE_AIR: 'a-h-A',
  FRIENDLY_AIR: 'a-f-A',
  NEUTRAL_AIR: 'a-n-A',
  UNKNOWN_AIR: 'a-u-A',
};

const COT_TYPE_PATTERN = /^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/;

/**
 * `a-f-G` style types pass through when well formed. Names such as `hostile ground`
 * map through COT_TYPES. Anything else is undefined.
 */
export function resolveCotType(type: string): string | undefined {
  if (type.includes('-')) return COT_TYPE_PATTERN.test(type) ? type : undefined;
  return COT_TYPES[type.toUpperCase().replace(/ /g, '_')];
}
