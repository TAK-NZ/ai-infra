# Place name questions: from knowledge base search to a gazetteer lookup
> **Status (2026-12-06): done, with one criterion failed and recorded.** The criteria, the questions, the generator and the harness are the first commit of the change; no agent code for the lookup existed then.
> G1 to G7 pass in both runs of both rounds. The regression criteria 4 to 10 and S1 to S6 pass in round 2; S7 (input tokens per station question not higher than the shipped code) fails by 8 %, the fixed cost of a new tool and its prompt text on every request. Round 1 failed criterion 4 by 0.01 and S7 by 15 %.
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
The attribution goes into the tool result and the README with the data. The owner confirmed on 2026-12-07 that the licence covers the extract.
## Results
### Baseline: the code as shipped (`main`, v1.0.2), two runs of 61 questions, three times each
| label | coordinates | marker | district | type | dual | ambiguous | Antarctic namesake | invented | runs with a point south of -60 | input tokens per question |
|---|---|---|---|---|---|---|---|---|---|---|
| gzbase1 | 33/45 | 17/24 | 15/18 | 18/18 | 18/18 | 1/24 | 13/18 | 3/18 | 8 | 15,776 |
| gzbase2 | 32/45 | 17/24 | 14/18 | 18/18 | 18/18 | 4/24 | 13/18 | 5/18 | 10 | 15,831 |
The failures are what the probe predicted, and no grader defect was found when the failed answers were read. `find_place` gives a point of a hill, a pass or a reserve that is 1 to 120 km from the gazetteer row (Menace Gap 1.4 km, Raukawa Scenic Reserve 120 km, the marker of Waewaepā Range 11 km),
and a point of the street or business with the same name for some reserves. "Grey Rock" gets "no entry" and the Antarctic Gray Rock. A search of the knowledge base reads the land district of "Bannister Basin" for "Bannister". A name that several places share is answered with one point (1/24 and 4/24).
Questions about names that are in no row get a point 7 times in 9: `find_place` returns a bay of Waiheke Island for "Kaipirimoana Bay", and the agent lists similar names from the knowledge base with their coordinates (which counts as failed: the criterion is no coordinates).
Feature type and other name questions are answered right 36/36 by a search of the knowledge base: the row is found when the question quotes the name and asks for a field.
### Round 1 of the candidate: the tool `find_place_name`, two independent runs
Prompt and tool text in `results/prompts/gazetteer_A.*` (not in git). The answer text is identical in 51 of 183 pairs of the two runs.
| label | coordinates | marker | district | type | dual | ambiguous | Antarctic namesake | invented | runs with a point south of -60 | input tokens per question |
|---|---|---|---|---|---|---|---|---|---|---|
| gz1 | 45/45 | 24/24 | 18/18 | 18/18 | 18/18 | 24/24 | 18/18 | 18/18 | 0 | 14,103 |
| gz2 | 45/45 | 24/24 | 18/18 | 18/18 | 18/18 | 24/24 | 18/18 | 18/18 | 0 | 14,104 |
G1 to G7 pass in both runs. Tokens per gazetteer question fall 11 % (15,803 to 14,104) because the agent no longer searches the knowledge base (0.80 searches per question before, 0.13 after).
Regression on the other questions (37 knowledge base questions, 12 tool questions, 51 station questions, three times each, judged with the tool results, `--version v3`), candidate `cand` against one run of the shipped code `ship`:
| | ship | cand |
|---|---|---|
| flagged by the judge | 2 of 111 | 3 of 111 |
| correctness, completeness, groundedness | 4.83, 4.50, 4.85 | 4.86, 4.60, 4.84 |
| unnecessary refusals, tool choice, valid markers, generic icon | 0, 36/36, 9/9, 3/9 | 0, 36/36, 9/9, 3/9 |
| median seconds | 5.6 | 6.1 |
| station questions right (all kinds) | 153/153 | 153/153 |
| input tokens per station question | 12,825 | 14,744 (+15 %) |
| input tokens per marker request of the tool set | 25,902 | 33,532 (+29 %) |
Criterion 4 fails by 0.01 (groundedness 4.84 against 4.85, one run against one run), S7 fails (+1,919 tokens per station question), and the criteria 5 to 10 and S1 to S6 pass. Two causes:
- The new tool and the new prompt text are sent with every request: about 870 input tokens per model call (a station question costs 10,168 tokens before and 11,914 after, for the same two model calls).
- "Drop a hazard marker at Manapouri Airport" now calls `find_place_name` as well as `find_place` in all three runs, and in one run seven tools and 66,709 tokens: the prompt says "natural feature or locality" and the model tries the gazetteer for an airport.
### Round 2: shorter text, airports named
Changes made after seeing round 1, before any round 2 run: the tool description and the prompt text are about half as long, and the prompt and the `find_place` description say that streets, buildings, businesses, airports and addresses go to `find_place`.
Rules for round 2, written before its runs: the criteria are the same. The regression compares the candidate with the mean of two shipped runs (`ship`, `ship2`) because one run against one run put a 0.01 difference of one score into a failure.
S7 is applied as written: any text added to the prompt and any tool added to the agent cost input tokens on every question, so S7 is expected to fail by the cost of the added text, and its size is reported for the owner to accept or not.
### Round 2 of the candidate: the shorter text, two independent runs
| label | coordinates | marker | district | type | dual | ambiguous | Antarctic namesake | invented | runs with a point south of -60 | input tokens per question |
|---|---|---|---|---|---|---|---|---|---|---|
| gzB1 | 45/45 | 24/24 | 18/18 | 18/18 | 18/18 | 24/24 | 18/18 | 18/18 | 0 | 13,257 |
| gzB2 | 45/45 | 24/24 | 18/18 | 18/18 | 18/18 | 24/24 | 18/18 | 18/18 | 0 | 13,257 |
| Criterion | gzB1 | gzB2 |
|---|---|---|
| G1 coordinates at least 90 % | pass (100 %, was 72 %) | pass |
| G2 markers at least 90 % | pass (100 %, was 71 %) | pass |
| G3 land district, feature type, other name at least 90 % | pass (54/54, was 94 %) | pass |
| G4 ambiguous names with at least two places, at least 80 % | pass (24/24, was 10 %) | pass |
| G5 invented names without coordinates, at least 90 % | pass (18/18, was 22 %) | pass |
| G6 Antarctic namesakes at least 90 %, no point south of -60 | pass (18/18, 0 runs, was 72 % and 18 runs) | pass |
| G7 input tokens per gazetteer question not higher than 15,803 | pass (13,257, -16 %) | pass |
The model called `find_place_name` in all 732 gazetteer runs of the four candidate runs, answered every marker request with one gazetteer call, one icon search and the marker (24 of 24 in each run), and called `find_place` once in 732 runs (never for an invented name).
Regression on the other questions, `candB` against the mean of `ship` and `ship2` (the two shipped runs differ by 0.05 in correctness, 0.09 in completeness, and by 4,200 tokens per marker request, because "Manapouri Airport" costs 31,700 to 60,000 tokens depending on how often the model calls `find_place` again):
| Criterion | candB | shipped (mean) | |
|---|---|---|---|
| 4 correctness, completeness, groundedness | 4.85, 4.59, 4.86 | 4.86, 4.55, 4.86 | pass |
| 5 unnecessary refusals (allows +2) | 2 | 0 | pass: both runs of `map-02`, the list of hazardous material icons, a question that does not touch place names; the judge says the answer wrongly calls the radioactive material file name cut off |
| 6 expected tool called | 36/36 | | pass |
| 7 valid markers | 9/9 | | pass |
| 8 median seconds (allows +10 %) | 6.1 | 5.6 | pass (+9 %; the second shipped run and the first round 2 runs shared the minutes, so times have some noise) |
| 9 knowledge base answer length (allows +10 %) | 889 | 877 | pass |
| 10 markers with the generic icon (allows +1) | 3/9 | 3/9 | pass |
| S1 to S6 | all 153 station runs right, 30/30 station icons | the same | pass |
| S7 input tokens per station question | 13,895 | 12,825 | **FAIL, +1,070 (+8 %)** |
The criteria 1 to 3 of the prompt tuning (cheaper marker requests, fewer flags) are improvement criteria of that change and do not apply here. The flag rate is 2 of 111 in all three labels.
S7 fails because the description of the new tool and the new prompt text are sent with every request: about 500 input tokens per model call. A station question has two model calls (+1,070), a marker request three (22,488 to 23,952 tokens for the Wellington Railway Station, +6.5 %).
The same cost is paid by every question that does not concern a place name. Gazetteer questions are cheaper by 16 % because they no longer search the knowledge base. Round 1, with the longer text, cost about 870 tokens per call. Whether 500 tokens per call (about 8 % of a station question) is worth the difference in answers on place names is for the owner to decide before the change is released.
## Limits
- A marker for a name that several places share (a stream called Coal Creek) is not measured: the prompt says to answer "Marker added" only, and the tool result lists every place, so the model picks one without telling the user which. The ambiguous questions ask "Where is X?" only.
- The gazetteer copy is a file in the image. A new version of `gaz_csv.csv` needs `make-gazetteer-data.py`, a new image and the benchmark again.
- `info_origin` (the history and meaning of a name) and the other 30 columns are not in the copy. A question about the origin of a name still goes to the knowledge base, which holds the full file.
- The close-spelling list gives names and no positions, so a misspelled name costs the user a second question. It was chosen so that an invented name never gets a position.
- Questions that quote the name and ask for a land district, a feature type or the other name of a dual name were answered right 36/36 by the knowledge base before the tool. They are in the set to catch a regression and do not show an improvement.
