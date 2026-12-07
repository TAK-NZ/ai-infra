import io
import json
import os
import sys
import types
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(ROOT, "agent"))

from relay_agent import agent as agent_module  # noqa: E402
from relay_agent.config import Config  # noqa: E402
from relay_agent.gazetteer import Gazetteer, parse as parse_gazetteer  # noqa: E402
from relay_agent.sessions import SessionStore  # noqa: E402
from relay_agent.stations import StationDirectory, parse  # noqa: E402
from relay_agent.tools import (  # noqa: E402
    MAX_TOOL_CALLS,
    Invocation,
    build_tools,
    invoke_action_lambda,
    queue_marker,
    search_knowledge_base_text,
)

GEOJSON_ARN = "arn:aws:lambda:ap-southeast-2:1:function:geojson"
ARCGIS_ARN = "arn:aws:lambda:ap-southeast-2:1:function:arcgis"


class FakeLambda:
    """Answers like an action group Lambda and keeps the calls."""

    def __init__(self, body="the answer", function_error=None, raises=None):
        self.calls = []
        self.body = body
        self.function_error = function_error
        self.raises = raises

    def invoke(self, FunctionName, InvocationType, Payload):
        event = json.loads(Payload)
        self.calls.append((FunctionName, event))
        if self.raises:
            raise self.raises
        if self.function_error:
            return {"FunctionError": "Unhandled", "Payload": io.BytesIO(json.dumps({"errorType": "ValueError"}).encode())}
        answer = {"messageVersion": "1.0", "response": {"actionGroup": event["actionGroup"], "function": event["function"],
                                                       "functionResponse": {"responseBody": {"TEXT": {"body": self.body}}}}}
        return {"Payload": io.BytesIO(json.dumps(answer).encode())}


class FakeKnowledgeBases:
    def __init__(self, results_by_kb):
        self.results_by_kb = results_by_kb
        self.calls = []

    def retrieve(self, knowledgeBaseId, retrievalQuery, retrievalConfiguration):
        self.calls.append((knowledgeBaseId, retrievalQuery["text"], retrievalConfiguration["vectorSearchConfiguration"]["numberOfResults"]))
        outcome = self.results_by_kb[knowledgeBaseId]
        if isinstance(outcome, Exception):
            raise outcome
        return {"retrievalResults": outcome}


def hit(text, score, uri):
    return {"content": {"text": text}, "score": score, "location": {"s3Location": {"uri": uri}}}


class ActionLambdaTest(unittest.TestCase):
    def test_sends_the_event_format_of_a_bedrock_action_group(self):
        client = FakeLambda("route text")
        text = invoke_action_lambda(client, ARCGIS_ARN, "route_between", {"origin": "Wellington", "destination": "Napier", "lat": None, "lon": ""})
        self.assertEqual(text, "route text")
        arn, event = client.calls[0]
        self.assertEqual(arn, ARCGIS_ARN)
        self.assertEqual(event["function"], "route_between")
        self.assertEqual(event["messageVersion"], "1.0")
        # None and empty values are left out, as the Lambdas treat a missing value as unset
        self.assertEqual(event["parameters"], [
            {"name": "origin", "type": "string", "value": "Wellington"},
            {"name": "destination", "type": "string", "value": "Napier"},
        ])

    def test_failures_come_back_as_text_for_the_model(self):
        self.assertIn("failed: ConnectionError", invoke_action_lambda(FakeLambda(raises=ConnectionError("x")), ARCGIS_ARN, "find_place", {"query": "a"}))
        self.assertIn("failed: ValueError", invoke_action_lambda(FakeLambda(function_error=True), ARCGIS_ARN, "find_place", {"query": "a"}))
        self.assertIn("not configured", invoke_action_lambda(FakeLambda(), "", "find_place", {"query": "a"}))


