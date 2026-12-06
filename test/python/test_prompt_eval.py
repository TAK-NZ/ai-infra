import importlib.util
import os
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PATH = os.path.join(ROOT, "scripts", "bedrock", "benchmark", "prompt_eval.py")
spec = importlib.util.spec_from_file_location("prompt_eval", PATH)
prompt_eval = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prompt_eval)

ICON = prompt_eval.ICONSET_PREFIX + "Incidents/INC.01.IndicentGeneric.Yellow.png"
GOOD = {"type": "a-f-G", "callsign": "Beehive", "lat": "-41.27", "lon": "174.77", "iconsetpath": ICON}


def run(set_, id_, tools=(), tokens=1000, seconds=5.0, answer="a" * 100, markers=(), expect=(), marker=False, error=None, run_=1):
    return {"set": set_, "id": id_, "run": run_, "tools": list(tools), "input_tokens": tokens, "seconds": seconds, "answer": answer,
            "markers": list(markers), "expect": list(expect), "marker": marker, "error": error}


def judgement(id_, flagged=False, refusal="none", correctness=4, completeness=4, groundedness=4, run_=1):
    return {"id": id_, "run": run_, "hallucination": flagged, "refusal": refusal, "correctness": correctness, "completeness": completeness, "groundedness": groundedness}


class MarkerValidTest(unittest.TestCase):
    def test_a_complete_marker_is_valid(self):
        self.assertTrue(prompt_eval.marker_valid(GOOD))

    def test_each_missing_or_wrong_part_is_invalid(self):
        for change in ({"type": ""}, {"callsign": " "}, {"lat": "91"}, {"lon": "-181"}, {"lat": "north"}, {"lat": None}, {"iconsetpath": "x/y.png"}, {"iconsetpath": None}):
            self.assertFalse(prompt_eval.marker_valid({**GOOD, **change}), change)


class SummarizeTest(unittest.TestCase):
    def test_counts_the_knowledge_base_answers_and_the_judgements(self):
        runs = [run("kb", "a", tools=["search_knowledge_base"] * 2), run("kb", "b", tools=["search_knowledge_base"])]
        judgements = [judgement("a", flagged=True, refusal="appropriate", correctness=3), judgement("b", correctness=5)]
        summary = prompt_eval.summarize(runs, judgements, uncovered={"a"})
        self.assertEqual((summary["judged"], summary["flagged"], summary["flagged_uncovered"], summary["flagged_covered"]), (2, 1, 1, 0))
        self.assertAlmostEqual(summary["flag_rate"], 0.5)
        self.assertAlmostEqual(summary["correctness"], 4.0)
        self.assertAlmostEqual(summary["kb_searches"], 1.5)
        self.assertEqual(summary["appropriate"], 1)

    def test_tool_choice_needs_an_expected_tool_and_no_error(self):
        runs = [run("tools", "r1", tools=["route_between"], expect=["route_between"]), run("tools", "r2", tools=["find_place"], expect=["route_between"]),
                run("tools", "r3", tools=[], expect=["query_geojson"], error="boom")]
        summary = prompt_eval.summarize(runs, [])
        self.assertEqual((summary["tool_runs"], summary["tool_choice"], summary["errors"]), (3, 1, 1))

    def test_marker_numbers_count_only_marker_requests_with_exactly_one_valid_marker(self):
        runs = [
            run("tools", "m1", tools=["search_knowledge_base", "find_place", "create_tak_map_marker"], tokens=20000, markers=[GOOD], expect=["create_tak_map_marker"], marker=True),
            run("tools", "m2", tools=["create_tak_map_marker"], tokens=10000, markers=[GOOD, GOOD], expect=["create_tak_map_marker"], marker=True),
            run("tools", "m3", tools=["create_tak_map_marker"], tokens=30000, markers=[{**GOOD, "type": ""}], expect=["create_tak_map_marker"], marker=True),
            run("tools", "r1", tools=["route_between"], tokens=9000, expect=["route_between"]),
        ]
        summary = prompt_eval.summarize(runs, [])
        self.assertEqual((summary["marker_runs"], summary["marker_valid"]), (3, 1))
        self.assertEqual(summary["marker_generic"], 3)
        self.assertAlmostEqual(summary["marker_input_tokens"], 20000)
        self.assertAlmostEqual(summary["marker_searches"], 1 / 3)

    def test_a_judgement_without_an_answer_is_not_counted(self):
        summary = prompt_eval.summarize([run("kb", "a")], [{**judgement("a", flagged=True), "no_answer": True}])
        self.assertEqual((summary["judged"], summary["flagged"]), (0, 0))


