# Tuning the RELAY system prompt: cost of marker requests and unsupported claims
> **Status (2026-12-06): done, candidate E is the prompt of `agent/system_prompt.txt`.** The criteria below were fixed before the first measurement, as for the
> AgentCore migration ([AGENTCORE-MIGRATION.md](AGENTCORE-MIGRATION.md)). Criterion 10 was added after round 1 and the judging was changed after round 2; both are
> recorded under "Results". E passes 9 of 10 criteria twice; criterion 3 (flag rate) fails both times and is explained below. The criteria are not edited.
## Problem
The comparison of Classic and AgentCore on Test (2026-12-06) showed two things that both agents shared, so they come from the prompt and not from the runtime:
- A marker request makes 4 to 7 tool calls and uses 36,000 to 92,000 input tokens. The prompt tells the model to search the knowledge base for the
  icon, then for the exact coordinates of the place, and only then to call `find_place`. The same request needs 8,600 to 9,500 tokens when it asks for a route.
- The judge flagged 61 of 111 AgentCore answers (55 %) as containing a claim the evidence does not support. **This number was wrong.** It came from a judging that compared the
  answers with a fixed pack of ten passages and not with the passages each run retrieved. With the judge seeing what the agent saw (and, after round 2, all of it), the unchanged
  prompt is flagged on 4 to 7 % of the answers. See "Results".
## Method
`scripts/bedrock/benchmark/prompt_eval.py` runs the real agent code (`agent/relay_agent`, Strands) on the developer machine, with any prompt file, against
the knowledge base and tool Lambdas of Demo. Nothing is deployed. A run records the answer, the tools, the tokens, the time and the passages that
run retrieved. The judge is the one of the model benchmark (`benchmark.py`: Opus 5.5, the same rubric and answer keys), and it sees the passages
each run retrieved plus the shared evidence pack (60 passages of 1,600 characters from round 2 on; 20 passages of 1,200 characters in round 1, which was too small, see "Results"). The earlier judging saw only the shared pack, so the baseline is measured again with this harness.
Sets: the 37 knowledge base questions of `questions.json` and the 12 tool questions of `runtime_questions.json` (route, live data, place, three marker
requests), three runs of each. Temperature is 1.0, so a run varies. The baseline is measured twice (labels `base1`, `base2`) to show how much.
## Candidates
- **A, marker rule.** One knowledge base search for the icon, and `find_place` for the coordinates, together. The knowledge base is used for coordinates only
  when the place is a fire station or another facility of the station directory.
- **B, grounding rules.** The list of "authoritative sources" no longer claims documents the knowledge base lacks. When the knowledge base has no answer
  the agent says so in one line and names no organisation, handbook or website that is not in the passages. Codes, icon file names, section numbers and
  figures are quoted from the passages or left out. "Consult [source]" goes.
