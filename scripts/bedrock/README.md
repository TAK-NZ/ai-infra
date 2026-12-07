# Bedrock tools: documents and the runtime check
The RELAY agent is an AgentCore Runtime that the `TAK-<Environment>-AiInfraBedrock` stack creates (`bedrockStack.agentRuntime.enabled`, see [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)). Bedrock Agents Classic is retired: there is no agent script, no alias and no agent role. This folder holds the knowledge base documents, the runtime check and the model benchmark.
## Prerequisites
- The `TAK-<Environment>-AiInfraBedrock` stack is deployed in the Bedrock region (`ap-southeast-2` by default), with the knowledge base name listed in `bedrockStack.knowledgeBases` (`cdk.json`, or `--context bedrockKnowledgeBases=nema-cdem,other-kb`). The stack creates the documents bucket, the knowledge bases, the two tool Lambdas and the runtime.
- The documents are in the documents bucket and the knowledge base has been synced: `scripts/sync-bedrock-documents.sh` copies them from the source bucket and starts the ingestion jobs.
- AWS CLI configured with an appropriate profile, and `boto3` installed.
## Check the runtime
`check-runtime.py` asks the runtime questions and shows the answer, the tools it called, the markers it queued and the time and token count of each call. It only sends questions. The ARN is the `BedrockAgentRuntimeArn` output of the stack:
```bash
python3 scripts/bedrock/check-runtime.py --runtime-arn <runtime arn> --region ap-southeast-2 \
  "Where is the nearest fire station to Wellington?"
```
`--repeat <n>` repeats the questions, and `--session <id>` puts all questions in one runtime session, to check that a follow-up uses the earlier answer. Without `--session` every question starts a new session, so each call includes a cold start. The runtime also writes one `agent_request` log line per request to `/aws/bedrock-agentcore/runtimes/<runtime id>-DEFAULT`.
The knowledge base is created by the stack (`lib/constructs/bedrock-knowledge-base.ts`): an Amazon S3 Vectors index, the knowledge base role, the knowledge base (named `<kb-name>-s3v`) and an S3 data source on `bedrock-kb/<kb-name>/`. A new knowledge base has no content until its documents are synced and ingested.
`cot-types.txt` and `nzem-iconset.txt` are knowledge base documents, kept here as the source copies. The fire station directory is `agent/data/fire_stations.txt`: the agent answers fire station questions from it with the `find_fire_station` tool ([docs/roadmap/STATION-DIRECTORY-LOOKUP.md](../../docs/roadmap/STATION-DIRECTORY-LOOKUP.md)). The knowledge base still holds a copy of the file, which a search can return, but the prompt sends fire station questions to the tool.
The place names are `agent/data/gazetteer.csv.gz`, a slim copy (name, status, feature type, land district, latitude, longitude; 54,642 rows, 0.9 MB) of the LINZ NZ Gazetteer file that the knowledge base holds (`gaz_csv.csv`). The agent answers questions about a named natural feature or locality with the `find_place_name` tool ([docs/roadmap/GAZETTEER-LOOKUP.md](../../docs/roadmap/GAZETTEER-LOOKUP.md)). To refresh the copy, download `gaz_csv.csv` from the documents bucket (`bedrock-kb/nema-cdem/gaz_csv.csv`) and run `python3 scripts/bedrock/make-gazetteer-data.py gaz_csv.csv`: the output is the same bytes for the same input. Data: Toitū Te Whenua Land Information New Zealand, NZ Place Names (NZGB), sourced from the LINZ Data Service and licensed for reuse under the CC BY 4.0 licence; the tool names the source in every answer.
The broadcast feeds of CloudTAK (aircraft, vessels, weather and emergency alerts, avalanche ratings, flood forecasts, fire detections) are read by the `query_broadcast_feeds` tool through `lambda/cloudtak-feeds` ([docs/roadmap/BROADCAST-FEEDS.md](../../docs/roadmap/BROADCAST-FEEDS.md)). To measure it, `benchmark/snapshot_feeds.py` saves the seven feeds of a CloudTAK (`--config` takes a display-proxy config, or set `CLOUDTAK_URL` and `CLOUDTAK_TOKEN`), `benchmark/make_feed_questions.py` writes the questions with their answers, and `benchmark/prompt_eval.py run --set feeds` runs the agent against the snapshot. The snapshot (`benchmark/results/feeds_snapshot.json`, 44 MB) stays out of git.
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
The documents of this folder (`nzem-iconset.txt`, `cot-types.txt`) have copies in `bedrock-kb/<kb-name>/`. Compare them before a sync, for example `aws s3 cp --dryrun <file> s3://<documents bucket>/bedrock-kb/<kb-name>/`, and upload the ones that differ.
### Syncing after Upload

`scripts/sync-bedrock-documents.sh` copies `bedrock-kb/<kb-name>/` from a source bucket to the documents bucket and starts one ingestion job per knowledge base:

```bash
scripts/sync-bedrock-documents.sh Test --kb nema-cdem --source-region us-west-2
```

To start an ingestion job by hand after you uploaded files yourself:

```bash
KB_ID=$(aws cloudformation describe-stacks --region ap-southeast-2 --stack-name TAK-Demo-AiInfraBedrock --query 'Stacks[0].Outputs[?OutputKey==`BedrockKbNemaCdemId`].OutputValue' --output text)
DS_ID=$(aws bedrock-agent list-data-sources --region ap-southeast-2 --knowledge-base-id $KB_ID --query 'dataSourceSummaries[0].dataSourceId' --output text)
aws bedrock-agent start-ingestion-job --region ap-southeast-2 --knowledge-base-id $KB_ID --data-source-id $DS_ID
```

Sync takes about 1 minute for a few documents and about 13 minutes for 35 MB of PDFs. Check status:

```bash
aws bedrock-agent list-ingestion-jobs --region ap-southeast-2 --knowledge-base-id $KB_ID --data-source-id $DS_ID \
  --query 'ingestionJobSummaries[0].{status:status,updated:updatedAt}' --output json
```

## Bot Configuration
Add to `bots.yaml` (the ARN is the `BedrockAgentRuntimeArn` output of the stack):
```yaml
region: ap-southeast-2
agentRuntimeArn: arn:aws:bedrock-agentcore:ap-southeast-2:<account>:runtime/<runtime id>
```
Put the runtime id, or `relay_<stackName>-*` for every runtime of that name, in `bedrock.agentRuntimeIds` in `cdk.json` (or the `bedrockAgentRuntimeIds` context), then deploy the bot stack so its task role may call the runtime.
## Benchmark

`benchmark/` holds the harness that compared Claude models for the RELAY agent, with the committed summary results. The raw runs, judgements and references are large and not in git; the harness regenerates them. See [benchmark/README.md](benchmark/README.md) and [docs/TAK_GPT_MODEL_BENCHMARK.md](../../docs/TAK_GPT_MODEL_BENCHMARK.md).
