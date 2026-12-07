import json
import os
import sys
import unittest
import urllib.error
from datetime import datetime, timedelta, timezone
from unittest import mock
sys.path.insert(0, os.path.dirname(__file__))
from _stubs import load_module  # noqa: E402
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
feeds = load_module(os.path.join(ROOT, "lambda", "cloudtak-feeds", "index.py"), "cloudtak_feeds_index")
NOW = datetime(2026, 12, 7, 0, 18, 9, tzinfo=timezone.utc)
def iso(delta_minutes):
    return (NOW + timedelta(minutes=delta_minutes)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
def plane(callsign, lat, lon, stale_in=1, **meta):
    return {"id": callsign, "type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat, 600.0]},
            "properties": {"callsign": callsign, "time": iso(-1), "stale": iso(stale_in), "course": 113.7, "center": [lon, lat, 600.0],
                           "metadata": {"alt_baro": 2175, "gs": 120.4, "squawk": "1200", "emergency": "none", **meta}}}
def vessel(name, lat, lon, stale_in=1, sog=12.34):
    return {"id": name, "type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {"callsign": name, "time": iso(-1), "stale": iso(stale_in), "remarks": "MMSI: 5120\nFlag: New Zealand\nShip Type: 36 (Sailing)",
                           "metadata": {"NAME": name, "MMSI": 5120, "SOG": sog, "COG": 90, "DEST": "AUCKLAND"}}}
SQUARE = [[[170.0, -44.0], [171.0, -44.0], [171.0, -43.0], [170.0, -43.0], [170.0, -44.0]]]
def alert(title, area, ring=SQUARE, stale_in=60, severity="Moderate"):
    remarks = f"Description: Gales. Impact: damage.\nSeverity: {severity}\nUrgency: Future\nOnset (NZ): 07/12/2026, 18:00 NZDT (in 4 hours)\nOnset (UTC): 2026-12-07T05:00:00.000Z\nExpires (NZ): 08/12/2026, 08:00 NZDT (in 18 hours)"
    polygon = {"id": title, "type": "Feature", "geometry": {"type": "Polygon", "coordinates": ring},
               "properties": {"callsign": title, "time": iso(-5), "stale": iso(stale_in), "remarks": remarks, "center": [170.5, -43.5, 0], "metadata": {"areaDesc": area}}}
    label = {"id": title + "-label", "type": "Feature", "geometry": {"type": "Point", "coordinates": [170.5, -43.5]}, "properties": dict(polygon["properties"])}
    return [polygon, label]
class Fixture(unittest.TestCase):
    def query(self, feed, features, lat=None, lon=None, radius=None, text=""):
        return feeds.query(feed, lat, lon, radius, text, features, NOW)
class LiveTest(Fixture):
    def test_a_stale_feature_is_never_returned_and_the_count_is_of_live_features(self):
        features = [plane("ZKAAA", -41.0, 174.0), plane("ZKOLD", -41.0, 174.001, stale_in=-60), plane("ZKBBB", -41.5, 174.0, stale_in=0)]
        answer = self.query("aircraft", features, lat=-41.0, lon=174.0)
        self.assertIn("2 live in the feed, 2 match", answer)
        self.assertIn("ZKAAA", answer)
        self.assertIn("ZKBBB", answer)
        self.assertNotIn("ZKOLD", answer)
    def test_a_feed_without_a_live_feature_says_so_with_the_age_of_the_newest_and_names_no_stale_one(self):
        stale = plane("ZKOLD", -41.0, 174.0, stale_in=-60)
        stale["properties"]["time"] = "2026-11-01T06:40:38.000Z"
        answer = self.query("aircraft", [stale])
        self.assertIn("No live aircraft (ADS-B)", answer)
        self.assertIn("none of the 1 features in the feed is current", answer)
        self.assertIn("2026-11-01 06:40 UTC", answer)
        self.assertNotIn("ZKOLD", answer)
    def test_a_feature_without_a_stale_time_is_live(self):
        feature = plane("ZKAAA", -41.0, 174.0)
        del feature["properties"]["stale"]
        self.assertIn("1 live", self.query("aircraft", [feature]))
