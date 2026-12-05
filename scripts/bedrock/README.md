# Bedrock Agent Setup

## Prerequisites

- The `TAK-<Environment>-AiInfraBedrock` stack is deployed in the Bedrock region (`ap-southeast-2` by default), with the knowledge base name listed in `bedrockStack.knowledgeBases` (`cdk.json`, or `--context bedrockKnowledgeBases=nema-cdem,other-kb`). The stack creates the documents bucket, the knowledge bases and the two action Lambdas; this script does not.
- The documents are in the documents bucket and the knowledge base has been synced: `scripts/sync-bedrock-documents.sh` copies them from the source bucket and starts the ingestion jobs.
- AWS CLI configured with appropriate profile
- `boto3` installed

## Setup

Creates (or updates) the Bedrock Agent with its action groups, including the `RETURN_CONTROL` group for TAK map marker creation, and an alias. IDs are written to SSM Parameter Store.

The script reads everything it needs from the outputs of `TAK-<environment>-AiInfraBedrock`:

| Output | Used for |
|---|---|
| `BedrockDocumentsBucketName`, `BedrockKmsKeyArn` | Documents bucket (the stale document check and the `bedrock-kb/<kb-name>/` prefix) |
| `BedrockGeoJsonLambdaArn` | `live-data` action group |
| `BedrockArcGisLambdaArn` | `geocode` action group |
| `BedrockKb<Name>Id`, `BedrockKb<Name>DataSourceId` | Knowledge base and data source (`nema-cdem` becomes `NemaCdem`) |

If a stack output is missing, the script stops with a message that names the stack, the region and the missing output. If the Lambda outputs are missing, the script skips the matching action group.

The knowledge base is created by the stack (`lib/constructs/bedrock-knowledge-base.ts`): an Amazon S3 Vectors index, the knowledge base role, the knowledge base (named `<kb-name>-s3v`) and an S3 data source on `bedrock-kb/<kb-name>/`. If the knowledge base has never been ingested, the script starts an ingestion job and waits for it before it attaches the knowledge base to the agent. If the agent has an attached knowledge base with the plain name `<kb-name>` and another ID, the script detaches it before it attaches the one from the stack. Other attached knowledge bases stay. An agent that uses more than one knowledge base lists the others with `--extra-kb-name` (repeatable), for example an agent that uses two knowledge bases:

```bash
python3 scripts/bedrock/setup-bedrock-agent.py --environment Prod --profile my-aws-profile \
  --kb-name nema-cdem --extra-kb-name other-kb \
  --agent-name "Example Bot" --system-prompt-file scripts/bedrock/nz_rag_responder.txt
```

Every name given must be in `bedrockStack.knowledgeBases`.

```bash
python3 scripts/bedrock/setup-bedrock-agent.py \
  --environment Test \
  --kb-name nema-cdem \
  --agent-name "NEMA CDEM Bot" \
  --system-prompt-file scripts/bedrock/nz_rag_responder.txt \
  [--profile my-aws-profile] \
  [--region ap-southeast-2]
```

`--region` is the region of the Bedrock stack and the agent. It defaults to `ap-southeast-2` and must equal `bedrock.region` in `cdk.json`. The profile region is not used, because the TAK stacks can be in another region (for example `us-west-2` for Test or `ap-southeast-6` for Prod). The default model is `au.anthropic.claude-sonnet-5-5` (`us.anthropic.claude-sonnet-5-5` for `us-` regions).

### What the script runs

1. Reads the stack outputs and prints the bucket and the Lambda ARNs.
2. Creates the `bedrock-kb/<kb-name>/` prefix in the documents bucket and compares the documents of this folder with the copies in the bucket.
3. Creates the agent role `BedrockAgentRole-<kb-name>-<region>` if it does not exist and writes its policy. The region is part of the name, because IAM names are global per account and the trust policy of the role is bound to one region. A role of the same kb name in another region is not reused and not changed.
4. Reads the knowledge base ids from the stack outputs and starts an ingestion job if the data source has never completed one.
5. Creates the agent or updates the DRAFT (instruction, model, orchestration prompt, knowledge bases, action groups) and prepares it. Then it updates the alias `live`: Bedrock creates a new version from DRAFT and points the alias at it.
6. Writes the ids to SSM.

The script does not send a test question and does not roll back. The AWS CLI has no `invoke-agent` command, so check the live alias with `check-agent.py`:
```bash
python3 scripts/bedrock/check-agent.py --agent-id <agent-id> --alias-id <agent-alias-id> --region ap-southeast-2 \
  "Where is the nearest fire station to Wellington?"
```
To go back to the previous behaviour, point the alias at the previous agent version in the console or with `aws bedrock-agent update-agent-alias --routing-configuration agentVersion=<n>`.

