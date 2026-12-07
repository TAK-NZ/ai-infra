"""
Action group Lambda: query_broadcast_feeds
Reads the live features of the broadcast channels of a CloudTAK: aircraft (ADS-B), vessels (AIS), MetService weather alerts, Emergency Mobile Alerts, avalanche ratings, flood forecasts
and satellite fire detections. A broadcast channel is a read-only TAK channel named "Broadcast - <category> - <feed>" that one CloudTAK ETL connection writes to. FEEDS names the seven
feeds, their connection and their channel; a connection that is not in the table cannot be asked for, whatever the token could read.
CloudTAK keeps every feature an ETL ever wrote, the stale ones too (4,893 aircraft features of which 71 were live in a snapshot, 5,657 vessels of which 423). This Lambda reads the whole
list of the connection, keeps the features whose stale time has not passed, and for the polygon feeds the polygons (each alert also has a label point with its title). It never returns a stale feature.
Answer: plain text for the model. With a position the nearest features come first with their distance (a polygon that contains the position is at 0 km, else the distance is to its nearest vertex);
radius_km keeps the features within that distance. At most MAX_SHOWN features are listed and the number of matches is always stated.
Environment: CLOUDTAK_SECRET_ARN, a Secrets Manager secret with the JSON
  {"url": "https://map.example.com", "feeds": {"aircraft": {"connection": 3, "token": "etl.<jwt>"}, ...}}
Each feed has the token of its own CloudTAK connection (a connection token, which reaches that one connection only; scripts/bedrock/create-cloudtak-feed-tokens.py makes them), so no token of a
person or an administrator is here, and a feed that the operator did not set up is not served. The Lambda only reads (GET).
Event: the Bedrock action group format, as the GeoJSON and ArcGIS Lambdas.
"""
import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Optional
# feed key -> the CloudTAK connection and the broadcast channel it writes to, what the model calls it, and the geometry that counts. snapshot_feeds.py has the same table.
FEEDS = {
    "aircraft": {"connection": "Transport / Aircraft", "channel": "Broadcast - Transport - Aircraft", "label": "aircraft (ADS-B)", "polygons": False},
    "vessels": {"connection": "Transport / Marine Traffic", "channel": "Broadcast - Transport - Marine Traffic", "label": "vessels (AIS)", "polygons": False},
    "weather_warnings": {"connection": "Alerts / MetService", "channel": "Broadcast - Alerts - MetService", "label": "MetService weather warnings and watches", "polygons": True},
    "emergency_alerts": {"connection": "Alerts / Emergency Mobile Alerts", "channel": "Broadcast - Alerts - Emergency Mobile Alerts", "label": "Emergency Mobile Alerts", "polygons": True},
    "avalanche": {"connection": "Environment / Avalanche Risk", "channel": "Broadcast - Environment - Avalanche Risk", "label": "avalanche forecast regions", "polygons": True},
    "flood_forecast": {"connection": "Environment / Flooding Forecast", "channel": "Broadcast - Environment - Flooding Forecast", "label": "flood forecast areas and gauges", "polygons": False},
    "fire_detections": {"connection": "Environment / Fire Detection", "channel": "Broadcast - Environment - Fire Detection", "label": "satellite fire detections (NASA FIRMS)", "polygons": False},
}
PAGE_SIZE = 1000
PAGE_WORKERS = 4
MAX_SHOWN = 15
MAX_RESPONSE_CHARS = 20_000
MAX_DETAIL_CHARS = 160
FEATURES_TTL_SECONDS = 30
HTTP_TIMEOUT_SECONDS = 15
SEVERITY_RANK = {"extreme": 0, "severe": 1, "moderate": 2, "minor": 3}
class FeedError(Exception):
    """A failure that the model gets as text."""
_lock = threading.Lock()
_secret: dict[str, Any] = {}
_features: dict[str, Any] = {}
def now() -> datetime:
    return datetime.now(timezone.utc)