class PolygonFeedTest(Fixture):
    def test_each_alert_counts_once_the_label_points_are_not_alerts(self):
        features = alert("Strong Wind Warning - Orange", "Canterbury") + alert("Heavy Rain Watch", "Otago")
        answer = self.query("weather_warnings", features)
        self.assertIn("2 live in the feed, 2 match", answer)
        self.assertIn("By title: Heavy Rain Watch x1; Strong Wind Warning - Orange x1", answer)
        self.assertEqual(answer.count("\n- "), 2)
    def test_a_position_inside_the_polygon_is_at_0_km_and_says_so(self):
        answer = self.query("weather_warnings", alert("Strong Wind Warning - Orange", "Canterbury"), lat=-43.5, lon=170.5)
        self.assertIn("0.0 km (the position is inside)", answer)
    def test_a_position_outside_is_at_the_distance_of_the_nearest_vertex_and_radius_keeps_the_inside_and_the_near(self):
        features = alert("Strong Wind Warning - Orange", "Canterbury")
        far = self.query("weather_warnings", features, lat=-43.5, lon=172.0)
        self.assertRegex(far, r"\| 9\d\.\d km")
        self.assertIn("0 match", self.query("weather_warnings", features, lat=-43.5, lon=172.0, radius=50))
        self.assertIn("1 match", self.query("weather_warnings", features, lat=-43.5, lon=172.0, radius=100))
        self.assertIn("0 match", self.query("weather_warnings", features, lat=-43.5, lon=172.0, radius=95))
        self.assertIn("1 match", self.query("weather_warnings", features, lat=-43.5, lon=170.5, radius=1))
    def test_a_hole_in_a_polygon_is_not_inside(self):
        hole = [[170.4, -43.6], [170.6, -43.6], [170.6, -43.4], [170.4, -43.4], [170.4, -43.6]]
        features = alert("Strong Wind Warning - Orange", "Canterbury", ring=SQUARE + [hole])
        self.assertNotIn("(the position is inside)", self.query("weather_warnings", features, lat=-43.5, lon=170.5))
        self.assertIn("(the position is inside)", self.query("weather_warnings", features, lat=-43.9, lon=170.1))
    def test_a_multipolygon_is_inside_when_any_of_its_polygons_is(self):
        multi = {"type": "MultiPolygon", "coordinates": [SQUARE, [[[175.0, -41.0], [176.0, -41.0], [176.0, -40.0], [175.0, -40.0], [175.0, -41.0]]]]}
        self.assertEqual(feeds.distance_km(multi, -40.5, 175.5), 0.0)
        self.assertEqual(feeds.distance_km(multi, -43.5, 170.5), 0.0)
        self.assertGreater(feeds.distance_km(multi, -42.0, 173.0), 50)
    def test_the_hazard_filter_finds_the_title_first_and_the_details_only_when_no_title_has_the_words(self):
        features = alert("Strong Wind Warning - Orange", "Canterbury") + alert("Heavy Rain Watch", "Otago")
        self.assertIn("1 match 'warning'", self.query("weather_warnings", features, text="warning"))
        self.assertIn("1 match 'otago'", self.query("weather_warnings", features, text="otago"))
        self.assertIn("2 match 'gales'", self.query("weather_warnings", features, text="gales"))
        self.assertIn("0 match 'volcano'", self.query("weather_warnings", features, text="volcano"))
    def test_relative_times_and_utc_lines_are_left_out_of_an_alert(self):
        answer = self.query("weather_warnings", alert("Strong Wind Warning - Orange", "Canterbury"))
        self.assertIn("Onset (NZ): 07/12/2026, 18:00 NZDT", answer)
        self.assertNotIn("hours ago", answer)
        self.assertNotIn("in 18 hours", answer)
        self.assertNotIn("(UTC)", answer)
