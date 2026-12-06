"""The FENZ fire station directory as a lookup.

The directory (agent/data/fire_stations.txt, 660 stations of 7 fields) is structured data with exact keys: a station name, a town, a territorial authority, a FENZ
district, a type. A search by meaning is the wrong tool for it. The knowledge base cuts the file into passages of 3 to 5 stations, splits records in two and ranks
similar names (Kaiwaka, Kawakawa Bay) against each other, so a search by name returned the complete entry of the station for about 7 of 10 stations. The lookup answers from the
file itself and returns the record text unchanged, so no number passes through a model before it reaches the user.
"""
import difflib
import math
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

DEFAULT_PATH = Path(__file__).resolve().parent.parent / "data" / "fire_stations.txt"
MAX_LISTED = 40
NEAREST_COUNT = 5
NAME_CANDIDATES = 5
CLOSE_MATCH_CUTOFF = 0.78
EARTH_RADIUS_KM = 6371.0088
NOISE_WORDS = {"fire", "station", "stations", "stn", "brigade", "the", "fenz"}
RECORD = re.compile(r"Fire Station: (.+?) \((\d+)\)")
COORDINATES = re.compile(r"Coordinates: lat=(-?\d+(?:\.\d+)?), lon=(-?\d+(?:\.\d+)?)")


def normalize(text: str) -> str:
    """Lower case, no accents or macrons, letters and digits only: 'Whangārei' and "Arthur's Pass" compare with their plain spelling."""
    plain = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").lower()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", plain).split())


def strip_noise(text: str) -> str:
    return " ".join(word for word in normalize(text).split() if word not in NOISE_WORDS)


@dataclass(frozen=True)
class Station:
    name: str
    number: str
    station_type: str
    address: str
    locality: str
    authority: str
    district: str
    region: str
    phone: str
    lat: float
    lon: float
    raw: str

    @property
    def keys(self) -> list[str]:
        return [normalize(value) for value in (self.authority, self.district, self.region, self.locality) if value]


def parse(text: str) -> list[Station]:
    stations = []
    for block in re.split(r"(?m)^(?=Fire Station: )", text):
        head = RECORD.match(block)
        if not head:
            continue
        fields = {}
        for line in block.strip().splitlines()[1:]:
            key, _, value = line.partition(":")
            fields[key.strip()] = value.strip()
        coordinates = COORDINATES.search(block)
        if coordinates is None:
            continue  # a record without a position cannot be placed or measured
        district, _, region = fields.get("FENZ District", "").partition(", Region:")
        address = fields.get("Address", "")
        stations.append(Station(
            name=head.group(1), number=head.group(2), station_type=fields.get("Type", ""), address=address, locality=address.rpartition(",")[2].strip() if "," in address else "",
            authority=fields.get("Territorial Authority", ""), district=district.strip(), region=region.strip(), phone=fields.get("Phone", ""),
            lat=float(coordinates.group(1)), lon=float(coordinates.group(2)), raw=block.strip(),
        ))
    return stations


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(math.sqrt(a))


def _number(value: Optional[str], limit: float) -> Optional[float]:
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    return number if abs(number) <= limit else None


