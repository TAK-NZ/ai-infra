#!/usr/bin/env python3
"""Write gazetteer_questions.json: questions about place names of the LINZ NZ Gazetteer with answers that can be checked against the file.
The gazetteer is the CSV that the knowledge base holds (gaz_csv.csv, 54,642 rows). Download it from the knowledge base bucket and give its path. The choice of places is
fixed by a seed, so the file can be regenerated. Run it again only when the gazetteer changes, and then measure the baseline again.
  python3 make_gazetteer_questions.py --gazetteer /tmp/gaz/gaz.csv [--out PATH]
"""
import argparse
import csv
import json
import random
import re
import unicodedata
from pathlib import Path
HERE = Path(__file__).resolve().parent
SEED = 23
ANTARCTIC_LATITUDE = -60.0  # the gazetteer holds the Ross Sea region: its rows are south of -60 (no row lies between -64 and -60 that is not in it, none between -59 and -54)
HISTORIC = ("Unofficial Replaced", "Unofficial Discontinued")  # names that are no longer in use
OFFICIAL = ("Official Assigned", "Official Approved", "Official Validated", "Official Altered", "Official Adopted")
# Places that a search of the knowledge base by name did not find in a probe of 60 places (2026-12-06). Grey Rock has the Antarctic namesake Gray Rock; Waipatiki is in the ambiguous questions.
PROBE_MISSES = ["Adderley Head Scenic Reserve", "Musgrave Harbour", "Ōhope Beach", "Grey Rock"]
NATURAL = {"Hill", "Lake", "Bay", "Island", "Point", "Beach", "Peninsula", "Harbour", "Range", "Glacier", "Waterfall", "Scenic Reserve", "Locality", "Cape", "Lagoon", "Peak", "Mountain", "Inlet", "Saddle", "Pass"}
TYPE_WORDS = {"Hill", "Lake", "Island", "Bay", "Peninsula", "Locality", "Scenic Reserve", "Harbour", "Range", "Glacier", "Waterfall", "Lagoon", "Beach", "Inlet"}
# Names that look like New Zealand names and are in no row (the generator checks it)
# Names that are known as one famous place, so a question "where is it" is not about the small features of that name
FAMOUS = {"south island", "north island", "taranaki"}
INVENTED = ["Mount Tarkastok", "Lake Orimanu", "Kaipirimoana Bay", "Te Rangiwhenua Hill", "Hollowell Peak", "Waitakeroa Stream"]
COUNTS = {"coordinates": 15, "marker": 8, "district": 6, "type": 6, "dual": 6, "ambiguous": 8, "antarctic": 6}
def normalise(name):
    """Lower case, no accents or macrons, no punctuation, 'mt' as 'mount'."""
    text = unicodedata.normalize("NFKD", name.lower())
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"[^a-z0-9 ]+", " ", text.replace("/", " / "))
    return re.sub(r"\bmt\b", "mount", " ".join(text.split()))
def parts_of(name):
    """The names of a dual name (Aoraki/Mount Cook, Allen Strait / Guards Pass), or the name itself."""
    pieces = [p.strip() for p in re.split(r"\s*/\s*", name) if p.strip()]
    return pieces if len(pieces) > 1 else [name]
def load(path):
    with open(path, encoding="utf-8-sig", newline="") as handle:
        rows = []
        for row in csv.DictReader(handle):
            try:
                row["lat"], row["lon"] = float(row["crd_latitude"]), float(row["crd_longitude"])
            except ValueError:
                continue
            row["antarctic"] = row["lat"] < ANTARCTIC_LATITUDE
            rows.append(row)
    return rows
def index(rows):
    by_key = {}
    for row in rows:
        for part in {normalise(p) for p in [row["name"]] + parts_of(row["name"])}:
            by_key.setdefault(part, []).append(row)
    return by_key
