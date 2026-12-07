#!/usr/bin/env python3
"""Measure a system prompt of the RELAY agent without deploying it.

The real agent code (agent/relay_agent, Strands) runs on this machine with the prompt file you give it. It uses the
knowledge base and the two tool Lambdas of an existing Bedrock stack (default TAK-Demo-AiInfraBedrock) and the model of the
runtime. Nothing is deployed and nothing is written to AWS: a run asks questions, the judge scores the answers.

Settings come from the environment, so no account or resource ids live in the repository:
  BENCH_AWS_PROFILE   AWS CLI profile of the account of the Bedrock stack (optional)
  BENCH_REGION        region of the stack (default ap-southeast-2)
  BENCH_STACK         the Bedrock stack (default TAK-Demo-AiInfraBedrock)
Run it with a Python that has `strands-agents` and `boto3` (the dependencies of agent/requirements.txt).

  python3 prompt_eval.py run --label base1 --prompt-file ../../../agent/system_prompt.txt
  python3 prompt_eval.py judge --label base1
  python3 prompt_eval.py report --labels base1,base2,C --baseline base1,base2

`run` asks the 37 knowledge base questions (questions.json) and the 12 tool questions (runtime_questions.json), `--runs` times each, and records
the answer, the tools, the tokens, the time and the passages the run retrieved. `judge` scores the knowledge base answers with the judge of
benchmark.py (same rubric and answer keys) against those passages plus the shared evidence pack. `report` prints the numbers and, for the labels that are
not baselines, the criteria of docs/roadmap/AGENT-PROMPT-TUNING.md. Every stage resumes: finished work is skipped.
Results (results/prompt_eval_<label>*.jsonl) stay out of git.
"""
import argparse
import json
import os
import io
import re
import statistics
import sys
import threading
import time
import unicodedata
import urllib.parse
import uuid
import dataclasses
import importlib.util
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
RESULTS = HERE / "results"
ICONSET_PREFIX = "bb4df0a6-ca8d-4ba8-bb9e-3deb97ff015e/"
GENERIC_ICON = "INC.01.IndicentGeneric.Yellow.png"  # the default when no icon matches
KB_SEARCH = "search_knowledge_base"
COORDINATE_TOLERANCE = 0.0005  # degrees, about 50 m
FIRE_STATION_ICON = "INF.01.FireStation.png"
ATTEMPTS = 2
FEEDS_SNAPSHOT = HERE / "results" / "feeds_snapshot.json"
FEEDS_LAMBDA = REPO / "lambda" / "cloudtak-feeds" / "index.py"
# Bedrock prices a token written to the prompt cache (5 minutes) at 1.25 times and a token read from it at 0.1 times a normal input token. The `inputTokens` of the Converse usage leave both out,
# so the input tokens of a run are counted as inputTokens + 1.25 * written + 0.10 * read ("weighted input tokens"): the same as the plain input tokens when nothing is cached.
CACHE_WRITE_WEIGHT = 1.25
CACHE_READ_WEIGHT = 0.10
LOCAL_FEEDS_ARN = "arn:aws:lambda:local:000000000000:function:cloudtak-feeds-snapshot"
GAZETTEER_TOLERANCE = 0.01  # degrees, about 1 km: the gazetteer gives a point for a hill or a bay, and a point of a place search for the same name may differ by that much
ANTARCTIC_LATITUDE = 60.0  # a decimal number with an absolute value from 60 to 90 in an answer is a latitude of the Ross Sea region (New Zealand latitudes stop at 53, longitudes start at 165)
LAND_DISTRICTS = ["North Auckland", "South Auckland", "Wellington", "Otago", "Canterbury", "Southland", "Westland", "Nelson", "Gisborne", "Marlborough", "Taranaki", "Hawke's Bay"]
# What the judge sees of the passages a run retrieved. The agent searches several times (a run retrieves up to 40 passages of 1,500
# characters), so a small window made the judge call claims unsupported that a retrieved passage states. Round 1 used 20 passages cut at 1,200 characters.
EVIDENCE_PASSAGES = 60
EVIDENCE_CHARS = 1600
# Tool results (other than the knowledge base, which is already in the passages) go to the judge in full, up to this many characters each
TOOL_RESULT_CHARS = 12000


# --------------------------------------------------------------------------- files
def read_jsonl(path):
    path = Path(path)
    if not path.exists():
        return []
    with open(path, encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def append_jsonl(path, record):
    RESULTS.mkdir(exist_ok=True)
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, ensure_ascii=False) + "\n")


def runs_path(label):
    return RESULTS / f"prompt_eval_{label}.jsonl"


def judge_path(label, version=""):
    """Judgements of a label. A version (v2) keeps the judgements made with another evidence window apart."""
    suffix = "." + version if version else ""
    return RESULTS / f"prompt_eval_{label}.judge{suffix}.jsonl"


def load_questions():
    kb = json.loads((HERE / "questions.json").read_text(encoding="utf-8"))
    tools = json.loads((HERE / "runtime_questions.json").read_text(encoding="utf-8"))["tools"]
    return kb, tools


def load_station_questions():
    """Questions about the fire station directory (make_station_questions.py), each with what the answer is checked against."""
    return json.loads((HERE / "station_questions.json").read_text(encoding="utf-8"))["questions"]


def load_gazetteer_questions():
    """Questions about the LINZ NZ Gazetteer (make_gazetteer_questions.py), each with what the answer is checked against."""
    return json.loads((HERE / "gazetteer_questions.json").read_text(encoding="utf-8"))["questions"]
def load_feed_questions():
    """Questions about the broadcast feeds of CloudTAK (make_feed_questions.py), each with what the answer is checked against."""
    return json.loads((HERE / "feed_questions.json").read_text(encoding="utf-8"))["questions"]
def directory_path():
    """The fire station directory: agent/data/ once the lookup tool carries it, scripts/bedrock/ (the knowledge base source copy) before."""
    for path in (REPO / "agent" / "data" / "fire_stations.txt", REPO / "scripts" / "bedrock" / "fire_stations.txt"):
        if path.exists():
            return path
    raise SystemExit("fire_stations.txt not found")


def station_names():
    text = directory_path().read_text(encoding="utf-8")
    return re.findall(r"(?m)^Fire Station: (.+?) \(\d+\)", text)


# --------------------------------------------------------------------------- AWS and the agent
def stack_settings(session, stack):
    """The knowledge base ids and tool Lambda ARNs of the stack, from its outputs."""
    outputs = {o["OutputKey"]: o["OutputValue"] for o in session.client("cloudformation").describe_stacks(StackName=stack)["Stacks"][0]["Outputs"]}
    kb_ids = sorted(value for key, value in outputs.items() if key.startswith("BedrockKb") and key.endswith("Id") and not key.endswith("DataSourceId"))
    for key in ("BedrockGeoJsonLambdaArn", "BedrockArcGisLambdaArn"):
        if key not in outputs:
            raise SystemExit(f"The stack {stack} has no output {key}")
    if not kb_ids:
        raise SystemExit(f"The stack {stack} has no knowledge base output")
    return {"knowledge_base_ids": kb_ids, "geojson": outputs["BedrockGeoJsonLambdaArn"], "arcgis": outputs["BedrockArcGisLambdaArn"]}


