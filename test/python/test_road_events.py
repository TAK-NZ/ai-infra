"""Tests of query_road_events, the road event part of lambda/geojson-query/index.py. The events have the fields of the NZTA Journeys feed (delays.json)."""
import json
import os
import re
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
from _stubs import load_module  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
geojson = load_module(os.path.join(ROOT, "lambda", "geojson-query", "index.py"), "geojson_query_roads")


class FakeResponse:
    def __init__(self, payload):
        self._body = json.dumps(payload).encode()

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def event(name, event_type, impact, status, island, lon=170.0, lat=-45.0, **props):
    base = {
        "Name": f"{event_type}: {name}", "LocationArea": name, "EventType": event_type, "Impact": impact, "Status": status, "EventIsland": island,
        "EventDescription": "Slip", "AlternativeRoute": "Not Applicable", "StartDate": "2026-12-07 16:41:00", "StartDateNice": "7 Dec 2026 4:41pm",
        "EndDateNice": "", "ExpectedResolutionText": "Until further notice", "EventComments": "",
    }
    base.update(props)
    geometry = {"type": "Point", "coordinates": [lon, lat]} if lon is not None else None
    return {"type": "Feature", "geometry": geometry, "properties": base}


def closure(name, status="Active", island="South Island", **kw):
    return event(name, "Road Closure", "Road Closed", status, island, **kw)


def call(params, features, error=None):
    event_in = {"actionGroup": "roads", "function": "query_road_events", "parameters": [{"name": k, "value": str(v)} for k, v in params.items()]}
    opener = mock.patch.object(geojson.urllib.request, "urlopen", side_effect=error, return_value=None if error else FakeResponse({"features": features, "lastUpdated": 1796626522}))
    with opener as patched:
        result = geojson.handler(event_in, None)
    return result["response"]["functionResponse"]["responseBody"]["TEXT"]["body"], patched


def items(body):
    return [line for line in body.split("\n") if re.match(r"\d+\. ", line)]


FEATURES = [
    closure("SH 94 Te Anau to Milford", EventDescription="Slip", EventComments="A slip at Lake Gunn has closed the Milford Road. Update at 7.30am."),
    closure("SH 80 to Mount Cook Village", AlternativeRoute="No Detour Available.", EventDescription="Strong Winds"),
    closure("SH 7 Hanmer turn-off to Springs Junction", status="Scheduled", StartDate="2026-12-14 07:00:00", StartDateNice="14 Dec 2026 7:00am", EndDateNice="15 Dec 2026 6:00pm"),
    closure("SH 1 Glenside Off-ramp", island="North Island", lon=174.8, lat=-41.2),
    event("SH 65 Shenandoah", "Scheduled Road Work", "Road Closed - will be opened at defined intervals", "Scheduled", "South Island"),
    event("SH 6 Coal Creek", "Road Work", "Delays", "Active", "South Island", EventComments="Stop/Go traffic management"),
    event("SH 1 Mataura", "Road Hazard", "Caution", "Active", "South Island", EventDescription="Trees across the road"),
    event("SH 8 Fairlie to Omarama", "Area Warning", "Caution", "Active", "South Island", EventDescription="Strong wind warning"),
    event("SH 7 Kaiata to Stillwater", "Road Work", "Caution", "Active", "South Island"),
    event("SH 16 Newton Road", "Road Work", "Caution", "Active", "North Island"),
    event("SH 80 Mount Cook Road", "Road Work", "Caution", "Active", "South Island"),
    event("South Island council websites", "News", None, None, None, lon=None, lat=None),
]


