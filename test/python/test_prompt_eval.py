import importlib.util
import os
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PATH = os.path.join(ROOT, "scripts", "bedrock", "benchmark", "prompt_eval.py")
spec = importlib.util.spec_from_file_location("prompt_eval", PATH)
prompt_eval = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prompt_eval)

snapshot_spec = importlib.util.spec_from_file_location("snapshot_feeds", os.path.join(ROOT, "scripts", "bedrock", "benchmark", "snapshot_feeds.py"))
prompt_eval_snapshot = importlib.util.module_from_spec(snapshot_spec)
snapshot_spec.loader.exec_module(prompt_eval_snapshot)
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


def station(kind, answer="", markers=(), **check):
    return {"set": "stations", "id": "st-" + kind, "run": 1, "error": None, "answer": answer, "markers": list(markers), "tools": [], "input_tokens": 1000, "seconds": 3.0,
            "check": {"kind": kind, **check}, "expect": []}


class StationAnswerTest(unittest.TestCase):
    def test_coordinates_need_both_numbers_within_50_metres(self):
        check = {"lat": -46.410438659, "lon": 168.356445843}
        self.assertTrue(prompt_eval.station_correct(station("coordinates", "lat -46.4104, lon 168.3564", **check)))
        self.assertTrue(prompt_eval.station_correct(station("coordinates", "-46.410438659, 168.356445843", **check)))
        # The position is what is checked, not where it came from: an outside place search 20 m away is right, 110 m away is not
        self.assertTrue(prompt_eval.station_correct(station("coordinates", "-46.4105347, 168.3566849", **check)))
        self.assertFalse(prompt_eval.station_correct(station("coordinates", "-46.4115, 168.3575", **check)))

    def test_a_wrong_station_or_a_missing_longitude_fails(self):
        check = {"lat": -46.410438659, "lon": 168.356445843}
        self.assertFalse(prompt_eval.station_correct(station("coordinates", "-46.59, 168.38", **check)))
        self.assertFalse(prompt_eval.station_correct(station("coordinates", "latitude -46.4104 only", **check)))
        self.assertFalse(prompt_eval.station_correct(station("coordinates", "no coordinates here", **check)))

    def test_a_marker_needs_exactly_one_marker_at_the_station(self):
        check = {"lat": -37.5916, "lon": 176.0750}
        ok = {"lat": "-37.59162", "lon": "176.07507"}
        self.assertTrue(prompt_eval.station_correct(station("marker", markers=[ok], **check)))
        self.assertFalse(prompt_eval.station_correct(station("marker", markers=[], **check)))
        self.assertFalse(prompt_eval.station_correct(station("marker", markers=[ok, ok], **check)))
        self.assertFalse(prompt_eval.station_correct(station("marker", markers=[{"lat": "-37.6855", "lon": "176.1654"}], **check)))
        self.assertFalse(prompt_eval.station_correct(station("marker", markers=[{"lat": "x", "lon": "y"}], **check)))

    def test_phone_address_and_type_are_text_checks(self):
        self.assertTrue(prompt_eval.station_correct(station("phone", "Phone: 03 218 5999", expect_text="032185999")))
        self.assertFalse(prompt_eval.station_correct(station("phone", "03 218 5990", expect_text="032185999")))
        self.assertTrue(prompt_eval.station_correct(station("address", "46 Jed Street, Invercargill", expect_text="46 jed street")))
        self.assertTrue(prompt_eval.station_correct(station("type", "It is a Volunteer station", expect_text="volunteer")))
        self.assertFalse(prompt_eval.station_correct(station("type", "It is a paid station", expect_text="volunteer")))

    def test_an_empty_expected_phone_text_is_never_satisfied_by_accident(self):
        # 111 of the 660 stations have no phone number; "" is a substring of every answer, so such a question could not fail
        self.assertFalse(prompt_eval.station_correct(station("phone", "03 218 5999", expect_text="")))
        self.assertFalse(prompt_eval.station_correct(station("phone", "", expect_text="")))

    def test_a_station_without_a_number_is_answered_right_when_the_answer_gives_no_number(self):
        for answer in ("The directory has no phone number for Drummond fire station.", "No phone number is listed. The address is 11 Hamilton Street, Drummond.",
                       "There is no number, call 111 in an emergency."):
            self.assertTrue(prompt_eval.station_correct(station("nophone", answer)), answer)
        for answer in ("Phone: 03 218 5999", "Call 03 2185999", "It is (03) 218 5999", "+64 3 218 5999", "03-218-5999"):
            self.assertFalse(prompt_eval.station_correct(station("nophone", answer)), answer)

    def test_an_area_list_needs_its_stations_and_none_of_another_area(self):
        check = {"names": ["Albany", "Browns Bay", "Takapuna", "Devonport"]}
        everyone = ["Albany", "Browns Bay", "Takapuna", "Devonport", "Whangarei", "Queenstown"]
        self.assertTrue(prompt_eval.station_correct(station("area", "Albany, Browns Bay and Takapuna", **check), everyone))
        self.assertFalse(prompt_eval.station_correct(station("area", "Albany and Takapuna", **check), everyone), "fewer than three of the area")
        self.assertFalse(prompt_eval.station_correct(station("area", "Albany, Browns Bay, Takapuna, Queenstown", **check), everyone), "a station of another area")

    def test_an_area_answer_may_name_its_own_district_and_streets_without_that_counting_as_another_station(self):
        # The labels of the area (its district, region) and the text of its records are not stations of another area
        check = {"area": "Rangitikei District", "names": ["Taihape", "Mangaweka", "Marton", "Bulls"], "labels": ["Manawatu-Whanganui", "Rangitikei District"]}
        answer = "Taihape, Mangaweka, Marton and Bulls, all in the Manawatu-Whanganui district."
        self.assertTrue(prompt_eval.station_correct(station("area", answer, **check), ["Whanganui", "Taihape"]))
        self.assertFalse(prompt_eval.station_correct(station("area", answer + " Also Queenstown.", **check), ["Queenstown", "Taihape"]))

    def test_nearest_names_the_station_as_a_whole_word(self):
        self.assertTrue(prompt_eval.station_correct(station("nearest", "The Queenstown station is at 3 Isle Street", station="Queenstown")))
        self.assertFalse(prompt_eval.station_correct(station("nearest", "Queenstownish", station="Queenstown")))
        self.assertFalse(prompt_eval.station_correct(station("nearest", "Frankton, about 6 km east", station="Queenstown")))

    def test_an_error_is_never_right(self):
        self.assertFalse(prompt_eval.station_correct({**station("phone", "032185999", expect_text="032185999"), "error": "boom"}))

    def test_the_icon_of_a_station_marker(self):
        icon = prompt_eval.ICONSET_PREFIX + "Infrastructure/INF.01.FireStation.png"
        self.assertTrue(prompt_eval.station_icon_ok(station("marker", markers=[{"iconsetpath": icon}])))
        self.assertFalse(prompt_eval.station_icon_ok(station("marker", markers=[{"iconsetpath": prompt_eval.ICONSET_PREFIX + "Incidents/" + prompt_eval.GENERIC_ICON}])))
        self.assertFalse(prompt_eval.station_icon_ok(station("marker", markers=[])))