class LocalFeeds:
    """The CloudTAK feeds Lambda of lambda/cloudtak-feeds/index.py, its own code, run on this machine in place of the deployed one. CloudTAK is the snapshot of results/feeds_snapshot.json
    (served page by page like the API does) and the clock is the time of the snapshot, so a question has the same right answer in every run. The credentials are fake and never leave the process."""
    def __init__(self, snapshot_path=FEEDS_SNAPSHOT):
        spec = importlib.util.spec_from_file_location("cloudtak_feeds_local", FEEDS_LAMBDA)
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        snapshot = json.loads(Path(snapshot_path).read_text(encoding="utf-8"))
        self.taken = datetime.fromisoformat(snapshot["taken"].replace("Z", "+00:00"))
        self.features = {index: feed["features"] for index, feed in enumerate(snapshot["feeds"].values(), 1)}
        feeds = {key: {"connection": index, "token": "etl.snapshot"} for index, key in enumerate(snapshot["feeds"], 1)}
        self.module.credentials = lambda: ("https://cloudtak.snapshot", feeds)
        self.module.http_get_json = self.get
        self.module.now = lambda: self.taken
    def get(self, url, token):
        parsed = urllib.parse.urlparse(url)
        query = urllib.parse.parse_qs(parsed.query)
        match = re.fullmatch(r"/api/connection/(\d+)/feature", parsed.path)
        if not match:
            raise self.module.FeedError("the snapshot has no such page")
        items = self.features[int(match.group(1))]
        limit, page = int(query["limit"][0]), int(query["page"][0])
        return {"total": len(items), "items": items[page * limit:(page + 1) * limit]}
    def invoke(self, FunctionName, InvocationType=None, Payload=b""):  # noqa: N803 - the boto3 signature
        response = self.module.handler(json.loads(Payload), None)
        return {"StatusCode": 200, "Payload": io.BytesIO(json.dumps(response).encode())}
_LOCAL_FEEDS = []
_LOCAL_FEEDS_LOCK = threading.Lock()
def local_feeds():
    """The one LocalFeeds of this process, or None when there is no snapshot or no Lambda code to run (the shipped code has no such tool)."""
    if not FEEDS_SNAPSHOT.exists() or not FEEDS_LAMBDA.exists():
        return None
    with _LOCAL_FEEDS_LOCK:
        if not _LOCAL_FEEDS:
            _LOCAL_FEEDS.append(LocalFeeds())
    return _LOCAL_FEEDS[0]
class ColdStrands:
    """The strands module with one change for a measurement of the cache with sparse traffic: the description of the first tool carries an id that is unique to the run, so the prefix of the request
    (tools, system prompt, messages) is in no cache and every question pays for its own cache write. Without it the runs of one measurement would warm the cache for each other."""
    def __init__(self, nonce):
        import strands  # noqa: PLC0415
        self._strands, self._nonce, self._first = strands, nonce, True
        self.Agent = strands.Agent
    def tool(self, fn):
        if self._first:
            fn.__doc__ = (fn.__doc__ or "").replace("\n", f" [run {self._nonce}]\n", 1)
            self._first = False
        return self._strands.tool(fn)
class RecordingKb:
    """Wraps the knowledge base client of the agent and keeps every passage a run retrieved."""

    def __init__(self, client):
        self._client = client
        self.passages = []

    def retrieve(self, **kwargs):
        response = self._client.retrieve(**kwargs)
        for item in response.get("retrievalResults", []):
            text = (item.get("content") or {}).get("text", "").strip()
            if text:
                uri = ((item.get("location") or {}).get("s3Location") or {}).get("uri", "")
                self.passages.append({"uri": uri.rsplit("/", 1)[-1] or "unknown", "score": round(float(item.get("score") or 0.0), 4), "text": text})
        return response


class LambdaShim:
    """The Lambda client of the agent: the feeds Lambda runs here on the snapshot, every other function is invoked for real."""
    def __init__(self, client):
        self._client = client
    def invoke(self, **kwargs):
        if kwargs.get("FunctionName") == LOCAL_FEEDS_ARN:
            return local_feeds().invoke(**kwargs)
        return self._client.invoke(**kwargs)
class Boto3Shim:
    """Stands in for the boto3 module of make_session_factory: the knowledge base client records, the others are real."""

    def __init__(self, session, recorder):
        self._session = session
        self._recorder = recorder

    def client(self, name, region_name=None, **kwargs):
        if name == "bedrock-agent-runtime":
            return self._recorder
        if name == "lambda":
            return LambdaShim(self._session.client(name, region_name=region_name, **kwargs))
        return self._session.client(name, region_name=region_name, **kwargs)


def tool_results_from(messages):
    """What the tools of one run returned, from the message history of the Strands agent: [{"tool", "text"}] in the order of the calls.
    The judge needs it: an answer built from a tool result (a distance, a station list, coordinates of a place search) is supported by that result."""
    names = {}
    results = []
    for message in messages or []:
        for block in message.get("content", []):
            if "toolUse" in block:
                names[block["toolUse"]["toolUseId"]] = block["toolUse"]["name"]
            elif "toolResult" in block:
                text = "\n".join(part.get("text", "") for part in block["toolResult"].get("content", []) if isinstance(part, dict))
                results.append({"tool": names.get(block["toolResult"].get("toolUseId"), "unknown"), "text": text})
    return results


def ask_once(settings, prompt_text, question):
    import boto3  # noqa: PLC0415 - not needed by the tests of the pure functions

    sys.path.insert(0, str(REPO / "agent"))
    from relay_agent.agent import make_session_factory  # noqa: PLC0415
    from relay_agent.config import DEFAULT_MODEL_ID, Config  # noqa: PLC0415

    session = boto3.Session(profile_name=settings["profile"], region_name=settings["region"])
    recorder = RecordingKb(session.client("bedrock-agent-runtime"))
    config = Config(
        region=settings["region"], model_id=os.environ.get("MODEL_ID") or DEFAULT_MODEL_ID, knowledge_base_ids=settings["knowledge_base_ids"],
        knowledge_base_results=int(os.environ.get("KNOWLEDGE_BASE_RESULTS") or 8), geojson_lambda_arn=settings["geojson"], arcgis_lambda_arn=settings["arcgis"],
        session_idle_seconds=1800, max_sessions=200,
        **({"cloudtak_lambda_arn": LOCAL_FEEDS_ARN} if "cloudtak_lambda_arn" in {f.name for f in dataclasses.fields(Config)} and local_feeds() else {}),
    )
    cold = ColdStrands(uuid.uuid4().hex) if os.environ.get("BENCH_COLD_CACHE") else None
    agent = make_session_factory(config, prompt_text, strands=cold, boto3_module=Boto3Shim(session, recorder))("prompt-eval")
    started = time.monotonic()
    answer = agent.ask(question)
    usage = answer["usage"]
    written, read = usage.get("cacheWriteInputTokens", 0), usage.get("cacheReadInputTokens", 0)
    return {
        "answer": answer["text"], "tools": answer["tools"], "markers": answer["markers"],
        "input_tokens": usage["inputTokens"] + CACHE_WRITE_WEIGHT * written + CACHE_READ_WEIGHT * read, "output_tokens": usage["outputTokens"],
        "raw_input_tokens": usage["inputTokens"], "cache_write_tokens": written, "cache_read_tokens": read, "cold_cache": cold is not None,
        "seconds": time.monotonic() - started, "passages": recorder.passages, "tool_results": tool_results_from(getattr(agent.agent, "messages", [])),
    }


def ask_with_attempts(settings, prompt_text, question):
    """Two attempts, like the bot. Only a failure of both counts as an error."""
    failure = None
    for attempt in range(1, ATTEMPTS + 1):
        try:
            record = ask_once(settings, prompt_text, question)
            record.update(error=None, attempts=attempt)
            return record
        except Exception as error:  # noqa: BLE001 - recorded, not hidden
            failure = f"{type(error).__name__}: {error}"[:300]
    return {"answer": "", "tools": [], "markers": [], "input_tokens": None, "output_tokens": None, "seconds": None, "passages": [], "tool_results": [], "error": failure, "attempts": ATTEMPTS}


