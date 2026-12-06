import gzip
import os
import sys
import tempfile
import unittest
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(ROOT, "agent"))
from relay_agent import gazetteer  # noqa: E402
DATA = os.path.join(ROOT, "agent", "data", "gazetteer.csv.gz")
HEADER = "name,status,feature_type,land_district,lat,lon\n"
SMALL = HEADER + "\n".join([
    "Aoraki/Mount Cook,Official Altered,Hill,Canterbury,-43.595348,170.141926",
    "Aoraki/Mount Cook,Official Altered,Town,Canterbury,-43.735107,170.098209",
    "Mount Cook,Official Approved,Suburb,Wellington,-41.302583,174.774499",
    "Mount Cook,Unofficial Replaced,Hill,Canterbury,-43.595348,170.141926",
    "Allen Strait / Guards Pass,Official Approved,Strait,Marlborough,-40.9,173.8",
    "Kapiti Island,Unofficial Recorded,Island,Wellington,-40.848472,174.921556",
    "Waipātiki,Official Approved,Stream,Canterbury,-43.564518,172.742135",
    "Waipatiki,Unofficial Recorded,Locality,Hawke's Bay,-40.372963,176.28334",
    "Waipatiki,Unofficial Replaced,Locality,Hawke's Bay,-39.296763,176.973474",
    "Ōhope Beach,Official Approved,Beach,South Auckland,-37.962278,177.033694",
    "Ohope Beach,Unofficial Replaced,Locality,South Auckland,-37.971678,177.056951",
    "Grey Rock,Official Approved,Rock,Nelson,-40.931497,173.809861",
    "Gray Rock,Official Validated,Rock,,-74.68542,163.28323",
    "Bell Glacier,Official Approved,Glacier,Westland,-44.265583,168.849778",
    "Bell Glacier,Official Validated,Glacier,,-83.804404,167.397574",
    "Coal Creek,Official Approved,Stream,Nelson,-40.646778,172.512639",
    "Coal Creek,Official Assigned,Stream,Otago,-45.909785,170.389775",
    "Coal Creek,Unofficial Recorded,Stream,Otago,-45.215243,169.010711",
    "Coal Creek,Unofficial Recorded,Stream,Westland,-43.1,170.2",
    "Lake Manapouri,Unofficial Recorded,Lake,Southland,-45.513833,167.5085",
    "Broken Row,Official Approved,Hill,Otago,not a number,170.0",
    ",Official Approved,Hill,Otago,-40.0,170.0",
]) + "\n"
class Fixture(unittest.TestCase):
    def setUp(self):
        self.gaz = gazetteer.Gazetteer(gazetteer.parse(SMALL))
class ParseTest(Fixture):
    def test_rows_without_a_name_or_a_point_are_skipped(self):
        names = [p.name for p in self.gaz.places]
        self.assertEqual(len(names), 20)
        self.assertNotIn("Broken Row", names)
    def test_key_drops_case_macrons_punctuation_and_reads_mt_as_mount(self):
        self.assertEqual(gazetteer.key_of("Ōhope  Beach"), "ohope beach")
        self.assertEqual(gazetteer.key_of("Mt Cook"), "mount cook")
        self.assertEqual(gazetteer.key_of("Arthur's Pass"), "arthur s pass")