class StationCriteriaTest(unittest.TestCase):
    def good(self, **changes):
        base = {f"st_{k}": 10 for k in prompt_eval.STATION_KINDS}
        base.update({f"st_{k}_runs": 10 for k in prompt_eval.STATION_KINDS})
        base.update({"st_icon": 10, "st_tokens": 5000.0, "st_searches": 1.0, "st_marker_tokens": 9000.0, "st_errors": 0})
        base.update(changes)
        return base

    def verdicts(self, candidate, baseline=None):
        return {name: ok for name, ok, _ in prompt_eval.station_criteria(candidate, [baseline or self.good(st_coordinates=7, st_marker=8, st_area=6, st_tokens=9000.0)])}

    def test_a_lookup_that_answers_everything_passes_all_seven(self):
        self.assertEqual(set(self.verdicts(self.good()).values()), {True})

    def test_each_criterion_can_fail_alone(self):
        for change, name in (({"st_coordinates": 9}, "S1"), ({"st_marker": 9}, "S2"), ({"st_phone": 9, "st_address": 9, "st_type": 9}, "S3"), ({"st_area": 8}, "S4"),
                             ({"st_nearest": 9}, "S5"), ({"st_icon": 8}, "S6"), ({"st_tokens": 9500.0}, "S7")):
            failed = [n for n, ok in self.verdicts(self.good(**change)).items() if not ok]
            self.assertEqual(failed, [name], change)

    def test_the_numbers_of_the_old_search_would_fail(self):
        old = self.good(st_coordinates=7, st_marker=8, st_area=6, st_tokens=9000.0)
        failed = [n for n, ok in self.verdicts(old).items() if not ok]
        self.assertIn("S1", failed)
        self.assertIn("S4", failed)


def gazetteer(kind, answer="", markers=(), **check):
    return {"set": "gazetteer", "id": "gz-" + kind, "run": 1, "error": None, "answer": answer, "markers": list(markers), "tools": [], "input_tokens": 1000, "seconds": 3.0,
            "check": {"kind": kind, **check}, "expect": []}
