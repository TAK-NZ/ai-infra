import os
import sys
import unittest
sys.path.insert(0, os.path.dirname(__file__))
from _stubs import load_module  # noqa: E402
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
check = load_module(os.path.join(ROOT, "scripts", "bedrock", "check-agent.py"), "check_agent")
def trace(invocation):
    return {"trace": {"trace": {"orchestrationTrace": {"invocationInput": invocation}}}}
class ReadStreamTest(unittest.TestCase):
    def test_collects_text_tools_and_lookups(self):
        events = [
            trace({"knowledgeBaseLookupInput": {"text": "q"}}),
            trace({"actionGroupInvocationInput": {"function": "route_between"}}),
            trace({"actionGroupInvocationInput": {"apiPath": "/query"}}),
            {"chunk": {"bytes": b"Hello "}},
            {"chunk": {"bytes": b"world"}},
        ]
        result = check.read_stream(events)
        self.assertEqual(result["text"], "Hello world")
        self.assertEqual(result["tools"], ["route_between", "/query"])
        self.assertEqual(result["kb_lookups"], 1)
        self.assertEqual(result["return_control"], [])
    def test_reports_returned_control_with_parameters(self):
        events = [{"returnControl": {"invocationInputs": [{"functionInvocationInput": {
            "function": "create_tak_map_marker",
            "parameters": [{"name": "callsign", "value": "Alpha"}, {"name": "lat", "value": "-41.2"}]}}]}}]
        result = check.read_stream(events)
        self.assertEqual(result["return_control"], [{"function": "create_tak_map_marker", "parameters": {"callsign": "Alpha", "lat": "-41.2"}}])
    def test_ignores_events_without_known_keys(self):
        self.assertEqual(check.read_stream([{}, {"trace": {}}])["text"], "")
class AskTest(unittest.TestCase):
    def test_sends_the_question_with_a_fresh_session_and_trace(self):
        class Client:
            calls = []
            def invoke_agent(self, **kwargs):
                self.calls.append(kwargs)
                return {"completion": [{"chunk": {"bytes": b"ok"}}]}
        client = Client()
        first = check.ask(client, "AGENT", "ALIAS", "one")
        check.ask(client, "AGENT", "ALIAS", "two")
        self.assertEqual(first["text"], "ok")
        self.assertEqual(client.calls[0]["agentId"], "AGENT")
        self.assertEqual(client.calls[0]["agentAliasId"], "ALIAS")
        self.assertTrue(client.calls[0]["enableTrace"])
        self.assertNotEqual(client.calls[0]["sessionId"], client.calls[1]["sessionId"])
if __name__ == "__main__":
    unittest.main()
