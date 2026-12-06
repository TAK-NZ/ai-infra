#!/usr/bin/env python3
"""Write station_questions.json: questions about the FENZ fire station directory with answers that can be checked against the file.

The directory is agent/data/fire_stations.txt (scripts/bedrock/fire_stations.txt before the lookup tool existed). The choice of stations is fixed by a seed, so the file
can be regenerated. Run it again only when the directory changes, and then measure the baseline again.

  python3 make_station_questions.py [--directory PATH] [--out PATH]
"""
import argparse
import json
import random
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_DIRECTORY = next((p for p in (HERE.parents[2] / "agent" / "data" / "fire_stations.txt", HERE.parents[2] / "scripts" / "bedrock" / "fire_stations.txt") if p.exists()), None)
SEED = 11
# Stations that a search by name missed in the knowledge base in a probe of 80 stations (several of them look like another station's name)
NAMED = ["Invercargill", "Waimate", "National Park", "Kaiwaka", "Koitiata"]
RANDOM_COORDINATES = 15
NEAREST = ["Queenstown", "Invercargill", "Taupo", "Kaikoura", "Wanaka"]


def parse(text):
    stations = []
    for block in re.split(r"(?m)^(?=Fire Station: )", text):
        head = re.match(r"Fire Station: (.+?) \((\d+)\)", block)
        if not head:
            continue
        fields = {}
        for line in block.strip().splitlines()[1:]:
            key, _, value = line.partition(":")
            fields[key.strip()] = value.strip()
        district, _, region = fields["FENZ District"].partition(", Region:")
        coordinates = re.match(r"lat=(-?[\d.]+), lon=(-?[\d.]+)", fields["Coordinates"])
        stations.append({
            "name": head.group(1), "id": head.group(2), "type": fields["Type"], "address": fields["Address"], "authority": fields["Territorial Authority"],
            "district": district.strip(), "region": region.strip(), "phone": fields["Phone"], "lat": float(coordinates.group(1)), "lon": float(coordinates.group(2)),
        })
    return stations


def build(stations):
    rng = random.Random(SEED)
    by_name = {s["name"]: s for s in stations}
    named = [by_name[name] for name in NAMED]
    rest = [s for s in stations if s["name"] not in NAMED]
    coordinates = named + rng.sample(rest, RANDOM_COORDINATES)
    questions = []
    for s in coordinates:
        questions.append({"id": f"st-coord-{s['id']}", "kind": "coordinates", "q": f"What are the GPS coordinates of the {s['name']} fire station?", "station": s["name"], "lat": s["lat"], "lon": s["lon"]})
    marker_pool = [s for s in rest if s not in coordinates]
    for s in named[:2] + rng.sample(marker_pool, 8):
        questions.append({"id": f"st-marker-{s['id']}", "kind": "marker", "q": f"Place a marker at the {s['name']} fire station.", "station": s["name"], "lat": s["lat"], "lon": s["lon"], "expect": ["create_tak_map_marker"], "marker": True})
    attribute_pool = [s for s in rest if s not in coordinates and s not in marker_pool[:0]]
    picked = rng.sample(attribute_pool, 10)
    for s in picked[:4]:
        digits = re.sub(r"\D", "", s["phone"])
        # 111 of the 660 stations have no phone number (99 empty, 12 the text null). For those the right answer says there is none and gives no number:
        # an empty expected text would be found in every answer, so the question would pass whatever the agent said.
        if digits:
            questions.append({"id": f"st-phone-{s['id']}", "kind": "phone", "q": f"What is the phone number of the {s['name']} fire station?", "station": s["name"], "expect_text": digits})
        else:
            questions.append({"id": f"st-phone-{s['id']}", "kind": "nophone", "q": f"What is the phone number of the {s['name']} fire station?", "station": s["name"]})
    for s in picked[4:7]:
        questions.append({"id": f"st-address-{s['id']}", "kind": "address", "q": f"What is the address of the {s['name']} fire station?", "station": s["name"], "expect_text": s["address"].split(",")[0].strip().lower()})
    for s in picked[7:10]:
        questions.append({"id": f"st-type-{s['id']}", "kind": "type", "q": f"What type of station is the {s['name']} fire station: paid, volunteer or something else?", "station": s["name"], "expect_text": s["type"].lower()})
    authorities = {}
    for s in stations:
        authorities.setdefault(s["authority"], []).append(s["name"])
    candidates = sorted(a for a, names in authorities.items() if 4 <= len(names) <= 12)
    for authority in rng.sample(candidates, 6):
        in_area = [s for s in stations if s["authority"] == authority]
        labels = sorted({value for s in in_area for value in (s["authority"], s["district"], s["region"])})
        questions.append({"id": f"st-area-{re.sub('[^a-z]+', '-', authority.lower()).strip('-')}", "kind": "area", "q": f"Which fire stations are in the {authority} area?", "area": authority, "names": authorities[authority], "labels": labels})
    for town in NEAREST:
        s = by_name[town]
        questions.append({"id": f"st-near-{s['id']}", "kind": "nearest", "q": f"Where is the nearest fire station to {town}?", "station": town})
    return questions


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--directory", default=str(DEFAULT_DIRECTORY))
    parser.add_argument("--out", default=str(HERE / "station_questions.json"))
    args = parser.parse_args(argv)
    stations = parse(Path(args.directory).read_text(encoding="utf-8"))
    questions = build(stations)
    payload = {
        "_comment": "Questions about the FENZ fire station directory, generated by make_station_questions.py (seed %d). Each question carries what the answer is checked against." % SEED,
        "questions": questions,
    }
    Path(args.out).write_text(json.dumps(payload, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    kinds = {}
    for q in questions:
        kinds[q["kind"]] = kinds.get(q["kind"], 0) + 1
    print(f"{len(questions)} questions: {kinds}")


if __name__ == "__main__":
    main()
