import json
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
from _stubs import load_module  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
geojson = load_module(os.path.join(ROOT, "lambda", "geojson-query", "index.py"), "geojson_query_index")


class FakeResponse:
    def __init__(self, payload):
        self._body = json.dumps(payload).encode()

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def feature(lon, lat, **props):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": props}


def call(params, payload=None, error=None):
    event = {
        "actionGroup": "geo",
        "function": "query_geojson",
        "parameters": [{"name": k, "value": v} for k, v in params.items()],
    }
    patcher = mock.patch.object(
        geojson.urllib.request,
        "urlopen",
        side_effect=error if error else None,
        return_value=None if error else FakeResponse(payload),
    )
    with patcher:
        result = geojson.handler(event, None)
    return result["response"]["functionResponse"]["responseBody"]["TEXT"]["body"], result


class HaversineTest(unittest.TestCase):
    def test_zero_distance(self):
        self.assertEqual(geojson.haversine_km(-41.0, 174.0, -41.0, 174.0), 0.0)

    def test_known_distance(self):
        # Wellington to Auckland is about 493 km in a straight line
        km = geojson.haversine_km(-41.2866, 174.7756, -36.8485, 174.7633)
        self.assertAlmostEqual(km, 493, delta=3)

    def test_one_degree_of_latitude(self):
        self.assertAlmostEqual(geojson.haversine_km(0, 0, 1, 0), 111.19, delta=0.1)


class NearestDistanceTest(unittest.TestCase):
    def test_point(self):
        d = geojson.nearest_distance_km({"type": "Point", "coordinates": [174.0, -41.0]}, -41.0, 174.0)
        self.assertEqual(d, 0.0)

    def test_line_string_uses_nearest_vertex(self):
        geometry = {"type": "LineString", "coordinates": [[174.0, -41.0], [175.0, -41.0]]}
        self.assertEqual(geojson.nearest_distance_km(geometry, -41.0, 175.0), 0.0)

    def test_polygon_uses_ring_vertices(self):
        geometry = {"type": "Polygon", "coordinates": [[[0, 0], [0, 1], [1, 1], [0, 0]]]}
        self.assertAlmostEqual(geojson.nearest_distance_km(geometry, 1, 1), 0.0)

    def test_multi_polygon(self):
        geometry = {"type": "MultiPolygon", "coordinates": [[[[10, 10], [10, 11], [11, 11], [10, 10]]], [[[0, 0], [0, 1], [1, 1], [0, 0]]]]}
        self.assertAlmostEqual(geojson.nearest_distance_km(geometry, 0, 0), 0.0)

    def test_empty_geometry_is_infinite(self):
        self.assertEqual(geojson.nearest_distance_km({}, 0, 0), float("inf"))
        self.assertEqual(geojson.nearest_distance_km({"type": "LineString", "coordinates": []}, 0, 0), float("inf"))


class TextHelpersTest(unittest.TestCase):
    def test_props_match_text_is_case_insensitive_over_values(self):
        props = {"road": "State Highway 1", "count": 3}
        self.assertTrue(geojson.props_match_text(props, "highway"))
        self.assertTrue(geojson.props_match_text(props, "3"))
        self.assertFalse(geojson.props_match_text(props, "road"))

    def test_clean_vms_message(self):
        raw = "SH1[nl]CLOSED[jl3]AHEAD[np]USE SH2"
        self.assertEqual(geojson.clean_vms_message(raw), "SH1 CLOSED AHEAD | USE SH2")


class HandlerTest(unittest.TestCase):
    def test_missing_url(self):
        body, _ = call({})
        self.assertEqual(body, "Error: url parameter is required")

    def test_fetch_error(self):
        body, _ = call({"url": "https://example.test/x.json"}, error=OSError("boom"))
        self.assertEqual(body, "Error fetching https://example.test/x.json: boom")

    def test_proximity_filter(self):
        payload = {
            "lastUpdated": "2024-01-01",
            "features": [feature(174.0, -41.0, name="near"), feature(170.0, -45.0, name="far")],
        }
        body, _ = call({"url": "u", "lat": "-41.0", "lon": "174.0", "radius_km": "10"}, payload)
        self.assertIn("Found 1 feature(s)", body)
        self.assertIn("Last updated: 2024-01-01", body)
        self.assertIn("name: near", body)
        self.assertNotIn("far", body)

    def test_text_filter(self):
        payload = {"features": [feature(1, 1, name="Bridge closed"), feature(1, 1, name="Open road")]}
        body, _ = call({"url": "u", "filter_text": "BRIDGE"}, payload)
        self.assertIn("Found 1 feature(s)", body)
        self.assertIn("Bridge closed", body)
        self.assertNotIn("Open road", body)

    def test_no_match_message(self):
        payload = {"features": [feature(174.0, -41.0, name="a")]}
        body, _ = call({"url": "u", "filter_text": "zzz", "lat": "-41", "lon": "174", "radius_km": "5"}, payload)
        self.assertEqual(body, "No matching features found. (filter: 'zzz') (within 5.0km of -41.0,174.0)")

    def test_truncation_at_max_response_chars(self):
        features = [feature(1, 1, name="x" * 500) for _ in range(100)]
        body, _ = call({"url": "u"}, {"features": features})
        self.assertLessEqual(len(body), geojson.MAX_RESPONSE_CHARS + 100)
        self.assertRegex(body, r"\.\.\. \(\d+ more results truncated\)$")

    def test_empty_values_are_skipped(self):
        payload = {"features": [feature(1, 1, name="a", empty="", none=None, items=[])]}
        body, _ = call({"url": "u"}, payload)
        self.assertIn("name: a", body)
        self.assertNotIn("empty", body)
        self.assertNotIn("none", body)

    def test_response_envelope(self):
        _, result = call({}, {"features": []})
        self.assertEqual(result["messageVersion"], "1.0")
        self.assertEqual(result["response"]["actionGroup"], "geo")
        self.assertEqual(result["response"]["function"], "query_geojson")
        self.assertIn("body", result["response"]["functionResponse"]["responseBody"]["TEXT"])


if __name__ == "__main__":
    unittest.main()
