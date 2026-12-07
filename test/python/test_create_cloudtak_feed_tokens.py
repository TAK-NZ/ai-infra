import argparse
import json
import os
import stat
import sys
import tempfile
import unittest
from unittest import mock
sys.path.insert(0, os.path.dirname(__file__))
from _stubs import load_module  # noqa: E402
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
script = load_module(os.path.join(ROOT, "scripts", "bedrock", "create-cloudtak-feed-tokens.py"), "create_cloudtak_feed_tokens")
CONNECTIONS = {"Transport / Aircraft": 3, "Transport / Marine Traffic": 7, "Alerts / MetService": 9, "Alerts / Emergency Mobile Alerts": 10, "Environment / Avalanche Risk": 11,
               "Environment / Flooding Forecast": 17, "Environment / Fire Detection": 12, "Tansport / NZ Transport Agency Waka Kotahi": 8}
CHANNELS = ["Broadcast - Transport - Aircraft", "Broadcast - Transport - Marine Traffic", "Broadcast - Alerts - MetService", "Broadcast - Alerts - Emergency Mobile Alerts",
            "Broadcast - Environment - Avalanche Risk", "Broadcast - Environment - Flooding Forecast", "Broadcast - Environment - Fire Detection", "XtraTools - Data Packages"]
class FakeCloudTak:
    """A CloudTAK that knows connections, channels and the tokens it created."""
    url = "https://map.example.com"
    def __init__(self, channels=CHANNELS, connections=CONNECTIONS, admin_status=200):
        self.calls = []
        self.channels, self.connections, self.admin_status = channels, connections, admin_status
        self.tokens = {}
        self.old = {}
    def call(self, method, path, token, body=None):
        self.calls.append((method, path, token, body))
        if path.startswith("/api/connection?"):
            return self.admin_status, {"items": [{"id": i, "name": n} for n, i in self.connections.items()]}
        if path == "/api/marti/group":
            return 200, {"data": [{"name": c} for c in self.channels]}
        if method == "POST" and path.endswith("/token"):
            connection = int(path.split("/")[3])
            created = {"id": 100 + connection, "token": f"etl.new{connection}", "name": body["name"]}
            self.tokens[created["token"]] = connection
            return 200, created
        if method == "GET" and "/feature?" in path:
            connection = int(path.split("/")[3])
            return (200, {"total": 5, "items": []}) if self.tokens.get(token) == connection else (401, {})
        if method == "GET" and path.endswith("/token?limit=100"):
            return 200, {"items": self.old.get(int(path.split("/")[3]), [])}
        if method == "DELETE":
            return 200, {"status": 200}
        raise AssertionError((method, path))
def args(**changes):
    base = dict(feeds="", revoke_old=False, dry_run=False)
    base.update(changes)
    return argparse.Namespace(**base)
