import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
from _stubs import load_module  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
arcgis = load_module(os.path.join(ROOT, "lambda", "arcgis-geocode", "index.py"), "arcgis_geocode_index")


def invoke(function, params):
    event = {
        "actionGroup": "geo",
        "function": function,
        "parameters": [{"name": k, "value": v} for k, v in params.items()],
    }
    result = arcgis.handler(event, None)
    return result["response"]["functionResponse"]["responseBody"]["TEXT"]["body"], result


class NameMatchesTest(unittest.TestCase):
    def test_exact_match(self):
        self.assertTrue(arcgis._name_matches("Lake Taupo", "Lake Taupo, Waikato"))

    def test_small_typo_is_accepted(self):
        self.assertTrue(arcgis._name_matches("Wellingtn central", "Wellington Central, NZ"))

    def test_single_shared_word_is_rejected(self):
        self.assertFalse(arcgis._name_matches("Mount Cook village", "Mount Albert"))

    def test_query_without_long_words_matches(self):
        self.assertTrue(arcgis._name_matches("SH1", "anything"))


class FormatTest(unittest.TestCase):
    def test_fmt_min(self):
        self.assertEqual(arcgis._fmt_min(45), "45 min")
        self.assertEqual(arcgis._fmt_min(60), "1 h 00 min")
        self.assertEqual(arcgis._fmt_min(125.4), "2 h 05 min")

    def test_road_name(self):
        self.assertEqual(arcgis._road_name("Turn left on Queen Street toward City"), "Queen Street")
        self.assertEqual(arcgis._road_name("Merge onto 1"), "SH1")
        self.assertEqual(arcgis._road_name("Continue on Kingston Road (6)"), "Kingston Road (SH6)")
        self.assertEqual(arcgis._road_name("Continue on 6 (Kingston Road)"), "Kingston Road (SH6)")
        self.assertIsNone(arcgis._road_name("Arrive at destination"))

    def test_via_joins_legs_and_keeps_long_ones(self):
        steps = [
            {"text": "Head on Main Road", "length": 10},
            {"text": "Continue on Main Road", "length": 10},
            {"text": "Turn on Side Street", "length": 5},
            {"text": "Arrive", "length": 0},
        ]
        self.assertEqual(arcgis._via(steps), "Main Road 20 km")

    def test_via_empty_when_no_long_leg(self):
        self.assertEqual(arcgis._via([{"text": "Turn on Side Street", "length": 5}]), "")


class GeometryTest(unittest.TestCase):
    def test_haversine_km(self):
        self.assertAlmostEqual(arcgis.haversine_km(0, 0, 1, 0), 111.19, delta=0.1)
        self.assertEqual(arcgis.haversine_km(10, 10, 10, 10), 0.0)

    def test_point_index_within(self):
        index = arcgis._PointIndex([(174.0, -41.0)])
        self.assertTrue(index.within(174.0, -41.0, 0.1))
        self.assertTrue(index.within(174.005, -41.0, 1.0))
        self.assertFalse(index.within(174.5, -41.0, 1.0))


class HandlerTest(unittest.TestCase):
    def test_find_place(self):
        with mock.patch.object(arcgis, "find_place", return_value="Taupo") as fp:
            body, result = invoke("find_place", {"query": " Taupo ", "lat": "-38.7", "lon": "176.0"})
        fp.assert_called_once_with("Taupo", -38.7, 176.0)
        self.assertEqual(body, "Taupo")
        self.assertEqual(result["response"]["function"], "find_place")
        self.assertEqual(result["messageVersion"], "1.0")

    def test_find_place_without_position(self):
        with mock.patch.object(arcgis, "find_place", return_value="x") as fp:
            invoke("find_place", {"query": "Taupo"})
        fp.assert_called_once_with("Taupo", None, None)

    def test_find_place_missing_query(self):
        body, _ = invoke("find_place", {})
        self.assertEqual(body, "Error: query parameter is required")

    def test_reverse_geocode(self):
        with mock.patch.object(arcgis, "reverse_geocode", return_value="1 Main St") as rg:
            body, _ = invoke("reverse_geocode", {"lat": "-41.2", "lon": "174.7"})
        rg.assert_called_once_with(-41.2, 174.7)
        self.assertEqual(body, "1 Main St")

    def test_route_between(self):
        with mock.patch.object(arcgis, "route_between", return_value="Route: a to b") as rb:
            body, _ = invoke("route_between", {"origin": " Napier ", "destination": "Taupo"})
        rb.assert_called_once_with("Napier", "Taupo")
        self.assertEqual(body, "Route: a to b")

    def test_route_between_missing_parameters(self):
        body, _ = invoke("route_between", {"origin": "Napier"})
        self.assertEqual(body, "Error: origin and destination are required")

    def test_unknown_function(self):
        body, _ = invoke("fly_to", {})
        self.assertEqual(body, "Unknown function: fly_to")

    def test_exception_becomes_geocode_error(self):
        with mock.patch.object(arcgis, "find_place", side_effect=RuntimeError("token failed")):
            body, _ = invoke("find_place", {"query": "Taupo"})
        self.assertEqual(body, "Geocode error: token failed")


if __name__ == "__main__":
    unittest.main()