class KnowledgeBaseTest(unittest.TestCase):
    def test_returns_the_best_passages_with_their_source_file(self):
        kb = FakeKnowledgeBases({"KB1": [hit("low", 0.5, "s3://b/bedrock-kb/x/a.pdf"), hit("high", 0.9, "s3://b/bedrock-kb/x/b.txt")]})
        text = search_knowledge_base_text(kb, ["KB1"], 8, "role of NEMA")
        self.assertEqual(kb.calls, [("KB1", "role of NEMA", 8)])
        self.assertLess(text.index("high"), text.index("low"))
        self.assertIn("source: b.txt (score 0.90)", text)

    def test_merges_knowledge_bases_and_cuts_to_the_result_count(self):
        kb = FakeKnowledgeBases({"A": [hit("a1", 0.8, "s3://b/a.txt"), hit("a2", 0.7, "s3://b/a.txt")], "B": [hit("b1", 0.9, "s3://b/b.txt")]})
        text = search_knowledge_base_text(kb, ["A", "B"], 2, "q")
        self.assertIn("b1", text)
        self.assertIn("a1", text)
        self.assertNotIn("a2", text)

    def test_empty_failing_and_unconfigured_cases_are_text(self):
        self.assertIn("No matching passages", search_knowledge_base_text(FakeKnowledgeBases({"A": []}), ["A"], 8, "q"))
        self.assertIn("failed: RuntimeError", search_knowledge_base_text(FakeKnowledgeBases({"A": RuntimeError("x")}), ["A"], 8, "q"))
        self.assertIn("no knowledge base is configured", search_knowledge_base_text(FakeKnowledgeBases({}), [], 8, "q"))


class MarkerTest(unittest.TestCase):
    def test_queues_a_valid_marker_and_reports_success_like_the_bot_does(self):
        invocation = Invocation()
        out = json.loads(queue_marker(invocation, "a-f-G", " Wellington Railway Station ", "-41.27", "174.78", "uuid/Incidents/x.png"))
        self.assertEqual(out["status"], "success")
        self.assertEqual(invocation.markers, [{"type": "a-f-G", "callsign": "Wellington Railway Station", "lat": "-41.27", "lon": "174.78", "iconsetpath": "uuid/Incidents/x.png"}])

    def test_omits_an_empty_iconsetpath(self):
        invocation = Invocation()
        queue_marker(invocation, "a-f-G", "x", "1", "2", "  ")
        self.assertNotIn("iconsetpath", invocation.markers[0])

    def test_rejects_what_the_bot_would_reject_so_the_model_can_correct_it(self):
        invocation = Invocation()
        for args, message in [
            (("", "x", "1", "2", None), "Invalid CotType"),
            (("a-f-G!", "x", "1", "2", None), "Invalid CotType"),
            (("a-f-G", "  ", "1", "2", None), "callsign is required"),
            (("a-f-G", "x", "91", "2", None), "Invalid coordinates"),
            (("a-f-G", "x", "1", "181", None), "Invalid coordinates"),
            (("a-f-G", "x", "north", "2", None), "Invalid coordinates"),
        ]:
            out = json.loads(queue_marker(invocation, *args))
            self.assertEqual(out["status"], "failure")
            self.assertIn(message, out["report"])
        self.assertEqual(invocation.markers, [])

    def test_a_type_name_without_a_dash_is_left_to_the_bot(self):
        invocation = Invocation()
        self.assertEqual(json.loads(queue_marker(invocation, "hostile ground", "x", "1", "2", None))["status"], "success")


