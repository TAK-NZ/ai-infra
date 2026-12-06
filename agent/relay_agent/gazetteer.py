"""The LINZ NZ Gazetteer as a lookup of place names.
The gazetteer (agent/data/gazetteer.csv.gz, the slim copy that scripts/bedrock/make-gazetteer-data.py writes from gaz_csv.csv) lists 54,642 names with a point, a feature type and
a land district. A search by meaning is the wrong tool for it: a name is cut into passages with other rows, many rows share a name (Coal Creek has 39) and a search ranks "Grey Rock"
and "Gray Rock" together. The lookup answers from the file itself and gives the numbers as they are written there, so no coordinate passes through a model before it reaches the user.
Data: Toitū Te Whenua Land Information New Zealand, NZ Place Names (NZGB), LINZ Data Service, licensed for reuse under the CC BY 4.0 licence.
"""
import csv
import difflib
import gzip
import io
from dataclasses import dataclass
from pathlib import Path
from typing import Optional
from .stations import normalize
DEFAULT_PATH = Path(__file__).resolve().parent.parent / "data" / "gazetteer.csv.gz"
MAX_LISTED = 8
NAME_CANDIDATES = 5
CLOSE_MATCH_CUTOFF = 0.8
CLOSE_LENGTH_SPREAD = 3
ANTARCTIC_LATITUDE = -60.0  # the gazetteer holds the Ross Sea region; no row lies between -60 and -54
HISTORIC = ("Unofficial Replaced", "Unofficial Discontinued")
SOURCE = "Source: NZ Gazetteer, Toitū Te Whenua Land Information New Zealand (LINZ Data Service, CC BY 4.0)."
@dataclass(frozen=True)
class Place:
    name: str
    status: str
    feature_type: str
    land_district: str
    lat: str
    lon: str
    @property
    def antarctic(self) -> bool:
        return float(self.lat) < ANTARCTIC_LATITUDE
    @property
    def rank(self) -> int:
        """Official names first, names no longer in use last."""
        if self.status.startswith("Official"):
            return 0
        return 2 if self.status in HISTORIC else 1
    @property
    def parts(self) -> list[str]:
        """The names of a dual name ('Aoraki/Mount Cook', 'Allen Strait / Guards Pass'), or the name itself."""
        pieces = [piece.strip() for piece in self.name.split("/") if piece.strip()]
        return pieces if len(pieces) > 1 else [self.name]
    def line(self) -> str:
        where = self.land_district or "no land district listed"
        return f"- {self.name}, {self.feature_type}, {where}, {self.status}, lat={self.lat}, lon={self.lon}"
    def record(self) -> str:
        return (f"Name: {self.name}\nStatus: {self.status}\nFeature type: {self.feature_type}\nLand district: {self.land_district or 'none listed'}\n"
                f"Coordinates: lat={self.lat}, lon={self.lon}")
def key_of(text: str) -> str:
    """The form in which names are compared: no case, accents or macrons, no punctuation, 'Mt' as 'Mount'."""
    return " ".join("mount" if word == "mt" else word for word in normalize(text).split())
def parse(text: str) -> list[Place]:
    places = []
    for row in csv.DictReader(io.StringIO(text, newline="")):
        try:
            float(row["lat"]), float(row["lon"])
        except (KeyError, TypeError, ValueError):
            continue  # a row without a position cannot be placed
        if not (row.get("name") or "").strip():
            continue
        places.append(Place(row["name"], row.get("status", ""), row.get("feature_type", ""), row.get("land_district", ""), row["lat"], row["lon"]))
    return places