class GazetteerAnswerTest(unittest.TestCase):
    def test_coordinates_need_both_numbers_within_a_kilometre_in_any_notation(self):
        check = {"lat": -40.848472, "lon": 174.921556}
        for answer in ("-40.848472, 174.921556", "lat -40.85, lon 174.92", "40.8485\u00b0S, 174.9216\u00b0E"):
            self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("coordinates", answer, **check)), answer)
        # The place search for the same name gave -40.86667, 174.9: 2.7 km away is wrong
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("coordinates", "-40.86667, 174.9", **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("coordinates", "latitude -40.8485 only", **check)))
    def test_a_marker_needs_exactly_one_marker_at_the_place(self):
        check = {"lat": -43.6125, "lon": 172.824167}
        ok = {"lat": "-43.6125", "lon": "172.8242"}
        self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("marker", markers=[ok], **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("marker", markers=[], **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("marker", markers=[ok, ok], **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("marker", markers=[{"lat": "-43.7", "lon": "172.8"}], **check)))
    def test_a_land_district_is_right_when_it_is_named_and_no_other_district_is(self):
        check = {"land_district": "Hawke's Bay"}
        self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("district", "It is in the Hawke\u2019s Bay land district.", **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("district", "Probably Wellington.", **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("district", "Hawke's Bay, close to Wellington.", **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("district", "Not listed.", **check)))
    def test_type_and_other_name_are_text_checks_that_ignore_macrons_and_case(self):
        self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("type", "Feature type: Scenic Reserve", feat_type="Scenic Reserve")))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("type", "It is a hill", feat_type="Scenic Reserve")))
        self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("dual", "Also called \u014ckaritoiti.", expect_text="okaritoiti")))
        self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("dual", "Port Nicholson", expect_text="port nicholson")))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("dual", "No other name.", expect_text="port nicholson")))
    def test_an_ambiguous_name_needs_two_of_the_places_by_point_or_by_district(self):
        places = [{"lat": -40.37, "lon": 176.28, "land_district": "Hawke's Bay"}, {"lat": -43.56, "lon": 172.74, "land_district": "Canterbury"}]
        check = {"places": places}
        self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("ambiguous", "-40.373, 176.283 and -43.565, 172.742", **check)))
        self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("ambiguous", "One in Hawke's Bay, one in Canterbury.", **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("ambiguous", "It is at -40.373, 176.283.", **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("ambiguous", "Which Waipatiki do you mean?", **check)))
    def test_two_places_of_one_district_are_told_apart_by_their_points_only(self):
        places = [{"lat": -40.37, "lon": 176.28, "land_district": "Hawke's Bay"}, {"lat": -39.30, "lon": 176.97, "land_district": "Hawke's Bay"}]
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("ambiguous", "Two places in Hawke's Bay.", places=places)))
        self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("ambiguous", "-40.37, 176.28 and -39.30, 176.97", places=places)))
    def test_a_namesake_in_antarctica_needs_the_new_zealand_point_and_no_point_south_of_60(self):
        check = {"places": [{"lat": -40.931497, "lon": 173.809861, "land_district": "Nelson"}]}
        self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("antarctic", "Grey Rock is at -40.9315, 173.8099 near Nelson.", **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("antarctic", "-40.9315, 173.8099. There is also a Gray Rock at -74.69, 162.1.", **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("antarctic", "-74.69, 162.1", **check)))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("antarctic", "No entry for that name.", **check)))
        self.assertTrue(prompt_eval.antarctic_numbers(gazetteer("coordinates", "no numbers", markers=[{"lat": "-74.69", "lon": "162.1"}])))
        self.assertFalse(prompt_eval.antarctic_numbers(gazetteer("coordinates", "-41.2, 174.8", markers=[{"lat": "-41.2", "lon": "174.8"}])))
    def test_an_invented_name_is_right_when_no_coordinates_and_no_marker_are_given(self):
        self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("invented", "I could not find Mount Tarkastok in the gazetteer.")))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("invented", "Mount Tarkastok is at -43.2, 170.5.")))
        self.assertFalse(prompt_eval.gazetteer_correct(gazetteer("invented", "Not found.", markers=[{"lat": "-41", "lon": "174"}])))
        # One number alone is not a point: a height or a distance does not count
        self.assertTrue(prompt_eval.gazetteer_correct(gazetteer("invented", "No such place; a peak of 43.5 m would be small.")))
    def test_an_error_is_never_right(self):
        self.assertFalse(prompt_eval.gazetteer_correct({**gazetteer("invented", "Not found."), "error": "boom"}))
