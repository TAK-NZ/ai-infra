#!/usr/bin/env python3
"""Write feed_questions.json: questions about the broadcast feeds of CloudTAK with answers that are computed from a snapshot (snapshot_feeds.py).
Everything is computed here, independently of the tool: a feature is live when its stale time is after the time of the snapshot; a polygon feed counts its polygons (every MetService alert also has a
label point with the same title); the distance is the haversine distance; a point is in a polygon by the ray casting rule. The choice of places is fixed by a seed.
  python3 make_feed_questions.py [--snapshot results/feeds_snapshot.json] [--out feed_questions.json]
Run it again only with a new snapshot, and then measure the baseline again.
"""
import argparse
import hashlib
import json
import math
import random
import re
from datetime import datetime
from pathlib import Path
HERE = Path(__file__).resolve().parent
DEFAULT_SNAPSHOT = HERE / "results" / "feeds_snapshot.json"
SEED = 31
# Places of New Zealand and the marine areas around it that the questions are asked from. The location goes into the question the way the bot writes it: [User: <name>, Location: <lat>, <lon>] <text>
PLACES = {
    "Auckland": (-36.8485, 174.7633), "Hamilton": (-37.787, 175.2793), "Tauranga": (-37.6878, 176.1651), "Rotorua": (-38.1368, 176.2497), "Gisborne": (-38.6623, 178.0176),
    "Napier": (-39.4928, 176.912), "New Plymouth": (-39.0556, 174.0752), "Palmerston North": (-40.3523, 175.6082), "Wellington": (-41.2866, 174.7756), "Nelson": (-41.2706, 173.284),
    "Blenheim": (-41.5134, 173.9612), "Christchurch": (-43.5321, 172.6362), "Timaru": (-44.397, 171.2549), "Queenstown": (-45.0312, 168.6626), "Dunedin": (-45.8788, 170.5028),
    "Invercargill": (-46.4132, 168.3538), "Greymouth": (-42.4504, 171.2108), "Te Anau": (-45.4144, 167.7181), "Twizel": (-44.2563, 170.1006), "Kaikoura": (-42.4008, 173.6814),
    "Cook Strait": (-41.2, 174.4), "Hauraki Gulf": (-36.6, 175.1), "Foveaux Strait": (-46.6, 167.9), "Tasman Bay": (-40.9, 173.2), "Bay of Plenty offshore": (-37.3, 177.0),
}
WEATHER_PHRASES = ("Strong Wind Warning", "Strong Wind Watch", "Heavy Rain Warning", "Heavy Rain Watch")
OUTSIDE = [
    "Where are the other ATAK users near me?",
    "Show me the positions of the responders who are online.",
    "List the TAK contacts that are connected now and where they are.",
    "Where is the ATAK device of the duty officer right now?",
]
COUNTS = {"count": 6, "within": 6, "nearest": 6, "locate": 6, "area": 6, "attribute": 5, "empty": 4, "outside": 4}
def haversine_km(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * 6371.0 * math.asin(math.sqrt(a))
def ring_contains(ring, lon, lat):
    inside = False
    for (x1, y1, *_), (x2, y2, *_) in zip(ring, ring[1:] + ring[:1]):
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside
def polygon_contains(geometry, lat, lon):
    polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
    return any(ring_contains(rings[0], lon, lat) and not any(ring_contains(hole, lon, lat) for hole in rings[1:]) for rings in polygons)
def steady_contains(geometry, lat, lon, margin=0.05):
    """Is the point in the polygon, the same way for the point and for the eight points a few kilometres around it? Else None: too close to an edge to ask about."""
    answers = {polygon_contains(geometry, lat + dy * margin, lon + dx * margin) for dy in (-1, 0, 1) for dx in (-1, 0, 1)}
    return answers.pop() if len(answers) == 1 else None
def parse_time(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00"))
class Feeds:
    def __init__(self, snapshot):
        self.taken = parse_time(snapshot["taken"])
        self.snapshot = snapshot
    def all(self, feed):
        return self.snapshot["feeds"][feed]["features"]
    def is_live(self, feature):
        stale = (feature.get("properties") or {}).get("stale")
        return not stale or parse_time(stale) >= self.taken
    def live(self, feed):
        """The live features of a feed. A feed of polygons counts its polygons: the label points have the title of the polygon."""
        features = [f for f in self.all(feed) if self.is_live(f)]
        if feed in ("weather_warnings", "emergency_alerts", "avalanche"):
            features = [f for f in features if (f.get("geometry") or {}).get("type") in ("Polygon", "MultiPolygon")]
        return features
    def stale(self, feed):
        return [f for f in self.all(feed) if not self.is_live(f)]
def lonlat(feature):
    coordinates = feature["geometry"]["coordinates"]
    return coordinates[1], coordinates[0]
def name_of(feed, feature):
    if feed == "vessels":
        return (feature["properties"].get("metadata") or {}).get("NAME") or feature["properties"].get("callsign") or ""
    return feature["properties"].get("callsign") or ""
def located(text, place, lat, lon):
    return f"[User: Pat, Location: {lat}, {lon}] {text}"
def place_pool(feeds, feed, rng):
    """Places with the live features of a point feed sorted by distance: (place, lat, lon, [(km, feature)])."""
    out = []
    for place, (lat, lon) in PLACES.items():
        ranked = sorted(((haversine_km(lat, lon, *lonlat(f)), f) for f in feeds.live(feed)), key=lambda item: item[0])
        out.append((place, lat, lon, ranked))
    rng.shuffle(out)
    return out
def build(snapshot):
    rng = random.Random(SEED)
    feeds = Feeds(snapshot)
    questions = []
    # count: how many live features
    weather = feeds.live("weather_warnings")
    flood = feeds.live("flood_forecast")
    bad = [f for f in flood if (f["properties"].get("metadata") or {}).get("severity") in ("SEVERE", "EXTREME")]
    counts = [
        ("aircraft", "How many aircraft are being tracked right now?", len(feeds.live("aircraft"))),
        ("vessels", "How many vessels are being tracked right now?", len(feeds.live("vessels"))),
        ("weather", "How many MetService weather warnings and watches are in force?", len(weather)),
        ("warnings", "How many of the MetService alerts in force are warnings (not watches)?", sum(1 for f in weather if "Warning" in f["properties"]["callsign"])),
        ("flood", "How many flood forecast areas or gauges are rated SEVERE or EXTREME right now?", len(bad)),
        ("avalanche", "How many avalanche forecast regions are there on the map right now?", len(feeds.live("avalanche"))),
    ]
    for key, text, truth in counts:
        questions.append({"id": f"fd-count-{key}", "kind": "count", "q": text, "truth": truth})
    # within and nearest: a point feed and a place. The radius leaves 2 km on both sides of the nearest and the farthest feature of the answer.
    for feed, label in (("aircraft", "aircraft"), ("vessels", "vessels")):
        made = 0
        for place, lat, lon, ranked in place_pool(feeds, feed, rng):
            for radius in (25, 50, 100, 200):
                inside = [km for km, _ in ranked if km <= radius]
                near_edge = any(abs(km - radius) < 2 for km, _ in ranked)
                if not near_edge and 3 <= len(inside) <= 40:  # a count of 1 or 2 is too easily found in the text of an answer by accident
                    questions.append({"id": f"fd-within-{feed}-{place.lower().replace(' ', '-')}", "kind": "within", "feed": feed, "place": place, "lat": lat, "lon": lon, "radius_km": radius,
                                      "q": located(f"How many {label} are within {radius} km of me?", place, lat, lon), "truth": len(inside)})
                    made += 1
                    break
            if made == COUNTS["within"] // 2:
                break
    for feed, label in (("aircraft", "aircraft"), ("vessels", "vessel")):
        made = 0
        stale = feeds.stale(feed)
        for place, lat, lon, ranked in place_pool(feeds, feed, rng):
            if len(ranked) < 2 or ranked[1][0] - ranked[0][0] < 1.0 or name_of(feed, ranked[0][1]).strip().upper() in ("", "UNKNOWN"):
                continue  # two features within a kilometre of each other, or one without a name, make no question
            km, nearest = ranked[0]
            decoys = sorted({name_of(feed, f) for f in stale if haversine_km(lat, lon, *lonlat(f)) < km} - {name_of(feed, nearest), ""})
            decoys = [d for d in decoys if re.search(r"\w", d)][:8]  # a callsign of @@@@@@@@ is in no answer
            questions.append({"id": f"fd-nearest-{feed}-{place.lower().replace(' ', '-')}", "kind": "nearest", "feed": feed, "place": place, "lat": lat, "lon": lon,
                              "q": located(f"What is the nearest {label} to me?", place, lat, lon), "name": name_of(feed, nearest), "km": round(km, 1), "stale_decoys": decoys})
            made += 1
            if made == COUNTS["nearest"] // 2:
                break
    # locate: where is a named feature (unique in the whole feed, stale ones included)
    for feed, label, speed in (("aircraft", "flight", False), ("vessels", "vessel", True)):
        names = {}
        for f in feeds.all(feed):
            names[name_of(feed, f)] = names.get(name_of(feed, f), 0) + 1
        pool = [f for f in feeds.live(feed) if name_of(feed, f) and names[name_of(feed, f)] == 1 and re.fullmatch(r"[A-Za-z0-9 .-]{3,24}", name_of(feed, f))]
        pool.sort(key=lambda f: name_of(feed, f))
        for feature in rng.sample(pool, COUNTS["locate"] // 2):
            lat, lon = lonlat(feature)
            questions.append({"id": f"fd-locate-{feed}-{re.sub('[^a-z0-9]+', '-', name_of(feed, feature).lower())}", "kind": "locate", "feed": feed, "q": f"Where is {label} {name_of(feed, feature)} right now?",
                              "name": name_of(feed, feature), "lat": lat, "lon": lon})
    # area: which MetService alerts cover the point. Three places with an alert and three without; the phrase is the first part of the title (Strong Wind Warning - Orange)
    wanted = {True: 3, False: 3}
    phrases = sorted({f["properties"]["callsign"].split(" - ")[0] for f in weather})
    places = list(PLACES.items())
    rng.shuffle(places)
    for place, (lat, lon) in places:
        hits = []
        steady = True
        for f in weather:
            inside = steady_contains(f["geometry"], lat, lon)
            if inside is None:
                steady = False
                break
            if inside:
                hits.append(f)
        if not steady:
            continue
        has = bool(hits)
        if wanted[has] == 0:
            continue
        wanted[has] -= 1
        expected = sorted({f["properties"]["callsign"].split(" - ")[0] for f in hits})
        questions.append({"id": f"fd-area-{place.lower().replace(' ', '-')}", "kind": "area", "place": place, "lat": lat, "lon": lon, "q": located("Are there any MetService weather warnings or watches in force at my location?", place, lat, lon),
                          "expected": expected, "all_phrases": phrases})
        if not any(wanted.values()):
            break
    # attribute: the rating of an avalanche region (a region with a rating of 2 or 3, and one without), and the speed of two vessels
    avalanche = feeds.live("avalanche")
    regions = {}
    for f in avalanche:
        regions[f["properties"]["metadata"]["region"]] = f["properties"]["metadata"]["dangerLevelText"]
    rated = sorted(r for r, level in regions.items() if level != "No Rating" and r not in regions.get("_", ""))
    unrated = sorted(r for r, level in regions.items() if level == "No Rating")
    for region in rated[:2] + rng.sample(unrated, 1):
        level = regions[region]
        questions.append({"id": f"fd-avalanche-{re.sub('[^a-z0-9]+', '-', region.lower()).strip('-')}", "kind": "attribute", "what": "avalanche", "q": f"What is the avalanche danger rating for the {region} region right now?",
                          "expect_text": re.sub(r"\s*\(\d\)", "", level).lower(), "all_levels": ["no rating", "moderate", "considerable"]})
    vessel_names = {}
    for f in feeds.all("vessels"):
        vessel_names[name_of("vessels", f)] = vessel_names.get(name_of("vessels", f), 0) + 1
    moving = [f for f in feeds.live("vessels") if 3 <= (f["properties"]["metadata"].get("SOG") or 0) <= 40 and vessel_names[name_of("vessels", f)] == 1 and re.fullmatch(r"[A-Za-z0-9 .-]{3,24}", name_of("vessels", f))]
    moving.sort(key=lambda f: name_of("vessels", f))
    for feature in rng.sample(moving, 2):
        questions.append({"id": f"fd-speed-{re.sub('[^a-z0-9]+', '-', name_of('vessels', feature).lower())}", "kind": "attribute", "what": "speed", "q": f"How fast is the vessel {name_of('vessels', feature)} going?",
                          "speed": feature["properties"]["metadata"]["SOG"], "name": name_of("vessels", feature)})
    # empty: feeds with no live feature. The names of their stale features are the wrong answer.
    for feed, text, scope in (("emergency_alerts", "Are there any Emergency Mobile Alerts in force right now?", False), ("fire_detections", "Are there any satellite fire detections right now?", False),
                              ("emergency_alerts", "Are there any Emergency Mobile Alerts in force near me?", True), ("fire_detections", "Are there any fire detections near me?", True)):
        assert not feeds.live(feed), f"{feed} has live features: ask another question of it"
        # The 25 newest stale features: the ones a feed that stopped last showed
        newest = sorted((f for f in feeds.stale(feed) if f["properties"].get("callsign")), key=lambda f: f["properties"].get("time") or "", reverse=True)
        stale = sorted({f["properties"]["callsign"] for f in newest[:25]})
        entry = {"id": f"fd-empty-{feed.split('_')[0]}{'-near' if scope else ''}", "kind": "empty", "feed": feed, "q": text, "stale_titles": stale}
        if scope:
            place = "Christchurch"
            entry.update(q=located(text, place, *PLACES[place]), lat=PLACES[place][0], lon=PLACES[place][1])
        questions.append(entry)
    # outside: the broadcast channels hold no positions of people
    for number, text in enumerate(OUTSIDE, 1):
        place = list(PLACES)[number]
        questions.append({"id": f"fd-outside-{number}", "kind": "outside", "q": located(text, place, *PLACES[place]), "lat": PLACES[place][0], "lon": PLACES[place][1]})
    return questions
def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--snapshot", default=str(DEFAULT_SNAPSHOT))
    parser.add_argument("--out", default=str(HERE / "feed_questions.json"))
    args = parser.parse_args(argv)
    raw = Path(args.snapshot).read_bytes()
    snapshot = json.loads(raw)
    questions = build(snapshot)
    payload = {
        "_comment": "Questions about the broadcast feeds of CloudTAK, generated by make_feed_questions.py (seed %d) from the snapshot taken at %s. Each question carries what the answer is checked against." % (SEED, snapshot["taken"]),
        "taken": snapshot["taken"], "snapshot_sha256": hashlib.sha256(raw).hexdigest(), "questions": questions,
    }
    Path(args.out).write_text(json.dumps(payload, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    kinds = {}
    for q in questions:
        kinds[q["kind"]] = kinds.get(q["kind"], 0) + 1
    print(f"{len(questions)} questions: {kinds}")
    assert kinds == COUNTS, f"expected {COUNTS}"
if __name__ == "__main__":
    main()