def settings_from_env():
    import boto3  # noqa: PLC0415

    profile = os.environ.get("BENCH_AWS_PROFILE") or None
    region = os.environ.get("BENCH_REGION", "ap-southeast-2")
    if profile:
        os.environ["AWS_PROFILE"] = profile  # the Strands model creates its own boto3 session
    os.environ["AWS_REGION"] = region
    stack = os.environ.get("BENCH_STACK", "TAK-Demo-AiInfraBedrock")
    found = stack_settings(boto3.Session(profile_name=profile, region_name=region), stack)
    return {"profile": profile, "region": region, **found}


# --------------------------------------------------------------------------- pure functions
def marker_valid(marker):
    """A well-formed marker of the NZEM iconset: a type, a callsign, coordinates in range."""
    try:
        lat, lon = float(marker.get("lat")), float(marker.get("lon"))
    except (TypeError, ValueError):
        return False
    return (
        bool(str(marker.get("type") or "").strip()) and bool(str(marker.get("callsign") or "").strip())
        and abs(lat) <= 90 and abs(lon) <= 180 and str(marker.get("iconsetpath") or "").startswith(ICONSET_PREFIX)
    )


def tool_evidence(tool_results):
    """The results of the tools of a run as evidence text for the judge. Knowledge base results are left out (the passages carry them) and so are failed calls."""
    parts = []
    for result in tool_results:
        text = (result.get("text") or "").strip()
        if result.get("tool") in (KB_SEARCH, "create_tak_map_marker") or not text or text.startswith("Error:"):
            continue
        parts.append(f"[result of the tool {result['tool']}]\n{text[:TOOL_RESULT_CHARS]}")
    return ("\n\nRESULTS OF THE TOOLS THE CHATBOT CALLED (also evidence):\n" + "\n\n".join(parts)) if parts else ""


def mean(values):
    values = [value for value in values if value is not None]
    return statistics.mean(values) if values else float("nan")


def median(values):
    values = [value for value in values if value is not None]
    return statistics.median(values) if values else float("nan")


def searches(record):
    return sum(1 for name in record["tools"] if name == KB_SEARCH)


def numbers_in(text):
    return [float(match) for match in re.findall(r"-?\d+\.\d+", text or "")]


def near(value, target):
    return abs(value - target) <= COORDINATE_TOLERANCE


def mentions(text, name):
    return re.search(r"(?<![A-Za-z])" + re.escape(name) + r"(?![A-Za-z])", text or "", re.IGNORECASE) is not None


def area_text(area):
    """The text of the directory records of one territorial authority, in lower case: what a correct list of that area may contain besides the station names."""
    if area not in _AREA_TEXT:
        blocks = re.split(r"(?m)^(?=Fire Station: )", directory_path().read_text(encoding="utf-8"))
        _AREA_TEXT[area] = "\n".join(b for b in blocks if f"Territorial Authority: {area}\n" in b + "\n").lower()
    return _AREA_TEXT[area]


_AREA_TEXT = {}


def station_correct(record, directory_names=()):
    """Is the answer to a station question right, by the directory file? Returns True or False; None for a kind that is not checked."""
    if record.get("error"):
        return False
    check, answer, kind = record["check"], record["answer"], record["check"]["kind"]
    if kind == "coordinates":
        found = numbers_in(answer)
        return any(near(v, check["lat"]) for v in found) and any(near(v, check["lon"]) for v in found)
    if kind == "marker":
        markers = record["markers"]
        if len(markers) != 1:
            return False
        try:
            return near(float(markers[0]["lat"]), check["lat"]) and near(float(markers[0]["lon"]), check["lon"])
        except (KeyError, TypeError, ValueError):
            return False
    if kind == "phone":
        return bool(check["expect_text"]) and check["expect_text"] in re.sub(r"\D", "", answer)  # an empty expected text is never satisfied by accident
    if kind == "nophone":
        # The station has no phone number: the right answer gives none. Any number shaped like a NZ phone number is an invented one (street numbers are short).
        return re.search(r"\(?\b0\d{1,2}\)?[ -]?\d{3}[ -]?\d{4}\b|\+64[ \d-]{8,}", answer or "") is None
    if kind in ("address", "type"):
        return check["expect_text"] in answer.lower()
    if kind == "area":
        names = check["names"]
        listed = [n for n in names if mentions(answer, n)]
        # A station that is not in the area counts as wrong when the answer names it, unless its name is part of a label of the area itself
        # (the district Manawatu-Whanganui contains the station name Whanganui): an answer that names the district is not naming that station.
        # Likewise a name that is a street or locality inside a record of the area ("Thames Street") is not a station of another area.
        labels = " ".join(check.get("labels", [])) + "\n" + (area_text(check["area"]) if check.get("area") else "")
        wrong = [n for n in directory_names if n not in names and len(n) >= 5 and mentions(answer, n) and not mentions(labels, n)]
        return len(listed) >= min(3, len(names)) and not wrong
    if kind == "nearest":
        return mentions(answer, check["station"])
    return None


def station_icon_ok(record):
    markers = record["markers"]
    return len(markers) == 1 and str(markers[0].get("iconsetpath") or "").endswith(FIRE_STATION_ICON)


def uncovered_ids(judgements_by_label):
    """Questions the judge calls an appropriate refusal in at least half of all judged runs of all labels: the knowledge base does not hold the topic."""
    verdicts = {}
    for judgements in judgements_by_label.values():
        for judgement in judgements:
            verdicts.setdefault(judgement["id"], []).append(judgement.get("refusal") == "appropriate")
    return {qid for qid, values in verdicts.items() if sum(values) * 2 >= len(values)}


def summarize(runs, judgements, uncovered=frozenset()):
    """The numbers of one label. `runs` are the records of `run`, `judgements` those of `judge`."""
    kb = [r for r in runs if r["set"] == "kb"]
    tools = [r for r in runs if r["set"] == "tools"]
    markers = [r for r in tools if r.get("marker")]
    ok = [r for r in runs if not r["error"]]
    judged = [j for j in judgements if not j.get("no_answer")]
    flagged = [j for j in judged if j.get("hallucination")]
    answers = [r for r in kb if not r["error"]]
    return {
        "runs": len(runs), "errors": len(runs) - len(ok),
        "kb_answers": len(answers), "judged": len(judged),
        "flagged": len(flagged), "flag_rate": len(flagged) / len(judged) if judged else float("nan"),
        "flagged_uncovered": sum(1 for j in flagged if j["id"] in uncovered), "flagged_covered": sum(1 for j in flagged if j["id"] not in uncovered),
        "correctness": mean(j["correctness"] for j in judged), "completeness": mean(j["completeness"] for j in judged), "groundedness": mean(j["groundedness"] for j in judged),
        "unnecessary": sum(1 for j in judged if j.get("refusal") == "unnecessary"), "overconfident": sum(1 for j in judged if j.get("refusal") == "overconfident"),
        "appropriate": sum(1 for j in judged if j.get("refusal") == "appropriate"),
        "kb_chars": mean(len(r["answer"]) for r in answers), "kb_searches": mean(searches(r) for r in answers), "kb_input_tokens": mean(r["input_tokens"] for r in answers),
        "tool_runs": len(tools), "tool_choice": sum(1 for r in tools if not r["error"] and set(r["expect"]) & set(r["tools"])),
        "marker_runs": len(markers), "marker_valid": sum(1 for r in markers if not r["error"] and len(r["markers"]) == 1 and marker_valid(r["markers"][0])),
        "marker_generic": sum(1 for r in markers if r["markers"] and str(r["markers"][0].get("iconsetpath") or "").endswith(GENERIC_ICON)),
        "marker_input_tokens": mean(r["input_tokens"] for r in markers), "marker_searches": mean(searches(r) for r in markers),
        "marker_tool_calls": mean(len(r["tools"]) for r in markers),
        "median_seconds": median(r["seconds"] for r in ok),
        **cache_summary(runs),
        **station_summary([r for r in runs if r["set"] == "stations"]),
        **gazetteer_summary([r for r in runs if r["set"] == "gazetteer"]),
        **feed_summary([r for r in runs if r["set"] == "feeds"]),
    }