class BuildToolsTest(unittest.TestCase):
    def setUp(self):
        self.invocation = Invocation()
        self.lam = FakeLambda("lambda text")
        self.kb = FakeKnowledgeBases({"KB": [hit("passage", 0.8, "s3://b/doc.txt")]})
        self.tools = {
            fn.__name__: fn
            for fn in build_tools(
                lambda_client=self.lam, kb_client=self.kb, knowledge_base_ids=["KB"], knowledge_base_results=8,
                geojson_lambda_arn=GEOJSON_ARN, arcgis_lambda_arn=ARCGIS_ARN, current=lambda: self.invocation, tool=lambda fn: fn,
            )
        }

    def test_the_tools_of_the_agent(self):
        self.assertEqual(set(self.tools), {"search_knowledge_base", "find_fire_station", "find_place_name", "query_broadcast_feeds", "query_road_events", "query_geojson", "find_place", "route_between", "reverse_geocode", "create_tak_map_marker"})

    def test_every_tool_has_a_description_with_its_arguments_for_the_model(self):
        for name, fn in self.tools.items():
            self.assertTrue(fn.__doc__ and "Args:" in fn.__doc__, name)
        self.assertIn("api.geonet.org.nz/volcano/val", self.tools["query_geojson"].__doc__)

    def test_geojson_goes_to_the_geojson_lambda_and_the_rest_to_the_arcgis_lambda(self):
        self.tools["query_geojson"]("https://api.geonet.org.nz/volcano/val")
        self.tools["find_place"]("Napier")
        self.tools["route_between"]("Napier", "Taupo")
        self.tools["reverse_geocode"]("-41.2", "174.7")
        self.assertEqual([arn for arn, _ in self.lam.calls], [GEOJSON_ARN, ARCGIS_ARN, ARCGIS_ARN, ARCGIS_ARN])
        self.assertEqual([event["function"] for _, event in self.lam.calls], ["query_geojson", "find_place", "route_between", "reverse_geocode"])
        self.assertEqual(self.invocation.tools_used, ["query_geojson", "find_place", "route_between", "reverse_geocode"])

    def test_road_events_go_to_the_geojson_lambda_with_what_the_model_gave(self):
        self.tools["query_road_events"](island="South Island", kind="closures", offset="12")
        arn, event = self.lam.calls[0]
        self.assertEqual(arn, GEOJSON_ARN)
        self.assertEqual(event["function"], "query_road_events")
        self.assertEqual({p["name"]: p["value"] for p in event["parameters"]}, {"island": "South Island", "kind": "closures", "offset": "12"})
        self.assertEqual(self.invocation.tools_used, ["query_road_events"])

    def test_the_road_events_description_names_the_kinds_and_the_paging(self):
        doc = self.tools["query_road_events"].__doc__
        self.assertIn("Args:", doc)
        for word in ("closures", "delays", "warnings", "roadworks", "island", "highway", "offset"):
            self.assertIn(word, doc)

    def test_the_geojson_tool_no_longer_lists_the_road_events_feed(self):
        doc = self.tools["query_geojson"].__doc__
        self.assertNotIn("delays.json", doc)
        self.assertIn("vms.json", doc)

    def test_the_marker_tool_queues_in_the_current_invocation(self):
        self.tools["create_tak_map_marker"]("a-f-G", "Here", "-41.2", "174.7")
        self.assertEqual(len(self.invocation.markers), 1)
        # A new invocation collects its own markers
        self.invocation = Invocation()
        self.assertEqual(self.invocation.markers, [])

    def test_stops_after_the_tool_call_limit_with_a_text_the_model_can_use(self):
        for _ in range(MAX_TOOL_CALLS):
            self.assertEqual(self.tools["search_knowledge_base"]("q").startswith("[1]"), True)
        refused = self.tools["find_place"]("x")
        self.assertIn("too many tool calls", refused)
        self.assertEqual(len(self.lam.calls), 0)
        self.assertEqual(self.invocation.tool_calls, MAX_TOOL_CALLS)


STATIONS = """Fire Station: Invercargill (3821)
Type: Composite
Address: 46 Jed Street, Invercargill
Territorial Authority: Invercargill City
FENZ District: Southland, Region: Te Kei
Phone: 03 218 5999
Coordinates: lat=-46.410438659, lon=168.356445843
Fire Station: Bluff (3822)
Type: Volunteer
Address: 1 Gore Street, Bluff
Territorial Authority: Invercargill City
FENZ District: Southland, Region: Te Kei
Phone: 03 212 8000
Coordinates: lat=-46.6, lon=168.33
"""