- **C = A + B**, measured on everything. This was the planned candidate for `agent/system_prompt.txt`.
- **D** (round 2) = C with a marker flow built from the traces of round 1 (see "Results"), and two more grounding rules.
- **E** (round 3) = D without those two grounding rules. This is the prompt that was shipped.
## Criteria
Compared with the mean of the two baseline runs (3 runs of 37 questions and 3 of 12 tool questions each):
| # | Criterion | Pass |
|---|---|---|
| 1 | Marker cost | Mean input tokens per marker request at least 30 % lower |
| 2 | Marker searches | At most 1.5 knowledge base searches per marker request on average |
| 3 | Unsupported claims | Share of knowledge base answers flagged `hallucination` at most 0.75 times the baseline mean, and lower than both baseline runs |
| 4 | Answer quality | Mean correctness and mean completeness each at most 0.10 below the baseline mean, mean groundedness not below it |
| 5 | No refusal of covered questions | Answers judged `unnecessary` refusal at most 2 more than the baseline mean (of 111) |
| 6 | Tool choice | The expected tool is called in every run of the 12 tool questions (36 of 36) |
| 7 | Markers valid | Every marker request returns one marker with a type, a callsign, in-range coordinates and an NZEM `iconsetpath` (9 of 9) |
| 8 | Latency | Median time of all runs at most 10 % above the baseline mean |
| 9 | Brevity | Mean length of knowledge base answers at most 10 % above the baseline mean |
## Results
### Round 1 (2026-12-06): candidates A, B and C against two baselines
Nine criteria as written above, three runs of 37 questions and of 12 tool questions per label. `base1`, `base2`: the unchanged prompt.
| label | flagged | correct | complete | grounded | unnecessary | marker tokens | marker KB searches | tool choice | valid markers | median s |
|---|---|---|---|---|---|---|---|---|---|---|
| base1 | 19/111 (17 %) | 4.43 | 4.50 | 4.22 | 3 | 68,415 | 3.78 | 36/36 | 9/9 | 6.7 |
| base2 | 27/111 (24 %) | 4.43 | 4.50 | 4.20 | 4 | 64,680 | 4.00 | 36/36 | 9/9 | 6.7 |
| A (marker rule) | not judged | | | | | 30,806 | 1.33 | 36/36 | 9/9 | 7.4 |
| B (grounding) | 20/111 (18 %) | 4.59 | 4.46 | 4.45 | 2 | 55,303 | 3.67 | 36/36 | 9/9 | 6.4 |
| C = A + B | 24/111 (22 %) | 4.54 | 4.44 | 4.34 | 4 | 39,684 | 1.89 | 36/36 | 9/9 | 6.4 |
C passes 7 of 9 criteria. It fails criterion 2 (1.89 searches per marker request, needs at most 1.5) and criterion 3 (flag rate 22 %, needs at most 16 % and below both baselines).
What the round showed:
1. **The problem statement above overstated the flag rate.** With the judge seeing the passages each run retrieved, the unchanged prompt is flagged on 17 % and 24 % of the
   answers, not 55 %. The earlier judging compared answers with a fixed pack of ten passages, and the judge notes say again and again that "the answer key wrongly says the knowledge
   base does not cover this, but the retrieved evidence does". The questions the judge treats as not covered by the knowledge base fell from 19 to 2, which fits. The two baselines also differ by
   7 points, so the flag rate is noisy at 111 answers.
2. **The remaining flags are specific and small:** a distance that no passage states, a section number, a proword from another document, "Police K2" implied to exist, a type assigned to a
   station that is not in the passages. Five questions are flagged in most runs of every label: `multi-01` to `multi-03` (several topics at once), `org-05` and `op-07`.
   B raised the mean groundedness (4.45 against 4.21) and correctness (4.59 against 4.43) by more than the difference between the baselines, but the count of flags did not move.
3. **The cheaper marker flow chose worse icons.** In the two baselines the model picks the specific icon in 12 of 18 marker runs (`INF.30.RailStation`, `INF.01.FireStation`, once `INC.18.HazardousMaterial`).
   With A and C it used the generic yellow incident icon in all 9 runs. Criterion 7 only checks the iconset prefix, so it passed. **Criterion 10 is added after this round:** markers with
   the generic icon at most one more than the baseline mean.
4. **Why the icon search fails.** The example queries of the prompt ("NZEM airport iconsetpath") put the right icon passage in the top 8 results for only 5 of 10 icons tried. The pattern "airport icon"
   does it for 8 of 10, and "NZEM Infrastructure airport marker icon" for 8 of 10 (top 1: 6). That is why the baseline retried the search.
5. **Why `find_place` is called twice.** The first call for "Wellington Railway Station" returns a station in Shropshire, England. The model corrects it with a second call that adds "New Zealand".
Deviations from the plan, both made after seeing round 1: criterion 10 (above), and a third baseline run `base3`, because two runs disagree by 7 points on the flag rate. From round 2 the baseline is the mean of `base1`, `base2` and `base3`.