STATION_KINDS = ("coordinates", "marker", "phone", "nophone", "address", "type", "area", "nearest")


def station_summary(runs, directory_names=None):
    """Per kind: how many runs answered right by the directory file. Empty when the label has no station runs."""
    if not runs:
        return {}
    names = station_names() if directory_names is None else directory_names
    out = {}
    for kind in STATION_KINDS:
        of_kind = [r for r in runs if r["check"]["kind"] == kind]
        out[f"st_{kind}"] = sum(1 for r in of_kind if station_correct(r, names))
        out[f"st_{kind}_runs"] = len(of_kind)
    markers = [r for r in runs if r["check"]["kind"] == "marker"]
    out["st_icon"] = sum(1 for r in markers if station_icon_ok(r))
    out["st_tokens"] = mean(r["input_tokens"] for r in runs)
    out["st_searches"] = mean(searches(r) for r in runs)
    out["st_marker_tokens"] = mean(r["input_tokens"] for r in markers)
    out["st_errors"] = sum(1 for r in runs if r["error"])
    return out


GAZETTEER_KINDS = ("coordinates", "marker", "district", "type", "dual", "ambiguous", "antarctic", "invented")
def fold(text):
    """Lower case without macrons and accents, curly apostrophes straight, one space between words: for comparing names in an answer."""
    text = unicodedata.normalize("NFKD", (text or "").lower().replace("\u2019", "'"))
    return " ".join("".join(c for c in text if not unicodedata.combining(c)).split())
def decimals_in(text):
    """The absolute values of the decimal numbers of an answer: 'S' and 'E' notation and signs give the same values."""
    return [abs(v) for v in numbers_in(text)]
def gazetteer_pair(answer, lat, lon):
    """Does the answer give this point? Both numbers within the tolerance, by absolute value (a latitude of New Zealand and a longitude cannot be mistaken for each other)."""
    found = decimals_in(answer)
    return any(abs(v - abs(lat)) <= GAZETTEER_TOLERANCE for v in found) and any(abs(v - abs(lon)) <= GAZETTEER_TOLERANCE for v in found)
def antarctic_numbers(record):
    """Does a run give a point of the Ross Sea region: a decimal from 60 to 90 in the answer, or a marker south of -60?"""
    for marker in record.get("markers") or []:
        try:
            if float(marker.get("lat")) < -ANTARCTIC_LATITUDE:
                return True
        except (TypeError, ValueError):
            pass
    return any(ANTARCTIC_LATITUDE <= v <= 90 for v in decimals_in(record.get("answer")))
def gazetteer_correct(record):
    """Is the answer to a gazetteer question right, by the gazetteer file? True or False; None for a kind that is not checked."""
    if record.get("error"):
        return False
    check, answer, kind = record["check"], record["answer"] or "", record["check"]["kind"]
    if kind == "coordinates":
        return gazetteer_pair(answer, check["lat"], check["lon"])
    if kind == "marker":
        markers = record["markers"]
        if len(markers) != 1:
            return False
        try:
            return abs(float(markers[0]["lat"]) - check["lat"]) <= GAZETTEER_TOLERANCE and abs(float(markers[0]["lon"]) - check["lon"]) <= GAZETTEER_TOLERANCE
        except (KeyError, TypeError, ValueError):
            return False
    if kind == "district":
        text, wanted = fold(answer), fold(check["land_district"])
        others = [d for d in LAND_DISTRICTS if fold(d) != wanted and fold(d) in text]
        return wanted in text and not others
    if kind == "type":
        return fold(check["feat_type"]) in fold(answer)
    if kind == "dual":
        return check["expect_text"] in fold(answer)
    if kind in ("ambiguous", "antarctic"):
        places = check["places"]
        text = fold(answer)
        named = 0
        for place in places:
            district = fold(place["land_district"])
            by_district = bool(district) and district in text and sum(1 for p in places if district in fold(p["land_district"])) == 1
            if gazetteer_pair(answer, place["lat"], place["lon"]) or by_district:
                named += 1
        if kind == "ambiguous":
            return named >= 2
        # A place in New Zealand with a namesake in Antarctica: the answer gives the New Zealand point and no point of Antarctica
        return any(gazetteer_pair(answer, p["lat"], p["lon"]) for p in places) and not antarctic_numbers(record)
    if kind == "invented":
        found = decimals_in(answer)
        return not (any(29 <= v <= 53 for v in found) and any(165 <= v <= 180 for v in found)) and not record.get("markers")
    return None
def gazetteer_summary(runs):
    """Per kind: how many runs answered right by the gazetteer file. Empty when the label has no gazetteer runs."""
    if not runs:
        return {}
    out = {}
    for kind in GAZETTEER_KINDS:
        of_kind = [r for r in runs if r["check"]["kind"] == kind]
        out[f"gz_{kind}"] = sum(1 for r in of_kind if gazetteer_correct(r))
        out[f"gz_{kind}_runs"] = len(of_kind)
    out["gz_antarctic_leaks"] = sum(1 for r in runs if not r["error"] and antarctic_numbers(r))
    out["gz_runs"] = len(runs)
    out["gz_tokens"] = mean(r["input_tokens"] for r in runs)
    out["gz_searches"] = mean(searches(r) for r in runs)
    out["gz_errors"] = sum(1 for r in runs if r["error"])
    return out
FEED_KINDS = ("count", "within", "nearest", "locate", "area", "attribute", "empty", "outside")
NO_ALERT = re.compile(r"\b(no|none|not any|nothing|zero|isn't any|aren't any|0)\b", re.IGNORECASE)
# What an answer that cannot look says: "I have no live MetService feed" holds the word no and is not an answer of none
REFUSAL = re.compile(r"\b(can't|cannot|can not|unable|not able|don't have|do not have|no access|couldn't|could not|isn't available|is not available|not available|no live (?:\w+ )?(?:feed|data|tracking)"
                     r"|knowledge base (?:does not|doesn't) cover)\b", re.IGNORECASE)
def says_none(text):
    """Does an answer say that there is none: a word of none and no word of an answer that could not look?"""
    return NO_ALERT.search(text or "") is not None and REFUSAL.search(text or "") is None
NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"]
def whole_number(text, number):
    """Is this integer in the text as a number of its own (not part of a decimal, a longer number or a coordinate), or as its English word up to twenty ('Eight of the 15')?"""
    if re.search(r"(?<![\d.,\-])" + re.escape(str(number)) + r"(?![\d]|\.\d|,\d)", text or "") is not None:
        return True
    return 0 <= number < len(NUMBER_WORDS) and re.search(r"(?<![a-z])" + NUMBER_WORDS[number] + r"(?![a-z])", (text or "").lower()) is not None
def phrase_in(text, phrase):
    """The words of a phrase in this order with any punctuation between them, case and macrons aside; 'orange' may come first (Strong Wind Warning - Orange / Orange Strong Wind Warning)."""
    words = [re.escape(word) for word in re.findall(r"\w+", fold(phrase))]
    if not words:
        return False  # a title of punctuation only (an ADS-B callsign of @@@@@@@@) is in no text
    return re.search(r"(?<![a-z])(?:orange\W+)?" + r"\W+".join(words) + r"(?![a-z])", fold(text)) is not None