class FindFireStationToolTest(unittest.TestCase):
    def tools(self, stations, invocation=None):
        invocation = invocation or Invocation()
        built = build_tools(
            lambda_client=FakeLambda("x"), kb_client=FakeKnowledgeBases({}), knowledge_base_ids=["KB"], knowledge_base_results=8,
            geojson_lambda_arn=GEOJSON_ARN, arcgis_lambda_arn=ARCGIS_ARN, current=lambda: invocation, tool=lambda fn: fn, stations=stations,
        )
        return {fn.__name__: fn for fn in built}, invocation

    def test_answers_with_the_record_of_the_directory_and_counts_as_a_tool_call(self):
        tools, invocation = self.tools(StationDirectory(parse(STATIONS)))
        answer = tools["find_fire_station"](name="Invercargill")
        self.assertIn("Coordinates: lat=-46.410438659, lon=168.356445843", answer)
        self.assertEqual(invocation.tools_used, ["find_fire_station"])

    def test_passes_area_type_and_position_to_the_directory(self):
        tools, _ = self.tools(StationDirectory(parse(STATIONS)))
        self.assertIn("2 fire stations", tools["find_fire_station"](area="Invercargill City"))
        self.assertIn("Bluff (3822)", tools["find_fire_station"](area="Southland", station_type="Volunteer"))
        self.assertIn("nearest stations", tools["find_fire_station"](lat="-46.6", lon="168.3"))

    def test_without_a_directory_it_says_so_and_names_the_fallback(self):
        tools, _ = self.tools(None)
        self.assertIn("directory is not available", tools["find_fire_station"](name="Invercargill"))
        self.assertIn("search_knowledge_base", tools["find_fire_station"](name="Invercargill"))

    def test_the_call_limit_applies(self):
        tools, invocation = self.tools(StationDirectory(parse(STATIONS)))
        for _ in range(MAX_TOOL_CALLS):
            tools["find_fire_station"](name="Bluff")
        self.assertIn("too many tool calls", tools["find_fire_station"](name="Bluff"))

    def test_the_description_sends_fire_station_questions_here_and_not_to_the_search(self):
        tools, _ = self.tools(None)
        doc = tools["find_fire_station"].__doc__
        self.assertIn("Args:", doc)
        self.assertIn("Do not use the knowledge base or find_place for fire stations", doc)


GAZETTEER = """name,status,feature_type,land_district,lat,lon
Kapiti Island,Unofficial Recorded,Island,Wellington,-40.848472,174.921556
Coal Creek,Official Approved,Stream,Nelson,-40.646778,172.512639
Coal Creek,Official Assigned,Stream,Otago,-45.909785,170.389775
"""
class FindPlaceNameToolTest(unittest.TestCase):
    def tools(self, gazetteer, invocation=None):
        invocation = invocation or Invocation()
        built = build_tools(
            lambda_client=FakeLambda("x"), kb_client=FakeKnowledgeBases({}), knowledge_base_ids=["KB"], knowledge_base_results=8,
            geojson_lambda_arn=GEOJSON_ARN, arcgis_lambda_arn=ARCGIS_ARN, current=lambda: invocation, tool=lambda fn: fn, gazetteer=gazetteer,
        )
        return {fn.__name__: fn for fn in built}, invocation
    def test_answers_from_the_gazetteer_and_counts_as_a_tool_call(self):
        tools, invocation = self.tools(Gazetteer(parse_gazetteer(GAZETTEER)))
        self.assertIn("Coordinates: lat=-40.848472, lon=174.921556", tools["find_place_name"](name="Kapiti Island"))
        self.assertEqual(invocation.tools_used, ["find_place_name"])
    def test_passes_the_land_district_and_the_feature_type_on(self):
        tools, _ = self.tools(Gazetteer(parse_gazetteer(GAZETTEER)))
        self.assertIn("2 place(s) are named 'Coal Creek'", tools["find_place_name"](name="Coal Creek"))
        self.assertIn("Land district: Otago", tools["find_place_name"](name="Coal Creek", land_district="Otago"))
        self.assertIn("Land district: Nelson", tools["find_place_name"](name="Coal Creek", feature_type="Stream", land_district="Nelson"))
    def test_without_a_gazetteer_it_says_so_and_names_the_fallback(self):
        tools, _ = self.tools(None)
        answer = tools["find_place_name"](name="Kapiti Island")
        self.assertIn("gazetteer is not available", answer)
        self.assertIn("find_place", answer)
    def test_the_call_limit_applies(self):
        tools, _ = self.tools(Gazetteer(parse_gazetteer(GAZETTEER)))
        for _ in range(MAX_TOOL_CALLS):
            tools["find_place_name"](name="Kapiti Island")
        self.assertIn("too many tool calls", tools["find_place_name"](name="Kapiti Island"))
    def test_the_descriptions_split_natural_features_from_streets_and_buildings(self):
        tools, _ = self.tools(None)
        gazetteer_doc, place_doc = tools["find_place_name"].__doc__, tools["find_place"].__doc__
        self.assertIn("Args:", gazetteer_doc)
        self.assertIn("do not pick one", gazetteer_doc)
        self.assertIn("Not for streets, buildings, businesses, airports or addresses (use find_place)", gazetteer_doc)
        self.assertIn("Use find_place_name for natural features and localities", place_doc)
