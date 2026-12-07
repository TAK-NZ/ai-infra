#!/usr/bin/env python3
"""Create the CloudTAK tokens of the broadcast feeds tool and put them into its secret.
The query_broadcast_feeds tool (lambda/cloudtak-feeds) reads the connection of each broadcast channel with the token of that connection, so a token reaches one feed and nothing else, and no token of a person
or an administrator sits in AWS. This script, run by a CloudTAK system administrator, does what is needed once per environment:
  1. looks up the connection of each feed by name (the table of lambda/cloudtak-feeds/index.py, and ALIASES for an environment that names a connection differently) and checks that its
     broadcast channel exists on the TAK Server. CloudTAK does not say which channel a connection writes to, so the link between the two is their names: both must exist,
  2. creates a connection token without permissions for each feed that has no working token in the secret yet (named relay-feeds-<date>),
  3. tries each token on its own connection (one feature) and writes {"url", "feeds": {feed: {"connection", "token"}}} to the secret, or to a file.
Tokens are never printed. The administrator token is read from the environment, never from the command line.
  CLOUDTAK_URL=https://map.example.com CLOUDTAK_ADMIN_TOKEN='etl.<jwt>' python3 create-cloudtak-feed-tokens.py --secret-id tak-cloudtak-feeds --region ap-southeast-2 [--profile P] [--dry-run]
  python3 create-cloudtak-feed-tokens.py --config <display-proxy config with cloudtak_url and cloudtak_token> --secret-id ...
  --out tokens.json     write the secret value to a file (mode 600) instead of AWS
  --feeds a,b           only these feeds (the rest of the secret is kept)
  --revoke-old          delete the older relay-feeds-* tokens of the feeds that got a new one
A connection token is not read-only in CloudTAK (its connection can be written with it), which is why one token per feed is used: a leaked token reaches one feed, and the Lambda only ever sends GET requests.
"""
import argparse
import importlib.util
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
LAMBDA = ROOT / "lambda" / "cloudtak-feeds" / "index.py"
TOKEN_PREFIX = "relay-feeds-"
# Other names of the connection of a feed and the broadcast channel it writes to, for environments that named them differently: (connection, channel). The first pair in which both exist is used.
ALIASES = {
    "aircraft": [("ADS-B", "Broadcast - Transport - Aircraft")],  # Test (PDX)
    "flood_forecast": [("Environment / Flooding", "Broadcast - Environment - Flooding")],  # Test (PDX)
}
def load_feeds() -> dict:
    spec = importlib.util.spec_from_file_location("cloudtak_feeds_table", LAMBDA)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.FEEDS