class OrderAndSizeTest(Fixture):
    def test_with_a_position_the_nearest_come_first_and_at_most_15_are_listed_with_the_number_of_matches(self):
        features = [plane(f"ZK{n:03d}", -41.0 - n * 0.01, 174.0) for n in range(40)]
        answer = self.query("aircraft", features, lat=-41.0, lon=174.0)
        self.assertIn("40 live in the feed, 40 match by distance from -41.0, 174.0; showing the first 15:", answer)
        self.assertEqual(answer.count("\n- "), 15)
        self.assertLess(answer.index("ZK000"), answer.index("ZK001"))
        self.assertNotIn("ZK020", answer)
    def test_without_a_position_alerts_come_most_severe_first_and_other_feeds_newest_first(self):
        features = alert("Minor one", "A", severity="Minor") + alert("Severe one", "B", severity="Severe") + alert("Moderate one", "C", severity="Moderate")
        answer = self.query("weather_warnings", features)
        self.assertLess(answer.index("- Severe one |"), answer.index("- Moderate one |"))
        self.assertLess(answer.index("- Moderate one |"), answer.index("- Minor one |"))
        old, new = plane("ZKOLD", -41.0, 174.0), plane("ZKNEW", -41.0, 174.0)
        old["properties"]["time"], new["properties"]["time"] = iso(-30), iso(-1)
        newest_first = self.query("aircraft", [old, new])
        self.assertLess(newest_first.index("ZKNEW"), newest_first.index("ZKOLD"))
    def test_an_answer_stays_within_the_size_limit(self):
        features = alert("Strong Wind Warning - Orange", "Canterbury " * 400) * 1
        self.assertLessEqual(len(self.query("weather_warnings", features * 30)), feeds.MAX_RESPONSE_CHARS + 200)
class FeedDetailTest(Fixture):
    def test_an_aircraft_has_altitude_speed_track_squawk_and_emergency(self):
        answer = self.query("aircraft", [plane("ZKAAA", -41.0, 174.0)])
        self.assertIn("ZKAAA: altitude 2175 ft, speed 120 kt, track 114 deg, squawk 1200, emergency none | at -41.0000, 174.0000", answer)
        ground = plane("ZKGND", -41.0, 174.0, alt_baro="ground")
        self.assertIn("on the ground", self.query("aircraft", [ground]))
    def test_a_vessel_has_its_name_mmsi_flag_type_speed_course_and_destination(self):
        answer = self.query("vessels", [vessel("SILENT WINGS", -37.67, 176.18)])
        self.assertIn("SILENT WINGS (MMSI 5120): flag New Zealand, type 36 (Sailing), speed 12.3 kn, course 90 deg, destination AUCKLAND | at -37.6700, 176.1800", answer)
        self.assertIn("1 match 'wings'", self.query("vessels", [vessel("SILENT WINGS", -37.67, 176.18), vessel("OTHER", -37.0, 176.0)], text="wings"))
    def test_avalanche_regions_are_counted_by_rating_and_the_highest_comes_first(self):
        def region(name, text, level):
            ring = [[170.0, -44.0], [170.1, -44.0], [170.1, -43.9], [170.0, -44.0]]
            return {"id": name, "type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]},
                    "properties": {"callsign": f"Avalanche Risk: {name}", "time": iso(-1), "stale": iso(60), "center": [170.05, -43.95, 0],
                                   "metadata": {"region": name, "dangerLevelText": text, "dangerLevel": level, "issuedLocal": "06/12/2026, 21:45 NZDT (15 hours ago)"}}}
        answer = self.query("avalanche", [region("Tongariro", "No Rating", 0), region("Aspiring", "Considerable (3)", 3)])
        self.assertIn("By rating: Considerable (3) x1; No Rating x1", answer)
        self.assertLess(answer.index("Aspiring"), answer.index("Tongariro"))
    def test_flood_forecast_features_are_counted_by_title(self):
        def gauge(severity, number):
            return {"id": str(number), "type": "Feature", "geometry": {"type": "Point", "coordinates": [167.0, -45.0]},
                    "properties": {"callsign": f"Flood Gauge — {severity} (RISE) [Watch]", "time": iso(-1), "stale": iso(60), "metadata": {"severity": severity, "trend": "RISE", "leadTimeDays": 3, "leadTimeTier": "Watch", "gaugeId": f"g{number}"}}}
        answer = self.query("flood_forecast", [gauge("SEVERE", 1), gauge("SEVERE", 2), gauge("EXTREME", 3)])
        self.assertIn("By title: Flood Gauge — SEVERE (RISE) [Watch] x2; Flood Gauge — EXTREME (RISE) [Watch] x1", answer)
        self.assertLess(answer.index("EXTREME (RISE) [Watch] | severity"), answer.index("SEVERE (RISE) [Watch] | severity"))
    def test_a_fire_detection_has_confidence_and_age(self):
        fire = {"id": "1", "type": "Feature", "geometry": {"type": "Point", "coordinates": [172.0, -43.0]},
                "properties": {"callsign": "FIRMS Detection - FRP: 21.32", "time": iso(-1), "stale": iso(60), "metadata": {"confidence": 70, "satellite": "MODIS", "time_since_detection": "12-24 hours"}}}
        self.assertIn("FIRMS Detection - FRP: 21.32: confidence 70%, satellite MODIS, detected 12-24 hours ago", self.query("fire_detections", [fire]))