def credentials() -> tuple[str, dict[str, dict[str, Any]]]:
    """The CloudTAK URL and the feeds of the secret: {feed: {"connection": id, "token": token}}. Cached for the life of the container."""
    if "value" not in _secret or time.monotonic() - _secret["at"] > 300:
        arn = os.environ.get("CLOUDTAK_SECRET_ARN", "")
        if not arn:
            raise FeedError("the CloudTAK feeds are not configured (no secret)")
        import boto3  # noqa: PLC0415 - not needed by the tests
        try:
            raw = boto3.client("secretsmanager").get_secret_value(SecretId=arn)["SecretString"]
            value = json.loads(raw)
        except Exception as error:  # the model gets the failure as text
            raise FeedError(f"the CloudTAK secret could not be read ({type(error).__name__})") from None
        _secret.update(value=value, at=time.monotonic())
    url = str(_secret["value"].get("url", "")).rstrip("/")
    feeds = _secret["value"].get("feeds")
    if not url.startswith("https://") or "REPLACE_ME" in url or not isinstance(feeds, dict) or not feeds:
        raise FeedError("the CloudTAK feeds are not set up: the secret holds no url and feeds yet")
    return url, feeds
def http_get_json(url: str, token: str) -> Any:
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
            # strict=False: the text fields come from feeds nobody here controls and sometimes hold raw control characters
            return json.loads(response.read(), strict=False)
    except urllib.error.HTTPError as error:
        if error.code in (401, 403):
            raise FeedError(f"CloudTAK refused the token (HTTP {error.code}): the secret needs a new token") from None
        raise FeedError(f"CloudTAK answered HTTP {error.code}") from None
    except Exception as error:  # a timeout, a refused connection, a broken answer
        raise FeedError(f"CloudTAK could not be reached ({type(error).__name__})") from None
def read_feed(base: str, feeds: dict[str, dict[str, Any]], feed: str) -> list[dict]:
    """Every feature of the connection of the feed, all pages. Kept for FEATURES_TTL_SECONDS, so two questions in a row cost one read."""
    entry = feeds.get(feed)
    if not isinstance(entry, dict) or not entry.get("token") or not isinstance(entry.get("connection"), int) or "REPLACE_ME" in str(entry["token"]):
        raise FeedError(f"the feed {feed} is not set up in this environment")
    cached = _features.get(feed)
    if cached is not None and cached["base"] == base and time.monotonic() - cached["at"] <= FEATURES_TTL_SECONDS:
        return cached["items"]
    token = entry["token"]
    url = f"{base}/api/connection/{entry['connection']}/feature?limit={PAGE_SIZE}"
    first = http_get_json(f"{url}&page=0", token)
    items = list(first.get("items", []))
    pages = (int(first.get("total", len(items))) + PAGE_SIZE - 1) // PAGE_SIZE
    if pages > 1:
        with ThreadPoolExecutor(max_workers=PAGE_WORKERS) as pool:
            for page in pool.map(lambda number: http_get_json(f"{url}&page={number}", token), range(1, pages)):
                items.extend(page.get("items", []))
    _features[feed] = {"base": base, "at": time.monotonic(), "items": items}
    return items
def parse_time(text: Any) -> Optional[datetime]:
    try:
        return datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return None
def is_live(feature: dict, at: datetime) -> bool:
    stale = parse_time((feature.get("properties") or {}).get("stale"))
    return stale is None or stale >= at
def live_features(feed: str, features: list[dict], at: datetime) -> list[dict]:
    """The features that are live now. A polygon feed counts its polygons: the label points carry the title of the polygon."""
    live = [f for f in features if is_live(f, at) and f.get("geometry")]
    if FEEDS[feed]["polygons"]:
        live = [f for f in live if f["geometry"].get("type") in ("Polygon", "MultiPolygon")]
    return live
def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * 6371.0 * math.asin(math.sqrt(a))
def ring_contains(ring: list, lon: float, lat: float) -> bool:
    inside = False
    for (x1, y1, *_), (x2, y2, *_) in zip(ring, ring[1:] + ring[:1]):
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside
def polygons_of(geometry: dict) -> list:
    return geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
