import json
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
from _stubs import load_module  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
compare = load_module(os.path.join(ROOT, "scripts", "bedrock", "benchmark", "runtime_compare.py"), "runtime_compare")


def run(agent, set_="kb", id_="q1", seconds=5.0, tools=None, markers=None, error=None, expect=None, marker=False, input_tokens=1000, output_tokens=100, run_no=1):
    return {"agent": agent, "set": set_, "id": id_, "run": run_no, "seconds": seconds, "tools": tools or [], "markers": markers or [], "error": error,
            "expect": expect or [], "marker": marker, "input_tokens": input_tokens, "output_tokens": output_tokens, "answer": "x"}


def judged(agent, score, id_="q1", run_no=1):
    return {"kind": "answer", "set": "kb", "agent": agent, "id": id_, "run": run_no, "correctness": score, "completeness": score, "groundedness": score}


GOOD_MARKER = {"type": "a-f-G", "callsign": "Here", "lat": "-41.2", "lon": "174.7"}


class QuestionFilesTest(unittest.TestCase):
    def test_the_sets_are_the_size_the_criteria_say(self):
        kb, tools, memory = compare.load_questions()
        self.assertEqual((len(kb), len(tools), len(memory)), (37, 12, 5))
        categories = [t["cat"] for t in tools]
        self.assertEqual({c: categories.count(c) for c in set(categories)}, {"route": 4, "live data": 3, "place or address": 2, "marker": 3})
        self.assertEqual(sum(1 for t in tools if t["marker"]), 3)
        self.assertEqual(len({q["id"] for q in kb + tools}), 49)
        for tool in tools:
            self.assertTrue(tool["expect"])


class ClassicEventsTest(unittest.TestCase):
    def test_reads_text_tools_tokens_and_a_return_control_request(self):
        events = [
            {"trace": {"trace": {"orchestrationTrace": {"invocationInput": {"knowledgeBaseLookupInput": {"text": "q"}}}}}},
            {"trace": {"trace": {"orchestrationTrace": {"invocationInput": {"actionGroupInvocationInput": {"function": "route_between"}}}}}},
            {"trace": {"trace": {"orchestrationTrace": {"modelInvocationOutput": {"metadata": {"usage": {"inputTokens": 100, "outputTokens": 10}}}}}}},
            {"trace": {"trace": {"orchestrationTrace": {"modelInvocationOutput": {"metadata": {"usage": {"inputTokens": 50, "outputTokens": 5}}}}}}},
            {"chunk": {"bytes": b"Hello "}},
            {"chunk": {"bytes": b"there"}},
            {"returnControl": {"invocationId": "inv-1", "invocationInputs": [{"functionInvocationInput": {
                "actionGroup": "tak-tools", "function": "create_tak_map_marker", "parameters": [{"name": "callsign", "value": "Here"}]}}]}},
        ]
        piece = compare.parse_classic_events(events)
        self.assertEqual(piece["answer"], "Hello there")
        self.assertEqual(piece["tools"], ["search_knowledge_base", "route_between", "create_tak_map_marker"])
        self.assertEqual((piece["input_tokens"], piece["output_tokens"]), (150, 15))
        self.assertEqual(piece["return_control"][0], "inv-1")
        self.assertEqual(piece["return_control"][1][0]["parameters"], {"callsign": "Here"})

    def test_a_plain_answer_has_no_return_control(self):
        self.assertIsNone(compare.parse_classic_events([{"chunk": {"bytes": b"ok"}}])["return_control"])


class ClassicAgentLoopTest(unittest.TestCase):
    def test_answers_the_marker_call_and_keeps_the_parameters(self):
        calls = []

        class Client:
            def invoke_agent(self, **kwargs):
                calls.append(kwargs)
                if len(calls) == 1:
                    return {"completion": [{"returnControl": {"invocationId": "i", "invocationInputs": [{"functionInvocationInput": {
                        "actionGroup": "tak-tools", "function": "create_tak_map_marker", "parameters": [{"name": "callsign", "value": "Here"}]}}]}}]}
                return {"completion": [{"chunk": {"bytes": b"Marker added"}}]}

        agent = compare.ClassicAgent.__new__(compare.ClassicAgent)
        agent.client, agent.agent_id, agent.alias_id = Client(), "AG", "AL"
        result = agent.ask("place a marker", "s1")
        self.assertEqual(result["answer"], "Marker added")
        self.assertEqual(result["markers"], [{"callsign": "Here"}])
        self.assertEqual(calls[1]["sessionState"]["invocationId"], "i")
        self.assertEqual(calls[1]["inputText"], "")