class TableTest(unittest.TestCase):
    def test_every_feed_is_a_broadcast_channel_and_a_named_connection(self):
        self.assertEqual(set(feeds.FEEDS), {"aircraft", "vessels", "weather_warnings", "emergency_alerts", "avalanche", "flood_forecast", "fire_detections"})
        for key, spec in feeds.FEEDS.items():
            self.assertTrue(spec["channel"].startswith("Broadcast - "), key)
            self.assertEqual(spec["channel"], "Broadcast - " + spec["connection"].replace(" / ", " - "), key)
    def test_the_table_is_the_same_as_the_one_of_the_snapshot_script(self):
        snapshot = load_module(os.path.join(ROOT, "scripts", "bedrock", "benchmark", "snapshot_feeds.py"), "snapshot_feeds_for_test")
        self.assertEqual({k: (v["connection"], v["channel"]) for k, v in feeds.FEEDS.items()}, {k: (v["connection"], v["channel"]) for k, v in snapshot.FEEDS.items()})
FEEDS_SECRET = {"aircraft": {"connection": 3, "token": "etl.aircraft"}, "vessels": {"connection": 7, "token": "etl.vessels"}}
class ReadTest(unittest.TestCase):
    def setUp(self):
        feeds._features.clear()
        feeds._secret.clear()
        self.requests = []
        self.total = 2500
    def fake_get(self, url, token):
        self.requests.append((url, token))
        page = int(url.rsplit("page=", 1)[1])
        count = min(1000, self.total - page * 1000)
        return {"total": self.total, "items": [plane(f"ZK{page}{n:04d}", -41.0, 174.0) for n in range(count)]}
    def test_all_pages_are_read_with_the_token_of_the_feed_and_a_second_question_inside_30_seconds_reads_nothing(self):
        with mock.patch.object(feeds, "http_get_json", self.fake_get):
            items = feeds.read_feed("https://map.example.com", FEEDS_SECRET, "aircraft")
            self.assertEqual(len(items), 2500)
            self.assertEqual(sorted(u.rsplit("page=", 1)[1] for u, _ in self.requests), ["0", "1", "2"])
            self.assertTrue(all("/api/connection/3/feature?limit=1000" in u and token == "etl.aircraft" for u, token in self.requests))
            before = len(self.requests)
            feeds.read_feed("https://map.example.com", FEEDS_SECRET, "aircraft")
            self.assertEqual(len(self.requests), before)
    def test_only_the_connection_of_the_feed_is_ever_asked_for_and_never_a_listing_of_connections(self):
        with mock.patch.object(feeds, "http_get_json", self.fake_get):
            feeds.read_feed("https://map.example.com", FEEDS_SECRET, "vessels")
        self.assertEqual({u.split("?")[0] for u, _ in self.requests}, {"https://map.example.com/api/connection/7/feature"})
        self.assertEqual({token for _, token in self.requests}, {"etl.vessels"})
    def test_a_feed_that_is_not_in_the_secret_or_still_has_a_placeholder_is_not_set_up(self):
        with mock.patch.object(feeds, "http_get_json", self.fake_get):
            for secret in ({}, {"weather_warnings": {"connection": 9, "token": "etl.x"}}, {"aircraft": {"connection": 3, "token": "REPLACE_ME"}}, {"aircraft": {"connection": "3", "token": "etl.x"}}, {"aircraft": "etl.x"}):
                with self.assertRaises(feeds.FeedError) as caught:
                    feeds.read_feed("https://map.example.com", secret, "aircraft")
                self.assertIn("feed aircraft is not set up in this environment", str(caught.exception))
        self.assertEqual(self.requests, [])
    def test_http_failures_become_text_without_the_token(self):
        def denied(request, timeout=0):
            raise urllib.error.HTTPError(request.full_url, 401, "denied", {}, None)
        with mock.patch.object(feeds.urllib.request, "urlopen", denied):
            with self.assertRaises(feeds.FeedError) as caught:
                feeds.http_get_json("https://map.example.com/api/connection/3/feature", "etl.token")
        self.assertIn("refused the token (HTTP 401)", str(caught.exception))
        self.assertNotIn("etl.token", str(caught.exception))
        def broken(request, timeout=0):
            raise TimeoutError("etl.token")
        with mock.patch.object(feeds.urllib.request, "urlopen", broken):
            with self.assertRaises(feeds.FeedError) as caught:
                feeds.http_get_json("https://map.example.com/api/connection/3/feature", "etl.token")
        self.assertEqual(str(caught.exception), "CloudTAK could not be reached (TimeoutError)")