class RunTest(unittest.TestCase):
    def run_script(self, api, existing=None, **changes):
        lines = []
        value = script.run(args(**changes), api, "etl.admin", existing or {}, out=lines.append)
        return value, lines
    def test_creates_one_token_per_feed_without_permissions_and_tries_it_on_its_own_connection(self):
        api = FakeCloudTak()
        value, lines = self.run_script(api)
        self.assertEqual(set(value["feeds"]), {"aircraft", "vessels", "weather_warnings", "emergency_alerts", "avalanche", "flood_forecast", "fire_detections"})
        self.assertEqual(value["feeds"]["aircraft"], {"connection": 3, "token": "etl.new3"})
        self.assertEqual(value["url"], "https://map.example.com")
        posts = [c for c in api.calls if c[0] == "POST"]
        self.assertEqual(len(posts), 7)
        for _, path, token, body in posts:
            self.assertEqual(token, "etl.admin")
            self.assertEqual(body["permissions"], [])
            self.assertTrue(body["name"].startswith("relay-feeds-"))
        self.assertNotIn("/connection/8/", " ".join(c[1] for c in api.calls), "the NZTA connection has no broadcast channel and is never touched")
    def test_no_token_is_ever_in_the_printed_lines(self):
        _, lines = self.run_script(FakeCloudTak())
        self.assertNotIn("etl.", "\n".join(lines))
    def test_a_feed_whose_channel_is_not_a_broadcast_channel_of_the_server_is_skipped(self):
        api = FakeCloudTak(channels=[c for c in CHANNELS if "Aircraft" not in c])
        value, lines = self.run_script(api)
        self.assertNotIn("aircraft", value["feeds"])
        self.assertTrue(any(line.startswith("aircraft: no channel named 'Broadcast - Transport - Aircraft'") for line in lines))
        self.assertEqual(len([c for c in api.calls if c[0] == "POST"]), 6)
    def test_an_environment_that_names_a_connection_differently_is_found_by_its_alias(self):
        connections = {k: v for k, v in CONNECTIONS.items() if k not in ("Transport / Aircraft", "Environment / Flooding Forecast")}
        connections.update({"ADS-B": 1, "Environment / Flooding": 15})
        channels = [c if c != "Broadcast - Environment - Flooding Forecast" else "Broadcast - Environment - Flooding" for c in CHANNELS]
        value, lines = self.run_script(FakeCloudTak(channels=channels, connections=connections))
        self.assertEqual(value["feeds"]["aircraft"]["connection"], 1)
        self.assertEqual(value["feeds"]["flood_forecast"]["connection"], 15)
        self.assertIn("aircraft: connection 1, token 101 created and tried", lines)
    def test_an_alias_connection_without_its_channel_is_skipped(self):
        connections = {k: v for k, v in CONNECTIONS.items() if k != "Transport / Aircraft"}
        connections["ADS-B"] = 1
        api = FakeCloudTak(channels=[c for c in CHANNELS if "Aircraft" not in c], connections=connections)
        value, lines = self.run_script(api)
        self.assertNotIn("aircraft", value["feeds"])
        self.assertTrue(any(line.startswith("aircraft: no channel named 'Broadcast - Transport - Aircraft'") for line in lines))
        self.assertNotIn("/connection/1/", " ".join(c[1] for c in api.calls))
    def test_the_primary_name_wins_over_an_alias_when_both_exist(self):
        connections = dict(CONNECTIONS)
        connections["ADS-B"] = 1
        value, _ = self.run_script(FakeCloudTak(connections=connections))
        self.assertEqual(value["feeds"]["aircraft"]["connection"], 3)
    def test_a_missing_connection_is_skipped_and_a_stale_entry_of_it_is_dropped(self):
        api = FakeCloudTak(connections={k: v for k, v in CONNECTIONS.items() if k != "Alerts / MetService"})
        value, _ = self.run_script(api, existing={"feeds": {"weather_warnings": {"connection": 9, "token": "etl.old"}}})
        self.assertNotIn("weather_warnings", value["feeds"])
    def test_a_token_in_the_secret_that_still_works_is_kept_and_a_broken_one_is_replaced(self):
        api = FakeCloudTak()
        api.tokens["etl.good"] = 3
        existing = {"feeds": {"aircraft": {"connection": 3, "token": "etl.good"}, "vessels": {"connection": 7, "token": "etl.revoked"}}}
        value, lines = self.run_script(api, existing=existing, feeds="aircraft,vessels")
        self.assertEqual(value["feeds"]["aircraft"], {"connection": 3, "token": "etl.good"})
        self.assertEqual(value["feeds"]["vessels"], {"connection": 7, "token": "etl.new7"})
        self.assertEqual([c[1] for c in api.calls if c[0] == "POST"], ["/api/connection/7/token"])
        self.assertIn("aircraft: connection 3, the token in the secret works: kept", lines)
    def test_the_feeds_that_were_not_asked_for_stay_as_they_are(self):
        existing = {"feeds": {"fire_detections": {"connection": 12, "token": "etl.keep"}}}
        value, _ = self.run_script(FakeCloudTak(), existing=existing, feeds="aircraft")
        self.assertEqual(set(value["feeds"]), {"aircraft", "fire_detections"})
        self.assertEqual(value["feeds"]["fire_detections"]["token"], "etl.keep")
    def test_a_dry_run_creates_nothing(self):
        api = FakeCloudTak()
        value, lines = self.run_script(api, dry_run=True)
        self.assertEqual([c for c in api.calls if c[0] != "GET"], [])
        self.assertEqual(value["feeds"], {})
        self.assertIn("aircraft: connection 3, a token would be created", lines)
    def test_revoke_old_deletes_only_older_relay_feeds_tokens_of_the_feed_that_got_a_new_one(self):
        api = FakeCloudTak()
        api.old[3] = [{"id": 5, "name": "relay-feeds-20261101"}, {"id": 103, "name": "relay-feeds-20261207"}, {"id": 6, "name": "etl-layer-token"}]
        self.run_script(api, feeds="aircraft", revoke_old=True)
        self.assertEqual([c[1] for c in api.calls if c[0] == "DELETE"], ["/api/connection/3/token/5"])
    def test_a_refused_administrator_token_and_an_unknown_feed_stop_the_script(self):
        with self.assertRaises(SystemExit) as caught:
            self.run_script(FakeCloudTak(admin_status=401))
        self.assertIn("refused the administrator token (HTTP 401)", str(caught.exception))
        with self.assertRaises(SystemExit) as caught:
            self.run_script(FakeCloudTak(), feeds="contacts")
        self.assertIn("Unknown feeds: contacts", str(caught.exception))
    def test_a_token_that_cannot_read_its_connection_stops_the_script_and_is_not_written(self):
        class Broken(FakeCloudTak):
            def call(self, method, path, token, body=None):
                if method == "GET" and "/feature?" in path:
                    return 401, {}
                return super().call(method, path, token, body)
        with self.assertRaises(SystemExit) as caught:
            self.run_script(Broken())
        self.assertIn("cannot read connection 3", str(caught.exception))
        self.assertNotIn("etl.", str(caught.exception))