class StationDirectory:
    def __init__(self, stations: list[Station]):
        self.stations = stations
        self._by_name = {strip_noise(s.name): s for s in stations}

    @staticmethod
    def load(path: Path = DEFAULT_PATH) -> "StationDirectory":
        return StationDirectory(parse(Path(path).read_text(encoding="utf-8")))

    # --- matching
    def by_name(self, query: str) -> tuple[list[Station], str]:
        """(stations, how): 'exact', 'partial' (the name has the words of the query, or the station is in that town) or 'close' (spelling)."""
        wanted = strip_noise(query)
        if not wanted:
            return [], "none"
        exact = self._by_name.get(wanted)
        if exact:
            return [exact], "exact"
        words = set(wanted.split())
        partial = [s for s in self.stations if words <= set(strip_noise(s.name).split()) or normalize(s.locality) == wanted]
        if partial:
            return partial, "partial"
        names = difflib.get_close_matches(wanted, list(self._by_name), n=NAME_CANDIDATES, cutoff=CLOSE_MATCH_CUTOFF)
        return [self._by_name[n] for n in names], "close"

    def in_area(self, area: str, candidates: list[Station]) -> list[Station]:
        wanted = set(normalize(area).split()) - {"district", "city", "region", "area", "council"}
        if not wanted:
            return []
        exact = normalize(area)
        keyed = [s for s in candidates if exact in s.keys]
        if keyed:
            return keyed
        return [s for s in candidates if any(wanted <= set(key.split()) for key in s.keys)]

    # --- the answer
    @staticmethod
    def _line(s: Station) -> str:
        return f"- {s.name} ({s.number}), {s.station_type}, {s.address}, {s.authority}, {s.district}, phone {s.phone}"

    def lookup(self, name: Optional[str] = None, area: Optional[str] = None, station_type: Optional[str] = None, lat: Optional[str] = None, lon: Optional[str] = None) -> str:
        name, area, station_type = (value.strip() if value and value.strip() else None for value in (name, area, station_type))
        latitude, longitude = _number(lat, 90), _number(lon, 180)
        if (lat not in (None, "") or lon not in (None, "")) and (latitude is None or longitude is None):
            return "Error: lat and lon must both be numbers (latitude -90 to 90, longitude -180 to 180)."
        if not (name or area or station_type or latitude is not None):
            return "Error: give a station name, an area, a station type, or lat and lon."
        pool = self.stations
        note = ""
        if station_type:
            wanted = normalize(station_type)
            pool = [s for s in pool if normalize(s.station_type) == wanted]
            if not pool:
                kinds = ", ".join(sorted({s.station_type for s in self.stations}))
                return f"No station type '{station_type}'. The types are: {kinds}."
        if name:
            found, how = self.by_name(name)
            found = [s for s in found if s in pool]
            if not found:
                return f"No fire station matches '{name}' in the directory, and no name is close to it. Try the town, or use find_place for the position of the place and call this again with lat and lon."
            if how == "exact" and not area:
                return found[0].raw
            if how == "close":
                note = f"No station is named '{name}'. The closest names are:\n"
            elif how == "partial":
                note = f"No station is named exactly '{name}'. Stations with that name in their name or in that town:\n"
            pool = found
        if area:
            matched = self.in_area(area, pool)
            if not matched:
                return f"No fire station is in the area '{area}'. Use a territorial authority (for example 'Queenstown-Lakes District'), a FENZ district (for example 'Canterbury'), a region or a town."
            pool = matched
        if latitude is not None and longitude is not None:
            ranked = sorted(pool, key=lambda s: distance_km(latitude, longitude, s.lat, s.lon))[:NEAREST_COUNT]
            lines = [f"The {len(ranked)} nearest stations to lat={latitude}, lon={longitude}:"]
            for s in ranked:
                lines.append(f"{s.raw}\nDistance: {distance_km(latitude, longitude, s.lat, s.lon):.1f} km (straight line)")
            return "\n".join(lines)
        if len(pool) == 1:
            return note + pool[0].raw
        shown = sorted(pool, key=lambda s: s.name)[:MAX_LISTED]
        more = len(pool) - len(shown)
        header = f"{len(pool)} fire stations" + (f" (showing the first {MAX_LISTED} by name; add area or type to narrow it)" if more > 0 else "") + ":"
        return note + header + "\n" + "\n".join(self._line(s) for s in shown)


def load_directory(path: Path = DEFAULT_PATH) -> Optional[StationDirectory]:
    """The directory of the image, or None when the file is missing or unreadable (the tool then says so and the prompt falls back to the knowledge base)."""
    try:
        directory = StationDirectory.load(path)
    except OSError:
        return None
    return directory if directory.stations else None