class AttemptsTest(unittest.TestCase):
    class Flaky:
        def __init__(self, failures):
            self.failures = failures
            self.calls = 0

        def ask(self, text, session_id):
            self.calls += 1
            if self.calls <= self.failures:
                raise RuntimeError("throttled")
            return {"answer": "fine", "tools": [], "markers": [], "input_tokens": 1, "output_tokens": 1, "runtime_ms": 1}

    def test_a_second_attempt_hides_one_failure_but_keeps_a_note_of_it(self):
        with mock.patch.object(compare.time, "sleep"):
            result = compare.ask_with_attempts(self.Flaky(1), "q", "s")
        self.assertIsNone(result["error"])
        self.assertEqual((result["attempts"], result["first_attempt_error"] is not None), (2, True))

    def test_two_failures_reach_the_user(self):
        with mock.patch.object(compare.time, "sleep"):
            result = compare.ask_with_attempts(self.Flaky(2), "q", "s")
        self.assertIn("RuntimeError", result["error"])

    def test_an_answer_that_is_an_error_text_counts_as_an_error(self):
        class Erroring:
            def ask(self, text, session_id):
                return {"answer": "Error: the request has no prompt", "tools": [], "markers": [], "input_tokens": None, "output_tokens": None, "runtime_ms": None}
        self.assertTrue(compare.ask_with_attempts(Erroring(), "q", "s")["error"].startswith("Error:"))


class ChecksTest(unittest.TestCase):
    def test_marker_validity_follows_the_bot_rules(self):
        self.assertTrue(compare.marker_is_valid(GOOD_MARKER))
        self.assertTrue(compare.marker_is_valid({**GOOD_MARKER, "type": "hostile ground"}))
        for bad in ({**GOOD_MARKER, "type": ""}, {**GOOD_MARKER, "type": "a-f-G!"}, {**GOOD_MARKER, "callsign": " "},
                    {**GOOD_MARKER, "lat": "91"}, {**GOOD_MARKER, "lon": "x"}, {}):
            self.assertFalse(compare.marker_is_valid(bad), bad)

    def test_percentile_and_cost(self):
        self.assertEqual(compare.percentile([1, 2, 3, 4, 100], 0.95), 100)
        self.assertEqual(compare.percentile([5], 0.95), 5)
        self.assertEqual(compare.cost_units({"input_tokens": 100, "output_tokens": 10}), 150)
        self.assertIsNone(compare.cost_units({"input_tokens": None, "output_tokens": None}))


def passing_data():
    runs, judgements = [], []
    for i in range(4):
        for agent, seconds in (("classic", 8.0), ("agentcore", 9.0)):
            runs.append(run(agent, "kb", f"q{i}", seconds))
            judgements.append(judged(agent, 4.0, f"q{i}"))
    for i in range(10):
        for agent in ("classic", "agentcore"):
            runs.append(run(agent, "tools", f"t{i}", 8.0, tools=["route_between"], expect=["route_between"]))
    for i in range(3):
        runs.append(run("agentcore", "tools", f"m{i}", 8.0, tools=["create_tak_map_marker"], markers=[GOOD_MARKER], expect=["create_tak_map_marker"], marker=True))
    cold = [{"cold_seconds": 5.0, "warm_seconds": 2.0, "error": None}] * 5
    soak = [{"call": i, "error": None, "first_attempt_error": None} for i in range(50)]
    memory = [{"agent": "agentcore", "correct": True}] * 5
    return runs, judgements, [], cold, soak, memory