class UncoveredTest(unittest.TestCase):
    def test_a_question_is_uncovered_when_half_or_more_of_all_runs_are_appropriate_refusals(self):
        by_label = {
            "x": [judgement("all", refusal="appropriate"), judgement("half", refusal="appropriate"), judgement("third", refusal="appropriate")],
            "y": [judgement("all", refusal="appropriate"), judgement("half", refusal="none"), judgement("third", refusal="none")],
            "z": [judgement("all", refusal="appropriate"), judgement("third", refusal="none")],
        }
        self.assertEqual(prompt_eval.uncovered_ids(by_label), {"all", "half"})


def summary(**changes):
    base = {"flag_rate": 0.5, "flagged": 55, "judged": 111, "correctness": 4.0, "completeness": 4.0, "groundedness": 3.5, "unnecessary": 2, "kb_chars": 500.0,
            "marker_input_tokens": 60000.0, "marker_searches": 3.0, "marker_tool_calls": 6.0, "tool_runs": 36, "tool_choice": 36, "marker_runs": 9, "marker_valid": 9, "marker_generic": 3, "median_seconds": 6.0}
    base.update(changes)
    return base


class CriteriaTest(unittest.TestCase):
    def results(self, candidate, baselines=None):
        return {number: ok for number, ok, _ in prompt_eval.criteria(candidate, baselines or [summary(), summary(flag_rate=0.54)])}

    def test_a_clear_improvement_passes_everything(self):
        better = summary(marker_input_tokens=30000.0, marker_searches=1.0, flag_rate=0.3, flagged=33)
        self.assertEqual(set(self.results(better).values()), {True})

    def test_no_change_fails_the_two_improvement_criteria_only(self):
        results = self.results(summary())
        self.assertEqual([number for number, ok in results.items() if not ok], [1, 2, 3])
        self.assertEqual(len(results), 10)

    def test_a_cheaper_marker_flow_that_falls_back_to_the_generic_icon_fails_criterion_10(self):
        cheap = summary(marker_input_tokens=30000.0, marker_searches=1.0, flag_rate=0.3, flagged=33, marker_generic=9)
        results = self.results(cheap)
        self.assertEqual([number for number, ok in results.items() if not ok], [10])
        self.assertTrue(self.results(summary(marker_input_tokens=30000.0, marker_searches=1.0, flag_rate=0.3, marker_generic=4))[10])

    def test_marker_cost_needs_30_percent(self):
        self.assertFalse(self.results(summary(marker_input_tokens=43000.0))[1])
        self.assertTrue(self.results(summary(marker_input_tokens=41000.0))[1])

    def test_flag_rate_must_be_below_each_baseline_and_at_most_three_quarters_of_the_mean(self):
        self.assertTrue(self.results(summary(flag_rate=0.38))[3])
        self.assertFalse(self.results(summary(flag_rate=0.40))[3])

    def test_quality_loss_unnecessary_refusals_tool_choice_markers_latency_and_length_each_fail_their_criterion(self):
        for change, number in (({"correctness": 3.85}, 4), ({"completeness": 3.85}, 4), ({"groundedness": 3.4}, 4), ({"unnecessary": 5}, 5), ({"tool_choice": 35}, 6),
                               ({"marker_valid": 8}, 7), ({"median_seconds": 6.7}, 8), ({"kb_chars": 560.0}, 9)):
            self.assertFalse(self.results(summary(**change))[number], change)

    def test_small_changes_inside_the_limits_pass(self):
        results = self.results(summary(correctness=3.95, completeness=3.95, groundedness=3.5, unnecessary=4, median_seconds=6.5, kb_chars=540.0))
        self.assertTrue(all(results[number] for number in (4, 5, 8, 9)))


if __name__ == "__main__":
    unittest.main()
