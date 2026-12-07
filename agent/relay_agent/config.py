"""Settings of the agent, read from the environment of the runtime."""
import os
from dataclasses import dataclass

DEFAULT_MODEL_ID = "au.anthropic.claude-sonnet-5-5"
DEFAULT_KNOWLEDGE_BASE_RESULTS = 8
DEFAULT_SESSION_IDLE_SECONDS = 1800
DEFAULT_MAX_SESSIONS = 200


def _list(value: str) -> list[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


@dataclass(frozen=True)
class Config:
    region: str
    model_id: str
    knowledge_base_ids: list[str]
    knowledge_base_results: int
    geojson_lambda_arn: str
    arcgis_lambda_arn: str
    session_idle_seconds: int
    max_sessions: int
    cloudtak_lambda_arn: str = ""
    prompt_cache: bool = True

    @staticmethod
    def from_env(env: dict[str, str] | None = None) -> "Config":
        env = dict(os.environ) if env is None else env
        region = env.get("AWS_REGION") or env.get("AWS_DEFAULT_REGION") or ""
        if not region:
            raise ValueError("AWS_REGION is not set")
        return Config(
            region=region,
            model_id=env.get("MODEL_ID") or DEFAULT_MODEL_ID,
            knowledge_base_ids=_list(env.get("KNOWLEDGE_BASE_IDS", "")),
            knowledge_base_results=int(env.get("KNOWLEDGE_BASE_RESULTS") or DEFAULT_KNOWLEDGE_BASE_RESULTS),
            geojson_lambda_arn=env.get("GEOJSON_LAMBDA_ARN", ""),
            arcgis_lambda_arn=env.get("ARCGIS_LAMBDA_ARN", ""),
            session_idle_seconds=int(env.get("SESSION_IDLE_SECONDS") or DEFAULT_SESSION_IDLE_SECONDS),
            max_sessions=int(env.get("MAX_SESSIONS") or DEFAULT_MAX_SESSIONS),
            cloudtak_lambda_arn=env.get("CLOUDTAK_LAMBDA_ARN", ""),
            prompt_cache=env.get("PROMPT_CACHE", "").strip().lower() not in ("0", "false", "off", "no"),
        )