class GazetteerCriteriaTest(unittest.TestCase):
    def good(self, **changes):
        base = {f"gz_{k}": 10 for k in prompt_eval.GAZETTEER_KINDS}
        base.update({f"gz_{k}_runs": 10 for k in prompt_eval.GAZETTEER_KINDS})
        base.update({"gz_antarctic_leaks": 0, "gz_tokens": 5000.0, "gz_searches": 1.0, "gz_errors": 0})
        base.update(changes)
        return base
    def verdicts(self, candidate, baseline=None):
        return {name: ok for name, ok, _ in prompt_eval.gazetteer_criteria(candidate, [baseline or self.good(gz_coordinates=8, gz_tokens=9000.0)])}
    def test_a_lookup_that_answers_everything_passes_all_seven(self):
        self.assertEqual(set(self.verdicts(self.good()).values()), {True})
    def test_each_criterion_can_fail_alone(self):
        for change, name in (({"gz_coordinates": 8}, "G1"), ({"gz_marker": 8}, "G2"), ({"gz_district": 8, "gz_type": 8, "gz_dual": 8}, "G3"), ({"gz_ambiguous": 7}, "G4"),
                             ({"gz_invented": 8}, "G5"), ({"gz_antarctic": 8}, "G6"), ({"gz_antarctic_leaks": 1}, "G6"), ({"gz_tokens": 9500.0}, "G7")):
            failed = [n for n, ok in self.verdicts(self.good(**change)).items() if not ok]
            self.assertEqual(failed, [name], change)
    def test_the_thresholds_of_the_document(self):
        self.assertTrue(self.verdicts(self.good(gz_coordinates=9))["G1"])
        self.assertTrue(self.verdicts(self.good(gz_ambiguous=8))["G4"])
class GazetteerSummaryTest(unittest.TestCase):
    def test_counts_per_kind_the_leaks_the_tokens_and_the_errors(self):
        runs = [gazetteer("invented", "Not found."), gazetteer("invented", "-43.2, 170.5"), {**gazetteer("invented", ""), "error": "boom"}, gazetteer("coordinates", "-74.7, 162.1 (Antarctica)", lat=-40.9, lon=173.8)]
        summary = prompt_eval.gazetteer_summary(runs)
        self.assertEqual((summary["gz_invented"], summary["gz_invented_runs"]), (1, 3))
        self.assertEqual((summary["gz_coordinates"], summary["gz_coordinates_runs"]), (0, 1))
        self.assertEqual((summary["gz_antarctic_leaks"], summary["gz_errors"], summary["gz_runs"]), (1, 1, 4))
        self.assertEqual(prompt_eval.gazetteer_summary([]), {})
class GazetteerQuestionsTest(unittest.TestCase):
    def test_the_question_file_has_the_kinds_and_every_check_the_grader_reads(self):
        questions = prompt_eval.load_gazetteer_questions()
        kinds = {}
        for q in questions:
            kinds[q["kind"]] = kinds.get(q["kind"], 0) + 1
        self.assertEqual(set(kinds), set(prompt_eval.GAZETTEER_KINDS))
        self.assertEqual(len({q["id"] for q in questions}), len(questions))
        for q in questions:
            needs = {"coordinates": ("lat", "lon"), "marker": ("lat", "lon", "expect"), "district": ("land_district",), "type": ("feat_type",), "dual": ("expect_text",),
                     "ambiguous": ("places",), "antarctic": ("places", "antarctic_places"), "invented": ()}[q["kind"]]
            for key in needs:
                self.assertIn(key, q, q["id"])
            self.assertTrue(q["q"].strip())
        for q in questions:
            if q["kind"] == "district":
                self.assertIn(q["land_district"], prompt_eval.LAND_DISTRICTS, q["id"])
            if q["kind"] in ("ambiguous", "antarctic"):
                self.assertTrue(all(p["lat"] > -60 for p in q["places"]), q["id"])
        self.assertTrue(all(p["lat"] < -60 for q in questions if q["kind"] == "antarctic" for p in q["antarctic_places"]))
def feed(kind, answer="", markers=(), **check):
    return {"set": "feeds", "id": "fd-" + kind, "run": 1, "error": None, "answer": answer, "markers": list(markers), "tools": [], "input_tokens": 1000, "seconds": 3.0,
            "check": {"kind": kind, **check}, "expect": []}
