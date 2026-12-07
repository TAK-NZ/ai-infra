# Prompt caching: paying for the tools of the agent once, not on every model call
> **Status (2026-12-07): criteria fixed, baseline not yet measured.** This file and the harness changes are the first commit of the change. The agent code for the cache is not written yet.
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
Not written yet.
