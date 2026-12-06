# Fire station questions: from knowledge base search to a lookup of the directory
> **Status (2026-12-06): in progress.** The criteria below were fixed before the baseline was measured and before any agent code for the lookup existed (the commit of
> this file contains only the criteria, the questions and the harness). A failed criterion is recorded and the change is revised for a stated reason; the criteria are not edited.
## Problem
`agent/system_prompt.txt` was tuned for cost and wording ([AGENT-PROMPT-TUNING.md](AGENT-PROMPT-TUNING.md)). The flags that remained after that were on a few questions in every variant, and
the one that stood out is `geo-02`: the agent says the knowledge base has no Invercargill fire station although the entry exists. A probe of the knowledge base on 2026-12-06 found why:
- The directory (`fire_stations.txt`, 660 stations, 7 fields each) is cut into passages of about 300 tokens that hold 3 to 5 stations. Records are cut in two: a passage can start with the
  phone and coordinates of the previous station and carry the next station's header, so coordinates sit next to the wrong name.
- A search for "`<station>` fire station coordinates" with 8 results returns the complete entry of that station for 52 to 57 of 80 stations (65 % to 71 %), and 62 of 80 with 15 results and 65 of 80 with 25. Similar names
  compete (Kaiwaka and Kawakawa Bay, Waimate and Waitemata, National Park and Cook National Park).
- The prompt cannot fix this: the passage does not reach the model. A station directory is structured data with exact keys (name, town, district, authority, type), which a search by meaning is the wrong tool for.
## Change under test
A tool `find_fire_station` that answers from the directory itself: by station name (exact, then close), by town or locality, by territorial authority or FENZ district, by type, and the nearest stations to a point.
The directory file moves from `scripts/bedrock/` to `agent/data/fire_stations.txt`, so the agent image carries the same text the knowledge base was made from. The tool is described to the model, and the prompt sends station
questions and station markers to it instead of the knowledge base.
## Method
`scripts/bedrock/benchmark/make_station_questions.py` writes `station_questions.json`, 51 questions with answers that are checked against the directory file, with no judge: 20 coordinates (the 5 stations that the search
missed in the probe and 15 random ones), 10 markers (2 of the stations the search missed and 8 random ones), 4 phone numbers, 3 addresses, 3 station types, 6 area lists (a territorial authority with 4 to 12 stations)
and 5 "nearest station to a town" questions. The seed is fixed. `prompt_eval.py run --set stations` runs them three times each with the real agent code against the knowledge base and Lambdas of Demo, and `report` checks the answers.
How an answer is checked: coordinates within 0.0005 degrees (about 50 m) of the directory; a marker is exactly one marker at those coordinates; phone as digits, address and type as text; an area list names at least three of the stations of that
authority and none of another authority; a nearest-station answer names the station of that town. Position is checked, not the source of the position: the place search is about 20 m from the directory for Invercargill, and that counts as right.
The baseline is the current code, measured twice (`stbase1`, `stbase2`) before the tool exists. The candidate is measured twice as well (`st1`, `st2`).
## Criteria
Compared with the mean of the two baselines for S7; S1 to S6 are absolute.
| # | Criterion | Pass |
|---|---|---|
| S1 | Coordinates questions answered with the right coordinates | At least 95 % of the runs |
| S2 | Markers placed at the right coordinates | At least 95 % of the runs |
| S3 | Phone, address and type questions answered right | At least 95 % of the runs |
| S4 | Area lists with at least three stations of that authority and none of another | At least 90 % of the runs |
| S5 | Nearest-station questions that name the station of that town | At least 95 % of the runs |
| S6 | Station markers with the fire station icon (`INF.01.FireStation.png`) | At least 90 % of the runs |
| S7 | Mean input tokens per station question | Not higher than the baseline mean |
No regression on the other questions, measured with the criteria 4 to 10 of [AGENT-PROMPT-TUNING.md](AGENT-PROMPT-TUNING.md) against its shipped prompt (`E` and `E2` as baselines, judged with the same evidence window):
quality scores, unnecessary refusals, the expected tool called in 36 of 36 runs, 9 of 9 valid markers, median time, answer length and the generic icon.
## Results
Not measured yet.