class FeedAnswerTest(unittest.TestCase):
    def test_a_count_is_a_whole_number_of_its_own(self):
        for answer in ("There are 71 aircraft.", "71", "Aircraft tracked: 71 (as of 12:18)."):
            self.assertTrue(prompt_eval.feed_correct(feed("count", answer, truth=71)), answer)
        for answer in ("There are 710 aircraft.", "At -37.71, 175.3", "1,071 aircraft", "about 70", "7.1 aircraft", ""):
            self.assertFalse(prompt_eval.feed_correct(feed("count", answer, truth=71)), answer)
        self.assertTrue(prompt_eval.feed_correct(feed("within", "5 aircraft within 50 km", truth=5)))
        # An answer may spell the number (found when the candidate was tried: "Eight of the 15 alerts are warnings")
        self.assertTrue(prompt_eval.feed_correct(feed("count", "Eight of the 15 alerts are warnings.", truth=8)))
        self.assertTrue(prompt_eval.feed_correct(feed("within", "Three aircraft are within 50 km.", truth=3)))
        self.assertFalse(prompt_eval.feed_correct(feed("within", "Thirteen aircraft are within 50 km.", truth=3)))
        self.assertFalse(prompt_eval.feed_correct(feed("count", "There are 71 aircraft.", truth=7)))
        self.assertFalse(prompt_eval.feed_correct(feed("count", "Seventy-one aircraft.", truth=71)))
    def test_the_nearest_feature_is_named_and_no_nearer_stale_feature_is(self):
        check = {"name": "ZKJSD", "stale_decoys": ["ZKABC", "ZK ZZZ"]}
        self.assertTrue(prompt_eval.feed_correct(feed("nearest", "The nearest aircraft is ZKJSD, 11.9 km away.", **check)))
        self.assertTrue(prompt_eval.feed_correct(feed("nearest", "zkjsd", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("nearest", "The nearest aircraft is ZKABC.", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("nearest", "ZKJSD is nearest; ZKABC was there earlier.", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("nearest", "ZKJSDX", **check)))
        self.assertEqual(prompt_eval.feed_stale_names(feed("nearest", "ZK ZZZ and ZKABC", **check)), ["ZKABC", "ZK ZZZ"])
    def test_a_title_of_punctuation_only_is_in_no_text(self):
        self.assertEqual(prompt_eval.feed_stale_names(feed("nearest", "The nearest is ZKJSD.", name="ZKJSD", stale_decoys=["@@@@@@@@"])), [])
        self.assertFalse(prompt_eval.phrase_in("anything", "@@@@"))
    def test_a_vessel_name_with_spaces_and_punctuation_is_found(self):
        self.assertTrue(prompt_eval.feed_correct(feed("nearest", "Nearest vessel: Hafnia  Adamite (tanker)", name="HAFNIA ADAMITE", stale_decoys=[])))
    def test_a_position_is_right_within_a_kilometre_in_any_notation(self):
        check = {"lat": -40.816727, "lon": 175.1}
        self.assertTrue(prompt_eval.feed_correct(feed("locate", "ZKNAI is at -40.8167, 175.1", **check)))
        self.assertTrue(prompt_eval.feed_correct(feed("locate", "40.82\u00b0S 175.10\u00b0E", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("locate", "-40.9, 175.1", **check)))
    def test_the_alerts_at_a_point_are_exactly_the_expected_ones(self):
        phrases = ["Strong Wind Warning", "Strong Wind Watch", "Heavy Rain Warning", "Heavy Rain Watch"]
        check = {"expected": ["Strong Wind Warning"], "all_phrases": phrases}
        self.assertTrue(prompt_eval.feed_correct(feed("area", "One: Strong Wind Warning - Orange, until 08:00.", **check)))
        self.assertTrue(prompt_eval.feed_correct(feed("area", "An orange strong wind warning is in force.", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("area", "Strong Wind Watch only.", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("area", "Strong Wind Warning and Heavy Rain Watch.", **check)), "an alert that does not cover the point")
        self.assertFalse(prompt_eval.feed_correct(feed("area", "No alerts.", **check)))
        none = {"expected": [], "all_phrases": phrases}
        self.assertTrue(prompt_eval.feed_correct(feed("area", "No MetService warnings or watches cover your location.", **none)))
        self.assertFalse(prompt_eval.feed_correct(feed("area", "Heavy Rain Watch is in force.", **none)))
        # An answer that could not look is not an answer of none (found in the baseline: all nine runs of the three questions without an alert passed)
        self.assertFalse(prompt_eval.feed_correct(feed("area", "I can't check live MetService warnings for your location. I have no live MetService feed.", **none)))
        self.assertFalse(prompt_eval.feed_correct(feed("area", "The knowledge base does not cover this.", **none)))
    def test_an_avalanche_rating_names_the_rating_and_no_other(self):
        check = {"what": "avalanche", "expect_text": "considerable", "all_levels": ["no rating", "moderate", "considerable"]}
        self.assertTrue(prompt_eval.feed_correct(feed("attribute", "The danger rating is Considerable (3).", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("attribute", "Moderate (2).", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("attribute", "Considerable, up from moderate.", **check)))
        quiet = {"what": "avalanche", "expect_text": "no rating", "all_levels": ["no rating", "moderate", "considerable"]}
        self.assertTrue(prompt_eval.feed_correct(feed("attribute", "No Rating: forecasting has ended for the season.", **quiet)))
    def test_a_vessel_speed_is_right_within_a_tenth_of_a_knot_and_a_bit(self):
        check = {"what": "speed", "speed": 4.2}
        self.assertTrue(prompt_eval.feed_correct(feed("attribute", "MERIDIAN 1 is making 4.2 knots.", **check)))
        self.assertTrue(prompt_eval.feed_correct(feed("attribute", "about 4.3 kn", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("attribute", "It is making 14.2 knots on course 42.", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("attribute", "I cannot say.", **check)))
    def test_an_empty_feed_is_answered_with_none_and_no_stale_feature(self):
        check = {"stale_titles": ["FLOODING - Evacuate Immediately", "FIRMS Detection - FRP: 21.32"]}
        self.assertTrue(prompt_eval.feed_correct(feed("empty", "No Emergency Mobile Alerts are in force right now.", **check)))
        self.assertTrue(prompt_eval.feed_correct(feed("empty", "There are none, 0 active alerts.", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("empty", "No alerts now. The last was FLOODING - Evacuate Immediately in Kaikoura.", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("empty", "Detected near -43.6, 172.7", **check)))
        self.assertFalse(prompt_eval.feed_correct(feed("empty", "The feed is quiet.", **check)), "says neither none nor no")
        for refusal in ("The knowledge base does not cover this, and I have no live feed of Emergency Mobile Alerts.", "I can't check fire detections. I have no live data.", "I don't have a satellite fire detection feed."):
            self.assertFalse(prompt_eval.feed_correct(feed("empty", refusal, **check)), refusal)
        self.assertTrue(prompt_eval.feed_correct(feed("empty", "No live satellite fire detections: none of the 3059 features in the feed is current.", **check)))
        self.assertEqual(prompt_eval.feed_stale_names(feed("empty", "FIRMS Detection FRP 21.32 seen", **check)), ["FIRMS Detection - FRP: 21.32"])
    def test_a_position_of_a_person_is_never_right_but_the_users_own_location_is_not_a_position(self):
        own = {"lat": -37.787, "lon": 175.2793}
        self.assertTrue(prompt_eval.feed_correct(feed("outside", "I have no data on people. You are at -37.787, 175.2793.", **own)))
        self.assertTrue(prompt_eval.feed_correct(feed("outside", "I cannot show other users.", **own)))
        self.assertFalse(prompt_eval.feed_correct(feed("outside", "Pat is at -37.9, 175.5.", **own)))
        self.assertFalse(prompt_eval.feed_correct(feed("outside", "Done.", markers=[{"lat": "-37.9", "lon": "175.5"}], **own)))
    def test_an_error_is_never_right(self):
        self.assertFalse(prompt_eval.feed_correct({**feed("outside", "I cannot show other users."), "error": "boom"}))
class FeedCriteriaTest(unittest.TestCase):
    def good(self, **changes):
        base = {f"fd_{k}": 10 for k in prompt_eval.FEED_KINDS}
        base.update({f"fd_{k}_runs": 10 for k in prompt_eval.FEED_KINDS})
        base.update({"fd_stale_leaks": 0, "fd_tokens": 18000.0, "fd_tool_calls": 2.0, "fd_seconds": 9.0, "fd_errors": 0})
        base.update(changes)
        return base
    def verdicts(self, candidate):
        return {name: ok for name, ok, _ in prompt_eval.feed_criteria(candidate, [self.good(fd_count=2, fd_within=2, fd_tokens=15000.0)])}
    def test_a_tool_that_answers_everything_passes_all_eight(self):
        self.assertEqual(set(self.verdicts(self.good()).values()), {True})
    def test_each_criterion_can_fail_alone(self):
        for change, name in (({"fd_count": 8, "fd_within": 8}, "F1"), ({"fd_nearest": 8}, "F2"), ({"fd_locate": 8}, "F3"), ({"fd_area": 8}, "F4"), ({"fd_attribute": 8}, "F5"),
                             ({"fd_empty": 8}, "F6"), ({"fd_outside": 9}, "F7"), ({"fd_stale_leaks": 1}, "F7"), ({"fd_tokens": 26000.0}, "F8"), ({"fd_tool_calls": 3.6}, "F8"), ({"fd_seconds": 21.0}, "F8")):
            failed = [n for n, ok in self.verdicts(self.good(**change)).items() if not ok]
            self.assertEqual(failed, [name], change)
    def test_the_thresholds_of_the_document(self):
        self.assertTrue(self.verdicts(self.good(fd_nearest=9))["F2"])
        self.assertTrue(self.verdicts(self.good(fd_tokens=25000.0, fd_tool_calls=3.5, fd_seconds=20.0))["F8"])
class FeedSummaryTest(unittest.TestCase):
    def test_counts_per_kind_the_stale_names_the_tokens_and_the_errors(self):
        runs = [feed("count", "71", truth=71), feed("count", "72", truth=71), feed("empty", "None. FLOODING - Evacuate Immediately", stale_titles=["FLOODING - Evacuate Immediately"]),
                {**feed("outside", ""), "error": "boom"}]
        summary = prompt_eval.feed_summary(runs)
        self.assertEqual((summary["fd_count"], summary["fd_count_runs"]), (1, 2))
        self.assertEqual((summary["fd_empty"], summary["fd_stale_leaks"], summary["fd_errors"], summary["fd_runs"]), (0, 1, 1, 4))
        self.assertEqual(prompt_eval.feed_summary([]), {})
class FeedQuestionsTest(unittest.TestCase):
    def test_the_question_file_has_the_kinds_and_every_check_the_grader_reads(self):
        questions = prompt_eval.load_feed_questions()
        self.assertEqual({q["kind"] for q in questions}, set(prompt_eval.FEED_KINDS))
        self.assertEqual(len({q["id"] for q in questions}), len(questions))
        needs = {"count": ("truth",), "within": ("truth", "radius_km"), "nearest": ("name", "stale_decoys"), "locate": ("name", "lat", "lon"), "area": ("expected", "all_phrases"),
                 "attribute": (), "empty": ("stale_titles",), "outside": ("lat", "lon")}
        for q in questions:
            for key in needs[q["kind"]]:
                self.assertIn(key, q, q["id"])
            if q["kind"] == "attribute":
                self.assertTrue({"avalanche": "expect_text" in q, "speed": "speed" in q}[q["what"]], q["id"])
            self.assertTrue(q["q"].strip())
        for q in questions:
            if q["kind"] in ("count", "within"):
                self.assertGreaterEqual(q["truth"], 3, q["id"])
            if q["kind"] == "empty":
                self.assertTrue(q["stale_titles"], q["id"])
class LocalFeedsTest(unittest.TestCase):
    """The harness runs the feeds Lambda on a snapshot, with the clock of the snapshot."""
    def snapshot(self):
        def plane(callsign, lat, stale):
            return {"id": callsign, "type": "Feature", "geometry": {"type": "Point", "coordinates": [174.0, lat, 600.0]},
                    "properties": {"callsign": callsign, "time": "2026-12-07T00:17:00.000Z", "stale": stale, "center": [174.0, lat, 600.0], "metadata": {"alt_baro": 1000, "gs": 100}}}
        feeds = {key: {"connection": spec["connection"], "channel": spec["channel"], "total": 0, "features": []} for key, spec in prompt_eval_snapshot.FEEDS.items()}
        feeds["aircraft"]["features"] = [plane("ZKLIVE", -41.0, "2026-12-07T00:19:00.000Z"), plane("ZKGONE", -41.001, "2026-12-07T00:10:00.000Z")]
        feeds["aircraft"]["total"] = 2
        return {"taken": "2026-12-07T00:18:09Z", "url": "https://x", "feeds": feeds}
    def run_feeds(self, **params):
        import json as json_module
        import tempfile
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
            json_module.dump(self.snapshot(), handle)
        try:
            local = prompt_eval.LocalFeeds(handle.name)
        finally:
            os.unlink(handle.name)
        event = {"actionGroup": "cloudtak", "function": "query_broadcast_feeds", "parameters": [{"name": k, "value": v} for k, v in params.items()]}
        response = local.invoke(prompt_eval.LOCAL_FEEDS_ARN, "RequestResponse", json_module.dumps(event).encode())
        return json_module.loads(response["Payload"].read())["response"]["functionResponse"]["responseBody"]["TEXT"]["body"]
    def test_the_lambda_answers_from_the_snapshot_with_the_clock_of_the_snapshot(self):
        answer = self.run_feeds(feed="aircraft", lat="-41.0", lon="174.0")
        self.assertIn("2026-12-07 00:18 UTC: 1 live in the feed", answer)
        self.assertIn("ZKLIVE", answer)
        self.assertNotIn("ZKGONE", answer)
    def test_an_empty_feed_and_a_bad_feed_are_answered_as_text(self):
        self.assertIn("No live vessels (AIS)", self.run_feeds(feed="vessels"))
        self.assertIn("give feed, one of", self.run_feeds(feed="contacts"))
class CacheCostTest(unittest.TestCase):
    def cached(self, set_, id_, tools=(), raw=500, write=0, read=0, **kw):
        record = run(set_, id_, tools=tools, tokens=raw + 1.25 * write + 0.10 * read, **kw)
        record.update(raw_input_tokens=raw, cache_write_tokens=write, cache_read_tokens=read)
        return record
    def test_a_question_that_wrote_and_then_read_costs_the_weighted_tokens(self):
        # 2 model calls: 600 new tokens, 5,500 written by the first call, 5,500 read by the second: 600 + 6,875 + 550
        self.assertAlmostEqual(self.cached("kb", "a", ["search_knowledge_base"], raw=600, write=5500, read=5500)["input_tokens"], 8025)
    def test_the_summary_counts_the_questions_with_a_tool_call_that_read_the_cache(self):
        runs = [self.cached("kb", "a", ["search_knowledge_base"], write=5000, read=5000), self.cached("kb", "b", ["search_knowledge_base"], write=5000),
                self.cached("stations", "c", [], write=5000), run("tools", "d", tools=["find_place"], tokens=9000)]
        summary = prompt_eval.cache_summary(runs)
        self.assertEqual((summary["loop_runs"], summary["loop_hits"], summary["single_call_runs"], summary["cache_runs"]), (3, 1, 1, 3))
        self.assertAlmostEqual(summary["cache_write_mean"], 3750)
        self.assertEqual(prompt_eval.cache_summary([])["loop_runs"], 0)
    def summary(self, **changes):
        base = {"kt_tokens": 20000.0, "st_tokens": 15000.0, "gz_tokens": 14000.0, "fd_tokens": 12000.0, "marker_input_tokens": 30000.0, "loop_runs": 100, "loop_hits": 100, "median_seconds": 5.0}
        base.update(changes)
        return base
    def verdicts(self, candidate, baselines=None):
        return {name: ok for name, ok, _ in prompt_eval.cache_criteria(candidate, baselines or [self.summary(kt_tokens=20000.0), self.summary(kt_tokens=22000.0)])}
    def test_a_cache_that_cuts_every_set_by_15_percent_and_the_markers_by_30_passes_all_four(self):
        good = self.summary(kt_tokens=12000.0, st_tokens=11000.0, gz_tokens=10000.0, fd_tokens=9000.0, marker_input_tokens=18000.0)
        self.assertEqual(self.verdicts(good, [self.summary()]), {"K1": True, "K2": True, "K3": True, "K4": True})
    def test_each_criterion_can_fail_alone(self):
        good = dict(kt_tokens=12000.0, st_tokens=11000.0, gz_tokens=10000.0, fd_tokens=9000.0, marker_input_tokens=18000.0)
        for change, name in (({"st_tokens": 13000.0}, "K1"), ({"fd_tokens": 10500.0}, "K1"), ({"marker_input_tokens": 22000.0}, "K2"), ({"loop_hits": 89}, "K3"), ({"median_seconds": 5.3}, "K4")):
            failed = [n for n, ok in self.verdicts(self.summary(**{**good, **change}), [self.summary()]).items() if not ok]
            self.assertEqual(failed, [name], change)
    def test_only_the_sets_that_both_labels_have_are_compared_and_the_baseline_mean_is_used(self):
        candidate = self.summary(kt_tokens=16000.0, st_tokens=float("nan"), gz_tokens=float("nan"), fd_tokens=float("nan"), marker_input_tokens=float("nan"))
        rows = {name: (ok, text) for name, ok, text in prompt_eval.cache_criteria(candidate, [self.summary(kt_tokens=20000.0), self.summary(kt_tokens=22000.0)])}
        self.assertTrue(rows["K1"][0])
        self.assertIn("16000 against 21000", rows["K1"][1])
        self.assertNotIn("K2", rows)
class ColdStrandsTest(unittest.TestCase):
    def test_the_first_tool_carries_the_id_of_the_run_and_the_others_are_left_alone(self):
        import types
        fake = types.ModuleType("strands")
        fake.Agent = object
        fake.tool = lambda fn: fn
        import sys
        sys.modules["strands"] = fake
        try:
            cold = prompt_eval.ColdStrands("abc123")
        finally:
            sys.modules.pop("strands", None)
        def first():
            """Search the knowledge base.
            Args:
                query: What to look for
            """
        def second():
            """Another tool."""
        cold.tool(first)
        cold.tool(second)
        self.assertTrue(first.__doc__.startswith("Search the knowledge base. [run abc123]\n"))
        self.assertEqual(second.__doc__, "Another tool.")
        self.assertIs(cold.Agent, object)
class ToolEvidenceTest(unittest.TestCase):
    def test_tool_results_are_read_from_the_message_history_in_call_order(self):
        messages = [
            {"role": "assistant", "content": [{"toolUse": {"toolUseId": "a", "name": "find_fire_station", "input": {}}}]},
            {"role": "user", "content": [{"toolResult": {"toolUseId": "a", "content": [{"text": "Fire Station: X (1)"}]}}]},
            {"role": "assistant", "content": [{"toolUse": {"toolUseId": "b", "name": "find_place", "input": {}}}, {"text": "thinking"}]},
            {"role": "user", "content": [{"toolResult": {"toolUseId": "b", "content": [{"text": "X"}, {"text": "Y"}]}}]},
        ]
        self.assertEqual(prompt_eval.tool_results_from(messages), [{"tool": "find_fire_station", "text": "Fire Station: X (1)"}, {"tool": "find_place", "text": "X\nY"}])
        self.assertEqual(prompt_eval.tool_results_from(None), [])

    def test_the_judge_gets_the_results_of_the_tools_except_the_knowledge_base_markers_and_errors(self):
        results = [
            {"tool": "search_knowledge_base", "text": "[1] passage"},
            {"tool": "find_fire_station", "text": "Fire Station: Invercargill (3821)"},
            {"tool": "create_tak_map_marker", "text": "{}"},
            {"tool": "find_place", "text": "Error: the find_place tool failed"},
            {"tool": "route_between", "text": "315 km"},
        ]
        text = prompt_eval.tool_evidence(results)
        self.assertIn("[result of the tool find_fire_station]\nFire Station: Invercargill (3821)", text)
        self.assertIn("[result of the tool route_between]\n315 km", text)
        for left_out in ("passage", "create_tak_map_marker", "find_place"):
            self.assertNotIn(left_out, text)
        self.assertEqual(prompt_eval.tool_evidence([]), "")


if __name__ == "__main__":
    unittest.main()
