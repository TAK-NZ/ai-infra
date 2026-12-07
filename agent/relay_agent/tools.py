"""The tools of the RELAY agent.

The tools are plain functions that close over their clients and an `Invocation`. `build_tools` applies the
`tool` decorator it is given (Strands' `tool` in the runtime, an identity function in tests), so this module
does not import Strands.

The live-data and geocode tools call the same Lambdas as the Classic agent, with the same event format, so
the answers do not change. `create_tak_map_marker` does not call anything: it validates the marker and
queues it in the invocation, and the bot sends it to the requester after the answer.
"""
import json
import os
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Optional

from .gazetteer import Gazetteer
from .stations import StationDirectory

# Tool calls allowed in one invocation, the counterpart of the five tool rounds of the Classic client
MAX_TOOL_CALLS = 8
# The same rule as the bot (service/src/tak/cot.ts): a type with a dash is well formed or rejected.
# A name without a dash is passed on and the bot maps or rejects it.
COT_TYPE_PATTERN = re.compile(r"^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$")
MAX_KNOWLEDGE_BASE_TEXT = 1500

GEOJSON_SOURCES = (
    "variable message signs (live road messages): https://www.journeys.nzta.govt.nz/assets/map-data-cache/vms.json ; "
    "earthquakes: https://api.geonet.org.nz/quake?MMI=3 ; "
    "volcano alert levels: https://api.geonet.org.nz/volcano/val"
)


@dataclass
class Invocation:
    """What one call of the runtime collects: queued markers and the tools that ran."""

    markers: list[dict[str, str]] = field(default_factory=list)
    tools_used: list[str] = field(default_factory=list)

    @property
    def tool_calls(self) -> int:
        return len(self.tools_used)


def _result(status: str, report: str) -> str:
    return json.dumps({"status": status, "report": report})


def _coordinate(value: Optional[str], limit: float) -> Optional[float]:
    if value is None or str(value).strip() == "":
        return None
    try:
        number = float(value)
    except ValueError:
        return None
    return number if abs(number) <= limit else None


def invoke_action_lambda(lambda_client: Any, function_arn: str, function: str, params: dict[str, Optional[str]]) -> str:
    """Call an action group Lambda the way Bedrock does and return the text of its answer."""
    if not function_arn:
        return f"Error: the {function} tool is not configured"
    event = {
        "messageVersion": "1.0",
        "actionGroup": function,
        "function": function,
        "parameters": [{"name": name, "type": "string", "value": str(value)} for name, value in params.items() if value not in (None, "")],
        "sessionAttributes": {},
        "promptSessionAttributes": {},
    }
    try:
        response = lambda_client.invoke(FunctionName=function_arn, InvocationType="RequestResponse", Payload=json.dumps(event).encode())
        payload = json.loads(response["Payload"].read())
    except Exception as error:  # the model gets the failure as text and can say so
        return f"Error: the {function} tool failed: {type(error).__name__}"
    if response.get("FunctionError"):
        return f"Error: the {function} tool failed: {payload.get('errorType', 'error')}"
    try:
        return payload["response"]["functionResponse"]["responseBody"]["TEXT"]["body"]
    except (KeyError, TypeError):
        return f"Error: the {function} tool returned an unexpected answer"


def search_knowledge_base_text(kb_client: Any, knowledge_base_ids: list[str], results: int, query: str) -> str:
    """Retrieve from every configured knowledge base and return the best passages with their source file."""
    if not knowledge_base_ids:
        return "Error: no knowledge base is configured"
    hits: list[tuple[float, str, str]] = []
    for knowledge_base_id in knowledge_base_ids:
        try:
            response = kb_client.retrieve(
                knowledgeBaseId=knowledge_base_id,
                retrievalQuery={"text": query},
                retrievalConfiguration={"vectorSearchConfiguration": {"numberOfResults": results}},
            )
        except Exception as error:
            return f"Error: the knowledge base search failed: {type(error).__name__}"
        for item in response.get("retrievalResults", []):
            text = (item.get("content") or {}).get("text", "").strip()
            if not text:
                continue
            uri = ((item.get("location") or {}).get("s3Location") or {}).get("uri", "")
            hits.append((float(item.get("score") or 0.0), os.path.basename(uri) or "unknown", text))
    if not hits:
        return "No matching passages found in the knowledge base."
    hits.sort(key=lambda hit: hit[0], reverse=True)
    lines = []
    for number, (score, source, text) in enumerate(hits[:results], 1):
        lines.append(f"[{number}] source: {source} (score {score:.2f})\n{text[:MAX_KNOWLEDGE_BASE_TEXT]}")
    return "\n\n".join(lines)