CLOUDTAK_ARN = "arn:aws:lambda:ap-southeast-2:1:function:cloudtak"
class QueryBroadcastFeedsToolTest(unittest.TestCase):
    def tools(self, arn=CLOUDTAK_ARN, invocation=None):
        invocation = invocation or Invocation()
        self.lam = FakeLambda("5 live aircraft")
        built = build_tools(
            lambda_client=self.lam, kb_client=FakeKnowledgeBases({}), knowledge_base_ids=["KB"], knowledge_base_results=8,
            geojson_lambda_arn=GEOJSON_ARN, arcgis_lambda_arn=ARCGIS_ARN, current=lambda: invocation, tool=lambda fn: fn, cloudtak_lambda_arn=arn,
        )
        return {fn.__name__: fn for fn in built}, invocation
    def test_calls_the_cloudtak_lambda_with_the_feed_and_the_position_and_counts_as_a_tool_call(self):
        tools, invocation = self.tools()
        self.assertEqual(tools["query_broadcast_feeds"](feed="aircraft", lat="-41.2", lon="174.7", radius_km="50"), "5 live aircraft")
        self.assertEqual(invocation.tools_used, ["query_broadcast_feeds"])
        name, event = self.lam.calls[0]
        self.assertEqual(name, CLOUDTAK_ARN)
        self.assertEqual(event["function"], "query_broadcast_feeds")
        self.assertEqual({p["name"]: p["value"] for p in event["parameters"]}, {"feed": "aircraft", "lat": "-41.2", "lon": "174.7", "radius_km": "50"})
    def test_leaves_out_what_the_model_did_not_give(self):
        tools, _ = self.tools()
        tools["query_broadcast_feeds"](feed="weather_warnings", filter_text="warning")
        _, event = self.lam.calls[0]
        self.assertEqual({p["name"]: p["value"] for p in event["parameters"]}, {"feed": "weather_warnings", "filter_text": "warning"})
    def test_without_the_arn_it_says_so_and_the_call_limit_applies(self):
        tools, _ = self.tools(arn="")
        self.assertIn("not configured", tools["query_broadcast_feeds"](feed="aircraft"))
        tools, _ = self.tools()
        for _ in range(MAX_TOOL_CALLS):
            tools["query_broadcast_feeds"](feed="aircraft")
        self.assertIn("too many tool calls", tools["query_broadcast_feeds"](feed="aircraft"))
    def test_the_description_names_the_feeds_and_says_it_holds_no_people(self):
        tools, _ = self.tools()
        doc = tools["query_broadcast_feeds"].__doc__
        self.assertIn("Args:", doc)
        for feed in ("aircraft", "vessels", "weather_warnings", "emergency_alerts", "avalanche", "flood_forecast", "fire_detections"):
            self.assertIn(feed, doc)
        self.assertIn("Holds no people or TAK users", doc)
    def test_the_environment_of_the_runtime_gives_the_arn(self):
        self.assertEqual(Config.from_env({"AWS_REGION": "ap-southeast-2", "CLOUDTAK_LAMBDA_ARN": CLOUDTAK_ARN}).cloudtak_lambda_arn, CLOUDTAK_ARN)
        self.assertEqual(Config.from_env({"AWS_REGION": "ap-southeast-2"}).cloudtak_lambda_arn, "")
    def test_the_prompt_sends_feed_questions_here_and_keeps_geonet_with_the_geojson_tool_and_sends_road_events_to_their_own(self):
        with open(os.path.join(ROOT, "agent", "system_prompt.txt"), encoding="utf-8") as handle:
            prompt = handle.read()
        self.assertIn("you MUST call query_broadcast_feeds", prompt)
        self.assertIn("never say where users or contacts are", prompt)
        self.assertIn("stay with query_geojson, road events go to query_road_events", prompt)
        self.assertIn("you MUST call query_road_events", prompt)
        self.assertIn("never say entries were cut off or not shown", prompt)
