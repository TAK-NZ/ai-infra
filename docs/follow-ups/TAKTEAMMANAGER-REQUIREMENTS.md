# Requirements for TAKTeamManager: bot accounts

This is a requirement written in the ai-infra repository. No change has been made in TAKTeamManager.

TAKTeamManager replaces the membership of `Response - <region>` and `Coordination - <region>` groups on every reconcile. Bot accounts added by the ai-infra provisioner are removed unless TAKTeamManager is told to keep them.

## Requirements

| # | Requirement |
|---|---|
| 1 | Add the bot account usernames (the `serviceAccount` values in the bot config, for example `svc-ai-relay`) to `PINNED_MEMBERS_RESPONSE` and `PINNED_MEMBERS_COORDINATION` |
| 2 | Team groups such as `Teams - NZDF` have no pin category. A new category or an exemption is required before the SENTINEL bot can keep its membership there |
| 3 | Add the bot account prefix `svc-ai-` to `AUTHENTIK_SYNC_IGNORED_USERNAME_PREFIXES`, or confirm how the sync treats service accounts without an email address |

The pin refers to the Authentik group `tak_<group>` (for example `tak_Response - Auckland`), the plain group with read and write. The bot does not join the `_READ` or `_WRITE` variants.
## Effect on the bot

The bot's startup check needs every configured group to be present. While a pin is missing the bot reconnects with backoff and `BotsNotReady` raises the alarm. The bot does not work around a removed membership.