def queue_marker(invocation: Invocation, type: str, callsign: str, lat: str, lon: str, iconsetpath: Optional[str]) -> str:
    cot_type = (type or "").strip()
    if cot_type == "" or ("-" in cot_type and not COT_TYPE_PATTERN.match(cot_type)):
        return _result("failure", f"Invalid CotType: {type}")
    if (callsign or "").strip() == "":
        return _result("failure", "A callsign is required")
    if _coordinate(lat, 90) is None or _coordinate(lon, 180) is None:
        return _result("failure", f"Invalid coordinates: lat {lat or ''}, lon {lon or ''}")
    marker = {"type": cot_type, "callsign": callsign.strip(), "lat": str(lat), "lon": str(lon)}
    if iconsetpath and iconsetpath.strip():
        marker["iconsetpath"] = iconsetpath.strip()
    invocation.markers.append(marker)
    return _result("success", f"Created a marker of type: {cot_type}, callsign: {callsign.strip()}, at lat: {lat}, lon: {lon}")


def build_tools(
    *,
    lambda_client: Any,
    kb_client: Any,
    knowledge_base_ids: list[str],
    knowledge_base_results: int,
    geojson_lambda_arn: str,
    arcgis_lambda_arn: str,
    current: Callable[[], Invocation],
    tool: Callable[[Callable], Callable],
    stations: Optional[StationDirectory] = None,
    gazetteer: Optional[Gazetteer] = None,
    cloudtak_lambda_arn: str = "",
) -> list[Callable]:
    """The tools of one agent. `current` returns the invocation that is running now."""

    def counted(name: str) -> Optional[str]:
        """Record the call. Returns an error text when the invocation has used its tool calls."""
        invocation = current()
        if invocation.tool_calls >= MAX_TOOL_CALLS:
            return "Error: too many tool calls in this request. Answer with what you have."
        invocation.tools_used.append(name)
        return None

    def search_knowledge_base(query: str) -> str:
        """Search the verified NZ emergency-management knowledge base (doctrine, plans, radio codes, the TAK.NZ schema, NZEM iconset paths). Use it for any doctrine, code or TAK platform question and for NZEM iconsetpath lookups before you create a marker. Search with the plain-English term and related synonyms.

        Args:
            query: What to look for, in plain English
        """
        refused = counted("search_knowledge_base")
        return refused or search_knowledge_base_text(kb_client, knowledge_base_ids, knowledge_base_results, query)

    def find_fire_station(name: Optional[str] = None, area: Optional[str] = None, station_type: Optional[str] = None, lat: Optional[str] = None, lon: Optional[str] = None) -> str:
        """Look up FENZ fire stations in the station directory: name, address, phone, type, territorial authority, FENZ district and GPS coordinates. This is the only reliable source for fire stations. Use it for every question about a fire station and for the coordinates of a marker at a fire station. Do not use the knowledge base or find_place for fire stations. Give name for one station (the station name or its town, for example 'Invercargill'), area to list the stations of a territorial authority, FENZ district, region or town (for example 'Queenstown-Lakes District' or 'Canterbury'), station_type to list one type, or lat and lon to get the nearest stations with their distance. The answer is the directory record: use its coordinates exactly.
        Args:
            name: Station name or its town
            area: Territorial authority, FENZ district, region or town to list the stations of
            station_type: Paid, Volunteer, Rural, Industry, Composite or Defence
            lat: Latitude, to list the nearest stations (give lon too)
            lon: Longitude
        """
        refused = counted("find_fire_station")
        if refused:
            return refused
        if stations is None:
            return "Error: the fire station directory is not available. Use search_knowledge_base for fire station questions."
        return stations.lookup(name=name, area=area, station_type=station_type, lat=lat, lon=lon)
    def find_place_name(name: str, land_district: Optional[str] = None, feature_type: Optional[str] = None) -> str:
        """Look up a New Zealand natural feature or locality (hill, lake, river, bay, beach, island, point, reserve, town) in the NZ Gazetteer: coordinates, land district, feature type, and the other name of a dual name such as 'Aoraki/Mount Cook'. Several places can share a name: report all of them and do not pick one. Not for streets, buildings, businesses, airports or addresses (use find_place).
        Args:
            name: The place name, for example 'Lake Manapouri'
            land_district: Optional, to narrow a name that several places share, for example 'Otago'
            feature_type: Optional, for example 'Hill' or 'Stream'
        """
        refused = counted("find_place_name")
        if refused:
            return refused
        if gazetteer is None:
            return "Error: the place name gazetteer is not available. Use find_place for the position of the place."
        return gazetteer.lookup(name=name, land_district=land_district, feature_type=feature_type)
    def query_broadcast_feeds(feed: str, lat: Optional[str] = None, lon: Optional[str] = None, radius_km: Optional[str] = None, filter_text: Optional[str] = None) -> str:
        """Live data of the TAK.NZ broadcast channels, the same as on the TAK map: aircraft, vessels, MetService weather warnings, Emergency Mobile Alerts, avalanche ratings, flood forecasts and fire detections. Returns the live features only, with their count; nearest first when lat and lon are given. Holds no people or TAK users.
        Args:
            feed: aircraft, vessels, weather_warnings, emergency_alerts, avalanche, flood_forecast or fire_detections
            lat: Latitude of the user or of a place, to get the nearest first
            lon: Longitude
            radius_km: Only features within this distance of lat and lon; 0 keeps only the alert areas that contain the position
            filter_text: Words to find in titles, areas or vessel names, for example 'warning' or 'Canterbury'
        """
        refused = counted("query_broadcast_feeds")
        return refused or invoke_action_lambda(
            lambda_client, cloudtak_lambda_arn, "query_broadcast_feeds", {"feed": feed, "lat": lat, "lon": lon, "radius_km": radius_km, "filter_text": filter_text}
        )
    def query_geojson(url: str, lat: Optional[str] = None, lon: Optional[str] = None, radius_km: Optional[str] = None, filter_text: Optional[str] = None) -> str:
        # The description holds the known sources, so it is set below as the docstring
        refused = counted("query_geojson")
        return refused or invoke_action_lambda(
            lambda_client, geojson_lambda_arn, "query_geojson", {"url": url, "lat": lat, "lon": lon, "radius_km": radius_km, "filter_text": filter_text}
        )

    def query_road_events(kind: Optional[str] = None, island: Optional[str] = None, highway: Optional[str] = None, lat: Optional[str] = None, lon: Optional[str] = None, radius_km: Optional[str] = None, filter_text: Optional[str] = None, offset: Optional[str] = None) -> str:
        """Live NZTA road events (closures, delays, hazards, road works), with the counts of every kind. Lists one kind, active first.
        Args:
            kind: closures (default), delays, warnings, roadworks, or all kinds in one list
            island: North Island or South Island
            highway: For example 'SH 1'
            lat: Latitude, for events near a position
            lon: Longitude
            radius_km: Default 50
            filter_text: A place or word, for example 'Hanmer'
            offset: Continue the list from here, as the answer says
        """
        refused = counted("query_road_events")
        return refused or invoke_action_lambda(
            lambda_client, geojson_lambda_arn, "query_road_events",
            {"kind": kind, "island": island, "highway": highway, "lat": lat, "lon": lon, "radius_km": radius_km, "filter_text": filter_text, "offset": offset},
        )
    def find_place(query: str, lat: Optional[str] = None, lon: Optional[str] = None) -> str:
        """Forward geocode a street, building, business, airport or address to coordinates. Use find_place_name for natural features and localities. Pass the user's lat/lon when available for location-biased results.

        Args:
            query: Place name to search for
            lat: User latitude for location bias
            lon: User longitude for location bias
        """
        refused = counted("find_place")
        return refused or invoke_action_lambda(lambda_client, arcgis_lambda_arn, "find_place", {"query": query, "lat": lat, "lon": lon})

    def route_between(origin: str, destination: str) -> str:
        """Driving route between two New Zealand places. Returns the road distance, a traffic-aware drive time, the main roads used, and current NZTA delays and closures along the route. It automatically re-routes around full road closures and reports the detour. Use for any travel time, drive time, route or ETA question. Call it once per journey.

        Args:
            origin: Start place name (for example 'Queenstown'), or 'lat,lon' such as the user's own position from the message prefix
            destination: End place name, or 'lat,lon'
        """
        refused = counted("route_between")
        return refused or invoke_action_lambda(lambda_client, arcgis_lambda_arn, "route_between", {"origin": origin, "destination": destination})

    def reverse_geocode(lat: str, lon: str) -> str:
        """Reverse geocode coordinates to a street address. Use when the user asks 'Where am I?' or similar and has a location in their message prefix.

        Args:
            lat: Latitude
            lon: Longitude
        """
        refused = counted("reverse_geocode")
        return refused or invoke_action_lambda(lambda_client, arcgis_lambda_arn, "reverse_geocode", {"lat": lat, "lon": lon})

    def create_tak_map_marker(type: str, callsign: str, lat: str, lon: str, iconsetpath: Optional[str] = None) -> str:
        """Create a map marker in TAK at a specified location.

        Args:
            type: CoT type, e.g. a-f-G
            callsign: Callsign/label for the marker
            lat: Latitude
            lon: Longitude
            iconsetpath: Optional custom icon in format '<uuid>/<folder>/<icon-name>.png'. Omit for default MIL-STD-2525B icon.
        """
        refused = counted("create_tak_map_marker")
        return refused or queue_marker(current(), type, callsign, lat, lon, iconsetpath)

    # The description of query_geojson lists the known sources
    query_geojson.__doc__ = (
        "Fetch live GeoJSON data from a URL and return matching features as plain text. "
        f"Known sources: {GEOJSON_SOURCES}. "
        "Pass lat/lon from the user's location prefix when available for proximity queries.\n\n"
        "Args:\n"
        "    url: GeoJSON endpoint URL\n"
        "    lat: User latitude for proximity filter\n"
        "    lon: User longitude for proximity filter\n"
        "    radius_km: Search radius in km (default 50)\n"
        "    filter_text: Keyword to filter features by property values\n"
    )
    return [tool(fn) for fn in (search_knowledge_base, find_fire_station, find_place_name, query_broadcast_feeds, query_road_events, query_geojson, find_place, route_between, reverse_geocode, create_tak_map_marker)]
