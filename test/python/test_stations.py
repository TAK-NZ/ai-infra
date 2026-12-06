import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(ROOT, "agent"))
from relay_agent import stations  # noqa: E402

DIRECTORY = os.path.join(ROOT, "agent", "data", "fire_stations.txt")

SMALL = """FENZ Fire Stations - header lines that are not records
Fire Station: Kaiwaka (1278)
Type: Volunteer
Address: 10 Gibbons Road, Kaiwaka
Territorial Authority: Kaipara District
FENZ District: Northland, Region: Te Hiku
Phone: 09 431 2290
Coordinates: lat=-36.1700, lon=174.4400
Fire Station: Kawakawa Bay (1444)
Type: Volunteer
Address: 6 Banks Road, Kawakawa Bay
Territorial Authority: Auckland
FENZ District: Counties Manukau, Region: Te Hiku
Phone: 09 372 8473
Coordinates: lat=-36.9500, lon=175.1700
Fire Station: Queenstown (3776)
Type: Volunteer
Address: 3 Isle Street, Queenstown
Territorial Authority: Queenstown-Lakes District
FENZ District: Otago, Region: Te Kei
Phone: 03 442 7666
Coordinates: lat=-45.0296, lon=168.6585
Fire Station: Frankton (3777)
Type: Volunteer
Address: 54 Douglas Street, Frankton
Territorial Authority: Queenstown-Lakes District
FENZ District: Otago, Region: Te Kei
Phone: 03 442 3072
Coordinates: lat=-45.0200, lon=168.7400
Fire Station: Dunedin (3621)
Type: Paid
Address: 1 Castle Street, North Dunedin
Territorial Authority: Dunedin City
FENZ District: Otago, Region: Te Kei
Phone: 03 477 3101
Coordinates: lat=-45.8600, lon=170.5100
Fire Station: Broken (9999)
Type: Rural
Address: nowhere
Coordinates: not a position
"""


class ParseTest(unittest.TestCase):
    def test_reads_the_records_and_skips_header_text_and_records_without_a_position(self):
        parsed = stations.parse(SMALL)
        self.assertEqual([s.name for s in parsed], ["Kaiwaka", "Kawakawa Bay", "Queenstown", "Frankton", "Dunedin"])
        queenstown = parsed[2]
        self.assertEqual((queenstown.number, queenstown.station_type, queenstown.authority, queenstown.district, queenstown.region), ("3776", "Volunteer", "Queenstown-Lakes District", "Otago", "Te Kei"))
        self.assertEqual((queenstown.lat, queenstown.lon, queenstown.phone, queenstown.locality), (-45.0296, 168.6585, "03 442 7666", "Queenstown"))
        self.assertTrue(queenstown.raw.startswith("Fire Station: Queenstown (3776)") and queenstown.raw.endswith("lon=168.6585"))

    def test_normalize_drops_macrons_case_and_punctuation(self):
        self.assertEqual(stations.normalize("Whangārei"), "whangarei")
        self.assertEqual(stations.normalize("Arthur's  Pass"), "arthur s pass")
        self.assertEqual(stations.strip_noise("The Queenstown Fire Station"), "queenstown")


class LookupTest(unittest.TestCase):
    def setUp(self):
        self.directory = stations.StationDirectory(stations.parse(SMALL))

    def test_an_exact_name_returns_the_record_text_unchanged(self):
        answer = self.directory.lookup(name="Queenstown")
        self.assertEqual(answer, self.directory.stations[2].raw)
        self.assertEqual(self.directory.lookup(name="the queenstown fire station"), answer)
        self.assertEqual(self.directory.lookup(name="QUEENSTOWN"), answer)

    def test_similar_names_do_not_get_mixed_up(self):
        self.assertIn("Fire Station: Kaiwaka (1278)", self.directory.lookup(name="Kaiwaka"))
        self.assertNotIn("Kawakawa", self.directory.lookup(name="Kaiwaka"))
        self.assertIn("Fire Station: Kawakawa Bay (1444)", self.directory.lookup(name="Kawakawa Bay"))

    def test_a_misspelling_lists_the_closest_names_and_says_so(self):
        answer = self.directory.lookup(name="Queenstwon")
        self.assertIn("No station is named 'Queenstwon'", answer)
        self.assertIn("Queenstown (3776)", answer)

    def test_a_name_that_is_part_of_a_station_name_or_a_town_is_listed_as_partial(self):
        answer = self.directory.lookup(name="Bay")
        self.assertIn("Kawakawa Bay", answer)
        self.assertIn("No station is named exactly 'Bay'", answer)
        self.assertIn("Dunedin (3621)", self.directory.lookup(name="North Dunedin"))

    def test_an_unknown_name_says_so_and_points_to_find_place(self):
        answer = self.directory.lookup(name="Atlantis")
        self.assertIn("No fire station matches 'Atlantis'", answer)
        self.assertIn("find_place", answer)

    def test_an_area_lists_the_stations_of_a_territorial_authority_a_district_or_a_region(self):
        for area in ("Queenstown-Lakes District", "Queenstown Lakes", "queenstown-lakes"):
            answer = self.directory.lookup(area=area)
            self.assertIn("2 fire stations", answer, area)
            self.assertIn("Frankton (3777)", answer)
            self.assertNotIn("Dunedin", answer)
        self.assertIn("3 fire stations", self.directory.lookup(area="Otago"))
        self.assertIn("3 fire stations", self.directory.lookup(area="Te Kei"))

    def test_an_area_with_a_type_and_a_type_alone(self):
        answer = self.directory.lookup(area="Otago", station_type="paid")
        self.assertEqual(answer, self.directory.stations[4].raw)
        self.assertEqual(self.directory.lookup(station_type="Paid"), self.directory.stations[4].raw)
        self.assertIn("The types are", self.directory.lookup(station_type="Hovercraft"))

    def test_an_area_without_stations_explains_what_to_give(self):
        self.assertIn("No fire station is in the area 'Narnia'", self.directory.lookup(area="Narnia"))

    def test_the_nearest_stations_to_a_position_with_distances(self):
        answer = self.directory.lookup(lat="-45.03", lon="168.66")
        lines = [line for line in answer.splitlines() if line.startswith("Distance:")]
        self.assertTrue(answer.startswith("The 5 nearest stations"))
        self.assertTrue(lines[0].startswith("Distance: 0.1 km"), lines[0])  # the test point is about 120 m from the station
        distances = [float(line.split()[1]) for line in lines]
        self.assertEqual(distances, sorted(distances))
        self.assertIn("Fire Station: Queenstown (3776)", answer.split("Distance:")[0])

    def test_input_that_cannot_be_used_is_reported(self):
        self.assertIn("give a station name", self.directory.lookup())
        self.assertIn("must both be numbers", self.directory.lookup(lat="-45"))
        self.assertIn("must both be numbers", self.directory.lookup(lat="north", lon="168"))
        self.assertIn("must both be numbers", self.directory.lookup(lat="95", lon="168"))

    def test_a_long_list_is_cut_and_says_how_to_narrow_it(self):
        many = "".join(
            f"Fire Station: Town{n} ({n})\nType: Rural\nAddress: 1 Road, Town{n}\nTerritorial Authority: Big District\nFENZ District: Otago, Region: Te Kei\nPhone: 03 000 {n:04d}\nCoordinates: lat=-45.{n:02d}, lon=170.{n:02d}\n"
            for n in range(1, 61)
        )
        answer = stations.StationDirectory(stations.parse(many)).lookup(area="Big District")
        self.assertIn("60 fire stations (showing the first 40 by name", answer)
        self.assertEqual(sum(1 for line in answer.splitlines() if line.startswith("- ")), 40)