class SessionStoreTest(unittest.TestCase):
    def test_reuses_a_session_and_keeps_sessions_apart(self):
        made = []
        store = SessionStore(lambda sid: made.append(sid) or object(), 1800, 10, clock=lambda: 0.0)
        a = store.get("a")
        self.assertIs(store.get("a"), a)
        self.assertIsNot(store.get("b"), a)
        self.assertEqual(made, ["a", "b"])

    def test_forgets_a_session_that_was_idle_too_long(self):
        now = [0.0]
        store = SessionStore(lambda sid: object(), 1800, 10, clock=lambda: now[0])
        first = store.get("a")
        now[0] = 1800.0
        self.assertIs(store.get("a"), first)  # exactly at the limit is still the same conversation
        now[0] = 3601.0
        self.assertIsNot(store.get("a"), first)

    def test_drops_the_least_recently_used_session_over_the_cap(self):
        store = SessionStore(lambda sid: object(), 1800, 2, clock=lambda: 0.0)
        a = store.get("a")
        store.get("b")
        store.get("a")  # a is now the most recent
        store.get("c")  # b is dropped
        self.assertEqual(len(store), 2)
        self.assertIs(store.get("a"), a)


class ConfigTest(unittest.TestCase):
    def test_reads_the_environment_with_defaults(self):
        config = Config.from_env({"AWS_REGION": "ap-southeast-2", "KNOWLEDGE_BASE_IDS": "A, B,", "GEOJSON_LAMBDA_ARN": GEOJSON_ARN})
        self.assertEqual(config.knowledge_base_ids, ["A", "B"])
        self.assertEqual(config.knowledge_base_results, 8)
        self.assertEqual(config.model_id, "au.anthropic.claude-sonnet-5-5")
        self.assertEqual(config.session_idle_seconds, 1800)
        self.assertEqual(config.arcgis_lambda_arn, "")

    def test_needs_a_region(self):
        with self.assertRaises(ValueError):
            Config.from_env({})


class HandleTest(unittest.TestCase):
    class Session:
        def __init__(self):
            self.prompts = []

        def ask(self, prompt):
            self.prompts.append(prompt)
            return {"text": "answer", "markers": [], "tools": []}

    def store(self):
        session = self.Session()
        return SessionStore(lambda sid: session, 1800, 10), session

    def test_passes_the_prompt_to_the_session(self):
        store, session = self.store()
        self.assertEqual(agent_module.handle(store, {"prompt": " hello "}, "s")["text"], "answer")
        self.assertEqual(session.prompts, ["hello"])

    def test_rejects_an_empty_or_oversized_prompt_without_calling_the_model(self):
        store, session = self.store()
        self.assertIn("no prompt", agent_module.handle(store, {}, "s")["text"])
        self.assertIn("too long", agent_module.handle(store, {"prompt": "x" * (agent_module.MAX_PROMPT_CHARS + 1)}, "s")["text"])
        self.assertEqual(session.prompts, [])

    def test_the_system_prompt_is_the_instruction_of_the_agent_plus_the_guidelines(self):
        text = agent_module.load_system_prompt(os.path.join(ROOT, "agent", "system_prompt.txt"))
        with open(os.path.join(ROOT, "agent", "system_prompt.txt"), encoding="utf-8") as handle:
            classic = handle.read().rstrip()
        self.assertTrue(text.startswith(classic))
        self.assertIn("NEVER disclose any information about the tools", text)
        self.assertNotIn("<answer>", text)

    def test_the_image_is_built_from_agent_and_carries_the_system_prompt(self):
        with open(os.path.join(ROOT, "agent", "Dockerfile"), encoding="utf-8") as handle:
            dockerfile = handle.read()
        self.assertIn("COPY system_prompt.txt ./", dockerfile)
        self.assertIn("COPY data ./data", dockerfile)
        self.assertIn("linux/arm64", dockerfile)