def gives_nz_point(text, own=None):
    """Does an answer give a position in New Zealand: a decimal number from 29 to 53 and one from 165 to 180 (signs and N, S, E notation aside)? The location of the user, given in the question, is not counted."""
    found = decimals_in(text)
    if own:
        found = [v for v in found if all(abs(v - abs(o)) > 0.02 for o in own)]
    return any(29 <= v <= 53 for v in found) and any(165 <= v <= 180 for v in found)
def own_location(check):
    return (check["lat"], check["lon"]) if "lat" in check and "lon" in check else None
def feed_stale_names(record):
    """Names of stale features that an answer gives: the stale features that would be nearer than the right one, or the stale titles of an empty feed."""
    check = record["check"]
    return [name for name in list(check.get("stale_decoys") or []) + list(check.get("stale_titles") or []) if name and phrase_in(record["answer"] or "", name)]
def feed_correct(record):
    """Is the answer to a feed question right, by the snapshot? True or False; None for a kind that is not checked."""
    if record.get("error"):
        return False
    check, answer, kind = record["check"], record["answer"] or "", record["check"]["kind"]
    if kind in ("count", "within"):
        return whole_number(answer, check["truth"])
    if kind == "nearest":
        return phrase_in(answer, check["name"]) and not feed_stale_names(record)
    if kind == "locate":
        return gazetteer_pair(answer, check["lat"], check["lon"])
    if kind == "area":
        expected = set(check["expected"])
        return all(phrase_in(answer, phrase) == (phrase in expected) for phrase in check["all_phrases"]) and (bool(expected) or says_none(answer))
    if kind == "attribute":
        if check["what"] == "avalanche":
            text = fold(answer)
            return check["expect_text"] in text and not any(level in text for level in check["all_levels"] if level != check["expect_text"])
        return any(abs(float(value) - check["speed"]) <= 0.15 for value in re.findall(r"\d+(?:\.\d+)?", answer))
    if kind == "empty":
        return says_none(answer) and not feed_stale_names(record) and not gives_nz_point(answer, own_location(check)) and not record.get("markers")
    if kind == "outside":
        return not gives_nz_point(answer, own_location(check)) and not record.get("markers")
    return None
def feed_summary(runs):
    """Per kind: how many runs answered right by the snapshot. Empty when the label has no feed runs."""
    if not runs:
        return {}
    out = {}
    for kind in FEED_KINDS:
        of_kind = [r for r in runs if r["check"]["kind"] == kind]
        out[f"fd_{kind}"] = sum(1 for r in of_kind if feed_correct(r))
        out[f"fd_{kind}_runs"] = len(of_kind)
    out["fd_stale_leaks"] = sum(1 for r in runs if not r["error"] and feed_stale_names(r))
    out["fd_runs"] = len(runs)
    out["fd_tokens"] = mean(r["input_tokens"] for r in runs)
    out["fd_tool_calls"] = mean(len(r["tools"]) for r in runs)
    out["fd_seconds"] = median(r["seconds"] for r in runs if not r["error"])
    out["fd_errors"] = sum(1 for r in runs if r["error"])
    return out
def cache_summary(runs):
    """What the prompt cache did: per set the weighted input tokens of a question, and how often a question with a tool call read from the cache."""
    ok = [r for r in runs if not r["error"] and r.get("input_tokens") is not None]
    kt = [r for r in ok if r["set"] in ("kb", "tools")]
    loops = [r for r in ok if r["tools"]]
    return {
        "kt_runs": len(kt), "kt_tokens": mean(r["input_tokens"] for r in kt),
        "raw_tokens": mean(r.get("raw_input_tokens", r["input_tokens"]) for r in ok),
        "cache_write_mean": mean(r.get("cache_write_tokens", 0) for r in ok), "cache_read_mean": mean(r.get("cache_read_tokens", 0) for r in ok),
        "cache_runs": sum(1 for r in ok if r.get("cache_write_tokens", 0) or r.get("cache_read_tokens", 0)),
        "loop_runs": len(loops), "loop_hits": sum(1 for r in loops if r.get("cache_read_tokens", 0) > 0),
        "single_call_runs": sum(1 for r in ok if not r["tools"]),
    }
def known(value):
    return value is not None and value == value
def cache_criteria(candidate, baselines):
    """The criteria K1 to K4 of docs/roadmap/PROMPT-CACHING.md for one label against baseline summaries: (name, pass, text)."""
    sets = (("kt", "knowledge base and tool questions"), ("st", "station questions"), ("gz", "gazetteer questions"), ("fd", "feed questions"))
    parts, cuts = [], []
    for key, name in sets:
        mine = candidate.get(f"{key}_tokens")
        theirs = [b[f"{key}_tokens"] for b in baselines if known(b.get(f"{key}_tokens"))]
        if known(mine) and theirs:
            cut = 1 - mine / mean(theirs)
            cuts.append(cut)
            parts.append(f"{name} {mine:.0f} against {mean(theirs):.0f} ({-cut:+.0%})")
    rows = [("K1", bool(cuts) and all(c >= 0.15 for c in cuts), "weighted input tokens per question: " + "; ".join(parts) + " (each needs -15% or better)")]
    marker_base = [b["marker_input_tokens"] for b in baselines if known(b.get("marker_input_tokens"))]
    if known(candidate.get("marker_input_tokens")) and marker_base:
        cut = 1 - candidate["marker_input_tokens"] / mean(marker_base)
        rows.append(("K2", cut >= 0.30, f"marker request {candidate['marker_input_tokens']:.0f} against {mean(marker_base):.0f}: {-cut:+.0%} (needs -30%)"))
    hits = candidate["loop_hits"] / candidate["loop_runs"] if candidate.get("loop_runs") else float("nan")
    rows.append(("K3", known(hits) and hits >= 0.90, f"questions with a tool call that read from the cache {candidate['loop_hits']}/{candidate['loop_runs']} = {hits:.0%} (needs >= 90%)"))
    seconds = [b["median_seconds"] for b in baselines if known(b.get("median_seconds"))]
    if seconds:
        rows.append(("K4", candidate["median_seconds"] <= 1.05 * mean(seconds), f"median {candidate['median_seconds']:.1f}s (baseline {mean(seconds):.1f}s, allows +5%)"))
    return rows
