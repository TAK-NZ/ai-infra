import os
import stat
import subprocess
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPT = os.path.join(ROOT, "scripts", "github", "check-image-revision.sh")

# Fake aws: prints FAKE_PUSHED, or fails like ECR does when FAKE_MISSING is set, or with FAKE_ERROR
FAKE_AWS = """#!/bin/bash
if [ -n "${FAKE_MISSING:-}" ]; then
  echo "An error occurred (ImageNotFoundException) when calling the DescribeImages operation" >&2
  exit 254
fi
if [ -n "${FAKE_ERROR:-}" ]; then
  echo "An error occurred (AccessDeniedException) when calling the DescribeImages operation" >&2
  exit 254
fi
echo "${FAKE_PUSHED:?}"
"""

# Commit dates, one hour apart
T_OLD = "2026-12-06T01:00:00+00:00"
T_MID = "2026-12-06T02:00:00+00:00"
T_NEW = "2026-12-06T03:00:00+00:00"
PUSHED = "2026-12-06T02:30:00.717000+00:00"


class CheckImageRevisionTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.repo = os.path.join(self.directory.name, "repo")
        os.makedirs(self.repo)
        self.bin = os.path.join(self.directory.name, "bin")
        os.makedirs(self.bin)
        aws = os.path.join(self.bin, "aws")
        with open(aws, "w", encoding="utf-8") as handle:
            handle.write(FAKE_AWS)
        os.chmod(aws, os.stat(aws).st_mode | stat.S_IEXEC)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "t@example.nz")
        self.git("config", "user.name", "T")

    def git(self, *args, date=None):
        env = {**os.environ}
        if date:
            env["GIT_COMMITTER_DATE"] = date
            env["GIT_AUTHOR_DATE"] = date
        subprocess.run(["git", *args], cwd=self.repo, check=True, capture_output=True, env=env)

    def commit(self, path, content, date):
        full = os.path.join(self.repo, path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8") as handle:
            handle.write(content)
        self.git("add", path)
        self.git("commit", "-q", "-m", f"change {path}", date=date)

    def run_check(self, env=None, args=("tak-demo-artifacts", "bot-0.1.0-r2", "dev-test")):
        environment = {**os.environ, "PATH": self.bin + os.pathsep + os.environ["PATH"], **(env or {})}
        return subprocess.run(["bash", SCRIPT, *args], cwd=self.repo, capture_output=True, text=True, env=environment)

    def test_passes_when_the_image_is_newer_than_the_last_bot_change(self):
        self.commit("service/a.ts", "1", T_OLD)
        self.commit("docs/readme.md", "2", T_NEW)
        result = self.run_check({"FAKE_PUSHED": PUSHED})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("is newer than the last change", result.stdout)

    def test_fails_when_the_bot_code_changed_after_the_image_was_pushed(self):
        self.commit("service/a.ts", "1", T_OLD)
        self.commit("service/b.ts", "2", T_NEW)
        result = self.run_check({"FAKE_PUSHED": PUSHED})
        self.assertEqual(result.returncode, 1)
        self.assertIn("context.dev-test.bot.imageRevision", result.stderr)
        self.assertIn("change service/b.ts", result.stderr)

    def test_a_change_of_the_dockerfile_counts(self):
        self.commit("service/a.ts", "1", T_OLD)
        self.commit("docker/ai-infra/Dockerfile", "FROM x", T_NEW)
        result = self.run_check({"FAKE_PUSHED": PUSHED})
        self.assertEqual(result.returncode, 1)

    def test_changes_outside_the_image_do_not_count(self):
        self.commit("service/a.ts", "1", T_OLD)
        self.commit("agent/app.py", "2", T_NEW)
        self.commit("cdk.json", "{}", T_NEW)
        result = self.run_check({"FAKE_PUSHED": PUSHED})
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_a_missing_image_is_built_so_the_check_passes(self):
        self.commit("service/a.ts", "1", T_NEW)
        result = self.run_check({"FAKE_MISSING": "1"})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("will be built", result.stdout)

    def test_another_aws_error_stops_the_check(self):
        self.commit("service/a.ts", "1", T_OLD)
        result = self.run_check({"FAKE_ERROR": "1"})
        self.assertEqual(result.returncode, 2)
        self.assertIn("AccessDeniedException", result.stderr)

    def test_a_shallow_clone_cannot_be_checked(self):
        self.commit("service/a.ts", "1", T_OLD)
        self.commit("service/b.ts", "2", T_MID)
        shallow = os.path.join(self.directory.name, "shallow")
        subprocess.run(["git", "clone", "-q", "--depth", "1", f"file://{self.repo}", shallow], check=True, capture_output=True)
        environment = {**os.environ, "PATH": self.bin + os.pathsep + os.environ["PATH"], "FAKE_PUSHED": PUSHED}
        result = subprocess.run(["bash", SCRIPT, "r", "t", "prod"], cwd=shallow, capture_output=True, text=True, env=environment)
        self.assertEqual(result.returncode, 2)
        self.assertIn("shallow", result.stderr)

    def test_the_message_names_the_profile(self):
        self.commit("service/a.ts", "1", T_NEW)
        result = self.run_check({"FAKE_PUSHED": PUSHED}, args=("repo", "bot-0.1.0-r1", "prod"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("context.prod.bot.imageRevision", result.stderr)

    def test_needs_three_arguments(self):
        result = self.run_check(args=("only-one",))
        self.assertEqual(result.returncode, 2)
        self.assertIn("Usage", result.stderr)


if __name__ == "__main__":
    unittest.main()
