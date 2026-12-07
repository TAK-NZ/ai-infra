#!/usr/bin/env python3
"""Save the broadcast feeds of a CloudTAK as a snapshot file, for measuring the feed tool against frozen data.
The live feeds change every minute, so a question about them has no fixed answer. The snapshot is the frozen answer: make_feed_questions.py computes what is right from it, and prompt_eval.py
serves it to the agent in place of CloudTAK, with the clock of the tool set to the time of the snapshot. Nothing is written to CloudTAK.
CloudTAK keeps every feature an ETL ever wrote, including the stale ones (4,893 aircraft features of which 66 are live in the first snapshot, 5,657 vessels of which 423). The snapshot keeps them all, because a stale feature
that the tool shows is the failure to measure.
  CLOUDTAK_URL=https://map.example.com CLOUDTAK_TOKEN='etl.<jwt>' python3 snapshot_feeds.py [--out results/feeds_snapshot.json]
  python3 snapshot_feeds.py --config <display-proxy config with cloudtak_url and cloudtak_token>
The snapshot (results/feeds_snapshot.json) stays out of git: it is 30 MB of feed data and the token is never written to it.
"""
import argparse
import json
import os
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
HERE = Path(__file__).resolve().parent
DEFAULT_OUT = HERE / "results" / "feeds_snapshot.json"
PAGE = 1000
# The feeds of the tool: the CloudTAK connection of each read-only broadcast channel ("Broadcast - <category> - <feed>"). The earthquake and volcano feeds of the broadcast channels are not in the tool: GeoNet is
# the source of both and query_geojson reads GeoNet live. The NZTA, public transit and beach safety connections have no broadcast channel. lambda/cloudtak-feeds/index.py has the same table.
FEEDS = {
    "aircraft": {"connection": "Transport / Aircraft", "channel": "Broadcast - Transport - Aircraft"},
    "vessels": {"connection": "Transport / Marine Traffic", "channel": "Broadcast - Transport - Marine Traffic"},
    "weather_warnings": {"connection": "Alerts / MetService", "channel": "Broadcast - Alerts - MetService"},
    "emergency_alerts": {"connection": "Alerts / Emergency Mobile Alerts", "channel": "Broadcast - Alerts - Emergency Mobile Alerts"},
    "avalanche": {"connection": "Environment / Avalanche Risk", "channel": "Broadcast - Environment - Avalanche Risk"},
    "flood_forecast": {"connection": "Environment / Flooding Forecast", "channel": "Broadcast - Environment - Flooding Forecast"},
    "fire_detections": {"connection": "Environment / Fire Detection", "channel": "Broadcast - Environment - Fire Detection"},
}
def get(url, token):
    request = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read(), strict=False)
def snapshot(base_url, token):
    base = base_url.rstrip("/")
    connections = {item["name"]: item["id"] for item in get(f"{base}/api/connection?limit=100", token)["items"]}
    channels = [item["name"] for item in get(f"{base}/api/marti/group", token).get("data", [])]
    out = {"taken": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "url": base, "feeds": {}}
    for key, feed in FEEDS.items():
        if feed["connection"] not in connections:
            raise SystemExit(f"{base} has no connection named '{feed['connection']}'")
        if feed["channel"] not in channels:
            raise SystemExit(f"{base} has no channel named '{feed['channel']}'")
        connection = connections[feed["connection"]]
        first = get(f"{base}/api/connection/{connection}/feature?limit={PAGE}&page=0", token)
        pages = (first["total"] + PAGE - 1) // PAGE
        with ThreadPoolExecutor(max_workers=4) as pool:
            rest = list(pool.map(lambda page: get(f"{base}/api/connection/{connection}/feature?limit={PAGE}&page={page}", token), range(1, pages)))
        features = first["items"] + [item for page in rest for item in page["items"]]
        out["feeds"][key] = {"connection": feed["connection"], "channel": feed["channel"], "total": first["total"], "features": features}
        print(f"{key:18} {feed['connection']:36} {len(features):6} features")
    return out
def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--config", help="a display-proxy config file: cloudtak_url and cloudtak_token are read from it")
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    args = parser.parse_args(argv)
    if args.config:
        config = json.loads(Path(args.config).read_text(encoding="utf-8"))
        url, token = config["cloudtak_url"], config["cloudtak_token"]
    else:
        url, token = os.environ.get("CLOUDTAK_URL", ""), os.environ.get("CLOUDTAK_TOKEN", "")
    if not url or not token:
        raise SystemExit("Give --config, or set CLOUDTAK_URL and CLOUDTAK_TOKEN")
    try:
        data = snapshot(url, token)
    except urllib.error.HTTPError as error:
        raise SystemExit(f"CloudTAK answered {error.code} for {error.url}") from None
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print(f"taken {data['taken']}, {out.stat().st_size} bytes -> {out}")
if __name__ == "__main__":
    main()
