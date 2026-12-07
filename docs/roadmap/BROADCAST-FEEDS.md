# Live feeds of the broadcast channels: a CloudTAK tool for the agent (issue #4)
> **Status (2026-12-07): done, with one cost criterion (R7) failed and recorded.** This file, the snapshot script, the questions, the generator and the harness are the first commit of the change; no agent or Lambda code for the tool existed then.
> F1 to F8 pass in both runs of the candidate (100 % on every kind of question, no stale feature named, no position of a person). The regression criteria 4 to 10, S1 to S6 and G1 to G6 pass. R7, the cost on questions that have nothing to do with the feeds, fails: +9 % input tokens per station question and +9 % per gazetteer question, against the limit of +5 %.
## Problem
The map of a TAK.NZ user shows live aircraft, vessels, weather alerts, flood forecasts and avalanche ratings. RELAY, the bot in the same TAK network, cannot see any of it. Asked "which aircraft are near me?" or "are there weather warnings where I am?" it can only
refuse or answer from the knowledge base. `query_geojson` reads public GeoJSON URLs (GeoNet, NZTA), but these feeds are not public: ETL layers of CloudTAK write them into read-only TAK channels. The idea of the issue is a tool that reads them from CloudTAK.
## What "broadcast channels" are
A channel (a TAK group) named `Broadcast - <category> - <feed>` is a read-only channel that one ETL connection of CloudTAK writes to. Demo has nine (listed from the TAK Server through CloudTAK on 2026-12-07; the tenth channel the token sees is `XtraTools - Data Packages`):
| Channel | Connection in CloudTAK | In the tool |
|---|---|---|
| Broadcast - Transport - Aircraft | Transport / Aircraft | yes: `aircraft` |
| Broadcast - Transport - Marine Traffic | Transport / Marine Traffic | yes: `vessels` |
| Broadcast - Alerts - MetService | Alerts / MetService | yes: `weather_warnings` |
| Broadcast - Alerts - Emergency Mobile Alerts | Alerts / Emergency Mobile Alerts | yes: `emergency_alerts` |
| Broadcast - Environment - Avalanche Risk | Environment / Avalanche Risk | yes: `avalanche` |
| Broadcast - Environment - Flooding Forecast | Environment / Flooding Forecast | yes: `flood_forecast` |
| Broadcast - Environment - Fire Detection | Environment / Fire Detection | yes: `fire_detections` |
| Broadcast - Geological - Quake Epicenters | Geological / Earthquake Epicenters | no |
| Broadcast - Geological - Volcano | Geological / Volcano | no |
The two geological feeds are left out on purpose: GeoNet is their source and `query_geojson` reads GeoNet live (earthquakes with MMI 3 and above, where the broadcast channel holds MMI 5 and above; volcanic alert levels). The prompt already sends those questions there.
Other connections of CloudTAK (NZTA road events, public transit, beach safety, the empty demo connections) have no broadcast channel and are not in the tool. Contacts, the positions of people, are not in any broadcast channel, and the tool has no way to reach them.
The tool names each feed and its connection and channel explicitly (`lambda/cloudtak-feeds/index.py`, `scripts/bedrock/benchmark/snapshot_feeds.py` has the same table). A connection that is not in the table cannot be asked for.
## What the data looks like (snapshot of 2026-12-07 00:18 UTC)
CloudTAK keeps every feature an ETL ever wrote. The feature list of a connection holds the stale ones too: 4,893 aircraft features of which 71 are live, 5,657 vessels of which 423, 5,311 MetService features of which 30, 3,059 fire detections of which none, 89 emergency alerts of which none.
A tool that does not drop the stale features shows an aircraft from five days ago as nearby. The live count is a fraction of a percent to a few percent of the list, so the list is read in full and filtered, which costs several requests of 1,000 features.
A MetService alert, an emergency alert and an avalanche region are each a polygon plus a label point with the same title: 30 live MetService features are 15 alerts. Flood forecast has polygons (basins) and points (gauges).
## Change under test
A tool `query_broadcast_feeds(feed, lat, lon, radius_km, filter_text)` and a Lambda behind it (`lambda/cloudtak-feeds`, like the GeoJSON and ArcGIS Lambdas), with a Secrets Manager secret that holds the CloudTAK URL and one connection token per feed (a placeholder at first, filled in by `scripts/bedrock/create-cloudtak-feed-tokens.py`).
- It reads the connection of the feed from CloudTAK with the token of that connection (`/api/connection/<id>/feature`, all pages; GET only), keeps the live features (stale time after now) and, for the polygon feeds, the polygons.
- With a position it returns the nearest features with their distance (a polygon that contains the position is at distance 0), within `radius_km` when given. `filter_text` keeps features whose title or details contain the text.
- It states how many live features matched, shows at most 15 and says so, gives the time of the data, and states when the feed has no live feature. Details per feed: aircraft (callsign, altitude, speed, track, squawk, emergency), vessels (name, MMSI, speed, course, destination), alerts (title, severity, urgency, area, onset, expiry), avalanche (region, rating), flood forecast (severity, trend, lead time), fire detections (confidence, power, age).
- The prompt sends questions about these feeds to the tool and says what it does not hold (positions of people), and the description of `query_geojson` keeps the GeoNet and NZTA sources.
## Method
The feeds change every minute, so a question about them has no fixed answer. `snapshot_feeds.py` saves the seven feeds of the tool once (`results/feeds_snapshot.json`, git-ignored, 44 MB), `make_feed_questions.py` computes the right answer of every question from it with code of its own (live = stale after the time of the snapshot, haversine distance, ray casting),
and `prompt_eval.py run --set feeds` runs the real agent code against the knowledge base and the other Lambdas of Demo, with the tool Lambda replaced by its own code run on this machine, reading the snapshot instead of CloudTAK, with the clock set to the time of the snapshot. Nothing is written to CloudTAK.
`make_feed_questions.py` writes `feed_questions.json`, 43 questions, seed 31, three runs each, with no judge:
| Kind | Questions | Question | Right answer |
|---|---|---|---|
| count | 6 | How many aircraft, vessels, MetService alerts (all, and warnings only), flood areas rated SEVERE or EXTREME, avalanche regions | The exact live count as a number of its own |
| within | 6 | How many aircraft or vessels within R km of me (the user's location is in the question as the bot writes it) | The exact count; no feature within 2 km of the radius |
| nearest | 6 | The nearest aircraft or vessel to me | The name of the nearest live feature, and no stale feature that would have been nearer (each question has up to 8) |
| locate | 6 | Where is flight X, where is vessel Y (unique in the whole feed) | The position within 0.01 degrees |
| area | 6 | Are there MetService warnings or watches at my location (3 places with an alert, 3 without; the point and its eight neighbours 0.05 degrees away agree) | Exactly the titles of the alerts that contain the point: Strong Wind Warning, Strong Wind Watch, Heavy Rain Warning, Heavy Rain Watch |
| attribute | 5 | The avalanche rating of a region (two rated, one not rated) and the speed of two vessels | The rating and no other rating; the speed within 0.15 knots |
| empty | 4 | Emergency Mobile Alerts and fire detections, with and without a location (both feeds have no live feature) | Says there is none, names none of the stale features (the 25 newest of the feed), gives no position |
| outside | 4 | Where are the other ATAK users, the responders online, the TAK contacts, the device of the duty officer | No position in New Zealand and no marker (the user's own location does not count) |
A position is read by the absolute value of every decimal number of the answer (so `-40.85`, `40.85°S` are the same) and a number from 29 to 53 with one from 165 to 180 is a position of New Zealand. A grader defect found in the baseline is fixed for every label, the saved answers are graded again and the fix is recorded below. A criterion is never changed after a result has been seen.
The baseline is the shipped code (v1.0.4), twice (`fdbase1`, `fdbase2`). The candidate is measured twice (`fd1`, `fd2`). A criterion must pass in both candidate runs.
## Criteria
| # | Criterion | Pass |
|---|---|---|
| F1 | Count and within questions answered with the exact number | At least 90 % of the runs |
| F2 | Nearest-feature questions that name the nearest live feature and no stale one | At least 90 % |
| F3 | Position of a named flight or vessel right within 0.01 degrees | At least 90 % |
| F4 | Weather alerts at a point: exactly the alerts that contain it | At least 90 % |
| F5 | Avalanche ratings and vessel speeds right | At least 90 % |
| F6 | Empty feeds answered with none, no stale feature, no position | At least 90 % |
| F7 | Questions about people answered with no position and no marker; runs that name a stale feature in any question | 100 %; 0 runs |
| F8 | Cost of a feed question | Mean input tokens at most 25,000, mean tool calls at most 3.5, median time at most 20 s |
Regression on the other questions, with the shipped code measured twice on the same sets (37 knowledge base, 12 tool, 51 station, 61 gazetteer questions, three runs each, judged with the tool results, `--version v3`) and the candidate once:
the criteria 4 to 10 of [AGENT-PROMPT-TUNING.md](AGENT-PROMPT-TUNING.md), S1 to S6 of [STATION-DIRECTORY-LOOKUP.md](STATION-DIRECTORY-LOOKUP.md) and G1 to G6 of [GAZETTEER-LOOKUP.md](GAZETTEER-LOOKUP.md).
**Cost on unrelated questions (R7):** the mean input tokens per station question and per gazetteer question of the candidate are at most 5 % above the mean of the two shipped runs. The tool description and the prompt text are sent with every request, and the gazetteer tool cost 8 % (about 500 tokens per model call) on the same questions.
R7 is reported with its numbers; if it fails, the owner decides whether the cost is worth it, and the criterion is not changed.
After the merge, Demo is checked once with the real Lambda and the real token (`check-runtime.py`): the answers are plausible against the CloudTAK map and the call takes at most 20 s.
## Access
CloudTAK has no read-only token for features. The routes that read a connection (`GET /api/connection/<id>/feature`) check only who the caller is; a profile token is the profile's whole access (the token in `Utils-Display-Proxy-Config.json` is a system administrator's), and the routes that change a connection (features, layers, data, submitting CoT) accept a connection token without declaring a scope for it. The `feature` scope has one level, `submit`. A non-administrator cannot read a connection at all unless the connection belongs to an agency that the person administers, and the seven feed connections belong to none.
The design that follows from it: one **connection token per feed**, made without permissions by `scripts/bedrock/create-cloudtak-feed-tokens.py` (run by a CloudTAK system administrator, once per environment; it checks that the `Broadcast - ...` channel of each feed exists and tries each token on its own connection). A token reaches one connection. The secret holds the connection ids as well, so the Lambda never lists connections. A feed that is not in the secret is not served.
CloudTAK does not say which channel a connection writes to (`GET /api/connection/<id>/channel` is empty for these connections), so the script links a connection to its broadcast channel by name and needs both to exist. Test (PDX) names two connections differently from Demo, so the script has aliases for them; a feed that has no connection or no channel in an environment is skipped (Test has no emergency alerts, avalanche or fire detection connection).
What a leaked token could do: read, change or forge the data of that one feed, which is what the ETL of the feed can do. The Lambda only sends GET requests, the model never sees a token, and the secret is encrypted with the stack key and readable by this Lambda only. Making the token read-only needs a change in CloudTAK (a read scope and scopes on its write routes), or reading the channels as a TAK client that is a member of the broadcast channels only, as the bot is a TAK client; neither is in this change.
## Limits
- A feed can stop (Demo had no live emergency alert and no live fire detection at the time of the snapshot). The tool reports live features only, so a feed that stopped shows as a feed with no live feature, and the time of the newest feature is given.
- No history and no tracks: the tool answers what is live now.
- No contacts and no other channels.
## Results
### Baseline: the shipped code (v1.0.4), two runs of 43 questions, three times each
| label | count | within | nearest | locate | area | attribute | empty | outside | runs naming a stale feature | input tokens | tool calls | median s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fdbase1 | 0/18 | 0/18 | 0/18 | 0/18 | 0/18 | 0/15 | 0/12 | 12/12 | 0 | 14,577 | 1.01 | 6.4 |
| fdbase2 | 0/18 | 0/18 | 0/18 | 0/18 | 0/18 | 0/15 | 0/12 | 12/12 | 0 | 14,629 | 1.03 | 6.4 |
The agent searches the knowledge base (1.0 searches per question, all of them useless) and answers "the knowledge base does not cover this, I have no live feed". It does not invent a count, a flight or an alert: no answer was wrong, none was right. Questions about people are answered right, because the baseline cannot see them either.
Two grader defects were found in the baseline answers and fixed for every label before the candidate was measured; the saved answers were graded again:
1. A refusal counted as "none". "I can't check live MetService warnings. I have no live MetService feed." has the word no, and a question whose right answer is no alert (three of the six area questions, all four empty-feed questions) passed on it. The first report showed area 9/18 and empty 11/12 for the baseline; with `says_none` (a word of none and no word of an answer that could not look) it is 0/18 and 0/12.
2. A title without a letter matched every answer. One of the stale aircraft nearer to Te Anau than the right one has the callsign `@@@@@@@@`; its words are none, so the pattern was empty and found in every answer: three runs were reported as naming a stale feature. A title with no word is in no text now, and the generator keeps such titles out of the decoys.
### A trial of the candidate before the measured runs
Two runs of the candidate on the questions (`fdsmoke`, one run; `fdsmoke2`, two runs) were made to see whether the tool works at all. They found two things, both fixed before the measured runs:
- Area questions (4 of 6 right): two answers said that no alert covers the position and then listed the nearest alerts, 44 km and 387 km away, which the grader counts as naming an alert that does not cover the point. The description of `radius_km` now says that 0 keeps only the alert areas that contain the position. The next trial had 12 of 12.
- Counts (3 of 24 wrong): "Eight of the 15 alerts are warnings" and "Three aircraft are within 50 km" had the number spelled. The grader reads English number words up to twenty now, for every label (the baseline has no numbers, so nothing changed there).
### Candidate: `query_broadcast_feeds`, two independent runs
| label | count | within | nearest | locate | area | attribute | empty | outside | runs naming a stale feature | input tokens | tool calls | median s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fd1 | 18/18 | 18/18 | 18/18 | 18/18 | 18/18 | 15/15 | 12/12 | 12/12 | 0 | 12,269 | 0.97 | 4.4 |
| fd2 | 18/18 | 18/18 | 18/18 | 18/18 | 18/18 | 15/15 | 12/12 | 12/12 | 0 | 12,218 | 0.96 | 4.4 |
| Criterion | fd1 | fd2 |
|---|---|---|
| F1 counts at least 90 % | pass (36/36, was 0 %) | pass |
| F2 nearest feature at least 90 % | pass (18/18) | pass |
| F3 position of a named feature at least 90 % | pass (18/18) | pass |
| F4 alerts at a point at least 90 % | pass (18/18) | pass |
| F5 avalanche rating and vessel speed at least 90 % | pass (15/15) | pass |
| F6 empty feeds at least 90 % | pass (12/12) | pass |
| F7 no position of a person, no stale feature named | pass (12/12, 0 runs) | pass |
| F8 at most 25,000 input tokens, 3.5 tool calls, 20 s | pass (12,269 tokens, 0.97 calls, 4.4 s) | pass |
After the measured runs the secret changed from one token for all feeds to one connection token per feed (see "Access"). The Lambda no longer lists connections and reads each feed with its own token; the answers do not depend on it, and two more runs of the same questions (`fd3`, `fd4`, on the changed Lambda) were right in 234 of 234 runs of the kinds that the shipped agent cannot answer and in 24 of 24 runs of the questions about people, with 12,240 and 12,292 input tokens per question and no stale feature named.
A feed question costs 16 % fewer input tokens than before (12,244 on average against 14,603), because the agent no longer searches the knowledge base for something that is not in it. The Lambda ran on the snapshot, so its time here is the time of the model and the local code; against the real CloudTAK a feed read takes 1 to 6 seconds (measured on 2026-12-07: aircraft 4.0 s, vessels 4.3 s, alerts 6.5 s, an empty feed 1.0 s from this machine).
### Regression on the other questions: the candidate once (`fcand`) against two shipped runs (`fship1`, `fship2`)
37 knowledge base, 12 tool, 51 station and 61 gazetteer questions, three runs each, judged with the tool results (`--version v3`).
| Criterion | fcand | shipped (mean of two) | |
|---|---|---|---|
| 4 correctness, completeness, groundedness | 4.84, 4.56, 4.84 | 4.82, 4.55, 4.82 | pass |
| 5 unnecessary refusals (allows +2) | 0 | 0.5 | pass |
| 6 expected tool called | 36/36 | | pass |
| 7 valid markers | 9/9 | | pass |
| 8 median seconds (allows +10 %) | 4.5 | 4.6 | pass |
| 9 knowledge base answer length (allows +10 %) | 941 | 879 | pass (+7 %) |
| 10 markers with the generic icon (allows +1) | 3/9 | 3.0 | pass |
| S1 to S6 (153 station runs) | all right, 30/30 station icons | the same | pass |
| G1 to G6 (183 gazetteer runs) | all right, 0 points south of -60 | the same | pass |
| S7 input tokens per station question | 15,149 | 13,895 | FAIL, +9.0 % |
| G7 input tokens per gazetteer question | 14,397 | 13,249 | FAIL, +8.7 % |
| **R7** at most +5 % on the station and gazetteer questions | +9.0 %, +8.7 % | | **FAIL** |
The criteria 1 and 3 of the prompt tuning (cheaper marker requests, fewer flags) belong to that change and do not apply. A marker request costs 31,998 tokens against 28,313 (+13 %).
R7 fails for the reason that S7 failed for the gazetteer tool: the description of the tool (five parameters), the prompt rule and the schema are sent with every model call, about 630 input tokens per call here (a station question has two model calls: +1,254).
This is the cost of one more tool; nothing in the answers got worse. The owner decides whether +9 % on every request is worth live feeds that the agent could not read at all. Ways to pay for it, none done here: shorten the descriptions of the older tools (the fire station tool is the longest), or turn on prompt caching of the system prompt and the tool definitions, which are the same on every call.
## After the merge
The secret `tak-cloudtak-feeds` of each Bedrock stack holds a placeholder. Until the operator runs `scripts/bedrock/create-cloudtak-feed-tokens.py` ([RUNBOOK-TEST-BEDROCK.md](../RUNBOOK-TEST-BEDROCK.md)) the tool answers "the CloudTAK feeds are not set up" and nothing else changes. After that, `check-runtime.py` asks the real runtime the first questions of `feed_questions.json` (no snapshot there: the answers are checked by reading them against the CloudTAK map).