### Round 2 (2026-12-06): D, and a correction of the judging
Changes after round 1, each from a finding of that round: the `find_place` query gets ", New Zealand", the icon search uses the pattern "`<thing>` icon" and never searches twice, the
fire station coordinate search stays, and two extra grounding rules (do not work out distances, counts or types that no passage gives; answer each topic of a multi-topic question only as far as the passages go).
A third baseline `base3` was added. Candidate **D** = C with those changes.
Judged the same way as round 1 (20 passages cut at 1,200 characters), D passed 9 of 10 criteria and failed criterion 3 (flag rate 17 %, needs at most 15 % and below each baseline).
**The flags were mostly a defect of the judging, not of the answers.** On `multi-01` the judge wrote that the "MOSS Module" was absent from the evidence, while the agent had retrieved
`MOSS_Module.pdf`. That run retrieved 40 passages and the judge saw 20, 28 of them cut at 1,200 characters, and 8 of the 10 claims I checked (Part 19, the Operator Plan, the Certificate
of Survey, the Unit Safety Officer and others) are in the passages the agent retrieved. The judge window was therefore changed to 60 passages of 1,600 characters, and **all six labels were judged again** with it (`--version v2`),
because judging only the new label would have made the labels incomparable. The agent runs were not repeated. The criteria were not changed.

### Round 3 and the repeat (2026-12-06): E, judged with the full evidence window
All labels below are judged with the window of round 2 (60 passages of 1,600 characters, `--version v2`). Baselines: `base1`, `base2`, `base3`, the unchanged prompt.
**E** = D without the two extra grounding rules added in round 2. D had the lowest flag rate (3 of 111) but failed criterion 4 by 0.02: completeness 4.43 against 4.55. D and C differ only by the marker
rule and those two rules, and the flag rate did not need them. `E2` is a second run of the same prompt, to show the noise.
| label | flagged | correct | complete | grounded | unnecessary | marker tokens | marker KB searches | generic icon | tool choice | valid markers | median s |
|---|---|---|---|---|---|---|---|---|---|---|---|
| base1 | 8/111 (7 %) | 4.59 | 4.55 | 4.46 | 4 | 68,415 | 3.78 | 4/9 | 36/36 | 9/9 | 6.7 |
| base2 | 4/111 (4 %) | 4.58 | 4.52 | 4.48 | 6 | 64,680 | 4.00 | 2/9 | 36/36 | 9/9 | 6.7 |
| base3 | 6/111 (5 %) | 4.75 | 4.57 | 4.60 | 4 | 60,511 | 3.67 | 5/9 | 36/36 | 9/9 | 6.9 |
| B (grounding) | 3/111 (3 %) | 4.77 | 4.55 | 4.77 | 2 | 55,303 | 3.67 | 2/9 | 36/36 | 9/9 | 6.4 |
| C (A + B) | 5/111 (5 %) | 4.73 | 4.53 | 4.75 | 3 | 39,684 | 1.89 | 9/9 | 36/36 | 9/9 | 6.4 |
| D | 3/111 (3 %) | 4.80 | 4.43 | 4.80 | 4 | 28,372 | 1.33 | 3/9 | 36/36 | 9/9 | 6.6 |
| **E** | 7/111 (6 %) | 4.74 | 4.53 | 4.69 | 3 | 27,572 | 1.44 | 2/9 | 36/36 | 9/9 | 6.4 |
| **E2** (E again) | 6/111 (5 %) | 4.75 | 4.56 | 4.70 | 4 | 26,835 | 1.33 | 3/9 | 36/36 | 9/9 | 6.3 |
Criteria for E and E2 against the mean of the three baselines:
| # | Criterion | E | E2 |
|---|---|---|---|
| 1 | Marker input tokens at least 30 % lower | pass (-57 %) | pass (-58 %) |
| 2 | At most 1.5 knowledge base searches per marker request | pass (1.44) | pass (1.33) |
| 3 | Flag rate at most 0.75 times the baseline mean and below each baseline | **fail** (6 %; needs 4 %) | **fail** (5 %; needs 4 %) |
| 4 | Correctness and completeness at most 0.10 below, groundedness not below | pass | pass |
| 5 | Unnecessary refusals at most 2 more | pass (3) | pass (4) |
| 6 | Expected tool called in 36 of 36 | pass | pass |
| 7 | 9 of 9 valid markers | pass | pass |
| 8 | Median time at most 10 % above | pass (6.4 s against 6.8 s) | pass (6.3 s) |
| 9 | Answer length at most 10 % above | pass (+2.4 %) | pass (+1.7 %) |
| 10 | Generic icon at most 1 more than the baseline (3.7 of 9) | pass (2) | pass (3) |
What the rounds showed:
1. **Marker requests cost 57 % to 58 % fewer input tokens** (about 64,500 to about 27,000) and make 1.3 to 1.4 knowledge base searches instead of 3.7 to 4.0. Three changes did it: one combined first step,
   an icon search that works ("airport icon" finds the icon in the top 8 results for 8 of 10 icons; the pattern of the old examples, "NZEM <thing> iconsetpath", for 5 of 10, so the baseline retried), and "New Zealand" in the
   `find_place` query (the first call for "Wellington Railway Station" returned a station in Shropshire). Icons are as specific as before (generic icon in 2 to 3 of 9 runs, baseline 2 to 5).