@unittest.skipUnless(os.path.exists(DIRECTORY), "agent/data/fire_stations.txt is not in this checkout")
class RealDirectoryTest(unittest.TestCase):
    """The shipped directory: 660 stations, and the stations a search of the knowledge base missed."""

    @classmethod
    def setUpClass(cls):
        cls.directory = stations.StationDirectory.load(DIRECTORY)

    def test_every_record_is_read_with_a_unique_name_and_a_position(self):
        self.assertEqual(len(self.directory.stations), 660)
        self.assertEqual(len({s.name for s in self.directory.stations}), 660)
        # New Zealand reaches both sides of the 180th meridian: the Chatham Islands station has longitude -176.56
        self.assertTrue(all(-48 < s.lat < -33 and (165 < s.lon < 180 or -180 < s.lon < -175) for s in self.directory.stations))

    def test_the_stations_the_knowledge_base_search_missed_are_found_by_name(self):
        for name, number in (("Invercargill", "3821"), ("Waimate", "3588"), ("National Park", "2328"), ("Kaiwaka", "1278"), ("Koitiata", "2396")):
            answer = self.directory.lookup(name=name)
            self.assertTrue(answer.startswith(f"Fire Station: {name} ({number})"), answer[:80])
            self.assertIn("Coordinates: lat=", answer)
        self.assertIn("lat=-46.410438659, lon=168.356445843", self.directory.lookup(name="Invercargill fire station"))

    def test_no_record_carries_the_text_null_for_a_missing_phone_number(self):
        # The source layer has an empty value for 111 stations; an export had written the word null for 12 of them, which a model would read out as a number
        self.assertNotIn("null", open(DIRECTORY, encoding="utf-8").read().lower())
        self.assertEqual(sum(1 for s in self.directory.stations if not s.phone), 111)
        self.assertNotIn("null", self.directory.lookup(name="Ruatahuna").lower())

    def test_the_answer_for_every_station_is_its_own_record(self):
        for s in self.directory.stations:
            self.assertEqual(self.directory.lookup(name=s.name), s.raw, s.name)

    def test_distances_work_across_the_180th_meridian(self):
        # 5.44 degrees of longitude at latitude 43.95 south: 5.44 * 111.19 km * cos(43.95 degrees) = 435 km (the short way, across the meridian)
        self.assertAlmostEqual(stations.distance_km(-43.95, -176.56, -43.95, 178.0), 435, delta=2)
        near = self.directory.lookup(lat="-43.95", lon="-176.5")
        self.assertIn("Fire Station: Chatham Islands (2788)", near.split("Distance:")[0])

    def test_the_station_of_a_town_is_the_nearest_to_the_town(self):
        queenstown = self.directory.lookup(name="Queenstown")
        self.assertIn("Queenstown-Lakes District", queenstown)
        near = self.directory.lookup(lat="-45.0296442599999", lon="168.658485959")
        self.assertIn("Fire Station: Queenstown (3776)", near.split("Distance:")[0])


class LoadTest(unittest.TestCase):
    def test_a_missing_file_gives_none_so_the_tool_can_say_so(self):
        self.assertIsNone(stations.load_directory("/nonexistent/fire_stations.txt"))

    def test_a_file_without_records_gives_none(self):
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as handle:
            handle.write("nothing here\n")
        try:
            self.assertIsNone(stations.load_directory(handle.name))
        finally:
            os.unlink(handle.name)


if __name__ == "__main__":
    unittest.main()
