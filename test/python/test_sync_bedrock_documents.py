import os
import stat
import subprocess
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPT = os.path.join(ROOT, "scripts", "sync-bedrock-documents.sh")

# Fake aws: logs its arguments, answers describe-stacks from the OUTPUTS_FILE lines "stack|key|value"
# (exit 255 for a stack that has no line, "None" for an output that is not listed) and
# start-ingestion-job with JOB-<knowledge base id>.
FAKE_AWS = r"""#!/bin/bash
echo "$*" >> "$AWS_LOG"
if [ "$1" = "cloudformation" ]; then
  stack=""; query=""
  while [ $# -gt 0 ]; do
    case "$1" in --stack-name) stack=$2 ;; --query) query=$2 ;; esac
    shift
  done
  key=${query#*\`}; key=${key%%\`*}
  if ! grep -q "^${stack}|" "$OUTPUTS_FILE"; then
    echo "Stack ${stack} does not exist" >&2
    exit 255
  fi
  line=$(grep -F "${stack}|${key}|" "$OUTPUTS_FILE" | head -1 || true)
  if [ -z "$line" ]; then echo "None"; else echo "${line#*|*|}"; fi
elif [ "$1" = "bedrock-agent" ] && [ "$2" = "start-ingestion-job" ]; then
  while [ $# -gt 0 ]; do
    if [ "$1" = "--knowledge-base-id" ]; then echo "JOB-$2"; fi
    shift
  done
fi
"""

BEDROCK_STACK = "TAK-Test-AiInfraBedrock"
OUTPUTS = [
    f"{BEDROCK_STACK}|BedrockDocumentsBucketName|docs-bucket",
    f"{BEDROCK_STACK}|BedrockKbNemaCdemId|KBNEMA0001",
    f"{BEDROCK_STACK}|BedrockKbNemaCdemDataSourceId|DSNEMA0001",
    f"{BEDROCK_STACK}|BedrockKbNzdfId|KBNZDF0001",
    f"{BEDROCK_STACK}|BedrockKbNzdfDataSourceId|DSNZDF0001",
    "TAK-Test-BaseInfra|S3TAKImagesArnOutput|arn:aws:s3:::images-bucket",
]


class SyncBedrockDocumentsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = self.tmp.name
        self.log = os.path.join(self.dir, "aws.log")
        self.outputs_file = os.path.join(self.dir, "outputs.txt")
        aws = os.path.join(self.dir, "aws")
        with open(aws, "w") as f:
            f.write(FAKE_AWS)
        os.chmod(aws, os.stat(aws).st_mode | stat.S_IXUSR)
        self.write_outputs(OUTPUTS)

    def write_outputs(self, lines):
        with open(self.outputs_file, "w") as f:
            f.write("\n".join(lines) + "\n")

    def run_script(self, *args):
        open(self.log, "w").close()
        env = dict(os.environ)
        env.update({
            "PATH": f"{self.dir}:{env.get('PATH', '')}",
            "AWS_LOG": self.log,
            "OUTPUTS_FILE": self.outputs_file,
        })
        result = subprocess.run(["bash", SCRIPT, *args], capture_output=True, text=True, env=env)
        with open(self.log) as f:
            calls = [line for line in f.read().split("\n") if line]
        return result, calls

    @staticmethod
    def writes(calls):
        return [c for c in calls if c.startswith("s3 sync") or "start-ingestion-job" in c]

    def test_dry_run_prints_the_commands_and_makes_no_write_call(self):
        result, calls = self.run_script("--dry-run", "Test", "--kb", "nema-cdem", "--source-region", "us-west-2")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.writes(calls), [])
        self.assertTrue(all(c.startswith("cloudformation describe-stacks") for c in calls), calls)
        self.assertIn(
            "aws s3 sync s3://images-bucket/bedrock-kb/nema-cdem/ s3://docs-bucket/bedrock-kb/nema-cdem/"
            " --source-region us-west-2 --region ap-southeast-2",
            result.stdout,
        )
        self.assertIn(
            "aws bedrock-agent start-ingestion-job --region ap-southeast-2"
            " --knowledge-base-id KBNEMA0001 --data-source-id DSNEMA0001",
            result.stdout,
        )

    def test_normal_run_syncs_each_kb_then_starts_ingestion(self):
        result, calls = self.run_script(
            "Test", "--kb", "nema-cdem", "--kb", "nzdf", "--source-region", "us-west-2", "--region", "ap-southeast-2")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.writes(calls), [
            "s3 sync s3://images-bucket/bedrock-kb/nema-cdem/ s3://docs-bucket/bedrock-kb/nema-cdem/"
            " --source-region us-west-2 --region ap-southeast-2",
            "s3 sync s3://images-bucket/bedrock-kb/nzdf/ s3://docs-bucket/bedrock-kb/nzdf/"
            " --source-region us-west-2 --region ap-southeast-2",
            "bedrock-agent start-ingestion-job --region ap-southeast-2 --knowledge-base-id KBNEMA0001"
            " --data-source-id DSNEMA0001 --query ingestionJob.ingestionJobId --output text",
            "bedrock-agent start-ingestion-job --region ap-southeast-2 --knowledge-base-id KBNZDF0001"
            " --data-source-id DSNZDF0001 --query ingestionJob.ingestionJobId --output text",
        ])
        self.assertIn("JOB-KBNEMA0001", result.stdout)
        self.assertIn("get-ingestion-job", result.stdout)

    def test_stack_is_read_in_the_given_region(self):
        _, calls = self.run_script("Test", "--kb", "nzdf", "--source-region", "us-west-2", "--region", "ap-southeast-6")
        self.assertTrue(
            all(f"--stack-name {BEDROCK_STACK} --region ap-southeast-6" in c for c in calls if BEDROCK_STACK in c), calls)
        self.assertTrue(any(BEDROCK_STACK in c for c in calls), calls)
        self.assertTrue(
            any("--stack-name TAK-Test-BaseInfra --region us-west-2" in c for c in calls), calls)

    def test_missing_kb_output_aborts_before_any_sync(self):
        self.write_outputs([o for o in OUTPUTS if "BedrockKbNzdfDataSourceId" not in o])
        result, calls = self.run_script(
            "Test", "--kb", "nema-cdem", "--kb", "nzdf", "--source-region", "us-west-2")
        self.assertEqual(result.returncode, 1)
        self.assertIn("BedrockKbNzdfDataSourceId", result.stdout)
        self.assertEqual(self.writes(calls), [])

    def test_missing_documents_bucket_output_aborts_before_any_sync(self):
        self.write_outputs([o for o in OUTPUTS if "BedrockDocumentsBucketName" not in o] + [f"{BEDROCK_STACK}|Other|x"])
        result, calls = self.run_script("Test", "--kb", "nema-cdem", "--source-region", "us-west-2")
        self.assertEqual(result.returncode, 1)
        self.assertIn("BedrockDocumentsBucketName", result.stdout)
        self.assertEqual(self.writes(calls), [])

    def test_missing_stack_aborts_before_any_sync(self):
        self.write_outputs(["TAK-Test-BaseInfra|S3TAKImagesArnOutput|arn:aws:s3:::images-bucket"])
        result, calls = self.run_script("Test", "--kb", "nema-cdem", "--source-region", "us-west-2")
        self.assertEqual(result.returncode, 1)
        self.assertIn(BEDROCK_STACK, result.stdout)
        self.assertIn("Deploy the Bedrock stack first", result.stdout)
        self.assertEqual(self.writes(calls), [])

    def test_no_kb_exits_before_any_aws_call(self):
        result, calls = self.run_script("Test", "--source-region", "us-west-2")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(calls, [])
        self.assertIn("Usage:", result.stdout)

    def test_invalid_kb_name_exits_before_any_aws_call(self):
        for name in ("Nema_Cdem", "-nzdf", "ab", "nzdf/../x"):
            result, calls = self.run_script("Test", "--kb", name, "--source-region", "us-west-2")
            self.assertEqual(result.returncode, 1, name)
            self.assertEqual(calls, [], name)
            self.assertIn("invalid knowledge base name", result.stdout)

    def test_missing_source_region_exits_before_any_aws_call(self):
        result, calls = self.run_script("Test", "--kb", "nzdf")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(calls, [])
        self.assertIn("--source-region", result.stdout)

    def test_no_arguments_prints_usage(self):
        result, calls = self.run_script()
        self.assertEqual(result.returncode, 1)
        self.assertEqual(calls, [])
        self.assertIn("Usage:", result.stdout)

    def test_source_bucket_skips_the_baseinfra_lookup(self):
        self.write_outputs([o for o in OUTPUTS if "BaseInfra" not in o])
        result, calls = self.run_script(
            "Test", "--kb", "nzdf", "--source-region", "us-west-2", "--source-bucket", "my-source")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(any("BaseInfra" in c for c in calls), calls)
        self.assertIn(
            "s3 sync s3://my-source/bedrock-kb/nzdf/ s3://docs-bucket/bedrock-kb/nzdf/"
            " --source-region us-west-2 --region ap-southeast-2",
            calls,
        )

    def test_images_bucket_output_is_the_fallback_source(self):
        self.write_outputs([o for o in OUTPUTS if "BaseInfra" not in o] + ["TAK-Test-BaseInfra|AppImagesBucketOutput|plain-bucket"])
        result, calls = self.run_script("Test", "--kb", "nzdf", "--source-region", "us-west-2")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(any(c.startswith("s3 sync s3://plain-bucket/bedrock-kb/nzdf/") for c in calls), calls)

    def test_missing_source_stack_asks_for_source_bucket(self):
        self.write_outputs([o for o in OUTPUTS if "BaseInfra" not in o])
        result, calls = self.run_script("Test", "--kb", "nzdf", "--source-region", "us-west-2")
        self.assertEqual(result.returncode, 1)
        self.assertIn("--source-bucket", result.stdout)
        self.assertEqual(self.writes(calls), [])


if __name__ == "__main__":
    unittest.main()