class HandlerTest(unittest.TestCase):
    def setUp(self):
        feeds._features.clear()
        feeds._secret.clear()
    def call(self, **params):
        event = {"actionGroup": "cloudtak", "function": "query_broadcast_feeds", "parameters": [{"name": k, "value": v} for k, v in params.items()]}
        with mock.patch.object(feeds, "credentials", lambda: ("https://map.example.com", FEEDS_SECRET)), \
             mock.patch.object(feeds, "read_feed", lambda base, secret, feed: [plane("ZKAAA", -41.0, 174.0, stale_in=100000)]), mock.patch.object(feeds, "now", lambda: NOW):
            response = feeds.handler(event, None)
        self.assertEqual(response["messageVersion"], "1.0")
        self.assertEqual(response["response"]["function"], "query_broadcast_feeds")
        return response["response"]["functionResponse"]["responseBody"]["TEXT"]["body"]
    def test_answers_in_the_action_group_format(self):
        self.assertIn("ZKAAA", self.call(feed="aircraft", lat="-41.0", lon="174.0", radius_km="50"))
    def test_bad_parameters_are_errors_as_text(self):
        self.assertIn("give feed, one of: aircraft (aircraft (ADS-B))", self.call())
        self.assertIn("give feed, one of", self.call(feed="contacts"))
        self.assertEqual(self.call(feed="aircraft", lat="-41.0"), "Error: give lat and lon together")
        self.assertEqual(self.call(feed="aircraft", radius_km="5"), "Error: radius_km needs lat and lon")
        self.assertEqual(self.call(feed="aircraft", lat="x", lon="1"), "Error: lat must be a number")
        self.assertEqual(self.call(feed="aircraft", lat="95", lon="1"), "Error: lat must be from -90 to 90")
    def test_a_feed_name_of_another_case_is_accepted_and_a_connection_name_is_not_a_feed(self):
        self.assertIn("ZKAAA", self.call(feed=" Aircraft "))
        self.assertIn("give feed, one of", self.call(feed="Transport / Aircraft"))
class CredentialsTest(unittest.TestCase):
    def setUp(self):
        feeds._secret.clear()
    def with_secret(self, value, arn="arn:aws:secretsmanager:ap-southeast-2:1:secret:tak-cloudtak-feeds"):
        fake_boto3 = mock.MagicMock()
        fake_boto3.client.return_value.get_secret_value.return_value = {"SecretString": json.dumps(value)}
        env = {"CLOUDTAK_SECRET_ARN": arn} if arn else {}
        return mock.patch.dict(sys.modules, {"boto3": fake_boto3}), mock.patch.dict(os.environ, env, clear=False)
    def test_the_url_and_the_feeds_come_from_the_secret(self):
        modules, env = self.with_secret({"url": "https://map.example.com/", "feeds": FEEDS_SECRET})
        with modules, env:
            self.assertEqual(feeds.credentials(), ("https://map.example.com", FEEDS_SECRET))
    def test_placeholders_an_insecure_url_and_a_missing_secret_are_error_texts(self):
        for value in ({"url": "REPLACE_ME", "feeds": {}}, {"url": "REPLACE_ME", "token": "REPLACE_ME"}, {"url": "https://map.example.com"}, {"url": "http://insecure.example.com", "feeds": FEEDS_SECRET}):
            feeds._secret.clear()
            modules, env = self.with_secret(value)
            with modules, env, self.assertRaises(feeds.FeedError) as caught:
                feeds.credentials()
            self.assertIn("holds no url and feeds yet", str(caught.exception), value)
        feeds._secret.clear()
        with mock.patch.dict(os.environ, {}, clear=True), self.assertRaises(feeds.FeedError) as caught:
            feeds.credentials()
        self.assertIn("no secret", str(caught.exception))
if __name__ == "__main__":
    unittest.main()