class MainTest(unittest.TestCase):
    def test_the_secret_value_goes_to_a_file_of_mode_600_and_the_feeds_table_is_the_one_of_the_lambda(self):
        with tempfile.TemporaryDirectory() as directory:
            out = os.path.join(directory, "tokens.json")
            with mock.patch.object(script, "CloudTak", lambda url: FakeCloudTak()), mock.patch.dict(os.environ, {"CLOUDTAK_ADMIN_TOKEN": "etl.admin"}):
                script.main(["--url", "https://map.example.com", "--out", out])
            self.assertEqual(stat.S_IMODE(os.stat(out).st_mode), 0o600)
            with open(out, encoding="utf-8") as handle:
                value = json.load(handle)
        self.assertEqual(len(value["feeds"]), 7)
        lambda_module = load_module(os.path.join(ROOT, "lambda", "cloudtak-feeds", "index.py"), "cloudtak_feeds_for_script_test")
        self.assertEqual(script.load_feeds(), lambda_module.FEEDS)
    def test_it_needs_a_url_a_token_and_exactly_one_place_to_write(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(SystemExit):
                script.main(["--out", "x.json"])
        with mock.patch.dict(os.environ, {"CLOUDTAK_ADMIN_TOKEN": "etl.admin"}):
            with self.assertRaises(SystemExit) as caught:
                script.main(["--url", "https://map.example.com"])
            self.assertIn("--secret-id", str(caught.exception))
            with self.assertRaises(SystemExit):
                script.main(["--url", "https://map.example.com", "--secret-id", "a", "--out", "b"])
    def test_the_secret_is_written_with_the_feeds_and_read_for_the_tokens_to_keep(self):
        written = {}
        fake_boto3 = mock.MagicMock()
        session = fake_boto3.Session.return_value
        session.client.return_value.get_secret_value.return_value = {"SecretString": json.dumps({"url": "REPLACE_ME", "feeds": {}})}
        session.client.return_value.put_secret_value.side_effect = lambda **kw: written.update(kw)
        with mock.patch.dict(sys.modules, {"boto3": fake_boto3}), mock.patch.object(script, "CloudTak", lambda url: FakeCloudTak()), mock.patch.dict(os.environ, {"CLOUDTAK_ADMIN_TOKEN": "etl.admin"}):
            script.main(["--url", "https://map.example.com", "--secret-id", "tak-cloudtak-feeds", "--region", "ap-southeast-2", "--profile", "p"])
        fake_boto3.Session.assert_called_with(profile_name="p", region_name="ap-southeast-2")
        self.assertEqual(written["SecretId"], "tak-cloudtak-feeds")
        self.assertEqual(len(json.loads(written["SecretString"])["feeds"]), 7)
if __name__ == "__main__":
    unittest.main()
