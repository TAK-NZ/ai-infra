# Fire station questions: from knowledge base search to a lookup of the directory
> **Status (2026-12-06): done. The lookup tool is in the agent.** The criteria below were fixed before the baseline was measured and before any agent code for the lookup existed (the first
> commit of this change contains only the criteria, the questions and the harness). All seven station criteria pass in both runs of the candidate. Four corrections were made on the way, each
> recorded under "Results", and none changed a criterion.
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
missed in the probe and 15 random ones), 10 markers (2 of the stations the search missed and 8 random ones), 2 phone numbers and 2 questions about stations that have no phone number (111 of the 660 stations have none), 3 addresses, 3 station types, 6 area lists (a territorial authority with 4 to 12 stations)
and 5 "nearest station to a town" questions. The seed is fixed. `prompt_eval.py run --set stations` runs them three times each with the real agent code against the knowledge base and Lambdas of Demo, and `report` checks the answers.
How an answer is checked: coordinates within 0.0005 degrees (about 50 m) of the directory; a marker is exactly one marker at those coordinates; phone as digits (a station without a number: the answer says so and gives no number that looks like one), address and type as text; an area list names at least three of the stations of that
authority and none of another authority; a nearest-station answer names the station of that town. Position is checked, not the source of the position: the place search is about 20 m from the directory for Invercargill, and that counts as right.
The baseline is the current code, measured twice (`stbase1`, `stbase2`) before the tool exists. The candidate is measured twice as well (`st1`, `st2`).
## Criteria
Compared with the mean of the two baselines for S7; S1 to S6 are absolute.
| # | Criterion | Pass |
|---|---|---|
| S1 | Coordinates questions answered with the right coordinates | At least 95 % of the runs |
| S2 | Markers placed at the right coordinates | At least 95 % of the runs |
| S3 | Phone (with and without a number), address and type questions answered right | At least 95 % of the runs |
| S4 | Area lists with at least three stations of that authority and none of another | At least 90 % of the runs |
| S5 | Nearest-station questions that name the station of that town | At least 95 % of the runs |
| S6 | Station markers with the fire station icon (`INF.01.FireStation.png`) | At least 90 % of the runs |
| S7 | Mean input tokens per station question | Not higher than the baseline mean |
No regression on the other questions, measured with the criteria 4 to 10 of [AGENT-PROMPT-TUNING.md](AGENT-PROMPT-TUNING.md) against its shipped prompt (`E` and `E2` as baselines, judged with the same evidence window):
quality scores, unnecessary refusals, the expected tool called in 36 of 36 runs, 9 of 9 valid markers, median time, answer length and the generic icon.
## Results
### Baseline: the code as shipped (`main`, prompt of PR #33), two runs of 51 questions, three times each
| label | coordinates | marker | phone | no phone | address | type | area | nearest | fire station icon | input tokens per question |
|---|---|---|---|---|---|---|---|---|---|---|
| stbase1 | 51/60 (85 %) | 25/30 | 5/6 | 6/6 | 9/9 | 9/9 | 12/18 | 15/15 | 30/30 | 18,721 |
| stbase2 | 51/60 (85 %) | 23/30 | 3/6 | 6/6 | 9/9 | 9/9 | 12/18 | 15/15 | 30/30 | 18,391 |
The failures are what the probe predicted. The agent answers "the knowledge base has no Koitiata fire station" or "no fire station called Redwood" for stations that are in the directory (Koitiata, Redwood, Oban), uses a place search that is
about 190 m off for a station marker (Pongaroa), and lists stations of the neighbouring area in an area list (Fairlie under Timaru District, Tauranga stations under Western Bay of Plenty).
### Candidate: the `find_fire_station` tool, two independent runs
| label | coordinates | marker | phone | no phone | address | type | area | nearest | fire station icon | input tokens per question |
|---|---|---|---|---|---|---|---|---|---|---|
| st1 | 60/60 | 30/30 | 6/6 | 6/6 | 9/9 | 9/9 | 18/18 | 15/15 | 30/30 | 12,824 |
| st2 | 60/60 | 30/30 | 6/6 | 6/6 | 9/9 | 9/9 | 18/18 | 15/15 | 30/30 | 12,825 |
| Criterion | st1 | st2 |
|---|---|---|
| S1 coordinates at least 95 % | pass (100 %, was 85 %) | pass |
| S2 markers at the right coordinates at least 95 % | pass (100 %, was 77 to 83 %) | pass |
| S3 phone, no phone, address, type at least 95 % | pass (30/30; the baselines had 29/30 and 27/30) | pass |
| S4 area lists at least 90 % | pass (100 %, was 67 %) | pass |
| S5 nearest-station answers at least 95 % | pass (15/15) | pass |
| S6 fire station icon at least 90 % | pass (30/30) | pass |
| S7 input tokens not higher than the baseline (18,556) | pass (12,824, -31 %) | pass (12,825) |
The two runs are independent (different timestamps, the answer text is identical in only 77 of 153 pairs). The model chose `find_fire_station` in all 306 runs and added one knowledge base search for the icon in the 60 marker runs.
### Regression on the other questions
The 37 knowledge base questions and the 12 tool questions, three runs each, the shipped code (`rb1`, `rb2`) against the lookup (`rc1`, `rc2`), same harness, same judge, judged with the results of the tools (below):
| label | flagged | correct | complete | grounded | unnecessary refusals | marker tokens | marker KB searches | generic icon | tool choice | valid markers | median s |
|---|---|---|---|---|---|---|---|---|---|---|---|
| rb1 (shipped) | 4/111 | 4.76 | 4.56 | 4.77 | 4 | 26,796 | 1.33 | 3/9 | 36/36 | 9/9 | 6.2 |
| rb2 (shipped) | 7/111 | 4.77 | 4.55 | 4.75 | 3 | 26,819 | 1.33 | 3/9 | 36/36 | 9/9 | 6.2 |
| rc1 (lookup) | 2/111 | 4.83 | 4.54 | 4.82 | 1 | 28,199 | 1.33 | 0/9 | 36/36 | 9/9 | 6.2 |
| rc2 (lookup) | 2/111 | 4.85 | 4.56 | 4.86 | 1 | 30,930 | 1.22 | 1/9 | 36/36 | 9/9 | 6.2 |
Criteria 4 to 10 of [AGENT-PROMPT-TUNING.md](AGENT-PROMPT-TUNING.md) pass for both runs. Criteria 1 to 3 of that document are the aims of the earlier change and do not apply here (criterion 1, marker cost at least 30 % lower, "fails" because the tokens rose by 5 % and 15 %).
**Marker cost went up a little**, from 26,800 to 28,200 and 30,900 input tokens: the prompt and the tool descriptions are longer, and a fire station marker now makes a tool call and an icon search. This is not covered by a criterion and is reported here.
### What was corrected on the way
1. **The area grader had two defects**, found by reading the failed baseline answers. An answer that names the district of the area (for example "Manawatu-Whanganui") was graded as naming the station Whanganui, and a street inside a record of the area (Thames Street) as
   naming the station Thames. The fix is one rule for every label (a name that appears in the labels or the records of the area is not another area's station), the saved answers of the baseline were graded again with it, and nothing was run against AWS for it. Area lists in the baseline went
   from 5/18 (original grader) to 12/18. The questions were not changed. Both fixes are committed before the candidate was measured.
2. **The first regression run was misleading and the judge was blind to tool results.** Judged with the knowledge base passages only, the lookup looked worse: groundedness 4.50 against 4.70, a flag rate of 9 %. The flagged answers named counts such as 45 Paid and 359 Volunteer stations, and "57 stations"
   in Canterbury, which the judge called invented. They are the real figures of the directory, which the judge never saw because the answers now came from the tool and not from passages. The judge had the same blind spot for every earlier answer that used `find_place` or `route_between`.
   The harness now records what each tool returned and gives it to the judge (`tool_results`, `--version v3`), and **both sides were run again** (`rb1`, `rb2`, `rc1`, `rc2`) with it. The numbers above are from those runs. The earlier rounds of AGENT-PROMPT-TUNING.md were judged without tool results.
3. **Two phone questions could not fail.** 111 of the 660 stations have no phone number (99 empty, 12 the text `null`), and the seeded sample asked about two of them (Drummond, Rawhiti). The expected text was empty, an empty string is
   inside every answer, so those questions passed whatever the agent said, and the first results reported phone numbers as 11/12, 9/12 and 12/12. Found while checking the data against its source. The questions were not changed. The grader now never accepts an empty expected
   text, and those two questions are checked as "the answer gives no number": a number shaped like a NZ phone number in the answer is an invented one. All four saved labels were graded again with this (nothing re-run). The honest figures are in the tables above: phone numbers that exist,
   5/6 and 3/6 for the baselines and 6/6 twice for the tool; stations without a number, 6/6 for all four labels (each said that there is none). The conclusion did not change.
4. **The Chatham Islands station has longitude -176.56**, outside a box that I wrote for New Zealand as a test. The data is right (the station is east of the 180th meridian) and the box and a distance test were corrected.
## Source of the directory, and a check against it
The question was whether fireandemergency.nz/find-a-station/ has an API, and whether the directory can be refreshed from it. Checked on 2026-12-06:
- **The page cannot be read by a program.** It sits behind Imperva Incapsula bot protection: a script request returns an empty shell with a challenge iframe. This was not worked around. FENZ does not document an API for the page.
- **FENZ publishes a station PDF** (`addresses-of-all-fire-stations-in-NZ.pdf`), but it is a scanned letter of 19 September 2018 (an Official Information Act reply) without a text layer. It is not a data source.
- **The FENZ ArcGIS Online organisation** (`dcVyucRsXCQAi3GL`) has a public feature service `StationLocator` with 632 stations, last edited 2019-10-30, in the old NZFS areas (`NZFSAreaNa`, `NZFSRegion`). It is older than our directory.
- **Eagle Technology's ArcGIS organisation** (`XTtANUDT8Va4DLwI`) hosts the public feature service `NZ_Base_Data_Fire_Station_Locations_2008` ("Fire Station Locations New Zealand", item `e5b44b6d9d92468aab479eed79aa353b`). Its description says the data is "an extract direct from the internal source of truth" of FENZ's
  Spatial Intelligence Team. It has 660 stations with the fields `StationCode`, `StationName`, `StationType`, `FENZDistrictName`, `FENZRegionName`, `PrimaryAddress`, `LocalityName`, `TerritorialAuthorityName`, `PhoneNumber`, `LastModified` and a point geometry, supports `Query`, and was last
  edited on 2026-07-17. The newest `LastModified` of a station is 2024-04-12. The description says that the layer is updated yearly.
- **Comparison with our file:** the 660 station codes are the same in both directions, and names, types, addresses with localities, authorities, districts, regions and coordinates (to 1e-6 degrees) are identical. The only differences were 12 stations with no phone number, where our file had the text `null`
  and the source an empty value. **Our directory is this layer as it stands, so there was nothing newer to add.** The 12 `null` values were made empty, like the other 99 stations without a number. This is the only change to the data.
- **Terms.** The layer is subject to Eagle Technology's Data Terms of Use (May 2026, v3): the data is provided "as is"; it remains the property of Eagle and the data provider; its use is only permitted in conjunction with ArcGIS software; it is not permitted, unless expressly agreed, to provide the data to third parties,
  to distribute it, or to use it in navigation systems or in applications used in high-risk circumstances; and references to copyrights must be reproduced. The layer credits "Fire & Emergency New Zealand, Eagle Technology".
  **Decision of the owners of the repository (2026-12-06): nothing changes about the licence.** The position is that the list of stations was obtained from the list that FENZ itself publishes
  (`https://www.fireandemergency.nz/assets/Documents/Files/addresses-of-all-fire-stations-in-NZ.pdf`, the attachment to OIA 2018-7056), and that Eagle presumably obtained its data the same way. What the PDF contains was checked on the first and last page of the table (pages 2 and 12 of 12), which have the same layout: a four-column table (Region, Area / Rural District, Station, Station Address)
  in the old NZFS regions and areas, scanned, 12 pages. It has no coordinates, phone numbers, station codes, station types, territorial authorities or current FENZ districts and regions. In `agent/data/fire_stations.txt` those fields are identical to the Eagle layer, so the PDF explains the names and
  addresses and not the rest. The note stays here so that the question can be answered if it is asked again. No script that fetches the layer has been added.
## Decision
`find_fire_station` and the directory (`agent/data/fire_stations.txt`, moved from `scripts/bedrock/`) go into the agent, and the prompt sends fire station questions and fire station markers to the tool. The knowledge base still holds a copy of the directory. It is not removed in this change.
## Limits
- The directory is a snapshot of the file (660 stations). A station added to FENZ's list needs a new `fire_stations.txt` and a deploy of the agent. The copy in the knowledge base is updated by the document sync, so the two can drift.
- Only fire stations. Other tabular documents (the NZ Gazetteer, `gaz_csv.csv`, 20 MB) are searched by meaning and have the same weakness for exact names. Not changed here.