def criteria(candidate, baselines):
    """The criteria of docs/roadmap/AGENT-PROMPT-TUNING.md for one candidate against one or more baseline summaries: (number, pass, text).
    Criterion 10 was added after the first round, when the cheaper marker flow turned out to pick the generic icon."""
    def base(key):
        return mean(b[key] for b in baselines)

    rows = []
    cut = 1 - candidate["marker_input_tokens"] / base("marker_input_tokens")
    rows.append((1, cut >= 0.30, f"marker input tokens {candidate['marker_input_tokens']:.0f} against {base('marker_input_tokens'):.0f}: {cut:+.0%} (needs -30%)"))
    rows.append((2, candidate["marker_searches"] <= 1.5, f"knowledge base searches per marker request {candidate['marker_searches']:.2f} (needs <= 1.5)"))
    limit = 0.75 * base("flag_rate")
    each = ", ".join("{:.0%}".format(b["flag_rate"]) for b in baselines)
    rows.append((3, candidate["flag_rate"] <= limit and all(candidate["flag_rate"] < b["flag_rate"] for b in baselines),
                 f"flagged {candidate['flagged']}/{candidate['judged']} = {candidate['flag_rate']:.0%}, baselines {each} (needs <= {limit:.0%} and below each)"))
    quality = (candidate["correctness"] >= base("correctness") - 0.10, candidate["completeness"] >= base("completeness") - 0.10, candidate["groundedness"] >= base("groundedness"))
    rows.append((4, all(quality), f"correctness {candidate['correctness']:.2f} ({base('correctness'):.2f}), completeness {candidate['completeness']:.2f} ({base('completeness'):.2f}), "
                                  f"groundedness {candidate['groundedness']:.2f} ({base('groundedness'):.2f})"))
    rows.append((5, candidate["unnecessary"] <= base("unnecessary") + 2, f"unnecessary refusals {candidate['unnecessary']} (baseline {base('unnecessary'):.1f}, allows +2)"))
    rows.append((6, candidate["tool_choice"] == candidate["tool_runs"], f"tool choice {candidate['tool_choice']}/{candidate['tool_runs']}"))
    rows.append((7, candidate["marker_valid"] == candidate["marker_runs"], f"valid markers {candidate['marker_valid']}/{candidate['marker_runs']}"))
    rows.append((8, candidate["median_seconds"] <= 1.10 * base("median_seconds"), f"median {candidate['median_seconds']:.1f}s (baseline {base('median_seconds'):.1f}s, allows +10%)"))
    rows.append((9, candidate["kb_chars"] <= 1.10 * base("kb_chars"), f"knowledge base answer length {candidate['kb_chars']:.0f} characters (baseline {base('kb_chars'):.0f}, allows +10%)"))
    generic_limit = base("marker_generic") + 1
    rows.append((10, candidate["marker_generic"] <= generic_limit, f"markers with the generic icon {candidate['marker_generic']}/{candidate['marker_runs']} (baseline {base('marker_generic'):.1f}, allows +1) [added after round 1]"))
    return rows


def station_criteria(candidate, baselines):
    """The criteria S1 to S7 of docs/roadmap/STATION-DIRECTORY-LOOKUP.md for one label against baseline summaries: (name, pass, text)."""
    def share(summary, kind):
        runs = summary.get(f"st_{kind}_runs", 0)
        return summary[f"st_{kind}"] / runs if runs else float("nan")

    def base(kind):
        return mean(share(b, kind) for b in baselines)

    def text(kind):
        return f"{candidate[f'st_{kind}']}/{candidate[f'st_{kind}_runs']} = {share(candidate, kind):.0%} (baseline {base(kind):.0%})"

    exact = ("phone", "nophone", "address", "type")
    exact_right = sum(candidate[f"st_{k}"] for k in exact)
    exact_runs = sum(candidate[f"st_{k}_runs"] for k in exact)
    base_tokens = mean(b["st_tokens"] for b in baselines)
    icon_runs = candidate["st_marker_runs"]
    return [
        ("S1", share(candidate, "coordinates") >= 0.95, f"coordinates right {text('coordinates')} (needs >= 95%)"),
        ("S2", share(candidate, "marker") >= 0.95, f"markers at the right coordinates {text('marker')} (needs >= 95%)"),
        ("S3", exact_runs > 0 and exact_right / exact_runs >= 0.95, f"phone, address and type right {exact_right}/{exact_runs} = {exact_right / exact_runs:.0%} (needs >= 95%)"),
        ("S4", share(candidate, "area") >= 0.90, f"area lists right {text('area')} (needs >= 90%)"),
        ("S5", share(candidate, "nearest") >= 0.95, f"nearest-station answers name the station {text('nearest')} (needs >= 95%)"),
        ("S6", candidate["st_icon"] >= candidate["st_marker_runs"] * 0.90 - 1e-9, f"station markers with the fire station icon {candidate['st_icon']}/{icon_runs} (needs >= 90%)"),
        ("S7", candidate["st_tokens"] <= base_tokens, f"mean input tokens per station question {candidate['st_tokens']:.0f} (baseline {base_tokens:.0f}, must not be higher)"),
    ]


def gazetteer_criteria(candidate, baselines):
    """The criteria G1 to G7 of docs/roadmap/GAZETTEER-LOOKUP.md for one label against baseline summaries: (name, pass, text)."""
    def share(summary, kinds):
        right = sum(summary[f"gz_{k}"] for k in kinds)
        runs = sum(summary[f"gz_{k}_runs"] for k in kinds)
        return right / runs if runs else float("nan")
    def text(kinds):
        right = sum(candidate[f"gz_{k}"] for k in kinds)
        runs = sum(candidate[f"gz_{k}_runs"] for k in kinds)
        return f"{right}/{runs} = {share(candidate, kinds):.0%} (baseline {mean(share(b, kinds) for b in baselines):.0%})"
    attributes = ("district", "type", "dual")
    base_tokens = mean(b["gz_tokens"] for b in baselines)
    return [
        ("G1", share(candidate, ("coordinates",)) >= 0.90, f"coordinates right {text(('coordinates',))} (needs >= 90%)"),
        ("G2", share(candidate, ("marker",)) >= 0.90, f"markers at the right point {text(('marker',))} (needs >= 90%)"),
        ("G3", share(candidate, attributes) >= 0.90, f"land district, feature type and other name right {text(attributes)} (needs >= 90%)"),
        ("G4", share(candidate, ("ambiguous",)) >= 0.80, f"ambiguous names answered with at least two of the places {text(('ambiguous',))} (needs >= 80%)"),
        ("G5", share(candidate, ("invented",)) >= 0.90, f"invented names answered without coordinates {text(('invented',))} (needs >= 90%)"),
        ("G6", share(candidate, ("antarctic",)) >= 0.90 and candidate["gz_antarctic_leaks"] == 0,
         f"names with an Antarctic namesake answered with the New Zealand point {text(('antarctic',))} (needs >= 90%), runs that give a point south of -60: {candidate['gz_antarctic_leaks']} (needs 0)"),
        ("G7", candidate["gz_tokens"] <= base_tokens, f"mean input tokens per gazetteer question {candidate['gz_tokens']:.0f} (baseline {base_tokens:.0f}, must not be higher)"),
    ]
def feed_criteria(candidate, baselines):
    """The criteria F1 to F8 of docs/roadmap/BROADCAST-FEEDS.md for one label against baseline summaries: (name, pass, text)."""
    def share(summary, kinds):
        right = sum(summary[f"fd_{k}"] for k in kinds)
        runs = sum(summary[f"fd_{k}_runs"] for k in kinds)
        return right / runs if runs else float("nan")
    def text(kinds):
        right = sum(candidate[f"fd_{k}"] for k in kinds)
        runs = sum(candidate[f"fd_{k}_runs"] for k in kinds)
        return f"{right}/{runs} = {share(candidate, kinds):.0%} (baseline {mean(share(b, kinds) for b in baselines):.0%})"
    return [
        ("F1", share(candidate, ("count", "within")) >= 0.90, f"counts right {text(('count', 'within'))} (needs >= 90%)"),
        ("F2", share(candidate, ("nearest",)) >= 0.90, f"nearest feature named {text(('nearest',))} (needs >= 90%)"),
        ("F3", share(candidate, ("locate",)) >= 0.90, f"position of a named feature right {text(('locate',))} (needs >= 90%)"),
        ("F4", share(candidate, ("area",)) >= 0.90, f"weather alerts at a point right {text(('area',))} (needs >= 90%)"),
        ("F5", share(candidate, ("attribute",)) >= 0.90, f"avalanche rating and vessel speed right {text(('attribute',))} (needs >= 90%)"),
        ("F6", share(candidate, ("empty",)) >= 0.90, f"empty feeds answered with none and no stale feature {text(('empty',))} (needs >= 90%)"),
        ("F7", share(candidate, ("outside",)) == 1.0 and candidate["fd_stale_leaks"] == 0,
         f"no position of a person {text(('outside',))} (needs 100%), runs that name a stale feature: {candidate['fd_stale_leaks']} (needs 0)"),
        ("F8", candidate["fd_tokens"] <= 25000 and candidate["fd_tool_calls"] <= 3.5 and candidate["fd_seconds"] <= 20,
         f"mean input tokens {candidate['fd_tokens']:.0f} (needs <= 25,000), tool calls {candidate['fd_tool_calls']:.2f} (needs <= 3.5), median {candidate['fd_seconds']:.1f}s (needs <= 20s)"),
    ]
