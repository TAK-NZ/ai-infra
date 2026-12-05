# Provisioning bot accounts

Each bot signs in to TAK Server as an Authentik service account. The provisioner creates these accounts at deploy time. It is optional (`provisioner.enabled`, off when unset). It has not been run against a live Authentik; it is tested against a fake Authentik API.

## Shape: option B, custom resource

A Lambda-backed CDK custom resource (`cr.Provider` with a `NodejsFunction`, Node 22). CloudFormation invokes it when the stack is created or updated.

| Event | Behaviour |
|---|---|
| Create, Update | Read `bots.yaml` from S3, provision every enabled bot |
| Delete | Returns success and does nothing. Never deletes accounts, secrets or memberships |

The config file lives in S3, outside the template, so changing it does not change the template. The resource takes a `Revision` property (context `provisionerRevision`, the GitHub run id in the deploy workflows, default `unset`) so every deploy runs the provisioner again.

The custom resource response carries counts per bot (accounts created, passwords set, groups added, already a member, missing) and no group names, because CloudFormation rejects a response above 4096 bytes. If the per-bot counts exceed 2500 bytes the response drops to totals. The full detail, including the group names, is in the provisioner log group.

### Why a custom resource and not a separate Lambda

| Option | Assessment |
|---|---|
| Custom resource (chosen) | Runs at deploy time, which is the requirement. No scheduler. A failure fails the deploy, so a bot that cannot be provisioned is visible. Same shape as `webtak-oidc-setup.ts` in tak-infra and `media-cluster-drain.ts` in media-infra |
| Separate Lambda | Needs a trigger (schedule or event), and a failure does not surface in the deploy |

## Authentik calls

| Purpose | Call |
|---|---|
| Find account | `GET /api/v3/core/users/?username=<name>` |
| Create account | `POST /api/v3/core/users/` with `type: service_account` |
| Set password | `POST /api/v3/core/users/{pk}/set_password/` |
| Find group | `GET /api/v3/core/groups/?name=<prefix><name>` |
| Add to group | `POST /api/v3/core/groups/{pk}/add_user/` with `{pk}` |

Users and groups are matched exactly on username and name. Requests retry on 429 and 5xx. Error messages carry the method, path and status, not bodies. The provisioner never deletes users or groups, never removes group members and never changes users.

## Behaviour

| Topic | Behaviour |
|---|---|
| Idempotency | A second run with the same state changes nothing |
| Takeover guard | New accounts get the attribute `managed_by = ai-infra`. An existing account without it fails that bot and is not touched |
| Password, once | The secret is created first with tag `passwordApplied=false`, the password is set in Authentik, then the tag becomes `true`. A crash between the steps resumes with the same password. A secret already marked applied is not read, rotated or overwritten. A newly created account always gets the stored password |
| Password format | 48 characters from `A-Za-z0-9-_`. The secret value is the plain string |
| Group names | The `groups` of a bot are TAK Server group names. TAK Server strips the Authentik prefix `cn=tak_` (`Groupprefix cn=tak_`), so the provisioner asks Authentik for `tak_<name>`. The prefix is `provisioner.groupPrefix` (context `provisionerGroupPrefix`, default `tak_`; an empty string means none) and applies only to the provisioner. The bot's own startup check compares the unprefixed names |
| Direction | The bot joins the plain `tak_<name>` group, which gives read and write, because it must receive chat and reply. The `_READ` and `_WRITE` groups are not used. Confirm this with the TAKTeamManager owners |
| Membership | Additive. The account is added to each configured group it is not in |
| Missing group | A warning in the result, with the configured name (the log line also carries the Authentik name). The deploy continues and the bot stays not ready |
| Failures | Every bot is attempted, then the run fails with all summaries. Summaries carry no secrets |
| Disabled bots | Skipped |

## TAKTeamManager

TAKTeamManager replaces the membership of its owned groups (`Response - <region>`, `Coordination - <region>`, `Teams - <name>`) in its sweep, every 60 minutes by default. It keeps members whose username starts with an ignored prefix. Add `svc-ai-` to `AUTHENTIK_SYNC_IGNORED_USERNAME_PREFIXES` in its config, restart it, then run the provisioner again. See [TAKTEAMMANAGER-REQUIREMENTS.md](follow-ups/TAKTEAMMANAGER-REQUIREMENTS.md). Without it the bot loses its groups at the next sweep, the startup check fails and `BotsNotReady` alarms.

## Requirements on AuthInfra

The provisioner needs an Authentik API token in a Secrets Manager secret (a plain token string, readable with the BaseInfra key). Default: the AuthInfra export `AuthentikAiInfraTokenArn`, the scoped token of the blueprint `tak-aiinfra-setup.yaml` (role `AI Infra Service Role`: `view_user`, `add_user`, `reset_user_password`, `view_group`, `add_user_to_group`; see [AUTH-INFRA-REQUIREMENTS.md](follow-ups/AUTH-INFRA-REQUIREMENTS.md)). The override `provisioner.authentikTokenSecretArn` is for an AuthInfra that does not have the export yet.
**Fallback:** the AuthInfra admin token secret (export `AuthentikAdminTokenArn`) works as an override. It is a superuser token. Only the deploy-time provisioner Lambda reads it and the running bot never holds it, but a leaked token could do anything in Authentik, so use the scoped token wherever AuthInfra provides it. The provisioner Lambda role reads the token secret and uses the BaseInfra key only. If the token secret is encrypted with another key, the role needs access to that key; this is not verified.
