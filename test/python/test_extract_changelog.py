import os
import subprocess
import tempfile
import unittest
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPT = os.path.join(ROOT, "scripts", "github", "extract-changelog.sh")
CHANGELOG = """# CHANGELOG
## Version History
### v1.0.30 - 2026-12-09
#### The thirtieth
- :tada: thirty
### v1.0.3 - 2026-12-06

#### A heading inside the section
- :bug: first line
- :rocket: second line

### v1.0.2 - 2026-12-05
- :pencil2: older
### v1.0.1
### v1.0.0 - 2026-12-01
- :tada: the last section of the file
"""
class ExtractChangelogTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = os.path.join(self.directory.name, "CHANGELOG.md")
        with open(self.path, "w", encoding="utf-8") as handle:
            handle.write(CHANGELOG)
    def run_script(self, *args):
        return subprocess.run([SCRIPT, *args], capture_output=True, text=True, check=False)
    def test_prints_the_body_of_the_section_without_its_heading_and_outer_blank_lines(self):
        result = self.run_script("v1.0.3", self.path)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "#### A heading inside the section\n- :bug: first line\n- :rocket: second line\n")
    def test_a_section_ends_at_the_next_heading_and_the_last_section_ends_at_the_end_of_the_file(self):
        self.assertEqual(self.run_script("v1.0.2", self.path).stdout, "- :pencil2: older\n")
        self.assertEqual(self.run_script("v1.0.0", self.path).stdout, "- :tada: the last section of the file\n")
    def test_a_tag_is_not_found_by_a_longer_tag_that_starts_with_it(self):
        self.assertEqual(self.run_script("v1.0.3", self.path).stdout.count("thirty"), 0)
        self.assertEqual(self.run_script("v1.0.30", self.path).stdout, "#### The thirtieth\n- :tada: thirty\n")
        self.assertEqual(self.run_script("v1.0", self.path).returncode, 1)
    def test_a_missing_or_empty_section_exits_with_1_and_prints_nothing(self):
        for tag in ("v9.9.9", "v1.0.1"):
            result = self.run_script(tag, self.path)
            self.assertEqual((result.returncode, result.stdout), (1, ""), tag)
    def test_a_tag_with_regular_expression_characters_is_taken_literally(self):
        self.assertEqual(self.run_script("v1.0.", self.path).returncode, 1)
        self.assertEqual(self.run_script("v.*", self.path).returncode, 1)
    def test_bad_arguments_and_a_missing_file_exit_with_2(self):
        self.assertEqual(self.run_script().returncode, 2)
        self.assertEqual(self.run_script("v1.0.3", os.path.join(self.directory.name, "nothing.md")).returncode, 2)
    def test_the_real_changelog_has_a_body_for_the_current_version(self):
        with open(os.path.join(ROOT, "package.json"), encoding="utf-8") as handle:
            version = __import__("json").load(handle)["version"]
        result = self.run_script("v" + version, os.path.join(ROOT, "CHANGELOG.md"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(result.stdout.strip())
    def test_the_release_workflow_uses_the_script_and_the_build_workflows_run_on_the_arm_runner(self):
        with open(os.path.join(ROOT, ".github", "workflows", "release.yml"), encoding="utf-8") as handle:
            self.assertIn("scripts/github/extract-changelog.sh", handle.read())
        for name in ("demo-build.yml", "production-build.yml"):
            with open(os.path.join(ROOT, ".github", "workflows", name), encoding="utf-8") as handle:
                text = handle.read()
            self.assertIn("runs-on: ubuntu-24.04-arm", text, name)
            self.assertNotIn("setup-qemu-action", text, name)
if __name__ == "__main__":
    unittest.main()