def distance_km(geometry: dict, lat: float, lon: float) -> float:
    """Point: the distance. Polygon: 0 when it contains the position, else the distance to its nearest vertex."""
    if geometry["type"] == "Point":
        return haversine_km(lat, lon, geometry["coordinates"][1], geometry["coordinates"][0])
    if geometry["type"] in ("Polygon", "MultiPolygon"):
        polygons = polygons_of(geometry)
        if any(ring_contains(rings[0], lon, lat) and not any(ring_contains(hole, lon, lat) for hole in rings[1:]) for rings in polygons):
            return 0.0
        return min(haversine_km(lat, lon, c[1], c[0]) for rings in polygons for c in rings[0])
    return float("inf")
def position_of(feature: dict) -> tuple[float, float]:
    """lat, lon: the point, or the centre of a polygon."""
    center = (feature.get("properties") or {}).get("center")
    if isinstance(center, list) and len(center) >= 2:
        return center[1], center[0]
    geometry = feature["geometry"]
    if geometry["type"] == "Point":
        return geometry["coordinates"][1], geometry["coordinates"][0]
    ring = polygons_of(geometry)[0][0]
    return sum(c[1] for c in ring) / len(ring), sum(c[0] for c in ring) / len(ring)
def number(value: Any, digits: int = 0) -> str:
    try:
        return f"{float(value):.{digits}f}"
    except (TypeError, ValueError):
        return ""
def remark_lines(props: dict, *prefixes: str) -> list[str]:
    """The lines of the remarks that start with one of the prefixes, in the order of the remarks."""
    out = []
    for line in str(props.get("remarks") or "").splitlines():
        line = line.strip()
        if any(line.lower().startswith(prefix.lower()) for prefix in prefixes):
            out.append(line)
    return out
RELATIVE_TIME = re.compile(r"\s*\((?:in )?\d+ \w+(?: ago)?\)")
def short(text: Any, limit: int = MAX_DETAIL_CHARS) -> str:
    text = re.sub(r"\s+", " ", str(text or "")).strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"
def join(parts: list[str]) -> str:
    return ", ".join(part for part in parts if part)
def describe(feed: str, feature: dict) -> str:
    """One feature as text: its title and what the feed knows about it, without the position (the caller adds it)."""
    props = feature.get("properties") or {}
    meta = props.get("metadata") or {}
    title = props.get("callsign") or "unnamed"
    if feed == "aircraft":
        altitude = meta.get("alt_baro")
        height = "on the ground" if altitude == "ground" else (f"altitude {number(altitude)} ft" if altitude not in (None, "") else (f"altitude {number(meta.get('alt_geom'))} ft (geometric)" if meta.get("alt_geom") is not None else ""))
        return f"{title}: " + join([height, f"speed {number(meta.get('gs'))} kt" if meta.get("gs") is not None else "", f"track {number(props.get('course'))} deg" if props.get("course") is not None else "",
                                    f"squawk {meta.get('squawk')}" if meta.get("squawk") else "", f"emergency {meta.get('emergency')}" if meta.get("emergency") else "", f"operator {meta.get('ownOp')}" if meta.get("ownOp") else ""])
    if feed == "vessels":
        name = meta.get("NAME") or title
        flag = "".join(remark_lines(props, "Flag:")).replace("Flag:", "").strip()
        kind = "".join(remark_lines(props, "Ship Type:")).replace("Ship Type:", "").strip()
        return f"{name} (MMSI {meta.get('MMSI')}): " + join([f"flag {flag}" if flag and flag != "Unknown" else "", f"type {kind}" if kind else "", f"speed {number(meta.get('SOG'), 1)} kn" if meta.get("SOG") is not None else "",
                                                          f"course {number(meta.get('COG'))} deg" if meta.get("COG") is not None else "", f"destination {short(meta.get('DEST'), 40)}" if meta.get("DEST") else ""])
    if feed in ("weather_warnings", "emergency_alerts"):
        # "(3 hours ago)" is relative to the time the ETL wrote the feature, not to now: it is dropped
        details = [RELATIVE_TIME.sub("", line) for line in remark_lines(props, "Severity:", "Urgency:", "Onset", "Expires") if "(UTC)" not in line]
        description = "".join(remark_lines(props, "Description:")).replace("Description:", "").strip()
        return f"{title} | area: {meta.get('areaDesc') or 'not given'} | " + join(details) + (f" | {short(description)}" if description else "")
    if feed == "avalanche":
        return f"{meta.get('region') or title}: danger rating {meta.get('dangerLevelText') or 'not given'}" + (f", issued {meta.get('issuedLocal')}" if meta.get("issuedLocal") else "") + (f", expires {meta.get('expiresLocal')}" if meta.get("expiresLocal") else "")
    if feed == "flood_forecast":
        return f"{title} | " + join([f"severity {meta.get('severity')}" if meta.get("severity") else "", f"trend {meta.get('trend')}" if meta.get("trend") else "",
                                      f"lead time {meta.get('leadTimeDays')} days ({meta.get('leadTimeTier')})" if meta.get("leadTimeDays") is not None else "", f"gauge {meta.get('gaugeId')}" if meta.get("gaugeId") else ""])
    if feed == "fire_detections":
        return f"{title}: " + join([f"confidence {meta.get('confidence')}%" if meta.get("confidence") is not None else "", f"satellite {meta.get('satellite')}" if meta.get("satellite") else "",
                                     f"detected {meta.get('time_since_detection')} ago" if meta.get("time_since_detection") else "", f"acquired {meta.get('acq_datetime') or meta.get('acq_date') or ''}".strip()])
    return title
