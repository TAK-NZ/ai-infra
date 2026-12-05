export interface ChatEventOptions {
  remarks?: string;
  sourceId?: string;
  uid0?: string | null;
  dest?: string;
  eventUid?: string;
  lat?: string;
  lon?: string;
  senderCallsign?: string;
  type?: string;
  /** `callsign` (ATAK, WinTAK; default) or `uid` (CloudTAK direct chat) */
  addressBy?: 'callsign' | 'uid';
  /** __chat id / chatgrp id; defaults to the destination */
  chatId?: string;
  /** Leave out `<marti>`, as TAK Server does when it delivers a chat to a streaming client */
  stripMarti?: boolean;
}

export function chatEvent(options: ChatEventOptions = {}): string {
  const uid0 = options.uid0 === null ? '' : ` uid0="${options.uid0 ?? 'ANDROID-1234'}"`;
  const dest = options.dest ?? 'RELAY-2';
  const source = options.sourceId ? ` sourceID="${options.sourceId}"` : '';
  const eventUid = options.eventUid ?? `GeoChat.ANDROID-1234.${dest}.abc`;
  const chatId = options.chatId ?? dest;
  const martiDest = options.addressBy === 'uid' ? `<dest uid="${dest}"/>` : `<dest callsign="${dest}"/>`;
  return (
    `<event version="2.0" uid="${eventUid}" type="${options.type ?? 'b-t-f'}" how="h-g-i-g-o" time="2025-01-01T00:00:00Z" start="2025-01-01T00:00:00Z" stale="2025-01-02T00:00:00Z">` +
    `<point lat="${options.lat ?? '0.0'}" lon="${options.lon ?? '0.0'}" hae="0" ce="0" le="0"/>` +
    `<detail><__chat parent="RootContactGroup" messageId="msg-1" senderCallsign="${options.senderCallsign ?? 'Alice'}" chatroom="${dest}" id="${chatId}"><chatgrp id="${chatId}" uid1="${dest}"${uid0}/></__chat>` +
    `<link uid="ANDROID-1234" type="a-f-G-U-C" relation="p-p"/>` +
    `<remarks${source} time="2025-01-01T00:00:00Z" to="${dest}">${options.remarks ?? 'hello'}</remarks>` +
    `${options.stripMarti ? '' : `<marti>${martiDest}</marti>`}</detail></event>`
  );
}
