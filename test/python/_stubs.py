"""
Test helpers: fake boto3 and botocore when the real ones are not installed, and a loader for
modules whose file name is not a valid module name (index.py, setup-bedrock-agent.py).
"""
import importlib.util
import sys
import types

# The Lambda folders are CDK asset directories: never write bytecode next to the sources.
sys.dont_write_bytecode = True


def _install_fake_aws_modules() -> None:
    try:
        import boto3  # noqa: F401
        import botocore.exceptions  # noqa: F401
        return
    except ImportError:
        pass

    class ClientError(Exception):
        def __init__(self, error_response, operation_name):
            super().__init__(f"{operation_name}: {error_response}")
            self.response = error_response
            self.operation_name = operation_name

    boto3 = types.ModuleType("boto3")
    boto3.client = lambda *args, **kwargs: None
    boto3.Session = lambda *args, **kwargs: None
    botocore = types.ModuleType("botocore")
    exceptions = types.ModuleType("botocore.exceptions")
    exceptions.ClientError = ClientError
    botocore.exceptions = exceptions
    sys.modules["boto3"] = boto3
    sys.modules["botocore"] = botocore
    sys.modules["botocore.exceptions"] = exceptions


_install_fake_aws_modules()


def load_module(path: str, name: str):
    """Import the Python file at `path` under the module name `name`."""
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module
