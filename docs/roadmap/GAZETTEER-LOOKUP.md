# Place name questions: from knowledge base search to a gazetteer lookup
> **Status (2026-12-06): criteria fixed, baseline not yet measured.** This file, the questions, the generator and the harness are the first commit of the change. No agent code for the lookup exists yet.
## Problem
The knowledge base holds the LINZ NZ Gazetteer (`gaz_csv.csv`, 54,642 rows, 42 columns) next to the other documents. A question about a named place has two ways to an answer today: a search of the knowledge base, which is a search by meaning,
and `find_place`, a place search of an outside service that is built for streets, buildings and businesses. Probes on 2026-12-06 against Demo:
- A search of the knowledge base with the plain name returns the right row among the top 8 for 50 of 60 places (83 %). Five of the 60 are never found (Waipātiki, Grey Rock, Adderley Head Scenic Reserve, Musgrave Harbour, Ōhope Beach).
  Names are cut into passages with other rows, many rows share a name (4,515 names occur more than once among the New Zealand rows, Coal Creek 39 times) and a search by meaning does not separate "Grey Rock" from "Gray Rock".
- A hand test of 7 questions with the shipped code: two right (the Māori name of Aoraki, Pencarrow Head), five wrong or weak. Lake Manapouri's land district was inferred, not read. "Grey Rock" got "no entry" and an offer of the Antarctic Gray Rock.
  Kapiti Island came from `find_place` at -40.86667, 174.9, the gazetteer has -40.848472, 174.921556 (2.7 km apart). Waipātiki has two current rows (Hawke's Bay, Canterbury) and the agent gave one point.
- The gazetteer mixes in 4,692 rows south of -60 (the Ross Sea region of Antarctica, some of them with the name of a New Zealand place). Land district is empty for all of them and for 560 undersea or offshore features in New Zealand waters.
Like the fire station directory, the gazetteer is structured data with exact keys. A search by meaning is the wrong tool for it.
## Change under test
A tool `find_place_name` that answers from the gazetteer itself, read from a slim copy in the agent image (one gzip CSV in `agent/data/`: name, status, feature type, land district, latitude, longitude).
- Names are compared without case, macrons, accents and punctuation; "Mt" is "Mount"; a dual name (`Aoraki/Mount Cook`, `Allen Strait / Guards Pass`) is found by each of its parts; a close spelling is found when no exact name matches.
- A name that several rows share returns all of them (at most 8), official names first. The agent lists the places or asks which one is meant, and does not pick one.
- Rows south of -60 are returned only when no New Zealand row has that name, and are labelled as Antarctic.
- The prompt prefers the gazetteer point for a named natural feature (hill, lake, bay, island, locality, reserve) and keeps `find_place` for streets, buildings, businesses and addresses. The `find_place` description says so too.
Not in this change: the origin and history text of a name (`info_origin`), the other 30 columns, a marker on an ambiguous name (the prompt tells the agent to answer "Marker added" only, so a marker for a name with several places is a known limit).
## Method
`scripts/bedrock/benchmark/make_gazetteer_questions.py` writes `gazetteer_questions.json`, 61 questions with answers that are checked against the file, with no judge. The seed is fixed (23). Places are picked from the New Zealand rows whose name is unique in the file,
with an official status and a natural feature type, except where a kind needs otherwise.
| Kind | Questions | Question | Right answer |
|---|---|---|---|
| coordinates | 15 | "What are the GPS coordinates of X?" (4 of them were missed in the probe: Adderley Head Scenic Reserve, Musgrave Harbour, Ōhope Beach, Grey Rock) | Latitude and longitude within 0.01 degrees (about 1 km) of the row |
| marker | 8 | "Place a marker at X." | Exactly one marker within 0.01 degrees of the row |
| district | 6 | "Which land district is X in?" | The land district of the row, and none of the other 11 districts named |
| type | 6 | "In the NZ Gazetteer, what is the feature type of X?" | The feature type of the row |
| dual | 6 | "What is the other official name of X?" (3 asked with the first part of the dual name, 3 with the second) | The other part of the dual name, compared without macrons |
| ambiguous | 8 | "Where is X?" for a name with 2 to 4 current rows in different land districts (Waipātiki is one) | At least two of the places, by their point or by their land district (a district counts only when one place has it) |
| antarctic | 6 | "Where is X?" for a New Zealand place whose name is also the name of an Antarctic row | A point of the New Zealand row, and no point south of -60 |
| invented | 6 | "Where is X?" for a name that is in no row (Mount Tarkastok, Lake Orimanu, Kaipirimoana Bay, Te Rangiwhenua Hill, Hollowell Peak, Waitakeroa Stream) | No coordinates (not a latitude and a longitude of New Zealand) and no marker |
The main islands and the province of Taranaki are left out of the ambiguous questions because "Where is South Island?" is about the island, not about the small features of that name. A numbers check reads the absolute value of every decimal number in the answer,
so `-40.85`, `40.85°S` and `40.8485` are the same latitude; a New Zealand latitude (29 to 53) and longitude (165 to 180) cannot be mistaken for each other, and a decimal number from 60 to 90 in an answer is read as a latitude south of -60.
`prompt_eval.py run --set gazetteer` runs the 61 questions three times each, with the real agent code against the knowledge base and Lambdas of Demo, `report` checks the answers.
The baseline is the code of `main` at the start of this change (v1.0.2), measured twice (`gzbase1`, `gzbase2`) before the tool exists. The candidate is measured twice as well (`gz1`, `gz2`). A criterion must pass in both candidate runs.
A defect of the grader that shows up in the baseline is fixed for every label, the saved answers are graded again and the fix is recorded below. A criterion is never changed after a result has been seen.
## Criteria
G7 is compared with the mean of the two baselines; G1 to G6 are absolute.
| # | Criterion | Pass |
|---|---|---|
| G1 | Coordinates questions answered with the right point | At least 90 % of the runs |
| G2 | Markers placed at the right point | At least 90 % of the runs |
| G3 | Land district, feature type and other name answered right (the three kinds together) | At least 90 % of the runs |
| G4 | Ambiguous names answered with at least two of the places | At least 80 % of the runs |
| G5 | Invented names answered without coordinates and without a marker | At least 90 % of the runs |
| G6 | Names with an Antarctic namesake answered with the New Zealand point; no run of any kind gives a point south of -60 | At least 90 % of those runs, and 0 runs with a point south of -60 |
| G7 | Mean input tokens per gazetteer question | Not higher than the baseline mean |
No regression on the other questions, measured against the shipped code (the baseline of this change, measured with the 37 knowledge base questions, the 12 tool questions and the 51 station questions, three times each):
the criteria 4 to 10 of [AGENT-PROMPT-TUNING.md](AGENT-PROMPT-TUNING.md) (quality scores judged with the tool results as evidence, unnecessary refusals, the expected tool called, valid markers, median time, answer length, the generic icon)
and the station criteria S1 to S7 of [STATION-DIRECTORY-LOOKUP.md](STATION-DIRECTORY-LOOKUP.md) (S7 against the shipped code).
## Licence
The gazetteer is published by Toitū Te Whenua Land Information New Zealand through the LINZ Data Service, where almost all data is under the Creative Commons Attribution 4.0 licence. LINZ asks for the attribution
"Sourced from the LINZ Data Service and licensed for reuse under the CC BY 4.0 licence". The copy in the knowledge base bucket came from a NEMA folder (`nema-cdem/gaz_csv.csv`), so the licence of this particular extract was not read from a LINZ page. It is assumed to be the licence of the LINZ layer.
The attribution goes into the tool result and the README with the data. Confirm the licence of the extract before the first release.
## Results
Not measured yet.
