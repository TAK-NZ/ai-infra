# Requirements for TAKTeamManager: bot accounts
This is a requirement written in the ai-infra repository. No change has been made in TAKTeamManager.
TAKTeamManager owns the `Response - <region>`, `Coordination - <region>` and `Teams - <name>` groups. Its owned-group sweep (`OWNED_GROUP_SWEEP_ENABLED`, every 60 minutes unless `OWNED_GROUP_SWEEP_INTERVAL_MINUTES` is set) and its bulk reconcile replace the whole membership of each group. A bot account that the ai-infra provisioner added is removed at the next sweep. This was seen on Test: the sweep replaced the membership of the region groups at 05:16 UTC and the bot lost all 37 groups three to four minutes later, when TAK Server picked up the change.
## Requirement
| # | Requirement |
|---|---|
| 1 | Add the prefix `svc-ai-` to `AUTHENTIK_SYNC_IGNORED_USERNAME_PREFIXES` in the TAKTeamManager config of each environment, then restart the TAKTeamManager and SyncWorker services |
How it works (`server/services/OwnedGroupReconciler.js`, `preserveIgnoredMembers`): before it replaces a group's members, the reconciler reads the current members and keeps every member whose username starts with an ignored prefix. This applies to every owned group family, including team groups, so `Teams - NZDF` needs no pin category. It is additive only. It keeps an ignored user who is already in the group and never adds one, so the ai-infra provisioner stays the only writer that adds the bot. The same prefix also stops the user sync from trying to store the bot as a local user. The bot accounts have no email address.
The pins (`PINNED_MEMBERS_RESPONSE` and `PINNED_MEMBERS_COORDINATION`) also work, but they cover only two group families and list each username. The prefix covers all families and new bots.
The Test config is `s3://<BaseInfra config bucket>/tak-team-manager-config.env`. On Test it currently has `AUTHENTIK_SYNC_IGNORED_USERNAME_PREFIXES=etl-,ak-,ldapservice,akadmin,ckadmin` and pins only `ckadmin`.
## Order of changes
1. Set the prefix and restart TAKTeamManager and SyncWorker.
2. Run the ai-infra provisioner again (deploy with a new `provisionerRevision`). A membership that the sweep has already removed is not restored by TAKTeamManager.
## Effect on the bot
The bot's group check needs every configured group to be present. While a membership is missing the bot reconnects with backoff, answers nothing and `BotsNotReady` raises the alarm. The bot does not work around a removed membership.