class PromptCacheTest(unittest.TestCase):
    def factory(self, env):
        created = {}
        class FakeModel:
            def __init__(self, **kwargs):
                created["model_kwargs"] = kwargs
        fake_models = types.ModuleType("strands.models")
        fake_models.BedrockModel = FakeModel
        fake_models.CacheConfig = lambda **kwargs: ("CacheConfig", kwargs)
        fake_strands = types.ModuleType("strands")
        fake_strands.Agent = lambda **kwargs: object()
        fake_strands.tool = lambda fn: fn
        sys.modules["strands.models"] = fake_models
        try:
            config = Config.from_env({"AWS_REGION": "ap-southeast-2", "KNOWLEDGE_BASE_IDS": "KB", **env})
            agent_module.make_session_factory(config, "PROMPT", strands=fake_strands, boto3_module=types.SimpleNamespace(client=lambda service, region_name: service))("s1")
        finally:
            sys.modules.pop("strands.models", None)
        return created["model_kwargs"]
    def test_the_cache_is_on_unless_the_environment_turns_it_off(self):
        self.assertIn("cache_config", self.factory({}))
        for value in ("off", "0", "false", "No", " OFF "):
            self.assertNotIn("cache_config", self.factory({"PROMPT_CACHE": value}), value)
        self.assertIn("cache_config", self.factory({"PROMPT_CACHE": "on"}))
        self.assertTrue(Config.from_env({"AWS_REGION": "x"}).prompt_cache)
        self.assertFalse(Config.from_env({"AWS_REGION": "x", "PROMPT_CACHE": "off"}).prompt_cache)
    def test_the_cache_counters_are_in_the_usage_of_a_request_and_in_its_log_line(self):
        class Metrics:
            accumulated_usage = {"inputTokens": 600, "outputTokens": 40, "cacheWriteInputTokens": 5500, "cacheReadInputTokens": 5500}
        class Cached:
            event_loop_metrics = Metrics()
            def __call__(self, prompt):
                return "answer"
        relay = agent_module.RelayAgent(Cached(), {"current": Invocation()})
        usage = relay.ask("q")["usage"]
        self.assertEqual(usage, {"inputTokens": 0, "outputTokens": 0, "cacheReadInputTokens": 0, "cacheWriteInputTokens": 0}, "the totals before the call are the totals after: no difference")
        class Counting:
            def __init__(self):
                self.event_loop_metrics = types.SimpleNamespace(accumulated_usage={})
            def __call__(self, prompt):
                self.event_loop_metrics.accumulated_usage.update({"inputTokens": 600, "outputTokens": 40, "cacheWriteInputTokens": 5500, "cacheReadInputTokens": 5400})
                return "answer"
        relay = agent_module.RelayAgent(Counting(), {"current": Invocation()})
        answer = relay.ask("q")
        self.assertEqual(answer["usage"], {"inputTokens": 600, "outputTokens": 40, "cacheReadInputTokens": 5400, "cacheWriteInputTokens": 5500})
        with self.assertLogs("relay_agent", level="INFO") as captured:
            agent_module.log_request("s", "ok", 0.0, answer)
        line = json.loads(captured.records[0].getMessage())
        self.assertEqual((line["cacheReadTokens"], line["cacheWriteTokens"]), (5400, 5500))
