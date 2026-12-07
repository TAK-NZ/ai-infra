# Live feeds of the broadcast channels: a CloudTAK tool for the agent (issue #4)
> **Status (2026-12-07): criteria fixed, baseline not yet measured.** This file, the snapshot script, the questions, the generator and the harness are the first commit of the change. No agent or Lambda code for the tool exists yet.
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
A tool `query_broadcast_feeds(feed, lat, lon, radius_km, filter_text)` and a Lambda behind it (`lambda/cloudtak-feeds`, like the GeoJSON and ArcGIS Lambdas), with a Secrets Manager secret that holds the CloudTAK URL and an API token (placeholders at first, set by the operator, as for ArcGIS).
- It reads the connection of the feed from CloudTAK (`/api/connection/<id>/feature`, all pages), keeps the live features (stale time after now) and, for the polygon feeds, the polygons.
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
The Lambda needs a CloudTAK API token. A token of a CloudTAK profile reads every connection that profile may read, so the secret should hold the token of a dedicated profile, not an administrator's; whatever the token can read, the Lambda serves only the seven feeds of its table.
CloudTAK checks a connection against the owner and the agency of the token. Layer tokens are limited to one layer; the tool needs seven connections, which is why it takes a profile token. This is the one place where the scope depends on how the operator creates the token.
## Limits
- A feed can stop (Demo had no live emergency alert and no live fire detection at the time of the snapshot). The tool reports live features only, so a feed that stopped shows as a feed with no live feature, and the time of the newest feature is given.
- No history and no tracks: the tool answers what is live now.
- No contacts and no other channels.
## Results
Not measured yet.
