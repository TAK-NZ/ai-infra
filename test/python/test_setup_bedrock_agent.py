import ast
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
from _stubs import load_module  # noqa: E402
from botocore.exceptions import ClientError  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPT = os.path.join(ROOT, "scripts", "bedrock", "setup-bedrock-agent.py")
setup = load_module(SCRIPT, "setup_bedrock_agent")


def setUpModule():
    # The script prints progress lines; keep the test output readable.
    patcher = mock.patch("sys.stdout", new_callable=io.StringIO)
    patcher.start()
    unittest.addModuleCleanup(patcher.stop)


def client_error(code, message="failed"):
    return ClientError({"Error": {"Code": code, "Message": message}}, "Operation")


class FakeCloudFormation:
    def __init__(self, outputs=None, error=None):
        self.outputs = outputs or {}
        self.error = error
        self.calls = []

    def describe_stacks(self, StackName):
        self.calls.append(StackName)
        if self.error:
            raise self.error
        return {"Stacks": [{"Outputs": [{"OutputKey": k, "OutputValue": v} for k, v in self.outputs.items()]}]}


class DefaultModelIdTest(unittest.TestCase):
    def test_au_regions_use_the_au_profile(self):
        self.assertEqual(setup.default_model_id("ap-southeast-2"), "au.anthropic.claude-sonnet-5-5")
        self.assertEqual(setup.default_model_id("ap-southeast-6"), "au.anthropic.claude-sonnet-5-5")

    def test_us_regions_use_the_us_profile(self):
        self.assertEqual(setup.default_model_id("us-west-2"), "us.anthropic.claude-sonnet-5-5")


class DefaultsTest(unittest.TestCase):
    def test_default_region_is_sydney(self):
        self.assertEqual(setup.DEFAULT_REGION, "ap-southeast-2")

    def test_stack_name(self):
        self.assertEqual(setup.bedrock_stack_name("Test"), "TAK-Test-AiInfraBedrock")


class PromptOverrideConfigTest(unittest.TestCase):
    def test_orchestration_prompt_is_pinned(self):
        config = setup.prompt_override_config()
        orchestration = next(p for p in config["promptConfigurations"] if p["promptType"] == "ORCHESTRATION")
        template = (Path(ROOT) / "scripts" / "bedrock" / "orchestration-prompt-template.txt").read_text(encoding="utf-8")
        self.assertEqual(orchestration["promptCreationMode"], "OVERRIDDEN")
        self.assertEqual(orchestration["basePromptTemplate"], template)
        self.assertEqual(orchestration["inferenceConfiguration"]["stopSequences"], ["</answer>"])

    def test_other_prompts_keep_the_defaults(self):
        config = setup.prompt_override_config()
        others = [p for p in config["promptConfigurations"] if p["promptType"] != "ORCHESTRATION"]
        self.assertTrue(others)
        self.assertTrue(all(p["promptCreationMode"] == "DEFAULT" for p in others))


class KnowledgeBaseOutputSuffixTest(unittest.TestCase):
    def test_matches_the_shared_fixture(self):
        fixture = Path(ROOT) / "test" / "__fixtures__" / "kb-output-suffix.json"
        cases = json.loads(fixture.read_text(encoding="utf-8"))
        self.assertTrue(cases)
        for case in cases:
            self.assertEqual(setup.knowledge_base_output_suffix(case["name"]), case["suffix"], case["name"])


class StackOutputsTest(unittest.TestCase):
    def test_get_stack_outputs_maps_keys_to_values(self):
        cf = FakeCloudFormation({"A": "1", "B": "2"})
        self.assertEqual(setup.get_stack_outputs(cf, "TAK-Test-AiInfraBedrock"), {"A": "1", "B": "2"})
        self.assertEqual(cf.calls, ["TAK-Test-AiInfraBedrock"])

    def test_stack_without_outputs_gives_an_empty_dict(self):
        cf = FakeCloudFormation()
        self.assertEqual(setup.get_stack_outputs(cf, "S"), {})

    def test_missing_stack_exits_with_stack_region_and_next_step(self):
        cf = FakeCloudFormation(error=client_error("ValidationError", "Stack does not exist"))
        with self.assertRaises(SystemExit) as raised:
            setup.get_bedrock_stack_outputs(cf, "TAK-Test-AiInfraBedrock", "ap-southeast-2")
        message = str(raised.exception)
        self.assertIn("TAK-Test-AiInfraBedrock", message)
        self.assertIn("ap-southeast-2", message)
        self.assertIn("deploy the bedrock stack first", message.lower())

    def test_existing_stack_returns_outputs(self):
        cf = FakeCloudFormation({"BedrockRegion": "ap-southeast-2"})
        self.assertEqual(
            setup.get_bedrock_stack_outputs(cf, "S", "ap-southeast-2"), {"BedrockRegion": "ap-southeast-2"}
        )


