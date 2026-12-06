# Bot behaviour

The bot is ported from the TAK-GPT plugin in `tak-infra` (`plugins/tak-gpt`). This page lists the behaviour as implemented. It is covered by unit tests against a fake TAK Server and a fake agent, and it has run against the Test TAK Server with a CloudTAK user. [OPEN-POINTS.md](OPEN-POINTS.md) lists what was verified there and what was not (ATAK and WinTAK, receipts and markers in a client, long runs).

## Chat

| Topic | Behaviour |
|---|---|
| Addressing | A chat event is a DM to the bot when a `dest callsign` equals the configured callsign or the callsign with spaces replaced by dashes (ATAK, WinTAK), or when the chat room id (`__chat@id`) or the recipient segment of the event uid (`GeoChat.<sender>.<recipient>.<id>`) is the bot uid (CloudTAK; TAK Server delivers it without the `marti` destination). Without a room id, the second chat group member (`uid1`) counts too. A group chat has a group or room id there, so it is ignored even when the bot is a member |
| Bot uid | The callsign with spaces replaced by dashes. Presence `uid`, chat `uid0` and the `link` uid use it |
| Session id | `<botName>:<senderUid>`. The sender uid is the `sourceID` in remarks if present, else `uid0`, else the event uid |
| Reply destination and receipts | `uid0`, falling back to the event uid when it has the form `GeoChat.<src>.<bot>.<id>`. A chat with no usable sender uid is dropped with a warning |
| Receipts | Delivered and read receipts are sent before the reply, each with `<marti><dest uid>` for the sender. Refused messages (rate limit, daily cap) get none |
| Reply text | Characters above U+FFFF are removed (WinTAK), `& < >` escaped, text trimmed. Control characters that are invalid in XML are stripped |
| Incoming text | Decoded once by the XML parser. Events containing `<!DOCTYPE` or `<!ENTITY`, and events over 1 MiB, are rejected before parsing |
| Position | The prefix `[User: <callsign>, Location: <lat>, <lon>] ` is added only when both coordinates are non-zero |
| Timestamps | UTC, no milliseconds. The legacy week-year date bug is not ported |

## Agent calls

| Topic | Behaviour |
|---|---|
| Call | AgentCore `InvokeAgentRuntime` on the DEFAULT endpoint, with one runtime session id per sender and chat. The runtime runs the whole tool loop (at most 8 tool calls per request) and answers `{text, markers}` |
| Timeouts | 60 s per call, HTTP request timeout 70 s, connection timeout 10 s |
| Retries | Two attempts per chat, for any failure. A timed-out message can wait up to 120 s |
| Failure text | `⚠ Bot unavailable — no response received. Try again shortly.` for timeouts and connection errors, otherwise `Error while talking to bot: <root cause>` |

## Marker tool

The runtime's marker tool checks the marker and queues it in the answer. After the answer the bot sends a marker CoT event addressed to the requester only. A marker the bot cannot send adds a warning line to the reply, for example `Invalid CotType: <type>`. Latitude and longitude must be finite and in range. Callsign and icon path are attribute-escaped.

## Presence

The bot sends a presence event 1 s after start and then every 8 s, with its group, role and CoT type. Presence is marked stale after 30 s. Chat and marker events are stale after 12 h. A bot that is not ready sends no presence.

## Limits

All are per bot and off when unset ([CONFIG.md](CONFIG.md)).

| Limit | Behaviour |
|---|---|
| `limits.perSenderPerMinute` | Reply `Too many messages. Please wait a minute before sending another.` |
| `limits.maxAgentCallsPerMinute` | All senders together, in a sliding minute. Reply `This bot is busy. Please try again in a minute.`, at most once per sender and minute. It bounds a burst and the number of agent calls in flight, also against a sender who changes its sender id to avoid the per-sender limit |
| `limits.maxAgentCallsPerDay` | Per UTC day. Reply `This bot has reached its daily limit. Please try again tomorrow.` Retries do not count |

The cap counts calls, not tokens.

## Startup check and readiness

A bot is ready when it is connected and every configured group is present and active in `GET /Marti/api/groups/all`. Group membership is fixed at login, so a bot that is not ready drops its connection and retries with backoff: 5 s doubling to 5 min, up to 20 % jitter, reset only once the bot is ready. While ready the check runs every 5 minutes. A failed lookup keeps the current state. A group removed later makes the bot not ready the same way. A not-ready bot raises `BotsNotReady`.

Every agent call leaves one log line: `Agent replied` with `agentType` (always `agentcore`), `attempt`, `durationMs` and `replyChars`, or `Agent call failed` with the same fields and the `error` text. Neither carries the question or the answer. With AgentCore, the runtime writes a matching `agent_request` line to `/aws/bedrock-agentcore/runtimes/<runtime id>-DEFAULT` with the session id, the outcome, the tools, the marker count and the tokens (see [roadmap/AGENTCORE-MIGRATION.md](roadmap/AGENTCORE-MIGRATION.md)).

Group changes in Authentik can take about 4 minutes to reach TAK Server, and the LDAP outpost caches accepted passwords for up to 5 minutes. Enrollment failures retry from 30 s doubling to 5 min and add no certificate record.

## Certificate

The certificate is stored in `<prefix>/cert/<account>`. It is reused while valid. It is checked every 24 h and renewed when less than 60 days remain. The enrollment CA chain is the only trust anchor for ports 8089 and 8443. The server name checked is `takServer.tlsServerName` if set, else the host.

## Instances

One task runs all bots. The service stops the old task before starting a new one (`minHealthyPercent` 0), so two tasks never hold the same certificate and callsign during a deploy.

## Ignored

`b-t-f-s` events, events from the bot's own uid, chat for other callsigns, events with an unparseable body, and all chat while the bot is not ready.