class EvaluateTest(unittest.TestCase):
    def test_everything_passes_for_good_numbers(self):
        results = compare.evaluate(*passing_data())
        self.assertEqual({n: results[n][0] for n in range(1, 9)}, {n: True for n in range(1, 9)}, results)

    def test_no_data_is_not_a_pass(self):
        results = compare.evaluate([], [], [], [], [], [])
        self.assertEqual({n: results[n][0] for n in range(1, 9)}, {n: None for n in range(1, 9)})

    def test_each_criterion_can_fail(self):
        runs, judgements, memory_runs, cold, soak, memory = passing_data()
        failing = {
            1: ([j if j["agent"] == "classic" else {**j, "correctness": 1, "completeness": 1, "groundedness": 1} for j in judgements], 1),
        }
        results = compare.evaluate(runs, failing[1][0], memory_runs, cold, soak, memory)
        self.assertFalse(results[1][0])
        slow = [{**r, "seconds": 30.0} if r["agent"] == "agentcore" else r for r in runs]
        self.assertFalse(compare.evaluate(slow, judgements, memory_runs, cold, soak, memory)[4][0])
        wrong_tool = [{**r, "tools": ["find_place"]} if r["agent"] == "agentcore" and r["set"] == "tools" and not r["marker"] else r for r in runs]
        self.assertFalse(compare.evaluate(wrong_tool, judgements, memory_runs, cold, soak, memory)[2][0])
        no_tool = [{**r, "tools": []} if r["id"] == "t0" and r["agent"] == "agentcore" else r for r in runs]
        self.assertFalse(compare.evaluate(no_tool, judgements, memory_runs, cold, soak, memory)[2][0])
        bad_marker = [{**r, "markers": [{**GOOD_MARKER, "lat": "99"}]} if r["marker"] else r for r in runs]
        self.assertFalse(compare.evaluate(bad_marker, judgements, memory_runs, cold, soak, memory)[3][0])
        two_markers = [{**r, "markers": [GOOD_MARKER, GOOD_MARKER]} if r["marker"] else r for r in runs]
        self.assertFalse(compare.evaluate(two_markers, judgements, memory_runs, cold, soak, memory)[3][0])
        slow_start = cold[:4] + [{"cold_seconds": 15.0, "warm_seconds": 2.0, "error": None}]
        self.assertFalse(compare.evaluate(runs, judgements, memory_runs, slow_start, soak, memory)[5][0])
        failed_soak = soak[:49] + [{"call": 50, "error": "ReadTimeout", "first_attempt_error": "ReadTimeout"}]
        self.assertFalse(compare.evaluate(runs, judgements, memory_runs, cold, failed_soak, memory)[6][0])
        costly = [{**r, "input_tokens": 5000} if r["agent"] == "agentcore" else r for r in runs]
        self.assertFalse(compare.evaluate(costly, judgements, memory_runs, cold, soak, memory)[7][0])
        forgetful = [{"agent": "agentcore", "correct": i < 3} for i in range(5)]
        self.assertFalse(compare.evaluate(runs, judgements, memory_runs, cold, soak, forgetful)[8][0])

    def test_one_failed_follow_up_is_still_a_pass(self):
        runs, judgements, memory_runs, cold, soak, _ = passing_data()
        memory = [{"agent": "agentcore", "correct": i < 4} for i in range(5)]
        self.assertTrue(compare.evaluate(runs, judgements, memory_runs, cold, soak, memory)[8][0])

    def test_a_second_attempt_in_the_soak_is_reported_but_passes(self):
        runs, judgements, memory_runs, cold, soak, memory = passing_data()
        soak = [{**soak[0], "first_attempt_error": "Throttling"}] + soak[1:]
        result = compare.evaluate(runs, judgements, memory_runs, cold, soak, memory)[6]
        self.assertTrue(result[0])
        self.assertIn("1 calls needed a second attempt", result[1])

    def test_errors_are_left_out_of_latency_and_cost(self):
        runs, judgements, memory_runs, cold, soak, memory = passing_data()
        runs.append(run("agentcore", "kb", "q9", 500.0, error="Timeout"))
        self.assertTrue(compare.evaluate(runs, judgements, memory_runs, cold, soak, memory)[4][0])

    def test_the_report_has_a_row_for_each_criterion(self):
        text = compare.render_report(compare.evaluate(*passing_data()))
        self.assertEqual(sum(1 for line in text.splitlines() if line.startswith("| ") and line[2].isdigit()), 8)
        self.assertNotIn("FAIL", text)


if __name__ == "__main__":
    unittest.main()
