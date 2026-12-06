import json
import os
import shlex
import stat
import subprocess
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPT = os.path.join(ROOT, "scripts", "deploy-test.sh")
CONTEXT_FILE = os.path.join(ROOT, "config", "examples", "test.cdk-context.json")

# Fake aws that answers sts get-caller-identity with the account in FAKE_ACCOUNT
FAKE_AWS = """#!/bin/bash
echo "${FAKE_ACCOUNT:?}"
"""


def run(*args, env=None, path_prefix=None):
    environment = {**os.environ, **(env or {})}
    if path_prefix:
        environment["PATH"] = path_prefix + os.pathsep + environment["PATH"]
    return subprocess.run(["bash", SCRIPT, *args], capture_output=True, text=True, env=environment)


def commands(result):
    """The printed commands, one list of arguments per step."""
    return [shlex.split(line) for line in result.stdout.splitlines() if line.startswith("npm ")]


def contexts(command):
    return {pair.split("=", 1)[0]: pair.split("=", 1)[1] for flag, pair in zip(command, command[1:]) if flag == "--context"}


class DeployTestScriptTest(unittest.TestCase):
    def setUp(self):
        with open(CONTEXT_FILE, encoding="utf-8") as handle:
            self.test_context = json.load(handle)["context"]["test"]

    def test_bot_command_carries_the_test_values_from_the_context_file(self):
        result = run("--dry-run", "bot")
        self.assertEqual(result.returncode, 0, result.stderr)
        [command] = commands(result)
        self.assertEqual(command[:5], ["npm", "run", "cdk", "deploy", "--"])
        self.assertEqual(command[5], "TAK-Demo-AiInfra")
        values = contexts(command)
        self.assertEqual(values["envType"], "dev-test")
        self.assertEqual(values["stackName"], self.test_context["stackName"])
        self.assertEqual(values["bedrockRegion"], self.test_context["bedrock"]["region"])
        self.assertEqual(values["bedrockAgentIds"], ",".join(self.test_context["bedrock"]["agentIds"]))
        self.assertEqual(values["bedrockKnowledgeBaseIds"], ",".join(self.test_context["bedrock"]["knowledgeBaseIds"]))
        self.assertEqual(values["bedrockAgentRuntimeIds"], ",".join(self.test_context["bedrock"]["agentRuntimeIds"]))
        self.assertEqual(values["tak-project"], "TAK on AWS")
        self.assertEqual(values["tak-region"], "us-west-2")
        self.assertEqual(values["provisionerEnabled"], "true")
        self.assertEqual(values["provisionerRevision"], "3")
        self.assertEqual(values["alarmEmail"], "admin@tak.nz")
        self.assertIn("--require-approval", command)

    def test_bedrock_command_names_the_bedrock_stack_and_has_no_bot_values(self):
        [command] = commands(run("--dry-run", "bedrock"))
        self.assertEqual(command[5], "TAK-Demo-AiInfraBedrock")
        values = contexts(command)
        self.assertEqual(values["bedrockStackEnabled"], "true")
        # Test runs the runtime, and a deploy without the switch would remove it
        self.assertEqual(values["agentRuntimeEnabled"], "true")
        for name in ("bedrockAgentIds", "bedrockKnowledgeBaseIds", "bedrockAgentRuntimeIds", "alarmEmail", "provisionerEnabled"):
            self.assertNotIn(name, values)

    def test_diff_runs_cdk_diff_without_the_approval_option(self):
        steps = commands(run("--dry-run", "--diff", "all"))
        self.assertEqual([step[3] for step in steps], ["diff", "diff"])
        for step in steps:
            self.assertNotIn("--require-approval", step)
            self.assertNotIn("never", step)
            self.assertNotIn("", step)
        bot = contexts(steps[1])
        self.assertEqual(bot["bedrockAgentIds"], ",".join(self.test_context["bedrock"]["agentIds"]))
        self.assertEqual(bot["alarmEmail"], "admin@tak.nz")

    def test_all_deploys_the_bedrock_stack_first(self):
        steps = commands(run("--dry-run", "all"))
        self.assertEqual([step[5] for step in steps], ["TAK-Demo-AiInfraBedrock", "TAK-Demo-AiInfra"])

    def test_environment_overrides_the_defaults(self):
        [command] = commands(run("--dry-run", "bot", env={"PROVISIONER_REVISION": "4", "ALARM_EMAIL": "ops@example.org", "TAK_REGION": "us-east-1"}))
        values = contexts(command)
        self.assertEqual(values["provisionerRevision"], "4")
        self.assertEqual(values["alarmEmail"], "ops@example.org")
        self.assertEqual(values["tak-region"], "us-east-1")

    def test_extra_arguments_after_the_separator_are_appended(self):
        [command] = commands(run("--dry-run", "bot", "--", "--profile", "test-profile"))
        self.assertEqual(command[-2:], ["--profile", "test-profile"])

    def test_rejects_a_missing_or_unknown_target(self):
        self.assertNotEqual(run("--dry-run").returncode, 0)
        result = run("--dry-run", "nope")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unknown argument", result.stderr)

    def test_refuses_another_account_and_deploys_nothing(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = os.path.join(directory, "aws")
            with open(fake, "w", encoding="utf-8") as handle:
                handle.write(FAKE_AWS)
            os.chmod(fake, os.stat(fake).st_mode | stat.S_IXUSR)
            result = run("bot", env={"FAKE_ACCOUNT": "648332710556"}, path_prefix=directory)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not the Test account 453572736517", result.stderr)
        self.assertEqual(commands(result), [])


if __name__ == "__main__":
    unittest.main()