2. **The flag rate did not improve and was never a large problem.** The unchanged prompt is flagged on 4 to 7 % of the answers (three runs of the same prompt), E on 5 to 6 %. The flags that remain are on a few questions
   in every label: `geo-02` (the agent says the knowledge base has no Invercargill station although the entry exists, because that passage is not among the 8 results, so it uses a `find_place` result),
   `geo-03` and `geo-04` (station types and districts, where the passage text is cut), and `op-01` ("Police K2 is not the same as FENZ K2", an inference that appears in three labels). A prompt rule does not change which
   passages reach the model. Criterion 3 asked for a 25 % cut from a baseline that was mostly noise, so it could not reasonably pass; it is recorded as failed and not rewritten.
3. **Quality is not lower.** Mean correctness 4.74 to 4.75 against 4.64 and groundedness 4.69 to 4.70 against 4.51 (the baselines span 4.58 to 4.75 and 4.46 to 4.60), completeness 4.53 to 4.56 against 4.55.
4. **Judging needs the evidence the agent saw.** Judged against ten shared passages the flag rate looked like 55 %. With the passages of the run it was 17 to 24 %, and with all of them (60 passages of 1,600
   characters) 4 to 7 %. `prompt_eval.py` records every retrieved passage and passes the whole window to the judge.
5. **Not fixed, and a candidate for later:** the Invercargill miss (`geo-02`) is a retrieval problem. The fire station directory is one long file cut into passages, and a query by station name does not always rank the passage with the entry
   into the top 8.
## A caveat found later
All the rounds above were judged against the knowledge base passages only. An answer that used a tool (`find_place`, `route_between`) was judged without what the tool returned, so its specifics could be flagged as unsupported. The baselines and the candidates were judged
the same way, so the comparisons between them hold, but the absolute flag rates are probably a little high for answers that used tools. The harness now gives the judge the tool results too ([STATION-DIRECTORY-LOOKUP.md](STATION-DIRECTORY-LOOKUP.md), `--version v3`).
## Decision
`agent/system_prompt.txt` is candidate E (the file measured as `E` and `E2`). The change in the file: the marker rule (one combined first step, the icon query pattern, ", New Zealand" in the place query, no repeated icon search),
the icon step of the iconset section, and the grounding rules of B (answer only from the passages and tool results, quote codes and names exactly, say so in one line when the passages do not answer and name no organisation or web address
that is not in a passage, no "consult [source]"). The confidence line names the document of the passage.