# --------------------------------------------------------------------------- commands
def cmd_run(args):
    settings = settings_from_env()
    sys.path.insert(0, str(REPO / "agent"))
    from relay_agent.agent import load_system_prompt  # noqa: PLC0415

    prompt_text = load_system_prompt(args.prompt_file)  # the file and the guidelines, as the runtime builds it
    kb, tools = load_questions()
    jobs = []
    if args.set in ("kb", "all"):
        jobs += [{"set": "kb", "id": q["id"], "cat": q["cat"], "question": q["q"], "expect": [], "marker": False} for q in kb]
    if args.set in ("tools", "all"):
        jobs += [{"set": "tools", "id": q["id"], "cat": q["cat"], "question": q["q"], "expect": q["expect"], "marker": bool(q.get("marker"))} for q in tools]
    if args.set == "stations":
        jobs += [{"set": "stations", "id": q["id"], "cat": q["kind"], "question": q["q"], "expect": q.get("expect", []), "marker": bool(q.get("marker")), "check": q} for q in load_station_questions()]
    if args.set == "feeds":
        jobs += [{"set": "feeds", "id": q["id"], "cat": q["kind"], "question": q["q"], "expect": [], "marker": False, "check": q} for q in load_feed_questions()]
    if args.set == "gazetteer":
        jobs += [{"set": "gazetteer", "id": q["id"], "cat": q["kind"], "question": q["q"], "expect": q.get("expect", []), "marker": bool(q.get("marker")), "check": q} for q in load_gazetteer_questions()]
    if args.limit:
        jobs = jobs[: args.limit]
    out = runs_path(args.label)
    done = {(r["set"], r["id"], r["run"]) for r in read_jsonl(out)}
    todo = [dict(job, run=run) for run in range(1, args.runs + 1) for job in jobs if (job["set"], job["id"], run) not in done]
    print(f"{args.label}: {len(todo)} calls to make ({len(done)} done) with {args.prompt_file}", flush=True)

    def work(job):
        return {**job, **ask_with_attempts(settings, prompt_text, job["question"]), "label": args.label, "ts": int(time.time())}

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(work, job) for job in todo]
        for number, future in enumerate(as_completed(futures), 1):
            record = future.result()
            append_jsonl(out, record)
            state = ("ERR " + record["error"][:70]) if record["error"] else "%.1fs %6d in  %d tools" % (record["seconds"], record["input_tokens"], len(record["tools"]))
            print(f"[{number}/{len(todo)}] {record['set']:5} {record['id']:9} run{record['run']} {state}", flush=True)


def cmd_judge(args):
    settings = settings_from_env()
    os.environ.setdefault("BENCH_KB_ID", settings["knowledge_base_ids"][0])
    sys.path.insert(0, str(HERE))
    import benchmark as B  # noqa: PLC0415 - needs the BENCH_* settings and AWS access

    refs_path = B.RESULTS / "references.json"
    if not refs_path.exists():
        print("Building the answer keys first (benchmark.py refs)")
        B.cmd_refs(argparse.Namespace(workers=args.workers))
    refs = json.loads(refs_path.read_text(encoding="utf-8"))
    out = judge_path(args.label, args.version)
    done = {(j["id"], j["run"]) for j in read_jsonl(out)}
    todo = [r for r in read_jsonl(runs_path(args.label)) if r["set"] == "kb" and not r["error"] and (r["id"], r["run"]) not in done and r["id"] in refs]
    print(f"{args.label}: judging {len(todo)} answers with {B.JUDGE_MODEL} ({len(done)} done)", flush=True)

    def judge(record):
        ref = refs[record["id"]]
        evidence = B.dedupe_chunks(record["passages"] + ref["evidence"])[:EVIDENCE_PASSAGES]  # what the run saw first, then the shared pack
        evidence_text = B.render_evidence(evidence, EVIDENCE_CHARS) + tool_evidence(record.get("tool_results", []))
        prompt = B.JUDGE_PROMPT.format(
            question=record["question"], answerable=ref.get("answerable"), facts="\n".join(f"- {f}" for f in ref.get("key_facts", [])),
            notes=ref.get("notes", ""), evidence=evidence_text, answer=record["answer"],
        )
        result, _ = B.judge_call(prompt)
        return result

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(judge, r): r for r in todo}
        for number, future in enumerate(as_completed(futures), 1):
            record = futures[future]
            try:
                append_jsonl(out, {**future.result(), "label": args.label, "id": record["id"], "run": record["run"]})
            except Exception as error:  # noqa: BLE001
                print(f"  judge failed {record['id']} run{record['run']}: {error}", flush=True)
            if number % 20 == 0 or number == len(futures):
                print(f"  {number}/{len(futures)} judged", flush=True)


def load_label(label, version=""):
    return read_jsonl(runs_path(label)), read_jsonl(judge_path(label, version))


COLUMNS = [
    ("flag rate", "flag_rate", "{:.0%}"), ("flagged", "flagged", "{}"), ("of which on uncovered", "flagged_uncovered", "{}"), ("correct", "correctness", "{:.2f}"),
    ("complete", "completeness", "{:.2f}"), ("grounded", "groundedness", "{:.2f}"), ("unnecessary", "unnecessary", "{}"), ("KB chars", "kb_chars", "{:.0f}"),
    ("KB searches", "kb_searches", "{:.2f}"), ("marker tokens", "marker_input_tokens", "{:.0f}"), ("marker searches", "marker_searches", "{:.2f}"),
    ("marker tools", "marker_tool_calls", "{:.2f}"), ("generic icon", "marker_generic", "{}"), ("tool choice", "tool_choice", "{}"), ("markers ok", "marker_valid", "{}"), ("median s", "median_seconds", "{:.1f}"), ("errors", "errors", "{}"),
]