def sort_key(feed: str, feature: dict) -> tuple:
    """The order without a position: the most serious first, else the most recently updated."""
    props = feature.get("properties") or {}
    meta = props.get("metadata") or {}
    updated = parse_time(props.get("time"))
    newest_first = -(updated.timestamp() if updated else 0)
    if feed in ("weather_warnings", "emergency_alerts"):
        remarks = "".join(remark_lines(props, "Severity:")).lower()
        return (min((rank for word, rank in SEVERITY_RANK.items() if word in remarks), default=9), newest_first)
    if feed == "flood_forecast":
        return (SEVERITY_RANK.get(str(meta.get("severity", "")).lower(), 5), newest_first)
    if feed == "avalanche":
        return (-float(meta.get("dangerLevel") or 0), newest_first)
    return (0, newest_first)
def matches_text(feature: dict, text: str, details: bool = False) -> bool:
    """Every word of the text is in the title, the area or region or vessel name; with details also in the text of the alert, where the hazard is written."""
    props = feature.get("properties") or {}
    meta = props.get("metadata") or {}
    parts = [props.get("callsign"), meta.get("areaDesc"), meta.get("region"), meta.get("NAME")]
    if details:
        parts.append(props.get("remarks"))
    haystack = " ".join(str(part) for part in parts if part).lower()
    return all(word in haystack for word in text.lower().split())
def group_of(feed: str, feature: dict) -> str:
    """What the features of a feed are counted by: the title, and for avalanche regions the rating."""
    props = feature.get("properties") or {}
    return str((props.get("metadata") or {}).get("dangerLevelText") or "not rated") if feed == "avalanche" else str(props.get("callsign") or "unnamed")
def breakdown(feed: str, features: list[dict]) -> str:
    """'title x count' for the feeds whose titles are the answer to a count (alerts by kind, flood by severity, avalanche by rating)."""
    if feed not in ("weather_warnings", "emergency_alerts", "flood_forecast", "avalanche") or len(features) < 2:
        return ""
    counts: dict[str, int] = {}
    for feature in features:
        key = group_of(feed, feature)
        counts[key] = counts.get(key, 0) + 1
    ordered = sorted(counts.items(), key=lambda item: (-item[1], item[0]))[:12]
    return "By " + ("rating" if feed == "avalanche" else "title") + ": " + "; ".join(f"{key} x{count}" for key, count in ordered)
def newest_time(features: list[dict]) -> str:
    times = [str((f.get("properties") or {}).get("time") or "") for f in features]
    return max((t for t in times if t), default="")