class DocumentsBucketTest(unittest.TestCase):
    def test_reads_bucket_and_key(self):
        outputs = {"BedrockDocumentsBucketName": "docs-bucket", "BedrockKmsKeyArn": "arn:aws:kms:ap-southeast-2:1:key/k"}
        self.assertEqual(setup.get_documents_bucket(outputs), ("docs-bucket", "arn:aws:kms:ap-southeast-2:1:key/k"))

    def test_missing_bucket_output_is_named(self):
        with self.assertRaises(ValueError) as raised:
            setup.get_documents_bucket({"BedrockKmsKeyArn": "arn"})
        self.assertIn("BedrockDocumentsBucketName", str(raised.exception))

    def test_missing_key_output_is_named(self):
        with self.assertRaises(ValueError) as raised:
            setup.get_documents_bucket({"BedrockDocumentsBucketName": "b"})
        self.assertIn("BedrockKmsKeyArn", str(raised.exception))


class LambdaArnTest(unittest.TestCase):
    OUTPUTS = {
        "BedrockGeoJsonLambdaArn": "arn:aws:lambda:ap-southeast-2:1:function:geojson",
        "BedrockArcGisSecretArn": "arn:aws:secretsmanager:ap-southeast-2:1:secret:tak-arcgis-credentials-AbCdEf",
        "BedrockArcGisLambdaArn": "arn:aws:lambda:ap-southeast-2:1:function:arcgis",
    }

    def test_exact_keys_return_the_lambda_arns(self):
        self.assertEqual(setup.get_lambda_arn(self.OUTPUTS, "BedrockGeoJsonLambdaArn"), self.OUTPUTS["BedrockGeoJsonLambdaArn"])
        self.assertEqual(setup.get_lambda_arn(self.OUTPUTS, "BedrockArcGisLambdaArn"), self.OUTPUTS["BedrockArcGisLambdaArn"])

    def test_secret_arn_is_not_returned_for_the_lambda_key(self):
        outputs = {"BedrockArcGisSecretArn": "secret-arn"}
        self.assertIsNone(setup.get_lambda_arn(outputs, "BedrockArcGisLambdaArn"))

    def test_a_key_fragment_does_not_match(self):
        self.assertIsNone(setup.get_lambda_arn(self.OUTPUTS, "ArcGis"))


class KnowledgeBaseIdsTest(unittest.TestCase):
    OUTPUTS = {"BedrockKbNemaCdemId": "KB123", "BedrockKbNemaCdemDataSourceId": "DS456"}

    def test_reads_ids(self):
        self.assertEqual(setup.get_knowledge_base_ids(self.OUTPUTS, "nema-cdem", "S"), ("KB123", "DS456"))

    def test_missing_output_exits_with_the_next_step(self):
        with self.assertRaises(SystemExit) as raised:
            setup.get_knowledge_base_ids(self.OUTPUTS, "nzdf", "TAK-Test-AiInfraBedrock")
        message = str(raised.exception)
        self.assertIn("TAK-Test-AiInfraBedrock", message)
        self.assertIn("BedrockKbNzdfId", message)
        self.assertIn("bedrockStack.knowledgeBases", message)


class FakeS3:
    def __init__(self, objects):
        self.objects = objects  # key -> bytes

    def get_paginator(self, name):
        assert name == "list_objects_v2"
        outer = self

        class Paginator:
            def paginate(self, Bucket, Prefix):
                keys = [k for k in outer.objects if k.startswith(Prefix)]
                yield {"Contents": [{"Key": k} for k in keys[:1]]} if keys else {}
                if len(keys) > 1:
                    yield {"Contents": [{"Key": k} for k in keys[1:]]}

        return Paginator()

    def get_object(self, Bucket, Key):
        body = self.objects[Key]
        return {"Body": mock.Mock(read=lambda: body)}


class StaleSourceFilesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name)
        (self.repo / "same.txt").write_bytes(b"same")
        (self.repo / "differs.txt").write_bytes(b"new content")
        (self.repo / "local_only.txt").write_bytes(b"only here")
        (self.repo / "nz_rag_responder.txt").write_bytes(b"prompt")

    def test_reports_only_documents_that_differ(self):
        s3 = FakeS3({
            "bedrock-kb/kb/same.txt": b"same",
            "bedrock-kb/kb/differs.txt": b"old content",
            "bedrock-kb/kb/remote_only.pdf": b"pdf",
            "bedrock-kb/kb/nz_rag_responder.txt": b"different prompt",
            "bedrock-kb/other/differs.txt": b"ignored: another knowledge base",
        })
        self.assertEqual(setup.find_stale_source_files(s3, "bucket", "kb", repo_dir=self.repo), ["differs.txt"])

    def test_file_missing_locally_or_in_the_bucket_is_not_stale(self):
        s3 = FakeS3({"bedrock-kb/kb/not-in-repo.txt": b"x"})
        self.assertEqual(setup.find_stale_source_files(s3, "bucket", "kb", repo_dir=self.repo), [])

    def test_matching_copies_give_no_warning(self):
        s3 = FakeS3({"bedrock-kb/kb/same.txt": b"same"})
        self.assertEqual(setup.find_stale_source_files(s3, "bucket", "kb", repo_dir=self.repo), [])

    def test_not_kb_documents_are_skipped(self):
        self.assertIn("nz_rag_responder.txt", setup.NOT_KB_DOCUMENTS)


class AgentRoleNameTest(unittest.TestCase):
    def test_name_contains_the_region(self):
        self.assertEqual(setup.agent_role_name("nema-cdem", "ap-southeast-2"), "BedrockAgentRole-nema-cdem-ap-southeast-2")

    def test_name_differs_from_the_legacy_role(self):
        self.assertNotEqual(setup.agent_role_name("nema-cdem", "us-west-2"), "BedrockAgentRole-nema-cdem")

    def test_longest_valid_name_is_accepted(self):
        prefix = "BedrockAgentRole--ap-southeast-2"
        name = setup.agent_role_name("k" * (64 - len(prefix)), "ap-southeast-2")
        self.assertEqual(len(name), 64)

    def test_over_length_name_is_rejected(self):
        prefix = "BedrockAgentRole--ap-southeast-2"
        with self.assertRaises(ValueError):
            setup.agent_role_name("k" * (65 - len(prefix)), "ap-southeast-2")


class FakeIngestionClient:
    def __init__(self, jobs, statuses=()):
        self.jobs = jobs
        self.statuses = list(statuses)
        self.started = 0

    def list_ingestion_jobs(self, knowledgeBaseId, dataSourceId):
        return {"ingestionJobSummaries": self.jobs}

    def start_ingestion_job(self, knowledgeBaseId, dataSourceId):
        self.started += 1
        return {"ingestionJob": {"ingestionJobId": "NEWJOB"}}

    def get_ingestion_job(self, knowledgeBaseId, dataSourceId, ingestionJobId):
        status = self.statuses.pop(0)
        return {"ingestionJob": {"status": status, "statistics": {"numberOfNewDocumentsIndexed": 3}, "failureReasons": ["boom"]}}