SSM parameters written to `/tak/<environment-lowercase>/bedrock/<kb-name>/`:

- `agent-id`
- `agent-alias-id`
- `kb-id`

Bedrock Classic agents are replaced by AgentCore later, see `docs/roadmap/AGENTCORE-MIGRATION.md`.

## Adding Documents

Bedrock Knowledge Base supports: PDF, plain text, markdown, HTML, Word (.docx), and CSV. Upload files to the S3 prefix `bedrock-kb/<kb-name>/` in the documents bucket, then trigger a sync.

### Preparing KML/KMZ Files

KML and KMZ are not supported natively — convert to CSV first using `ogr2ogr` (part of GDAL):

```bash
# KMZ
ogr2ogr -f CSV output_raw.csv /vsizip/input.kmz -lco GEOMETRY=AS_XY
# KML
ogr2ogr -f CSV output_raw.csv input.kml -lco GEOMETRY=AS_XY
```

This produces `X` (longitude) and `Y` (latitude) columns alongside the feature attributes. Then:

1. Rename `X`/`Y` to `lon`/`lat` so the agent understands them:
   ```bash
   sed -i '1s/^X,Y/lon,lat/' output_raw.csv
   ```
2. Remove KML artefact columns that add noise (`timestamp`, `begin`, `end`, `altitudeMode`, `tessellate`, `extrude`, `visibility`, `drawOrder`, `icon`, `GlobalID` etc.) — keep only operationally useful fields:
   ```bash
   # Example using csvkit (pip install csvkit)
   csvcut -c lon,lat,Name,Type,Address,Phone output_raw.csv > output.csv
   ```

If GDAL is not available, [MyGeodata Converter](https://mygeodata.cloud/converter/kml-to-csv) converts KML/KMZ to CSV online.

### Stale document check

Each run compares the knowledge base documents that also exist in this folder (`fire_stations.txt`, `nzem-iconset.txt`, `cot-types.txt`) with the copies in `bedrock-kb/<kb-name>/` and prints a warning with the upload and ingestion commands when they differ. It does not compare PDFs or documents that are not in the repo.

### Syncing after Upload

`scripts/sync-bedrock-documents.sh` copies `bedrock-kb/<kb-name>/` from a source bucket to the documents bucket and starts one ingestion job per knowledge base:

```bash
scripts/sync-bedrock-documents.sh Test --kb nema-cdem --source-region us-west-2
```

To start an ingestion job by hand after you uploaded files yourself:

```bash
KB_ID=$(aws ssm get-parameter --region ap-southeast-2 --name /tak/test/bedrock/nema-cdem/kb-id --query 'Parameter.Value' --output text)
DS_ID=$(aws bedrock-agent list-data-sources --region ap-southeast-2 --knowledge-base-id $KB_ID --query 'dataSourceSummaries[0].dataSourceId' --output text)
aws bedrock-agent start-ingestion-job --region ap-southeast-2 --knowledge-base-id $KB_ID --data-source-id $DS_ID
```

Sync takes about 1 minute for a few documents and about 13 minutes for 35 MB of PDFs. Check status:

```bash
aws bedrock-agent list-ingestion-jobs --region ap-southeast-2 --knowledge-base-id $KB_ID --data-source-id $DS_ID \
  --query 'ingestionJobSummaries[0].{status:status,updated:updatedAt}' --output json
```

## Bot Configuration

Add to `bots.yaml` (IDs from SSM or the script output):

```yaml
modelType: bedrock
agentId: <agent-id>
agentAliasId: <agent-alias-id>
region: ap-southeast-2
```

Add the agent id to `bedrock.agentIds` and the knowledge base id to `bedrock.knowledgeBaseIds` in `cdk.json` (or the matching `--context` values), then deploy the bot stack so its task role may call them.

## Re-running

The script is idempotent — safe to re-run. It skips already-created resources and attaches the KB to the agent if not already associated. Each run publishes the current DRAFT as a new version behind the alias `live`.

## Benchmark

`benchmark/` holds the harness that compared Claude models for the RELAY agent, with the committed summary results. The raw runs, judgements and references are large and not in git; the harness regenerates them. See [benchmark/README.md](benchmark/README.md) and [docs/TAK_GPT_MODEL_BENCHMARK.md](../../docs/TAK_GPT_MODEL_BENCHMARK.md).