class LookupTest(Fixture):
    def test_one_exact_name_gives_the_record_with_the_numbers_as_written(self):
        answer = self.gaz.lookup(name="Kapiti Island")
        self.assertIn("Coordinates: lat=-40.848472, lon=174.921556", answer)
        self.assertIn("Land district: Wellington", answer)
        self.assertIn("Feature type: Island", answer)
        self.assertIn(gazetteer.SOURCE, answer)
    def test_case_macrons_and_mt_do_not_matter(self):
        self.assertEqual(self.gaz.lookup(name="KAPITI ISLAND"), self.gaz.lookup(name="Kapiti Island"))
        self.assertIn("Name: Ōhope Beach", self.gaz.lookup(name="ohope beach"))
        self.assertEqual(self.gaz.lookup(name="Mt Cook").split("\n")[1:], self.gaz.lookup(name="Mount Cook").split("\n")[1:])
    def test_a_dual_name_is_found_by_each_of_its_parts(self):
        for query in ("Allen Strait", "Guards Pass", "Allen Strait / Guards Pass"):
            self.assertIn("Name: Allen Strait / Guards Pass", self.gaz.lookup(name=query), query)
        self.assertIn("Aoraki/Mount Cook, Hill", self.gaz.lookup(name="Aoraki"))
    def test_a_name_of_several_places_lists_them_all_official_first_and_says_not_to_pick(self):
        answer = self.gaz.lookup(name="Waipatiki")
        self.assertIn("2 place(s) are named 'Waipatiki'", answer)
        self.assertIn("do not pick one", answer)
        self.assertLess(answer.index("Waipātiki, Stream, Canterbury"), answer.index("Waipatiki, Locality, Hawke's Bay"))
    def test_names_no_longer_in_use_are_left_out_when_a_current_name_exists_and_counted(self):
        answer = self.gaz.lookup(name="Mount Cook")
        self.assertIn("1 name(s) no longer in use", answer)
        self.assertNotIn("Unofficial Replaced", answer)
        single = self.gaz.lookup(name="Ohope Beach")
        self.assertIn("Name: Ōhope Beach", single)
        self.assertIn("1 name(s) no longer in use", single)
    def test_antarctic_rows_are_left_out_when_a_new_zealand_row_has_the_name_and_labelled_when_alone(self):
        grey = self.gaz.lookup(name="Grey Rock")
        self.assertIn("lat=-40.931497", grey)
        self.assertNotIn("-74", grey)
        bell = self.gaz.lookup(name="Bell Glacier")
        self.assertIn("lat=-44.265583", bell)
        self.assertNotIn("-83.8", bell)
        self.assertIn("1 more place(s) with that name are in Antarctica", bell)
        gray = self.gaz.lookup(name="Gray Rock")
        self.assertIn("lat=-74.68542", gray)
        self.assertIn("in Antarctica (the Ross Sea region), not in New Zealand", gray)
    def test_a_long_list_is_cut_and_the_filters_narrow_it(self):
        answer = self.gaz.lookup(name="Coal Creek")
        self.assertIn("4 place(s) are named 'Coal Creek'", answer)
        self.assertEqual(self.gaz.lookup(name="Coal Creek", land_district="Otago").count("- Coal Creek"), 2)
        self.assertIn("Name: Coal Creek", self.gaz.lookup(name="Coal Creek", land_district="Nelson land district"))
        self.assertIn("Name: Coal Creek", self.gaz.lookup(name="Coal Creek", land_district="Nelson"))
        self.assertIn("Name: Waipātiki", self.gaz.lookup(name="Waipatiki", feature_type="stream"))
    def test_a_filter_that_matches_nothing_names_where_the_places_are(self):
        answer = self.gaz.lookup(name="Coal Creek", land_district="Taranaki")
        self.assertIn("No place named 'Coal Creek' matches", answer)
        self.assertIn("Nelson, Otago, Westland", answer)
        self.assertNotIn("lat=", answer)
    def test_the_cut_is_eight(self):
        many = HEADER + "".join(f"Big Stream,Official Approved,Stream,Otago,-45.{n:02d},170.1\n" for n in range(12))
        answer = gazetteer.Gazetteer(gazetteer.parse(many)).lookup(name="Big Stream")
        self.assertIn("12 place(s) are named 'Big Stream'", answer)
        self.assertIn("showing the first 8", answer)
        self.assertEqual(answer.count("- Big Stream"), 8)
    def test_words_of_the_query_found_in_a_longer_name_are_listed_as_partial(self):
        answer = self.gaz.lookup(name="Manapouri")
        self.assertIn("No place is named exactly 'Manapouri'", answer)
        self.assertIn("Lake Manapouri", answer)
    def test_a_close_spelling_gives_names_and_no_position(self):
        answer = self.gaz.lookup(name="Kapity Island")
        self.assertIn("close in spelling", answer)
        self.assertIn("Kapiti Island, Island, Wellington", answer)
        self.assertNotIn("lat=", answer)
    def test_an_unknown_name_says_so_and_gives_no_position(self):
        answer = self.gaz.lookup(name="Mount Tarkastok")
        self.assertIn("No place named 'Mount Tarkastok'", answer)
        self.assertNotIn("lat=", answer)
    def test_an_empty_name_is_an_error(self):
        self.assertTrue(self.gaz.lookup(name="  ").startswith("Error:"))
        self.assertTrue(self.gaz.lookup().startswith("Error:"))
class LoadTest(unittest.TestCase):
    def test_a_missing_or_broken_file_gives_none_so_the_tool_can_say_so(self):
        self.assertIsNone(gazetteer.load_gazetteer("/nonexistent/gazetteer.csv.gz"))
        with tempfile.NamedTemporaryFile("wb", suffix=".csv.gz", delete=False) as handle:
            handle.write(b"not gzip")
        try:
            self.assertIsNone(gazetteer.load_gazetteer(handle.name))
        finally:
            os.unlink(handle.name)
    def test_a_file_without_rows_gives_none(self):
        with tempfile.NamedTemporaryFile("wb", suffix=".csv.gz", delete=False) as handle:
            handle.write(gzip.compress(HEADER.encode()))
        try:
            self.assertIsNone(gazetteer.load_gazetteer(handle.name))
        finally:
            os.unlink(handle.name)
class ImageDataTest(unittest.TestCase):
    """The file that the agent image carries."""
    @classmethod
    def setUpClass(cls):
        cls.gaz = gazetteer.load_gazetteer(DATA)
    def test_the_file_holds_the_whole_gazetteer(self):
        self.assertIsNotNone(self.gaz)
        self.assertEqual(len(self.gaz.places), 54642)
    def test_places_that_the_hand_test_got_wrong_are_answered_from_the_file(self):
        self.assertIn("lat=-40.848472, lon=174.921556", self.gaz.lookup(name="Kapiti Island"))
        self.assertIn("Land district: Southland", self.gaz.lookup(name="Lake Manapouri"))
        self.assertIn("lat=-40.931497, lon=173.809861", self.gaz.lookup(name="Grey Rock"))
        self.assertIn("Aoraki/Mount Cook", self.gaz.lookup(name="Aoraki"))
        self.assertIn("Port Nicholson", self.gaz.lookup(name="Wellington Harbour"))
        waipatiki = self.gaz.lookup(name="Waipātiki")
        self.assertIn("Canterbury", waipatiki)
        self.assertIn("Hawke's Bay", waipatiki)
    def test_no_new_zealand_name_is_found_in_antarctica_by_a_close_spelling_only_when_it_is_the_only_row(self):
        self.assertNotIn("-7", self.gaz.lookup(name="Grey Rock").split("Source:")[0])
        self.assertIn("Antarctica", self.gaz.lookup(name="Gray Rock"))
    def test_every_row_has_a_point_that_the_tool_can_print(self):
        for place in self.gaz.places[:: max(1, len(self.gaz.places) // 500)]:
            self.assertTrue(-90 <= float(place.lat) <= 90 and -180 <= float(place.lon) <= 180, place)
if __name__ == "__main__":
    unittest.main()
