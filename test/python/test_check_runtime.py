import io
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from _stubs import load_module  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
check = load_module(os.path.join(ROOT, "scripts", "bedrock", "check-runtime.py"), "check_runtime")


class SessionIdTest(unittest.TestCase):
    def test_a_generated_id_has_the_length_a_runtime_session_needs(self):
        self.assertGreaterEqual(len(check.session_id()), 33)
        self.assertNotEqual(check.session_id(), check.session_id())

    def test_a_short_session_value_is_padded_and_a_long_one_kept(self):
        self.assertEqual(len(check.pad_session_id("abc")), 33)
        self.assertTrue(check.pad_session_id("abc").startswith("abc-"))
        long_value = "x" * 40
        self.assertEqual(check.pad_session_id(long_value), long_value)


class ParseResponseTest(unittest.TestCase):
    def test_reads_the_contract(self):
        body = json.dumps({"text": "hi", "markers": [{"type": "a-f-G"}], "tools": ["find_place"]}).encode()
        result = check.parse_response(body)
        self.assertEqual((result["text"], len(result["markers"]), result["tools"], result["malformed"]), ("hi", 1, ["find_place"], False))

    def test_flags_anything_else_as_malformed_and_still_shows_it(self):
        for raw in (b"plain text", b"[1]", json.dumps({"nope": 1}).encode()):
            result = check.parse_response(raw)
            self.assertTrue(result["malformed"], raw)
            self.assertTrue(result["text"])


class AskTest(unittest.TestCase):
    def test_sends_the_prompt_as_json_with_the_session_and_times_the_call(self):
        class Client:
            calls = []

            def invoke_agent_runtime(self, **kwargs):
                self.calls.append(kwargs)
                return {"response": io.BytesIO(json.dumps({"text": "ok", "markers": [], "tools": []}).encode()), "runtimeSessionId": kwargs["runtimeSessionId"]}

        client = Client()
        result = check.ask(client, "ARN", "s" * 40, "question")
        call = client.calls[0]
        self.assertEqual((call["agentRuntimeArn"], call["runtimeSessionId"]), ("ARN", "s" * 40))
        self.assertEqual(json.loads(call["payload"]), {"prompt": "question"})
        self.assertEqual(result["text"], "ok")
        self.assertGreaterEqual(result["seconds"], 0)


class SummaryTest(unittest.TestCase):
    def test_median_and_p95(self):
        self.assertIn("median 3.0s", check.summary([1.0, 3.0, 9.0]))
        self.assertIn("max 9.0s", check.summary([1.0, 3.0, 9.0]))
        self.assertEqual(check.summary([]), "no calls")


if __name__ == "__main__":
    unittest.main()