class RoadEventsTest(unittest.TestCase):
    def test_default_lists_the_closures_active_first_with_the_counts_of_every_kind(self):
        body, _ = call({}, FEATURES)
        counts = body.split("\n")[1]
        self.assertEqual(counts, "All events in this area: closures: 3 active, 2 scheduled; delays: 1 active; warnings and hazards: 2 active; road works: 3 active.")
        listed = items(body)
        self.assertEqual(len(listed), 5)
        self.assertTrue(all("CLOSURE" in line or "CLOSED AT TIMES" in line for line in listed))
        self.assertEqual([line.split()[1] for line in listed], ["ACTIVE"] * 3 + ["SCHEDULED"] * 2)
        self.assertIn("Listing closures, 5 in total, active first:", body)

    def test_island_limits_the_counts_and_the_list(self):
        body, _ = call({"island": "south"}, FEATURES)
        self.assertIn("NZTA road events, South Island", body)
        self.assertIn("closures: 2 active, 2 scheduled;", body)
        self.assertNotIn("Glenside", body)
        north, _ = call({"island": "North Island"}, FEATURES)
        self.assertIn("Glenside", north)
        self.assertNotIn("Milford", north)

    def test_a_bad_island_is_an_error_and_not_a_nation_wide_answer(self):
        body, patched = call({"island": "Stewart"}, FEATURES)
        self.assertEqual(body, "Error: island must be North Island or South Island")
        patched.assert_not_called()

    def test_closed_at_set_intervals_counts_as_a_closure_and_says_so(self):
        body, _ = call({"island": "South Island"}, FEATURES)
        self.assertIn("SCHEDULED CLOSED AT TIMES (opened at set intervals): SH 65 Shenandoah", body)

    def test_the_closure_line_has_place_cause_detour_time_and_note(self):
        body, _ = call({"island": "South Island"}, FEATURES)
        self.assertIn("1. ACTIVE CLOSURE: SH 94 Te Anau to Milford. Slip. From 7 Dec 2026 4:41pm until further notice. Note: A slip at Lake Gunn has closed the Milford Road. Update at 7.30am.", body)
        self.assertIn("Detour: No Detour Available. From", body)
        self.assertNotIn("Not Applicable", body)
        self.assertIn("From 14 Dec 2026 7:00am until 15 Dec 2026 6:00pm", body)

    def test_the_other_kinds(self):
        delays, _ = call({"kind": "delays"}, FEATURES)
        self.assertIn("1. ACTIVE DELAYS: SH 6 Coal Creek", delays)
        self.assertIn("Note: Stop/Go traffic management", delays)
        warnings, _ = call({"kind": "warnings"}, FEATURES)
        self.assertIn("SH 1 Mataura", warnings)
        self.assertIn("SH 8 Fairlie to Omarama", warnings)
        works, _ = call({"kind": "roadworks", "island": "South Island"}, FEATURES)
        self.assertIn("SH 7 Kaiata to Stillwater", works)
        self.assertNotIn("Newton Road", works)
        self.assertNotIn("Note:", works)

    def test_kind_all_lists_closures_before_the_rest(self):
        body, _ = call({"kind": "all", "island": "South Island"}, FEATURES)
        listed = items(body)
        kinds = [line.split(":")[0].split(" ", 1)[1] for line in listed]
        self.assertEqual(kinds[0], "ACTIVE CLOSURE")
        self.assertLess(max(i for i, k in enumerate(kinds) if "CLOSURE" in k or "CLOSED" in k), min(i for i, k in enumerate(kinds) if "DELAYS" in k or "WARNING" in k or "ROAD WORKS" in k))

    def test_news_and_events_without_a_status_are_left_out(self):
        body, _ = call({"kind": "all"}, FEATURES)
        self.assertNotIn("council websites", body)

    def test_highway_matches_the_whole_number(self):
        body, _ = call({"highway": "State Highway 1", "kind": "all"}, FEATURES)
        self.assertIn("NZTA road events, New Zealand, SH 1 (", body)
        self.assertIn("SH 1 Glenside", body)
        self.assertIn("SH 1 Mataura", body)
        self.assertNotIn("SH 16", body)
        self.assertNotIn("SH 7", body)
        sh8, _ = call({"highway": "sh8", "kind": "all"}, FEATURES)
        self.assertIn("SH 8 Fairlie", sh8)
        self.assertNotIn("SH 80", sh8)
        sh80, _ = call({"highway": "SH 80", "kind": "all"}, FEATURES)
        self.assertIn("SH 80 to Mount Cook", sh80)
        self.assertNotIn("Fairlie", sh80)

    def test_a_bad_highway_is_an_error(self):
        body, patched = call({"highway": "Milford Road"}, FEATURES)
        self.assertTrue(body.startswith("Error: highway must be a state highway"))
        patched.assert_not_called()

    def test_filter_text_finds_a_word_in_the_place_or_the_comments(self):
        body, _ = call({"filter_text": "milford", "kind": "all"}, FEATURES)
        self.assertIn("SH 94 Te Anau to Milford", body)
        self.assertNotIn("Mount Cook", body)
        self.assertIn("mentioning 'milford'", body)

    def test_position_keeps_events_within_the_radius_nearest_first_with_the_distance(self):
        features = [
            closure("Further", lon=174.01, lat=-41.0),
            closure("Nearby", lon=174.0, lat=-41.001),
            closure("At the position", lon=174.0, lat=-41.0),
            closure("Outside", lon=170.0, lat=-45.0),
            closure("No position", lon=None, lat=None),
        ]
        body, _ = call({"lat": -41.0, "lon": 174.0, "radius_km": 5}, features)
        listed = items(body)
        self.assertEqual([line.split("CLOSURE: ")[1].split(" (")[0] for line in listed], ["At the position", "Nearby", "Further"])
        self.assertIn("(0 km away)", listed[0])
        self.assertIn("(1 km away)", listed[2])
        self.assertNotIn("Outside", body)
        self.assertNotIn("No position", body)
        self.assertIn("within 5 km of -41, 174", body)

    def test_an_empty_list_still_gives_the_counts(self):
        body, _ = call({"island": "North Island", "kind": "delays"}, FEATURES)
        self.assertIn("All events in this area: closures: 1 active; road works: 1 active.", body)
        self.assertIn("No delays (active or scheduled) match.", body)
        none, _ = call({"filter_text": "zzzz"}, FEATURES)
        self.assertIn("All events in this area: none.", none)

    def test_a_long_list_is_cut_by_size_and_the_rest_is_reached_with_offset(self):
        many = [closure(f"SH 2 Place {n:03d}", EventComments="x" * 400) for n in range(60)]
        first, _ = call({}, many)
        self.assertLessEqual(len(first), geojson.ROAD_EVENTS_CHARS + 600)
        self.assertIn("closures: 60 active", first)
        shown = len(items(first))
        self.assertTrue(0 < shown < 60)
        self.assertIn(f"{60 - shown} more of this list are not shown here. To get them call again with offset={shown}", first)
        second, _ = call({"offset": shown}, many)
        self.assertIn(f"{shown + 1}. ACTIVE CLOSURE: SH 2 Place {shown:03d}", second)
        self.assertNotIn(f"{shown}. ACTIVE CLOSURE", second)
        numbers = [int(line.split(".")[0]) for line in items(first) + items(second)]
        self.assertEqual(sorted(set(numbers)), list(range(1, max(numbers) + 1)))

    def test_the_south_island_closures_always_fit_in_one_answer(self):
        many = [closure(f"SH 2 Place {n:03d}", EventComments="x" * 400, AlternativeRoute="y" * 300) for n in range(19)]
        body, _ = call({}, many)
        self.assertEqual(len(items(body)), 19)
        self.assertNotIn("not shown", body)

    def test_an_offset_past_the_end_says_so(self):
        body, _ = call({"offset": 9}, FEATURES)
        self.assertIn("There are only 5; offset 9 is past the end.", body)

    def test_bad_arguments_are_errors(self):
        self.assertEqual(call({"kind": "everything"}, FEATURES)[0], "Error: kind must be one of closures, delays, warnings, roadworks or all")
        self.assertEqual(call({"lat": "abc", "lon": "1"}, FEATURES)[0], "Error: lat, lon, radius_km and offset must be numbers")

    def test_it_reads_only_the_nzta_feed(self):
        _, patched = call({"url": "http://169.254.169.254/latest/meta-data/"}, FEATURES)
        self.assertEqual(patched.call_args.args[0], geojson.ROAD_EVENTS_URL)

    def test_the_failure_is_text(self):
        body, _ = call({}, [], error=OSError("boom"))
        self.assertEqual(body, "Error: the NZTA road events could not be read: OSError")

    def test_the_time_of_the_feed_is_in_nz_time(self):
        body, _ = call({}, FEATURES)
        self.assertIn("(feed updated 7 Dec 2026 7:55pm NZ time)", body)

    def test_query_geojson_is_unchanged_and_the_envelope_names_the_function(self):
        event_in = {"actionGroup": "geo", "function": "query_geojson", "parameters": [{"name": "url", "value": "https://example.test/x.json"}]}
        with mock.patch.object(geojson.urllib.request, "urlopen", return_value=FakeResponse({"features": [{"geometry": {}, "properties": {"name": "a"}}]})):
            result = geojson.handler(event_in, None)
        self.assertIn("Found 1 feature(s)", result["response"]["functionResponse"]["responseBody"]["TEXT"]["body"])
        _, patched = call({}, FEATURES)
        self.assertEqual(patched.call_count, 1)


if __name__ == "__main__":
    unittest.main()
