"""
Bedrock Agent action group Lambda: query_geojson and query_road_events

query_road_events reads the NZTA Journeys feed of road delays and closures and answers a road question from it: the counts of every kind of event
in the area asked about, and the list of one kind (closures by default), the active before the scheduled, in one line per event. See road_events() below.

query_geojson fetches a GeoJSON FeatureCollection from a URL, optionally filters by:
  - proximity (lat/lon + radius_km) using haversine distance on feature geometry
  - keyword text match on any property value

Returns a plain-text summary of matching features, stripped of geometry,
sized to fit within Bedrock's 25KB action group response limit.
"""

import json
import math
import re
import urllib.request
from datetime import datetime, timezone
from typing import Any


MAX_RESPONSE_CHARS = 20_000
KEEP_PROPS = None  # None = keep all; set to a list to whitelist specific keys

# NZTA Journeys: every road event of the country (about 240, 320 KB), closures, delays, hazards and road works. The model cannot pass another URL to query_road_events.
ROAD_EVENTS_URL = "https://www.journeys.nzta.govt.nz/assets/map-data-cache/delays.json"
ROAD_EVENTS_CHARS = 12_000  # what one answer lists; the counts line is always complete
ROAD_COMMENT_CHARS = 240
ROAD_KINDS = ("closures", "delays", "warnings", "roadworks")


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    R = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    return R * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def nearest_distance_km(geometry: dict, lat: float, lon: float) -> float:
    """Return the minimum haversine distance from (lat, lon) to any coordinate in the geometry."""
    coords = []
    geom_type = geometry.get("type", "")
    raw = geometry.get("coordinates", [])

    if geom_type == "Point":
        coords = [raw]
    elif geom_type in ("MultiPoint", "LineString"):
        coords = raw
    elif geom_type in ("MultiLineString", "Polygon"):
        coords = [c for ring in raw for c in ring]
    elif geom_type == "MultiPolygon":
        coords = [c for poly in raw for ring in poly for c in ring]

    if not coords:
        return float("inf")
    return min(haversine_km(lat, lon, c[1], c[0]) for c in coords if len(c) >= 2)


def props_match_text(props: dict, text: str) -> bool:
    text_lower = text.lower()
    return any(text_lower in str(v).lower() for v in props.values())


def clean_vms_message(msg: str) -> str:
    """Replace VMS display codes with readable equivalents."""
    import re
    msg = re.sub(r'\[jl\d+\]', ' ', msg)
    msg = msg.replace('[nl]', ' ').replace('[np]', ' | ')
    return re.sub(r' +', ' ', msg).strip()


def feature_to_text(props: dict) -> str:
    lines = []
    for k, v in props.items():
        if v is None or v == "" or v == [] or v == {}:
            continue
        if k == 'currentMessage' and isinstance(v, str):
            v = clean_vms_message(v)
        lines.append(f"  {k}: {v}")
    return "\n".join(lines)