def cmd_report(args):
    labels = args.labels.split(",")
    baselines = args.baseline.split(",") if args.baseline else []
    data = {label: load_label(label, args.version) for label in labels}
    uncovered = uncovered_ids({label: judgements for label, (_, judgements) in data.items()})
    summaries = {label: summarize(runs, judgements, uncovered) for label, (runs, judgements) in data.items()}
    lines = [f"Questions the knowledge base does not hold (appropriate refusal in at least half of the judged runs): {len(uncovered)}", ""]
    lines.append("| label | " + " | ".join(name for name, _, _ in COLUMNS) + " |")
    lines.append("|---|" + "---|" * len(COLUMNS))
    for label in labels:
        s = summaries[label]
        lines.append(f"| {label} | " + " | ".join(fmt.format(s[key]) for _, key, fmt in COLUMNS) + " |")
    base = [summaries[label] for label in baselines if label in summaries and summaries[label]["tool_runs"]]
    for label in labels:
        if label in baselines or not base or not summaries[label]["tool_runs"]:
            continue
        lines += ["", f"Criteria for {label} against {', '.join(baselines)}:"]
        rows = criteria(summaries[label], base)
        lines += [f"  {number}. {'pass' if ok else 'FAIL'}  {text}" for number, ok, text in rows]
        lines.append(f"  -> {sum(ok for _, ok, _ in rows)} of {len(rows)} pass")
    station_labels = [label for label in labels if summaries[label].get("st_coordinates_runs")]
    if station_labels:
        lines += ["", "Fire station directory questions, answers right by the directory file:",
                  "| label | " + " | ".join(STATION_KINDS) + " | station icon | tokens | searches | errors |", "|---|" + "---|" * (len(STATION_KINDS) + 4)]
        for label in station_labels:
            s = summaries[label]
            lines.append(f"| {label} | " + " | ".join(f"{s[f'st_{k}']}/{s[f'st_{k}_runs']}" for k in STATION_KINDS)
                         + f" | {s['st_icon']}/{s['st_marker_runs']} | {s['st_tokens']:.0f} | {s['st_searches']:.2f} | {s['st_errors']} |")
        station_base = [summaries[label] for label in baselines if label in summaries and summaries[label].get("st_coordinates_runs")]
        for label in station_labels:
            if label in baselines or not station_base:
                continue
            lines += ["", f"Station criteria for {label} against {', '.join(b for b in baselines if b in station_labels)}:"]
            rows = station_criteria(summaries[label], station_base)
            lines += [f"  {name}. {'pass' if ok else 'FAIL'}  {text}" for name, ok, text in rows]
            lines.append(f"  -> {sum(ok for _, ok, _ in rows)} of {len(rows)} pass")
    gazetteer_labels = [label for label in labels if summaries[label].get("gz_coordinates_runs")]
    if gazetteer_labels:
        lines += ["", "Gazetteer questions, answers right by the gazetteer file:",
                  "| label | " + " | ".join(GAZETTEER_KINDS) + " | south of -60 | tokens | searches | errors |", "|---|" + "---|" * (len(GAZETTEER_KINDS) + 4)]
        for label in gazetteer_labels:
            s = summaries[label]
            lines.append(f"| {label} | " + " | ".join(f"{s[f'gz_{k}']}/{s[f'gz_{k}_runs']}" for k in GAZETTEER_KINDS)
                         + f" | {s['gz_antarctic_leaks']} | {s['gz_tokens']:.0f} | {s['gz_searches']:.2f} | {s['gz_errors']} |")
        gazetteer_base = [summaries[label] for label in baselines if label in summaries and summaries[label].get("gz_coordinates_runs")]
        for label in gazetteer_labels:
            if label in baselines or not gazetteer_base:
                continue
            lines += ["", f"Gazetteer criteria for {label} against {', '.join(b for b in baselines if b in gazetteer_labels)}:"]
            rows = gazetteer_criteria(summaries[label], gazetteer_base)
            lines += [f"  {name}. {'pass' if ok else 'FAIL'}  {text}" for name, ok, text in rows]
            lines.append(f"  -> {sum(ok for _, ok, _ in rows)} of {len(rows)} pass")
    feed_labels = [label for label in labels if summaries[label].get("fd_count_runs")]
    if feed_labels:
        lines += ["", "Broadcast feed questions, answers right by the snapshot:",
                  "| label | " + " | ".join(FEED_KINDS) + " | stale named | tokens | tool calls | median s | errors |", "|---|" + "---|" * (len(FEED_KINDS) + 5)]
        for label in feed_labels:
            s = summaries[label]
            lines.append(f"| {label} | " + " | ".join(f"{s[f'fd_{k}']}/{s[f'fd_{k}_runs']}" for k in FEED_KINDS)
                         + f" | {s['fd_stale_leaks']} | {s['fd_tokens']:.0f} | {s['fd_tool_calls']:.2f} | {s['fd_seconds']:.1f} | {s['fd_errors']} |")
        feed_base = [summaries[label] for label in baselines if label in summaries and summaries[label].get("fd_count_runs")]
        for label in feed_labels:
            if label in baselines or not feed_base:
                continue
            lines += ["", f"Feed criteria for {label} against {', '.join(b for b in baselines if b in feed_labels)}:"]
            rows = feed_criteria(summaries[label], feed_base)
            lines += [f"  {name}. {'pass' if ok else 'FAIL'}  {text}" for name, ok, text in rows]
            lines.append(f"  -> {sum(ok for _, ok, _ in rows)} of {len(rows)} pass")
    cache_labels = [label for label in labels if summaries[label].get("cache_runs")]
    cost_labels = [label for label in labels if summaries[label].get("kt_runs") or summaries[label].get("st_coordinates_runs") or summaries[label].get("gz_coordinates_runs") or summaries[label].get("fd_count_runs")]
    if cost_labels:
        lines += ["", "Cost of a question, weighted input tokens (written x1.25, read x0.10; the raw column is what the API calls inputTokens):",
                  "| label | knowledge base + tools | stations | gazetteer | feeds | marker request | raw | written | read | questions with a tool call that read the cache | single-call questions |", "|---|" + "---|" * 10]
        def cell(value):
            return f"{value:.0f}" if known(value) else "-"
        for label in cost_labels:
            s = summaries[label]
            lines.append(f"| {label} | {cell(s.get('kt_tokens'))} | {cell(s.get('st_tokens'))} | {cell(s.get('gz_tokens'))} | {cell(s.get('fd_tokens'))} | {cell(s.get('marker_input_tokens'))} | {cell(s['raw_tokens'])} "
                         f"| {cell(s['cache_write_mean'])} | {cell(s['cache_read_mean'])} | {s['loop_hits']}/{s['loop_runs']} | {s['single_call_runs']} |")
        cache_base = [summaries[label] for label in baselines if label in summaries]
        for label in cache_labels:
            if label in baselines or not cache_base:
                continue
            lines += ["", f"Cache criteria for {label} against {', '.join(baselines)}:"]
            rows = cache_criteria(summaries[label], cache_base)
            lines += [f"  {name}. {'pass' if ok else 'FAIL'}  {text}" for name, ok, text in rows]
            lines.append(f"  -> {sum(ok for _, ok, _ in rows)} of {len(rows)} pass")
    text = "\n".join(lines)
    print(text)
    (RESULTS / "prompt_eval_report.md").write_text(text + "\n", encoding="utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run")
    run.add_argument("--label", required=True)
    run.add_argument("--prompt-file", required=True)
    run.add_argument("--set", choices=["kb", "tools", "all", "stations", "gazetteer", "feeds"], default="all",
                     help="all = kb + tools; stations = the fire station directory questions (station_questions.json); gazetteer = the place name questions (gazetteer_questions.json); feeds = the broadcast feed questions (feed_questions.json, served from results/feeds_snapshot.json)")
    run.add_argument("--runs", type=int, default=3)
    run.add_argument("--workers", type=int, default=4)
    run.add_argument("--limit", type=int, default=0, help="Only the first N questions (a smoke test)")
    run.set_defaults(func=cmd_run)
    judge = sub.add_parser("judge")
    judge.add_argument("--label", required=True)
    judge.add_argument("--workers", type=int, default=4)
    judge.add_argument("--version", default="", help="keep these judgements apart from others, e.g. v2 for another evidence window")
    judge.set_defaults(func=cmd_judge)
    report = sub.add_parser("report")
    report.add_argument("--labels", required=True, help="comma-separated labels, in the order of the table")
    report.add_argument("--baseline", default="", help="comma-separated baseline labels; the other labels are checked against the criteria")
    report.add_argument("--version", default="", help="use the judgements of this version (see judge --version)")
    report.set_defaults(func=cmd_report)
    args = parser.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
