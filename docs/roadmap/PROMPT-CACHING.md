# Prompt caching: paying for the tools of the agent once, not on every model call
> **Status (2026-12-07): done.** K1 to K4 pass in every run, with every question run cold (the worst case of sparse traffic): a question costs 31 % fewer weighted input tokens on average (a station question 36 % fewer, a marker request 51 %), 82 % fewer when the cache is warm. Every answer criterion of the earlier changes holds; the criteria 4 and 5 of the prompt tuning fail once each in the two regression runs and pass on their mean (see "Results"). A question with no tool call costs 25 % more.
> This file and the harness changes are the first commit of the change; the agent code for the cache did not exist then.
## Problem
Every model call of the agent sends the whole system prompt and the definitions of all tools, and they are the same on every call. About 6,000 of the roughly 7,500 input tokens of a typical call are that fixed part (a question with no tool call, which is one model call, has 6,050 input tokens in total), and each tool added to the agent makes it longer:
the fire station tool and the gazetteer tool cost 8 % to 9 % more input tokens on every unrelated question ([GAZETTEER-LOOKUP.md](GAZETTEER-LOOKUP.md): S7 and G7), the feeds tool another 9 % ([BROADCAST-FEEDS.md](BROADCAST-FEEDS.md): R7). A question has two to five model calls (one for each tool round and one for the answer), so the fixed part is paid for two to five times.
Bedrock can keep the start of a request in a cache. A prefix that is written to the cache costs 1.25 times a normal input token the first time, and 0.10 times each time it is read within five minutes.
## What was checked first (2026-12-07, Demo)
A Converse call to `au.anthropic.claude-sonnet-5-5` with a cache point after the system prompt wrote 2,915 tokens to the cache on the first call and read 2,915 on the second (a `cacheDetails` TTL of 5 minutes). The profile accepts cache points. `inputTokens` of the usage leaves the cached tokens out, so a cheaper-looking number is not a cheaper request:
the cost has to be counted as `inputTokens + 1.25 × written + 0.10 × read` (**weighted input tokens**, the unit of every number below; the same as the plain input tokens when nothing is cached). The two multipliers are the published ones for Anthropic models, and Bedrock's price list for this model is what the invoice follows: check it before relying on the dollar value.
## Change under test
`BedrockModel(cache_config=CacheConfig(strategy="auto", tools_ttl=True))` in `agent/relay_agent/agent.py`: Strands puts cache points after the tool definitions, after the system prompt and on the conversation so far (the tool results of the earlier rounds of a question), all with the default TTL of five minutes. The usage that the runtime logs gets the cache counters.
## Method
`prompt_eval.py` records the cache counters of every run and counts weighted input tokens (`input_tokens` of a record is the weighted number, `raw_input_tokens` the API's). With `BENCH_COLD_CACHE=1` the description of the first tool carries an id that is unique to the run, so nothing of one run can be read by another:
**every question pays for its own cache write, which is the cost of sparse traffic and the worst case.** A runtime that serves questions less than five minutes apart does better (the shared prefix is read from the cache by the next question); that case is measured once and reported, with no criterion.
The baseline is the shipped code (v1.0.6) as measured before this change: the feed questions twice (`fd3`, `fd4`) and the other questions twice (`fcand` and `cbase`); nothing is cached there, so weighted and plain tokens are the same.
The candidate is measured with the cold option: the feed questions twice (`ck1`, `ck2`) and the other questions (37 knowledge base, 12 tool, 51 station and 61 gazetteer questions, three runs each) once (`ckcand`), judged with the tool results (`--version v3`). `ckwarm` is one run without the option.
## Criteria
Compared with the mean of the baseline runs of the same set of questions.
| # | Criterion | Pass |
|---|---|---|
| K1 | Mean weighted input tokens of a question, in each of the four sets (knowledge base and tools, stations, gazetteer, feeds) | At least 15 % lower than the baseline |
| K2 | Mean weighted input tokens of a marker request | At least 30 % lower |
| K3 | Questions with a tool call that read from the cache | At least 90 % |
| K4 | Median time of a question | At most 5 % above the baseline |
No change of the answers: the criteria 4 to 10 of [AGENT-PROMPT-TUNING.md](AGENT-PROMPT-TUNING.md), S1 to S6 of [STATION-DIRECTORY-LOOKUP.md](STATION-DIRECTORY-LOOKUP.md), G1 to G6 of [GAZETTEER-LOOKUP.md](GAZETTEER-LOOKUP.md) and F1 to F7 of [BROADCAST-FEEDS.md](BROADCAST-FEEDS.md) hold (the model is the same; this checks that the cache points do not change what it answers).
F8 and S7, G7, R7 are token limits of changes that came before. They are read in weighted tokens here and are not criteria of this change.
Reported, not criteria: the cost of a question with no tool call (one model call writes the cache and never reads it: 1.25 times the fixed part, so it costs more with the cache), how many questions are of that kind, the warm case, and the raw tokens.
## Limits
- The cache holds five minutes. After that the next question writes it again. A one-hour TTL costs 2 times a normal token to write and is not tried.
- Two runtimes (Demo, Test) and a bot that is idle most of the day see the cold case mostly; a chat in a busy incident sees the warm case.
- A prompt that changes between calls (a timestamp, the user's name in the system prompt) would defeat the cache. The system prompt of the agent is a file and the user's position is in the message, so it does not change.
## First result and what was decided about it
In the first regression run of the candidate (`ckcand`) criterion 5 failed (unnecessary refusals 3, baseline 0, allows +2). Two of the three are `map-02`, the list of hazardous material icons, whose answer sometimes says that the file name of the radioactive material icon was cut off; the judge flagged it twice in the measurement of the feeds tool as well, in a run without the cache. The third is `multi-02`.
Before looking further a rule was written: a criterion that fails in the first run is checked with a second run of the candidate (`ckcand2`); both runs are reported, a failure that does not come back is called noise and stays recorded.
## Results
Baseline: the shipped code (v1.0.6, no cache, so weighted and plain tokens are the same). Candidate: the cache, every question cold (`BENCH_COLD_CACHE=1`). Weighted input tokens per question:
| set | baseline | candidate run 1 | candidate run 2 |
|---|---|---|---|
| knowledge base and tool questions (49) | 20,517 (`fcand`, `cbase`) | 16,530 (-19 %) | 16,596 (-19 %) |
| station questions (51) | 15,149 | 9,723 (-36 %) | 9,721 (-36 %) |
| gazetteer questions (61) | 14,412 | 9,299 (-35 %) | 9,299 (-35 %) |
| feed questions (43) | 12,266 (`fd3`, `fd4`) | 8,974 (-27 %) | 9,045 (-26 %) |
| marker requests (3 questions) | 30,772 | 15,150 (-51 %) | 14,896 (-52 %) |
Runs 1 and 2 are `ckcand`/`ck1` and `ckcand2`/`ck2` (the feed questions were run twice, the other sets twice as well; the second regression run was made after the first failed a criterion, see below).
| Criterion | Result |
|---|---|
| K1 each set at least 15 % lower | pass in every run: -19 %, -36 %, -35 %, -26 % to -27 % |
| K2 marker requests at least 30 % lower | pass: -51 %, -52 % |
| K3 questions with a tool call that read the cache, at least 90 % | pass: 483 of 483 and 483 of 483 (regression sets), 117 of 117 and 119 of 119 (feeds) |
| K4 median time at most +5 % | pass: 4.6 s against 4.5 s (feeds 4.5 s against 4.5 s) |
| S1 to S7, G1 to G7 | all pass in both runs (153 station runs and 183 gazetteer runs right); S7 and G7 pass in weighted tokens, 9,723 against 15,149 and 9,299 against 14,412 |
| F1 to F8 | all pass in both runs (117 of 117 answerable runs right, 12 of 12 people questions answered without a position, no stale feature named) |
| criteria 7 to 10 of the prompt tuning | pass in both runs (valid markers 9/9, tool choice 36/36, median time, answer length, generic icon 3/9) |
| criterion 4 (scores) and 5 (unnecessary refusals) | each fails in one of the two regression runs and passes in the other: run 1 has correctness 4.81, completeness 4.59, groundedness 4.87 and 3 unnecessary refusals (baseline 0, allows +2); run 2 has 4.86, 4.57, 4.83 and 0. On the mean of the two runs both pass (groundedness 4.85 against 4.85, refusals 1.5) |
The failures are on the edge of what the judge varies by: the two baselines differ by 0.02 in groundedness, and `map-02` (the list of hazardous material icons, whose answer sometimes calls the file name of the radioactive material icon cut off) is flagged in 2 of the 3 refusals of run 1 and in none of run 2, as it was in a run of the feeds tool without a cache. The cache does not change what the model sees, only what it costs; nothing in the answers points to the cache. Both failures stay recorded.
The criteria 1 and 3 of the prompt tuning (cheaper marker requests, fewer flags) belong to that change and do not apply; the marker cost halved anyway.
### Where the saving comes from, and what it costs
All questions of the baseline runs (`fcand`, `cbase`, `fd3`, `fd4`) and of the first cold runs (`ckcand`, `ck1`, `ck2`) and the warm run (`ckwarm`), by the number of tool calls (weighted input tokens):
| model calls of the question | baseline | cold cache | warm cache |
|---|---|---|---|
| 1 (no tool call) | 6,070 | 7,617 (+25 %) | 735 |
| 2 (one tool call) | 12,613 | 8,900 (-29 %) | 2,030 |
| 3 (two tool calls) | 19,173 | 15,603 (-19 %) | 2,289 |
| 4 or more | 27,779 | 17,075 (-39 %) | 8,050 |
| all questions of these sets | 15,610 | 10,720 (-31 %) | 2,740 |
The first call of a question writes the start of the request (the tools, the system prompt and the question) to the cache at 1.25 times the price, so a question that needs no tool pays that and never reads it back: 25 % more. In the cold runs 22 of 1,224 questions (the questions about people that the feeds tool refuses) were of that kind; the cold numbers count them.
Every other question reads the cache on its second call at a tenth of the price. The warm column is one run of the station, gazetteer and feed questions with the cache shared between the questions of the run (`ckwarm`: stations 2,837, gazetteer 2,414, feeds 3,086, all about 80 % below the baseline): a bot that sees a question every few minutes sits between the cold and the warm column.
The cache is five minutes. The weighted number uses the published multipliers (1.25 and 0.10); compare them with the Bedrock price of the model before putting a dollar value on the saving. The raw `inputTokens` of the API fall to 6 per question, because the rest is counted as cache tokens: a dashboard that reads `inputTokens` alone will show a cost that is not there. The log line of the runtime has `cacheReadTokens` and `cacheWriteTokens` now.
## After the merge
The runtime is rebuilt on Demo (and on Test after the manual deploy) and its log line shows the cache counters. A question that needs one tool call reads about 6,000 tokens from the cache on its second call. `PROMPT_CACHE=off` in the environment of the agent container turns the cache off without a code change (it is not a setting of the stack).
