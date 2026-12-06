#!/usr/bin/env python3
"""Write agent/data/gazetteer.csv.gz: the slim copy of the LINZ NZ Gazetteer that the find_place_name tool reads.
The input is gaz_csv.csv, the file the knowledge base holds (nema-cdem/gaz_csv.csv in the document bucket of the Bedrock stack, 42 columns). Only six columns are kept:
name, status, feature type, land district, latitude, longitude. Rows without a point are dropped. The output is sorted by name id, so the same input gives the same bytes.
  python3 scripts/bedrock/make-gazetteer-data.py gaz_csv.csv [--out agent/data/gazetteer.csv.gz]
Data: Toitū Te Whenua Land Information New Zealand, NZ Place Names (NZGB), LINZ Data Service, CC BY 4.0.
"""
import argparse
import csv
import gzip
import io
from pathlib import Path
KEEP = ("name", "status", "feat_type", "land_district", "crd_latitude", "crd_longitude")
HEADER = ("name", "status", "feature_type", "land_district", "lat", "lon")
DEFAULT_OUT = Path(__file__).resolve().parents[2] / "agent" / "data" / "gazetteer.csv.gz"
def slim(source: Path) -> list[list[str]]:
    rows = []
    with open(source, encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            try:
                lat, lon = float(row["crd_latitude"]), float(row["crd_longitude"])
            except (TypeError, ValueError):
                continue
            if not row["name"].strip() or abs(lat) > 90 or abs(lon) > 180:
                continue
            rows.append((int(row["name_id"]), [row["name"].strip(), row["status"].strip(), row["feat_type"].strip(), row["land_district"].strip(), f"{lat:.6f}".rstrip("0").rstrip("."), f"{lon:.6f}".rstrip("0").rstrip(".")]))
    rows.sort(key=lambda item: item[0])
    return [values for _, values in rows]
def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", help="gaz_csv.csv")
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    args = parser.parse_args(argv)
    rows = slim(Path(args.source))
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(HEADER)
    writer.writerows(rows)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "wb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=9) as packed:  # no name, no time: the same bytes every run
        packed.write(buffer.getvalue().encode("utf-8"))
    print(f"{len(rows)} places, {out.stat().st_size} bytes -> {out}")
if __name__ == "__main__":
    main()