class CloudTak:
    def __init__(self, url: str):
        self.url = url.rstrip("/")
    def call(self, method: str, path: str, token: str, body: dict | None = None):
        request = urllib.request.Request(
            self.url + path, method=method, data=json.dumps(body).encode() if body is not None else None,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json", "Accept": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.status, json.loads(response.read() or b"{}", strict=False)
        except urllib.error.HTTPError as error:
            return error.code, {}
def read_secret(args) -> dict:
    import boto3  # noqa: PLC0415 - only for the secret
    client = boto3.Session(profile_name=args.profile, region_name=args.region).client("secretsmanager")
    try:
        return json.loads(client.get_secret_value(SecretId=args.secret_id)["SecretString"])
    except Exception:  # a secret that is missing or holds a placeholder: nothing to keep
        return {}
def write_secret(args, value: dict) -> None:
    import boto3  # noqa: PLC0415
    client = boto3.Session(profile_name=args.profile, region_name=args.region).client("secretsmanager")
    client.put_secret_value(SecretId=args.secret_id, SecretString=json.dumps(value))
def works(api: CloudTak, connection: int, token: str) -> bool:
    """Does the token read one feature of its own connection?"""
    status, body = api.call("GET", f"/api/connection/{connection}/feature?limit=1&page=0", token)
    return status == 200 and "total" in body
def run(args, api: CloudTak, admin_token: str, existing: dict, out=print) -> dict:
    table = load_feeds()
    wanted = [f.strip() for f in args.feeds.split(",")] if args.feeds else list(table)
    unknown = [f for f in wanted if f not in table]
    if unknown:
        raise SystemExit(f"Unknown feeds: {', '.join(unknown)}. The feeds are: {', '.join(table)}")
    status, listing = api.call("GET", "/api/connection?limit=100", admin_token)
    if status != 200:
        raise SystemExit(f"CloudTAK refused the administrator token (HTTP {status}) at {api.url}/api/connection")
    ids = {item["name"]: item["id"] for item in listing.get("items", [])}
    status, groups = api.call("GET", "/api/marti/group", admin_token)
    channels = {item["name"] for item in groups.get("data", [])} if status == 200 else None
    if channels is None:
        out("The channel list of the TAK Server could not be read: the broadcast channels are not checked")
    feeds = dict(existing.get("feeds") or {})
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    for feed in wanted:
        spec = table[feed]
        pairs = [(spec["connection"], spec["channel"])] + ALIASES.get(feed, [])
        found = [(name, channel) for name, channel in pairs if name in ids]
        if not found:
            out(f"{feed}: no connection named {' or '.join(repr(name) for name, _ in pairs)}: skipped")
            feeds.pop(feed, None)
            continue
        usable = [(name, channel) for name, channel in found if channels is None or channel in channels]
        if not usable:
            out(f"{feed}: no channel named '{found[0][1]}' (the connection '{found[0][0]}' is not known to write to a broadcast channel here): skipped")
            feeds.pop(feed, None)
            continue
        connection = ids[usable[0][0]]
        kept = feeds.get(feed)
        if isinstance(kept, dict) and kept.get("connection") == connection and kept.get("token") and works(api, connection, kept["token"]):
            out(f"{feed}: connection {connection}, the token in the secret works: kept")
            continue
        if args.dry_run:
            out(f"{feed}: connection {connection}, a token would be created")
            continue
        status, created = api.call("POST", f"/api/connection/{connection}/token", admin_token, {"name": f"{TOKEN_PREFIX}{stamp}", "permissions": []})
        if status != 200 or not created.get("token"):
            raise SystemExit(f"{feed}: CloudTAK did not create a token (HTTP {status})")
        if not works(api, connection, created["token"]):
            raise SystemExit(f"{feed}: the new token (id {created.get('id')}) cannot read connection {connection}")
        feeds[feed] = {"connection": connection, "token": created["token"]}
        out(f"{feed}: connection {connection}, token {created.get('id')} created and tried")
        if args.revoke_old:
            status, old = api.call("GET", f"/api/connection/{connection}/token?limit=100", admin_token)
            for item in old.get("items", []) if status == 200 else []:
                if item["name"].startswith(TOKEN_PREFIX) and item["id"] != created.get("id"):
                    api.call("DELETE", f"/api/connection/{connection}/token/{item['id']}", admin_token)
                    out(f"{feed}: old token {item['id']} ({item['name']}) deleted")
    return {"url": api.url, "feeds": feeds}
def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default=os.environ.get("CLOUDTAK_URL", ""))
    parser.add_argument("--config", help="a display-proxy config file: cloudtak_url and cloudtak_token are read from it")
    parser.add_argument("--secret-id")
    parser.add_argument("--region", default=os.environ.get("AWS_REGION") or "ap-southeast-2")
    parser.add_argument("--profile")
    parser.add_argument("--out")
    parser.add_argument("--feeds", default="")
    parser.add_argument("--revoke-old", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    admin_token = os.environ.get("CLOUDTAK_ADMIN_TOKEN", "")
    if args.config:
        config = json.loads(Path(args.config).read_text(encoding="utf-8"))
        args.url, admin_token = args.url or config["cloudtak_url"], admin_token or config["cloudtak_token"]
    if not args.url.startswith("https://") or not admin_token:
        raise SystemExit("Give the https URL of CloudTAK (--url or CLOUDTAK_URL) and the administrator token (CLOUDTAK_ADMIN_TOKEN, or --config)")
    if not args.dry_run and bool(args.secret_id) == bool(args.out):
        raise SystemExit("Give --secret-id (write the secret) or --out (write a file), one of them")
    existing = read_secret(args) if args.secret_id else {}
    value = run(args, CloudTak(args.url), admin_token, existing)
    if args.dry_run:
        print("Dry run: nothing was created or written")
        return
    if args.out:
        descriptor = os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(value, handle)
        print(f"{len(value['feeds'])} feeds written to {args.out} (mode 600)")
    else:
        write_secret(args, value)
        print(f"{len(value['feeds'])} feeds written to the secret {args.secret_id}")
if __name__ == "__main__":
    main(sys.argv[1:])
