# Requirements for auth-infra: scoped token for ai-infra

This is a requirement written in the ai-infra repository. No change has been made in auth-infra. It follows "Adding a new scoped service account for another consumer app" in `auth-infra/docs/SCOPED_SERVICE_ACCOUNTS.md`.

The ai-infra provisioner ([PROVISIONING.md](../PROVISIONING.md)) needs an Authentik API token that can create bot service accounts and add them to groups, and nothing else.

## Requested items

| Item | Value |
|---|---|
| Blueprint | `authentik/blueprints/tak-aiinfra-setup.yaml`, `metadata.name` prefixed `TAK - ` |
| Role | `AI Infra Service Role` |
| Service account | `tak-aiinfra-service` (type `service_account`, `state: created`) |
| Token | `intent: api`, non-expiring, key from the environment variable below |
| Secret | `{stackName}/Authentik/AiInfra-API-Token` in `lib/constructs/secrets-manager.ts`, added to `SecretsConfig.authentik` |
| Worker variable | `AUTHENTIK_BOOTSTRAP_AIINFRA_TOKEN` in `lib/constructs/authentik-worker.ts` |
| CloudFormation export | `AuthentikAiInfraTokenArn`, through `lib/auth-infra-stack.ts` and `lib/outputs.ts` |
| Already there | The `AuthentikUrl` export (ai-infra imports it for the provisioner) |

## Permissions

| Permission | Why |
|---|---|
| `authentik_core.view_user` | Find an account by username |
| `authentik_core.add_user` | Create the service account |
| `authentik_core.reset_user_password` | Set the initial password |
| `authentik_core.view_group` | Find a group by name |
| `authentik_core.add_user_to_group` | Add the account to its groups |
| `authentik_core.add_token` | Only if `POST /core/users/service_account/` is chosen instead of `POST /core/users/` (it creates a token) |

Explicitly not granted: `delete_user`, `remove_user_from_group`, `change_user`, `add_group`, `delete_group`.

## Endpoints called

| Call | Permission |
|---|---|
| `GET /api/v3/core/users/?username=<name>` | `view_user` |
| `POST /api/v3/core/users/` | `add_user` |
| `POST /api/v3/core/users/{pk}/set_password/` | `reset_user_password` |
| `GET /api/v3/core/groups/?name=<prefix><name>` | `view_group` |
| `POST /api/v3/core/groups/{pk}/add_user/` | `add_user_to_group` |

## Open question: limiting group membership to a list of groups

Unverified: whether the group-add permission of a token can be limited to a list of groups. Authentik global permissions apply to all groups, and object-level permissions were not checked. Do not assume it is possible.

What the provisioner does to stay within the configured list, independent of the answer:

- It only adds the account to groups named in the `groups` of an enabled bot in the config file.
- It looks groups up by exact name `<prefix><name>` (default prefix `tak_`, see [PROVISIONING.md](../PROVISIONING.md)) and does nothing when the group is missing.
- It never removes members, never creates or deletes groups, and never changes users.
- It only touches accounts it created itself (`managed_by = ai-infra`).

## Verification required in auth-infra

As the existing document asks: call each endpoint with a token that holds only the intended permissions, confirm success, and confirm that each withheld permission is rejected with 403.

## Consuming the token

ai-infra imports `AuthentikAiInfraTokenArn` with `Fn.importValue`, or takes the ARN from `provisioner.authentikTokenSecretArn`, and grants the provisioner Lambda read access to the secret.