class EnsureKnowledgeBaseSyncedTest(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(setup.time, "sleep")
        self.sleep = patcher.start()
        self.addCleanup(patcher.stop)

    def test_already_complete_starts_nothing(self):
        client = FakeIngestionClient([{"status": "COMPLETE", "ingestionJobId": "J1"}])
        setup.ensure_knowledge_base_synced(client, "KB", "DS")
        self.assertEqual(client.started, 0)
        self.sleep.assert_not_called()

    def test_running_job_is_waited_for_without_a_new_one(self):
        client = FakeIngestionClient([{"status": "IN_PROGRESS", "ingestionJobId": "J2"}], ["IN_PROGRESS", "COMPLETE"])
        setup.ensure_knowledge_base_synced(client, "KB", "DS")
        self.assertEqual(client.started, 0)
        self.assertEqual(self.sleep.call_count, 1)

    def test_new_job_is_started_when_none_completed(self):
        client = FakeIngestionClient([], ["COMPLETE"])
        setup.ensure_knowledge_base_synced(client, "KB", "DS")
        self.assertEqual(client.started, 1)

    def test_failed_job_raises(self):
        client = FakeIngestionClient([], ["FAILED"])
        with self.assertRaises(RuntimeError) as raised:
            setup.ensure_knowledge_base_synced(client, "KB", "DS")
        self.assertIn("NEWJOB", str(raised.exception))

    def test_timeout_raises(self):
        client = FakeIngestionClient([{"status": "STARTING", "ingestionJobId": "J3"}])
        with self.assertRaises(TimeoutError):
            setup.ensure_knowledge_base_synced(client, "KB", "DS", timeout_s=0)


class FakeAgentClient:
    """Bedrock agent client with one agent whose DRAFT has the given knowledge bases (id -> name)."""

    def __init__(self, attached):
        self.attached = dict(attached)
        self.names = dict(attached)
        self.log = []

    def list_agent_knowledge_bases(self, agentId, agentVersion):
        return {"agentKnowledgeBaseSummaries": [{"knowledgeBaseId": i} for i in self.attached]}

    def get_knowledge_base(self, knowledgeBaseId):
        return {"knowledgeBase": {"name": self.names[knowledgeBaseId]}}

    def associate_agent_knowledge_base(self, agentId, agentVersion, knowledgeBaseId, description):
        self.log.append(("associate", knowledgeBaseId))
        self.attached[knowledgeBaseId] = self.names.get(knowledgeBaseId, "new")

    def disassociate_agent_knowledge_base(self, agentId, agentVersion, knowledgeBaseId):
        self.log.append(("disassociate", knowledgeBaseId))
        del self.attached[knowledgeBaseId]


class KnowledgeBaseAttachTest(unittest.TestCase):
    def test_attaches_only_the_missing_ones(self):
        client = FakeAgentClient({"A": "a"})
        self.assertTrue(setup.attach_knowledge_bases(client, "AG", ["A", "B"], "desc"))
        self.assertEqual(client.log, [("associate", "B")])

    def test_nothing_to_do_returns_false(self):
        client = FakeAgentClient({"A": "a"})
        self.assertFalse(setup.attach_knowledge_bases(client, "AG", ["A"], "desc"))
        self.assertEqual(client.log, [])

    def test_swap_detaches_the_old_same_name_knowledge_base_before_attaching(self):
        client = FakeAgentClient({"OLD": "nema-cdem", "OTHER": "unrelated"})
        client.names["NEW"] = "nema-cdem-s3v"
        self.assertTrue(setup.swap_knowledge_bases(client, "AG", {"nema-cdem": "NEW"}, "desc"))
        self.assertEqual(client.log, [("disassociate", "OLD"), ("associate", "NEW")])
        self.assertEqual(set(client.attached), {"OTHER", "NEW"})

    def test_swap_detaches_a_tak_infra_knowledge_base_with_the_s3v_name(self):
        client = FakeAgentClient({"OLD": "nema-cdem-s3v", "OTHER": "unrelated"})
        client.names["NEW"] = "nema-cdem-s3v-demo"
        self.assertTrue(setup.swap_knowledge_bases(client, "AG", {"nema-cdem": "NEW"}, "desc"))
        self.assertEqual(client.log, [("disassociate", "OLD"), ("associate", "NEW")])
        self.assertEqual(set(client.attached), {"OTHER", "NEW"})
    def test_swap_keeps_knowledge_bases_with_other_names(self):
        client = FakeAgentClient({"NZDF": "nzdf"})
        self.assertTrue(setup.swap_knowledge_bases(client, "AG", {"nema-cdem": "NEW"}, "desc"))
        self.assertEqual(client.log, [("associate", "NEW")])
        self.assertEqual(set(client.attached), {"NZDF", "NEW"})

    def test_swap_without_changes_returns_false(self):
        client = FakeAgentClient({"NEW": "nema-cdem-s3v"})
        self.assertFalse(setup.swap_knowledge_bases(client, "AG", {"nema-cdem": "NEW"}, "desc"))
        self.assertEqual(client.log, [])


class FakeSsm:
    def __init__(self):
        self.params = {}

    def put_parameter(self, Name, Value, Type, Overwrite):
        assert Type == "String" and Overwrite is True
        self.params[Name] = Value


class WriteSsmTest(unittest.TestCase):
    def test_writes_exactly_three_parameters(self):
        ssm = FakeSsm()
        setup.write_ssm(ssm, "/tak/test", "nema-cdem", "KB1", "AG1", "AL1")
        self.assertEqual(ssm.params, {
            "/tak/test/bedrock/nema-cdem/kb-id": "KB1",
            "/tak/test/bedrock/nema-cdem/agent-id": "AG1",
            "/tak/test/bedrock/nema-cdem/agent-alias-id": "AL1",
        })


class FakeIam:
    def __init__(self, existing=False):
        self.existing = existing
        self.created = None
        self.policy = None

    def get_role(self, RoleName):
        if not self.existing:
            raise client_error("NoSuchEntity")
        return {"Role": {"Arn": f"arn:aws:iam::123456789012:role/{RoleName}"}}

    def create_role(self, RoleName, AssumeRolePolicyDocument, Description):
        self.created = (RoleName, json.loads(AssumeRolePolicyDocument))
        return {"Role": {"Arn": f"arn:aws:iam::123456789012:role/{RoleName}"}}

    def put_role_policy(self, RoleName, PolicyName, PolicyDocument):
        self.policy = (RoleName, PolicyName, json.loads(PolicyDocument))


class EnsureAgentIamRoleTest(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(setup.time, "sleep")
        self.sleep = patcher.start()
        self.addCleanup(patcher.stop)

    def test_creates_the_role_with_trust_for_the_region_and_account(self):
        iam = FakeIam()
        name = setup.agent_role_name("nema-cdem", "ap-southeast-2")
        arn = setup.ensure_agent_iam_role(iam, name, "ap-southeast-2", "123456789012")
        self.assertEqual(arn, f"arn:aws:iam::123456789012:role/{name}")
        role_name, trust = iam.created
        self.assertEqual(role_name, name)
        statement = trust["Statement"][0]
        self.assertEqual(statement["Principal"], {"Service": "bedrock.amazonaws.com"})
        self.assertEqual(statement["Condition"]["StringEquals"], {"aws:SourceAccount": "123456789012"})
        self.assertEqual(
            statement["Condition"]["ArnLike"], {"aws:SourceArn": "arn:aws:bedrock:ap-southeast-2:123456789012:agent/*"}
        )

    def test_puts_the_policy_for_the_region(self):
        iam = FakeIam()
        setup.ensure_agent_iam_role(iam, "R", "ap-southeast-2", "123456789012")
        role_name, policy_name, policy = iam.policy
        self.assertEqual((role_name, policy_name), ("R", "BedrockAgentPolicy"))
        resources = json.dumps(policy)
        self.assertIn("arn:aws:bedrock:ap-southeast-2:123456789012:knowledge-base/*", resources)
        self.assertIn("arn:aws:bedrock:ap-southeast-2::foundation-model/*", resources)
        self.sleep.assert_called_once()

    def test_existing_role_is_not_created_again(self):
        iam = FakeIam(existing=True)
        setup.ensure_agent_iam_role(iam, "R", "ap-southeast-2", "123456789012")
        self.assertIsNone(iam.created)
        self.assertIsNotNone(iam.policy)

    def test_other_iam_errors_are_raised(self):
        iam = FakeIam()
        iam.get_role = mock.Mock(side_effect=client_error("AccessDenied"))
        with self.assertRaises(ClientError):
            setup.ensure_agent_iam_role(iam, "R", "ap-southeast-2", "123456789012")


class NoOldStackReferencesTest(unittest.TestCase):
    def test_code_has_no_baseinfra_or_takinfra_lookup(self):
        tree = ast.parse(Path(SCRIPT).read_text(encoding="utf-8"))
        docstrings = set()
        for node in ast.walk(tree):
            if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.body:
                first = node.body[0]
                if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str):
                    docstrings.add(id(first.value))
        found = []
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in docstrings:
                found.extend(w for w in ("BaseInfra", "TakInfra") if w in node.value)
            if isinstance(node, ast.Name):
                found.extend(w for w in ("BaseInfra", "TakInfra") if w.lower() in node.id.lower())
        self.assertEqual(found, [])

    def test_script_parses(self):
        ast.parse(Path(SCRIPT).read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
