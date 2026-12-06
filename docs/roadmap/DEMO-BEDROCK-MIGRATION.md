# Moving Demo's Bedrock resources from tak-infra to this repository
> **Historical record.** The migration was done on 2026-12-05. It names `setup-bedrock-agent.py` and `check-agent.py`, which were removed with Bedrock
> Agents Classic on 2026-12-06 (see [AGENTCORE-MIGRATION.md](AGENTCORE-MIGRATION.md)); they are in git history up to commit `3371cca`.


> **Status: done on 2026-12-05.** The `tak-infra` constructs are removed (TAK-NZ/tak-infra#251), the SENTINEL agent `1I0ZNUIYMJ`, its role `BedrockAgentRole-nzdf` and the plugin config in `takserver-plugins/` are deleted, and TAK-NZ/ai-infra#2 is closed. Left: the unused role `BedrockAgentRole-nema-cdem` (agent versions up to 11 used it). The text below is the plan as written, with the cutover state of the same day:
>
> **What happened.** The new stack `TAK-Demo-AiInfraBedrock` runs the live agent `DVZVXNLGEU` (alias `live` is version 12): knowledge base `TCWQ8PTML3` (`nema-cdem-s3v-demo`), the new Lambdas and the secret `tak-arcgis-credentials-ai`. The Demo workflow run for TAK-NZ/tak-infra#251 finished on 2026-12-06 00:01 UTC with `TAK-Demo-TakInfra` `UPDATE_COMPLETE`: it deleted the old knowledge bases `2FJXYNTYOF` and `CQMFKJIFTY`, their vector buckets, the old Lambdas and `tak-arcgis-credentials`. `TakInfra` has no Bedrock resource and no `Bedrock*` export left. Because of that, alias versions up to 11 point at deleted resources, so there is no rollback to the old knowledge base. A check through the live alias after the deletion answered the knowledge base, route and GeoNet questions.
>
> Original plan: It implements open item 9 of [DESIGN.md](../DESIGN.md) for Demo and closes TAK-NZ/ai-infra#2 and the Bedrock part of TAK-NZ/tak-infra#228.

Demo (account 648332710556, `ap-southeast-2`) runs the TAK stacks and Bedrock in one region. Its Bedrock resources are created by the `TAK-Demo-TakInfra` stack. Removing the constructs from `tak-infra` makes CloudFormation delete them, so they have to be moved first.

## What exists in `TAK-Demo-TakInfra`

| Group | Resources |
|---|---|
| Knowledge base `nema-cdem` (live: agent `DVZVXNLGEU`, KB `2FJXYNTYOF`) | S3 Vectors bucket and index, KB role and its inline policy, `AWS::Bedrock::KnowledgeBase` (`nema-cdem-s3v`), data source |
| Knowledge base `nzdf` (KB `CQMFKJIFTY`) | The same set. Not used: SENTINEL is dropped |
| Action group Lambdas | GeoJSON function with role and invoke permission. ArcGIS function with role, inline policy, invoke permission and the secret `tak-arcgis-credentials` |
| Outside CloudFormation | Agent `DVZVXNLGEU` (alias `live` = `HIZOON0T3O`, version 11), the agent role, and the SENTINEL agent `1I0ZNUIYMJ` |

Nothing imports the `TAK-Demo-TakInfra-Bedrock*` exports (checked with `list-imports`). Only scripts read them.

## The two ways

| | Retain and import | **Recreate and re-sync (recommended)** |
|---|---|---|
| Ids | Unchanged | New knowledge base id and Lambda ARNs. Change `cdk.json`, `bots.yaml` and the agent |
| Rollback | None once `tak-infra` has dropped the resources: a failed import leaves live resources outside every stack | Point alias `live` back at version 11, which still uses the old knowledge base |
| Risk | Properties in the new template must match the live resources. A mismatch in an immutable property (names, index dimension) replaces the resource on the next deploy. `AWS::Bedrock::KnowledgeBase` has no drift detection to check it. `AWS::IAM::Policy` cannot be imported | None for the live path until the alias moves |
| Effort | Import change sets with resource mapping, a retain deploy, a removal deploy, a second deploy for the policies | One deploy, one document copy and ingestion (about 14 minutes), one script run |
| Cost | None | Two copies of the vectors for the length of the check (about 140 MB, pennies) |

The recreate path is the safer one for a single live knowledge base. Import support does exist in CloudFormation for the knowledge base, data source, S3 Vectors bucket and index, roles, functions, permissions and secret, so it stays an option.

## Plan (recreate and re-sync)

### Before
1. Decide whether `nzdf` is deleted. It is not carried over. Delete it with the `tak-infra` removal in step 9, or earlier by removing `nzdf` from `bedrock.knowledgeBases` in `tak-infra`.
2. Back up: `aws bedrock-agent get-agent`, `list-agent-action-groups`, `get-agent-alias` for `DVZVXNLGEU`, `get-knowledge-base` and `get-data-source` for `2FJXYNTYOF`, and the value of `tak-arcgis-credentials`. The backup folder is `.agents/tasks/demo-bedrock/` (git-ignored).

### Code changes in this repository
3. **Same-region Bedrock stack. Done.** `bedrockStack.allowSameRegion` (context `bedrockStackAllowSameRegion`) lets the stack exist in the TAK region. It is off when unset, because `cdk.json` has `bedrockStack.enabled: true` in both profiles and every other workflow would otherwise start creating the stack.
4. **Names that collide with the live ones.** The construct names the knowledge base `<name>-s3v`, the same as the `tak-infra` one in Demo. The secret name `tak-arcgis-credentials` is also taken. Whether Bedrock accepts two knowledge bases with one name is not known, so do not rely on it: set `bedrockStack.knowledgeBaseNameSuffix` (done: the name becomes `<name>-s3v-<suffix>`). It is not set in `cdk.json`, because changing it replaces the knowledge base, which would hit Test. Pass it from the Demo workflow or the deploy command. The agent script now also detaches an attached knowledge base named `<name>-s3v` (the `tak-infra` one) when the new one is attached. For the secret use `bedrockStack.arcgis.secretName` (for example `tak-arcgis-credentials-ai`) while both stacks exist.
5. **Demo workflow. Done.** `demo-deploy.yml` deploys `TAK-<name>-AiInfraBedrock` with `envType=dev-test` in every phase, before the bot stack, and `validate-changeset.sh` checks it (`ENV_TYPE`, `EXTRA_CONTEXT`). The knowledge base suffix `demo`, the secret name `tak-arcgis-credentials-ai` and `bedrockStackAllowSameRegion` are literals in `BEDROCK_CONTEXT`. `cdk-test.yml` synthesizes the Demo layout.
6. **Existing agent. Checked read-only against Demo.** The agent is `NEMA-CDEM-Bot` (`DVZVXNLGEU`, model `au.anthropic.claude-sonnet-5-5`, role `BedrockAgentRole-nema-cdem`) with the action groups `geocode`, `live-data` and `tak-tools`. `setup-bedrock-agent.py` finds an agent by name and updates the action groups of the same names in place, so `--environment Demo --agent-name NEMA-CDEM-Bot --kb-name nema-cdem` reuses it. It also replaces the instruction, model, orchestration prompt and role (`BedrockAgentRole-nema-cdem-ap-southeast-2` is created next to the old one). Compare `get-agent` instruction with the prompt file first, and pass the file that matches the live agent. Alias `live` keeps pointing at version 11 until the script moves it, which is the rollback.

### Rehearsal (no change to Demo)
7. `cdk diff` for `TAK-Demo-AiInfraBedrock` and `aws cloudformation create-change-set` without executing it. Confirm that no name collides.

### Rollout in Demo
8. In this order:
   1. Deploy `TAK-Demo-AiInfraBedrock`. The new knowledge base is empty.
   2. Set the ArcGIS credentials in the new secret (copy from the backup, no logging of the value).
   3. `scripts/sync-bedrock-documents.sh Demo --kb nema-cdem --source-region ap-southeast-2` copies `bedrock-kb/nema-cdem/` from the BaseInfra images bucket and starts the ingestion.
   4. Run `setup-bedrock-agent.py` for Demo. It attaches the new knowledge base, points the action groups at the new Lambdas, prepares the agent and moves the alias `live` to a new version.
   5. Run `scripts/bedrock/check-agent.py` against the alias, and ask three real questions through the bot (knowledge base, geocode, marker).
   6. Put the new knowledge base id in `cdk.json` (`dev-test.bedrock.knowledgeBaseIds`) and in the Demo `bots.yaml` (`knowledgeBaseId`), upload, restart the bot, deploy `AiInfra` so the IAM allow-list matches.
   7. Rollback at any point before step 9: `aws bedrock-agent update-agent-alias` back to version 11.

### After
9. In `tak-infra` (issue #228): delete the Bedrock constructs, the `bedrock.knowledgeBases` setting, `BEDROCK_KB_UNSUPPORTED_REGIONS`, the exports and the docs. The deploy deletes the old knowledge bases, vector buckets, Lambdas and roles. The old secret is deleted with a recovery window. Do this only after a few days of normal use.
10. Delete the SENTINEL agent `1I0ZNUIYMJ` and its role by hand, and the old plugin config in `takserver-plugins/`.
11. Close TAK-NZ/ai-infra#2 and update `docs/RUNBOOK-TEST-BEDROCK.md` (the Demo section) and `docs/OPEN-POINTS.md`.

## If import is chosen instead
Set `DeletionPolicy` and `UpdateReplacePolicy` to `Retain` on every resource in `tak-infra`, including the two `AWS::IAM::Policy` resources (they cannot be imported, and deleting them would cut the KB role and the ArcGIS Lambda off). Deploy that, remove the constructs and deploy again, then import with `cdk import --resource-mapping`. Pin every immutable property in the new template to the live value. Create the new inline policies in a normal deploy after the import. Delete the retained inline policies by hand. The whole sequence needs one maintenance window, because between the removal deploy and the import nothing manages the resources.