class LoggingTest(unittest.TestCase):
    class Metrics:
        def __init__(self):
            self.accumulated_usage = {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0}

    class MeteredAgent:
        """Adds its tokens to the totals like Strands does: the metrics add up over all requests."""

        def __init__(self, tokens):
            self.event_loop_metrics = LoggingTest.Metrics()
            self.tokens = list(tokens)

        def __call__(self, prompt):
            used_in, used_out = self.tokens.pop(0)
            self.event_loop_metrics.accumulated_usage["inputTokens"] += used_in
            self.event_loop_metrics.accumulated_usage["outputTokens"] += used_out
            return "the secret answer"

    def relay(self, tokens=((100, 10), (50, 5))):
        return agent_module.RelayAgent(self.MeteredAgent(tokens), {"current": Invocation()})

    def test_the_tokens_of_a_request_are_the_difference_of_the_running_totals(self):
        relay = self.relay()
        self.assertEqual(relay.ask("one")["usage"], {"inputTokens": 100, "outputTokens": 10, "cacheReadInputTokens": 0, "cacheWriteInputTokens": 0})
        self.assertEqual(relay.ask("two")["usage"], {"inputTokens": 50, "outputTokens": 5, "cacheReadInputTokens": 0, "cacheWriteInputTokens": 0})

    def test_an_agent_without_metrics_reports_zero_tokens(self):
        class Plain:
            def __call__(self, prompt):
                return "x"
        relay = agent_module.RelayAgent(Plain(), {"current": Invocation()})
        self.assertEqual(relay.ask("q")["usage"], {"inputTokens": 0, "outputTokens": 0, "cacheReadInputTokens": 0, "cacheWriteInputTokens": 0})

    def test_logs_one_json_line_per_request_without_the_question_or_the_answer(self):
        class Store:
            def __init__(self, relay):
                self.relay = relay

            def get(self, session_id):
                return self.relay

        relay = self.relay()
        relay._box["current"].tools_used.append("find_place")
        store = Store(relay)
        with self.assertLogs("relay_agent", level="INFO") as captured:
            result = agent_module.handle(store, {"prompt": "a secret question"}, "s-abc")
        self.assertEqual(len(captured.records), 1)
        line = json.loads(captured.records[0].getMessage())
        self.assertEqual(line["event"], "agent_request")
        self.assertEqual((line["outcome"], line["session"], line["inputTokens"], line["outputTokens"]), ("ok", "s-abc", 100, 10))
        self.assertEqual(line["markers"], 0)
        self.assertEqual(line["replyChars"], len("the secret answer"))
        self.assertIn("durationMs", line)
        self.assertIn("durationMs", result)
        self.assertNotIn("secret", captured.records[0].getMessage())

    def test_logs_a_rejected_request_and_a_failure(self):
        class Failing:
            def get(self, session_id):
                raise RuntimeError("model down")

        with self.assertLogs("relay_agent", level="INFO") as captured:
            agent_module.handle(Failing(), {}, "s-1")
            with self.assertRaises(RuntimeError):
                agent_module.handle(Failing(), {"prompt": "hello"}, "s-2")
        lines = [json.loads(record.getMessage()) for record in captured.records]
        self.assertEqual([line["outcome"] for line in lines], ["rejected_empty", "error"])
        self.assertEqual(lines[1]["error"], "RuntimeError")

    def test_configure_logging_attaches_a_handler_once(self):
        agent_module.logger.handlers.clear()
        agent_module.configure_logging()
        agent_module.configure_logging()
        self.assertEqual(len(agent_module.logger.handlers), 1)
        self.assertFalse(agent_module.logger.propagate)
        agent_module.logger.handlers.clear()
        agent_module.logger.propagate = True


class SessionFactoryTest(unittest.TestCase):
    """The wiring with Strands and boto3, with both replaced."""

    def test_builds_an_agent_per_session_that_writes_to_its_own_invocation(self):
        created = {}

        class FakeAgent:
            def __init__(self, **kwargs):
                created.update(kwargs)
                self.tools = {fn.__name__: fn for fn in kwargs["tools"]}

            def __call__(self, prompt):
                self.tools["create_tak_map_marker"]("a-f-G", "Here", "1", "2")
                return f"reply to {prompt}"

        class FakeModel:
            def __init__(self, **kwargs):
                created["model_kwargs"] = kwargs

        fake_strands = types.ModuleType("strands")
        fake_strands.Agent = FakeAgent
        fake_strands.tool = lambda fn: fn
        fake_models = types.ModuleType("strands.models")
        fake_models.BedrockModel = FakeModel
        fake_models.CacheConfig = lambda **kwargs: ("CacheConfig", kwargs)
        fake_boto3 = types.SimpleNamespace(client=lambda service, region_name: (service, region_name))
        sys.modules["strands.models"] = fake_models
        try:
            config = Config.from_env({"AWS_REGION": "ap-southeast-2", "MODEL_ID": "m", "KNOWLEDGE_BASE_IDS": "KB"})
            factory = agent_module.make_session_factory(config, "PROMPT", strands=fake_strands, boto3_module=fake_boto3)
            first = factory("s1")
            answer = first.ask("hello")
            self.assertEqual(answer["text"], "reply to hello")
            self.assertEqual(len(answer["markers"]), 1)
            self.assertEqual(answer["tools"], ["create_tak_map_marker"])
            # The second question of the same session starts with no markers of its own
            self.assertEqual(len(first.ask("again")["markers"]), 1)
            self.assertEqual(created["system_prompt"], "PROMPT")
            self.assertIsNone(created["callback_handler"])
            self.assertEqual(created["model_kwargs"], {"model_id": "m", "region_name": "ap-southeast-2", "temperature": 1.0,
                                                       "cache_config": ("CacheConfig", {"strategy": "auto", "tools_ttl": True})})
        finally:
            sys.modules.pop("strands.models", None)


if __name__ == "__main__":
    unittest.main()