def query(feed: str, lat: Optional[float], lon: Optional[float], radius_km: Optional[float], filter_text: str, features: list[dict], at: datetime) -> str:
    spec = FEEDS[feed]
    live = live_features(feed, features, at)
    stamp = at.strftime("%Y-%m-%d %H:%M UTC")
    if not live:
        last = newest_time(features)
        return f"No live {spec['label']} at {stamp}: none of the {len(features)} features in the feed is current" + (f" (the newest was updated {last[:16].replace('T', ' ')} UTC)." if last else ".")
    if filter_text:
        kept = [f for f in live if matches_text(f, filter_text)]
        # The alert feeds write the hazard in the details: look there only when no title or area has the words, so "warning" does not find every alert that mentions a warning
        if not kept and feed in ("weather_warnings", "emergency_alerts"):
            kept = [f for f in live if matches_text(f, filter_text, details=True)]
        live_matches = kept
    else:
        live_matches = live
    ranked = []
    for feature in live_matches:
        if lat is not None and lon is not None:
            km = distance_km(feature["geometry"], lat, lon)
            if radius_km is not None and km > radius_km:
                continue
            ranked.append((km, feature))
        else:
            ranked.append((None, feature))
    where = ""
    if lat is not None and lon is not None:
        ranked.sort(key=lambda item: item[0])
        where = f" within {radius_km:g} km of {lat}, {lon}" if radius_km is not None else f" by distance from {lat}, {lon}"
    else:
        ranked.sort(key=lambda item: sort_key(feed, item[1]))
    header = f"{spec['label']} at {stamp}: {len(live)} live in the feed, {len(ranked)} match" + (f" '{filter_text}'" if filter_text else "") + where
    if not ranked:
        return header + "."
    header += f"; showing the first {MAX_SHOWN}:" if len(ranked) > MAX_SHOWN else ":"
    counted = breakdown(feed, [feature for _, feature in ranked])
    if counted:
        header += "\n" + counted
    lines = []
    size = len(header)
    for km, feature in ranked[:MAX_SHOWN]:
        flat, flon = position_of(feature)
        line = f"- {describe(feed, feature)} | at {flat:.4f}, {flon:.4f}" + (f" | {km:.1f} km" + (" (the position is inside)" if km == 0 and feature['geometry']['type'] != "Point" else "") if km is not None else "")
        if size + len(line) > MAX_RESPONSE_CHARS:
            lines.append(f"... ({len(ranked) - len(lines)} more not shown)")
            break
        lines.append(line)
        size += len(line) + 1
    return "\n".join([header, *lines])
def number_param(params: dict, name: str, low: float, high: float) -> Optional[float]:
    value = str(params.get(name, "")).strip()
    if value == "":
        return None
    try:
        parsed = float(value)
    except ValueError:
        raise FeedError(f"{name} must be a number") from None
    if not low <= parsed <= high:
        raise FeedError(f"{name} must be from {low:g} to {high:g}")
    return parsed
def run(params: dict) -> str:
    feed = str(params.get("feed", "")).strip().lower()
    if feed not in FEEDS:
        raise FeedError("give feed, one of: " + ", ".join(f"{key} ({spec['label']})" for key, spec in FEEDS.items()))
    lat, lon = number_param(params, "lat", -90, 90), number_param(params, "lon", -180, 180)
    if (lat is None) != (lon is None):
        raise FeedError("give lat and lon together")
    radius = number_param(params, "radius_km", 0, 20000)
    if radius is not None and lat is None:
        raise FeedError("radius_km needs lat and lon")
    base, feeds = credentials()
    return query(feed, lat, lon, radius, str(params.get("filter_text", "")).strip(), read_feed(base, feeds, feed), now())
def handler(event: dict, context: Any) -> dict:
    params = {p["name"]: p["value"] for p in event.get("parameters", [])}
    try:
        body = run(params)
    except FeedError as error:
        body = f"Error: {error}"
    return _response(event, body)
def _response(event: dict, body: str) -> dict:
    return {
        "messageVersion": "1.0",
        "response": {
            "actionGroup": event.get("actionGroup", ""),
            "function": event.get("function", ""),
            "functionResponse": {"responseBody": {"TEXT": {"body": body}}},
        },
    }
