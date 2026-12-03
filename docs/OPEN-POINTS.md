# Open points

## Decisions

| Point | Decision | Reason |
|---|---|---|
| Language and runtime | TypeScript on Node 24 (container) and Node 22 (Lambda), ESM, ARM64 Fargate | Every sibling service is Node and TypeScript. One language for CDK, bot and provisioner lets the provisioner reuse the config schema. The Python agent (later) talks to the bot through the `AgentClient` interface. `node-forge` builds the CSR because Node `crypto` cannot. `node-tak` is not used: its TLS client defaults to `rejectUnauthorized: false` and the design requires verification |
| Provisioner shape | Lambda-backed custom resource, run on every deploy | See [PROVISIONING.md](PROVISIONING.md) |
| Path to TAK Server | Public service name from private subnets through the NAT gateway. Egress limited to ports 8089, 8446, 8443, 443 and 53, no ingress | tak-infra admits TAK Server ports only from the NLB security group and the NLB is internet-facing. No internal name exists. Host and ports are settings, so an internal name later is a configuration change ([follow-up](follow-ups/TAK-INFRA-REQUIREMENTS.md)) |
| IAM scope for agents and knowledge bases | Lists in `cdk.json` (`bedrock.*`) | The S3 file is not visible at synth. The validator and a unit test check the config against the lists |
| Startup check | `GET /Marti/api/groups/all` with the client certificate on 8443, behind a `GroupProbe` interface | Matches the group schema (`name`, `direction`, `active`) used by `node-tak`. The shape is unverified, so it is replaceable |
| ECS service name | Fixed: `TAK-<stackName>-AiInfra-Bot` | The restart command in [CONFIG.md](CONFIG.md) needs a name that does not change. CloudFormation cannot replace a service that has a fixed name, so a later change that forces a replacement needs the name changed in the same deploy ([PARAMETERS.md](PARAMETERS.md)) |
| One task for all bots | Single Fargate task, one connection per bot | Bots are unknown at synth time |
| Rate limit and cost cap | Per-sender per-minute and per-bot daily call budget, off when unset | `InvokeAgent` returns no token counts |

## Not tested against a live TAK Server or Authentik

Everything below is covered by unit tests with fakes only.

| Item | What is unknown |
|---|---|
| Enrollment on 8446 | Basic auth for service accounts, response shape, certificate subject (O, OU), whether `ca0..caN` arrive as PEM or bare base64 |
| mTLS stream on 8089 | Acceptance of the stored chain. If the 8089 server certificate is not issued by the CA that signs client certificates, the connection fails |
| `groups/all` | Response shape, acceptance of the client certificate on 8443, whether group changes need a reconnect |
| Server certificate name | Whether the SAN covers the service name (otherwise set `takServer.tlsServerName`) |
| Authentik calls | User `groups` as a list of primary keys, `set_password` response, `add_user` body, `POST /core/users/` with `type: service_account` |
| Authentik group names | Whether the group name is `tak_<name>` and whether the bot belongs in the plain group (read and write) and not in `_READ` or `_WRITE`. The provisioner reports a group as missing when the name does not match, and the deploy still succeeds. The only signal is then the `BotsNotReady` alarm. Confirm with the TAKTeamManager owners and see [PROVISIONING.md](PROVISIONING.md) |
| Token scope | Whether a token's group-add permission can be limited to a list of groups |
| `AuthentikAiInfraTokenArn` | Proposed export. Does not exist in AuthInfra yet |
| Token secret key | Whether the token secret uses a KMS key other than the BaseInfra key |
| `InvokeAgent` | Streaming and `RETURN_CONTROL` against the real service. Whether `knowledgeBaseConfigurations` needs `bedrock:Retrieve` (it is granted on the allow-list) |
| EMF | Ingestion of the metric lines |
| Container | ARM64 Fargate run (the image was built and started on the build host architecture only), Node 22 test run, bundled Lambda in the Lambda runtime |
| S3 | The S3 config source against real S3 |
| CI | The GitHub workflows have not run |

## Follow-ups in other repositories

Written as requirements in this repository. No change was made in those repositories.

- [AuthInfra](follow-ups/AUTH-INFRA-REQUIREMENTS.md)
- [TAKTeamManager](follow-ups/TAKTEAMMANAGER-REQUIREMENTS.md)
- [TakInfra](follow-ups/TAK-INFRA-REQUIREMENTS.md)