def _text(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def road_kind(props: dict) -> str | None:
    """The kind of a NZTA road event, one of ROAD_KINDS, or None for news and notes that have no status. A closure is the first thing it can be."""
    if not props.get("Status"):
        return None
    event_type, impact = props.get("EventType") or "", props.get("Impact") or ""
    if event_type == "Road Closure" or impact.startswith("Road Closed"):
        return "closures"
    if impact == "Delays":
        return "delays"
    if event_type in ("Area Warning", "Road Hazard") or impact == "Vehicle Restrictions":
        return "warnings"
    if event_type in ("Road Work", "Scheduled Road Work"):
        return "roadworks"
    return None


def road_island(value: str) -> str | None:
    text = value.lower()
    if "north" in text:
        return "North Island"
    if "south" in text:
        return "South Island"
    return None


def highway_pattern(value: str) -> tuple[re.Pattern, str] | None:
    """'SH 1', 'SH1' and 'State Highway 1' find 'SH 1' but not 'SH 16'; 'SH 8' does not find 'SH 80' or 'SH 8B'."""
    number = re.sub(r"(?i)^\s*(state highway|sh)\s*", "", value).strip()
    if not re.fullmatch(r"\d{1,3}[A-Za-z]?", number):
        return None
    return re.compile(rf"\bSH\s*{re.escape(number)}(?![0-9A-Za-z])", re.IGNORECASE), f"SH {number.upper()}"


def road_line(number: int, props: dict, kind: str, distance: float | None) -> str:
    status = "ACTIVE" if props.get("Status") == "Active" else "SCHEDULED"
    impact = props.get("Impact") or ""
    label = {"closures": "CLOSURE", "delays": "DELAYS", "warnings": "WARNING", "roadworks": "ROAD WORKS"}[kind]
    if kind == "closures" and impact != "Road Closed":
        label = "CLOSED AT TIMES (opened at set intervals)"
    place = _text(props.get("LocationArea")) or _text(props.get("Name"))
    line = f"{number}. {status} {label}: {place}"
    if distance is not None:
        line += f" ({distance:.0f} km away)"
    if _text(props.get("EventDescription")):
        line += f". {_text(props.get('EventDescription'))}"
    detour = _text(props.get("AlternativeRoute")).rstrip(".")
    if detour and detour.lower() not in ("not applicable", "n/a", "none"):
        line += f". Detour: {_clip(detour, 120)}"
    start, end = _text(props.get("StartDateNice")), _text(props.get("EndDateNice")) or _text(props.get("ExpectedResolutionText"))
    if end:
        end = end[0].lower() + end[1:] if end.lower().startswith("until") else f"until {end}"
    when = " ".join(part for part in (f"from {start}" if start else "", end) if part)
    if when:
        line += f". {when[0].upper()}{when[1:]}"
    comment = _text(props.get("EventComments"))
    if comment and kind in ("closures", "delays"):
        line += f". Note: {_clip(comment, ROAD_COMMENT_CHARS)}"
    return line


def updated_text(value: Any) -> str:
    try:
        moment = datetime.fromtimestamp(float(value), timezone.utc)
    except (TypeError, ValueError, OverflowError, OSError):
        return ""
    try:
        from zoneinfo import ZoneInfo  # noqa: PLC0415

        return moment.astimezone(ZoneInfo("Pacific/Auckland")).strftime("%-d %b %Y %-I:%M%p NZ time").replace("AM", "am").replace("PM", "pm")
    except Exception:  # no time zone data: say it in UTC
        return moment.strftime("%-d %b %Y %H:%M UTC")


def road_events(params: dict) -> str:
    """The answer of query_road_events: the counts of every kind of event in the area asked about, then the list of one kind, the active before the scheduled.
    The counts cover all the events of the area, so the answer always says what exists, whatever is listed. A long list is paged with offset."""
    kind = (params.get("kind") or "closures").strip().lower()
    if kind not in ROAD_KINDS + ("all",):
        return f"Error: kind must be one of {', '.join(ROAD_KINDS)} or all"
    island = None
    if params.get("island", "").strip():
        island = road_island(params["island"])
        if island is None:
            return "Error: island must be North Island or South Island"
    pattern, highway = None, ""
    if params.get("highway", "").strip():
        found_highway = highway_pattern(params["highway"])
        if found_highway is None:
            return "Error: highway must be a state highway such as 'SH 1' or 'SH 8B'"
        pattern, highway = found_highway
    try:
        lat = float(params["lat"]) if params.get("lat") else None
        lon = float(params["lon"]) if params.get("lon") else None
        radius_km = float(params["radius_km"]) if params.get("radius_km") else 50.0
        offset = max(0, int(params.get("offset") or 0))
    except ValueError:
        return "Error: lat, lon, radius_km and offset must be numbers"
    near = lat is not None and lon is not None
    text = params.get("filter_text", "").strip().lower()

    try:
        with urllib.request.urlopen(ROAD_EVENTS_URL, timeout=10) as resp:
            data = json.loads(resp.read())
    except Exception as e:
        return f"Error: the NZTA road events could not be read: {type(e).__name__}"

    counts: dict[str, dict[str, int]] = {k: {"Active": 0, "Scheduled": 0} for k in ROAD_KINDS}
    found = []
    for feature in data.get("features") or []:
        props = feature.get("properties") or {}
        event_kind = road_kind(props)
        if event_kind is None or props.get("Status") not in ("Active", "Scheduled"):
            continue
        if island and props.get("EventIsland") != island:
            continue
        if pattern and not pattern.search(_text(props.get("LocationArea")) or _text(props.get("Name"))):
            continue
        if text and text not in " ".join(_text(props.get(f)) for f in ("Name", "LocationArea", "EventDescription", "EventComments")).lower():
            continue
        distance = None
        if near:
            geometry = feature.get("geometry") or {}
            distance = nearest_distance_km(geometry, lat, lon) if geometry else float("inf")
            if distance > radius_km:
                continue
        counts[event_kind][props["Status"]] += 1
        found.append((event_kind, props, distance))

    scope = [island or "New Zealand"]
    if highway:
        scope.append(highway)
    if text:
        scope.append(f"mentioning '{params['filter_text'].strip()}'")
    if near:
        scope.append(f"within {radius_km:g} km of {lat:g}, {lon:g}")
    names = {"closures": "closures", "delays": "delays", "warnings": "warnings and hazards", "roadworks": "road works"}
    summary = "; ".join(
        f"{names[k]}: " + ", ".join(f"{counts[k][s]} {s.lower()}" for s in ("Active", "Scheduled") if counts[k][s])
        for k in ROAD_KINDS
        if counts[k]["Active"] or counts[k]["Scheduled"]
    )
    header = f"NZTA road events, {', '.join(scope)}"
    updated = updated_text(data.get("lastUpdated"))
    if updated:
        header += f" (feed updated {updated})"
    lines = [header, "All events in this area: " + (summary or "none") + "."]

    wanted = ROAD_KINDS if kind == "all" else (kind,)
    rows = [r for r in found if r[0] in wanted]
    rows.sort(key=lambda r: (ROAD_KINDS.index(r[0]), r[1]["Status"] != "Active", r[2] if r[2] is not None else 0, _text(r[1].get("StartDate")) or "9999"))
    if not rows:
        lines.append(f"No {'events' if kind == 'all' else names[kind]} (active or scheduled) match.")
        return "\n".join(lines)

    lines.append(f"Listing {names[kind] if kind != 'all' else 'all events'}, {len(rows)} in total, active first:")
    size = sum(len(line) + 1 for line in lines)
    shown = offset
    for index in range(offset, len(rows)):
        line = road_line(index + 1, rows[index][1], rows[index][0], rows[index][2])
        if shown > offset and size + len(line) > ROAD_EVENTS_CHARS:
            break
        lines.append(line)
        size += len(line) + 1
        shown += 1
    if offset >= len(rows):
        lines.append(f"There are only {len(rows)}; offset {offset} is past the end.")
    elif shown < len(rows):
        lines.append(f"{len(rows) - shown} more of this list are not shown here. To get them call again with offset={shown}, or narrow it with island, highway, filter_text or a position.")
    return "\n".join(lines)


def handler(event: dict, context: Any) -> dict:
    # Bedrock action group passes parameters as a list of {name, value} dicts
    params = {p["name"]: p["value"] for p in event.get("parameters", [])}

    if event.get("function") == "query_road_events":
        return _response(event, road_events(params))

    url = params.get("url", "").strip()
    if not url:
        return _response(event, "Error: url parameter is required")

    lat = float(params["lat"]) if params.get("lat") else None
    lon = float(params["lon"]) if params.get("lon") else None
    radius_km = float(params.get("radius_km", 50))
    filter_text = params.get("filter_text", "").strip()

    try:
        with urllib.request.urlopen(url, timeout=10) as resp:
            data = json.loads(resp.read())
    except Exception as e:
        return _response(event, f"Error fetching {url}: {e}")

    features = data.get("features", [])
    last_updated = data.get("lastUpdated", "")

    results = []
    for feature in features:
        props = feature.get("properties") or {}
        geometry = feature.get("geometry") or {}

        # Proximity filter
        if lat is not None and lon is not None and geometry:
            dist = nearest_distance_km(geometry, lat, lon)
            if dist > radius_km:
                continue

        # Text filter
        if filter_text and not props_match_text(props, filter_text):
            continue

        results.append(props)

    if not results:
        msg = "No matching features found."
        if filter_text:
            msg += f" (filter: '{filter_text}')"
        if lat is not None:
            msg += f" (within {radius_km}km of {lat},{lon})"
        return _response(event, msg)

    lines = [f"Found {len(results)} feature(s)"]
    if last_updated:
        lines.append(f"Last updated: {last_updated}")
    lines.append("")

    body = "\n".join(lines)
    for i, props in enumerate(results, 1):
        entry = f"[{i}]\n{feature_to_text(props)}\n"
        if len(body) + len(entry) > MAX_RESPONSE_CHARS:
            body += f"\n... ({len(results) - i + 1} more results truncated)"
            break
        body += entry

    return _response(event, body)


def _response(event: dict, body: str) -> dict:
    return {
        "messageVersion": "1.0",
        "response": {
            "actionGroup": event.get("actionGroup", ""),
            "function": event.get("function", ""),
            "functionResponse": {
                "responseBody": {
                    "TEXT": {"body": body}
                }
            }
        }
    }