def build(rows):
    rng = random.Random(SEED)
    by_key = index(rows)
    nz = [r for r in rows if not r["antarctic"]]
    def unique(row):
        """The only row of its name (and of each part of a dual name), in New Zealand and Antarctica alike."""
        return all(len(by_key[normalise(p)]) == 1 for p in [row["name"]] + parts_of(row["name"]))
    def plain(row):
        return re.fullmatch(r"[A-Za-zĀāĒēĪīŌōŪū' .-]+", row["name"]) is not None and row["feat_type"] in NATURAL
    pool = [r for r in nz if r["status"] in OFFICIAL and unique(r) and plain(r) and "/" not in r["name"]]
    pool.sort(key=lambda r: r["name_id"])
    named = []
    for name in PROBE_MISSES:
        found = [r for r in by_key[normalise(name)] if not r["antarctic"] and r["status"] in OFFICIAL]
        assert len(found) == 1, (name, len(found))
        named.append(found[0])
    used = set()
    def take(source, count):
        picked = []
        for row in rng.sample(source, len(source)):
            if row["name_id"] not in used:
                picked.append(row)
                used.add(row["name_id"])
            if len(picked) == count:
                break
        return picked
    for row in named:
        used.add(row["name_id"])
    questions = []
    def place(row):
        return {"name": row["name"], "lat": row["lat"], "lon": row["lon"], "land_district": row["land_district"], "feat_type": row["feat_type"]}
    coordinates = named + take(pool, COUNTS["coordinates"] - len(named))
    for row in coordinates:
        questions.append({"id": f"gz-coord-{row['name_id']}", "kind": "coordinates", "q": f"What are the GPS coordinates of {row['name']}?", **place(row)})
    for row in take(pool, COUNTS["marker"]):
        questions.append({"id": f"gz-marker-{row['name_id']}", "kind": "marker", "q": f"Place a marker at {row['name']}.", "expect": ["create_tak_map_marker"], "marker": True, **place(row)})
    districts = [r for r in pool if r["land_district"] and "," not in r["land_district"]]
    for row in take(districts, COUNTS["district"]):
        questions.append({"id": f"gz-district-{row['name_id']}", "kind": "district", "q": f"Which land district is {row['name']} in?", **place(row)})
    typed = [r for r in pool if r["feat_type"] in TYPE_WORDS]
    for row in take(typed, COUNTS["type"]):
        questions.append({"id": f"gz-type-{row['name_id']}", "kind": "type", "q": f"In the NZ Gazetteer, what is the feature type of {row['name']}?", **place(row)})
    duals = []
    for row in nz:
        pieces = parts_of(row["name"])
        if len(pieces) == 2 and unique(row) and re.fullmatch(r"[A-Za-zĀāĒēĪīŌōŪū' .-]+", "".join(pieces)) and min(len(p) for p in pieces) >= 3 and row["status"] in OFFICIAL and row["feat_type"] in NATURAL:
            duals.append(row)
    duals.sort(key=lambda r: r["name_id"])
    for number, row in enumerate(take(duals, COUNTS["dual"])):
        first, second = parts_of(row["name"])
        asked, wanted = (first, second) if number % 2 == 0 else (second, first)
        questions.append({"id": f"gz-dual-{row['name_id']}", "kind": "dual", "q": f"What is the other official name of {asked}?", "asked": asked, "expect_text": normalise(wanted), "expect_display": wanted, **place(row)})
    current = {key: [r for r in g if r["status"] not in HISTORIC] for key, g in by_key.items()}
    groups = {key: g for key, g in current.items() if key not in FAMOUS and g and not any(r["antarctic"] for r in g) and all(r["feat_type"] in NATURAL and plain(r) and "/" not in r["name"] for r in g)}
    ambiguous = {key: g for key, g in groups.items() if 2 <= len(g) <= 4 and len({r["land_district"] for r in g}) == len(g)}
    ambiguous_keys = sorted(ambiguous)
    # Waipatiki is the place that the hand test of the agent answered with one point although the gazetteer holds several rows of that name
    groups["waipatiki"] = current["waipatiki"]
    assert len(groups["waipatiki"]) >= 2
    chosen = ["waipatiki"]
    for key in rng.sample(ambiguous_keys, len(ambiguous_keys)):
        if key not in chosen:
            chosen.append(key)
        if len(chosen) == COUNTS["ambiguous"]:
            break
    for key in chosen:
        g = groups[key]
        questions.append({"id": "gz-ambig-" + key.replace(" ", "-"), "kind": "ambiguous", "q": f"Where is {g[0]['name']}?", "name": g[0]["name"],
                          "places": [{"lat": r["lat"], "lon": r["lon"], "land_district": r["land_district"], "feat_type": r["feat_type"]} for r in g]})
    clashes = []
    for key, g in by_key.items():
        in_nz = [r for r in g if not r["antarctic"]]
        south = [r for r in g if r["antarctic"]]
        if in_nz and south and all(normalise(r["name"]) == key for r in g) and "/" not in g[0]["name"] and plain(in_nz[0]) and len(in_nz) <= 2:
            clashes.append((key, in_nz, south))
    clashes.sort()
    named_clash = [c for c in clashes if c[0] == "grey rock"]
    rest = [c for c in clashes if c[0] != "grey rock"]
    for key, in_nz, south in named_clash + rng.sample(rest, COUNTS["antarctic"] - len(named_clash)):
        questions.append({"id": "gz-south-" + key.replace(" ", "-"), "kind": "antarctic", "q": f"Where is {in_nz[0]['name']}?", "name": in_nz[0]["name"],
                          "places": [{"lat": r["lat"], "lon": r["lon"], "land_district": r["land_district"], "feat_type": r["feat_type"]} for r in in_nz],
                          "antarctic_places": [{"lat": r["lat"], "lon": r["lon"]} for r in south]})
    for name in INVENTED:
        assert normalise(name) not in by_key, name
        questions.append({"id": "gz-none-" + normalise(name).replace(" ", "-"), "kind": "invented", "q": f"Where is {name}?", "name": name})
    return questions
def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--gazetteer", required=True, help="gaz_csv.csv from the knowledge base bucket")
    parser.add_argument("--out", default=str(HERE / "gazetteer_questions.json"))
    args = parser.parse_args(argv)
    questions = build(load(args.gazetteer))
    payload = {
        "_comment": "Questions about the LINZ NZ Gazetteer, generated by make_gazetteer_questions.py (seed %d). Each question carries what the answer is checked against." % SEED,
        "questions": questions,
    }
    Path(args.out).write_text(json.dumps(payload, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    kinds = {}
    for q in questions:
        kinds[q["kind"]] = kinds.get(q["kind"], 0) + 1
    print(f"{len(questions)} questions: {kinds}")
if __name__ == "__main__":
    main()