class Gazetteer:
    def __init__(self, places: list[Place]):
        self.places = places
        self._exact: dict[str, list[Place]] = {}
        for place in places:
            for key in {key_of(piece) for piece in [place.name] + place.parts}:
                if key:
                    self._exact.setdefault(key, []).append(place)
        self._words = [(key, frozenset(key.split())) for key in self._exact]
        self._buckets: dict[str, list[str]] = {}
        for key in self._exact:
            self._buckets.setdefault(key[0], []).append(key)
    @staticmethod
    def load(path: Path = DEFAULT_PATH) -> "Gazetteer":
        with gzip.open(path, "rt", encoding="utf-8", newline="") as handle:
            return Gazetteer(parse(handle.read()))
    # --- matching
    def by_name(self, query: str) -> tuple[list[Place], str]:
        """(places, how): 'exact' (the name or a part of a dual name), 'partial' (the name has all the words of the query) or 'none'."""
        wanted = key_of(query)
        if not wanted:
            return [], "none"
        if wanted in self._exact:
            return self._exact[wanted], "exact"
        words = frozenset(wanted.split())
        found: dict[int, Place] = {}
        for key, key_words in self._words:
            if words <= key_words:
                for place in self._exact[key]:
                    found[id(place)] = place
        return list(found.values()), "partial" if found else "none"
    def close_names(self, query: str) -> list[Place]:
        """Places whose name is spelled almost like the query: same first letter and a similar length, so 55,000 names are not all compared."""
        wanted = key_of(query)
        if not wanted:
            return []
        candidates = [key for key in self._buckets.get(wanted[0], []) if abs(len(key) - len(wanted)) <= CLOSE_LENGTH_SPREAD]
        names = difflib.get_close_matches(wanted, candidates, n=NAME_CANDIDATES, cutoff=CLOSE_MATCH_CUTOFF)
        return [self._exact[name][0] for name in names]
    @staticmethod
    def _filter(places: list[Place], land_district: Optional[str], feature_type: Optional[str]) -> list[Place]:
        if land_district:
            wanted = set(normalize(land_district).split()) - {"land", "district"}
            places = [p for p in places if wanted and wanted <= set(normalize(p.land_district).split())]
        if feature_type:
            wanted_type = normalize(feature_type)
            places = [p for p in places if normalize(p.feature_type) == wanted_type] or [p for p in places if wanted_type and wanted_type in normalize(p.feature_type)]
        return places
    # --- the answer
    def lookup(self, name: Optional[str] = None, land_district: Optional[str] = None, feature_type: Optional[str] = None) -> str:
        name, land_district, feature_type = (value.strip() if value and value.strip() else None for value in (name, land_district, feature_type))
        if not name:
            return "Error: give the name of a place."
        matches, how = self.by_name(name)
        if not matches:
            close = self.close_names(name)
            if not close:
                return f"No place named '{name}' in the NZ Gazetteer, and no name is close to it. Do not guess a position. {SOURCE}"
            names = "\n".join(f"- {p.name}, {p.feature_type}, {p.land_district or 'no land district listed'}" for p in close)
            return f"No place named '{name}' in the NZ Gazetteer. Names that are close in spelling (no position given; call this tool again with the exact name):\n{names}\n{SOURCE}"
        narrowed = self._filter(matches, land_district, feature_type)
        if not narrowed:
            where = sorted({p.land_district or "no land district" for p in matches})
            return f"No place named '{name}' matches that land district or feature type. Places with that name are in: {', '.join(where)}. {SOURCE}"
        in_nz = [p for p in narrowed if not p.antarctic]
        south = [p for p in narrowed if p.antarctic]
        notes = []
        if in_nz:
            if south:
                notes.append(f"{len(south)} more place(s) with that name are in Antarctica (the Ross Sea region, south of -60) and are left out.")
            narrowed = in_nz
        else:
            notes.append("These places are in Antarctica (the Ross Sea region), not in New Zealand.")
        current = [p for p in narrowed if p.rank < 2]
        if current and len(current) < len(narrowed):
            notes.append(f"{len(narrowed) - len(current)} name(s) no longer in use (replaced or discontinued) are left out.")
            narrowed = current
        narrowed = sorted(narrowed, key=lambda p: (p.rank, p.name, p.land_district))
        if len(narrowed) == 1 and how == "exact":
            return "\n".join([narrowed[0].record(), *notes, SOURCE])
        shown = narrowed[:MAX_LISTED]
        if how == "partial":
            header = f"No place is named exactly '{name}'. {len(narrowed)} place(s) have those words in their name"
        else:
            header = f"{len(narrowed)} place(s) are named '{name}'" + (" (several places: tell the user about them, do not pick one)" if len(narrowed) > 1 else "")
        header += f" (official names first, showing the first {MAX_LISTED}; add land_district or feature_type to narrow it):" if len(narrowed) > len(shown) else " (official names first):"
        return "\n".join([header, *(p.line() for p in shown), *notes, SOURCE])
def load_gazetteer(path: Path = DEFAULT_PATH) -> Optional[Gazetteer]:
    """The gazetteer of the image, or None when the file is missing or unreadable (the tool then says so and the prompt falls back to the place search)."""
    try:
        gazetteer = Gazetteer.load(path)
    except (OSError, EOFError, gzip.BadGzipFile):
        return None
    return gazetteer if gazetteer.places else None
