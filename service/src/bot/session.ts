/** One conversation per bot and sender. The sender uid is the stable device id, never the callsign. */
export function sessionIdFor(botName: string, senderUid: string): string {
  return `${botName}:${senderUid}`;
}
