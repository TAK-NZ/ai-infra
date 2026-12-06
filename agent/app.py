"""Entrypoint of the container in AgentCore Runtime (port 8080, POST /invocations, GET /ping)."""
import os

from bedrock_agentcore.runtime import BedrockAgentCoreApp

from relay_agent.agent import configure_logging, handle, load_system_prompt, make_session_factory
from relay_agent.config import Config
from relay_agent.sessions import SessionStore

configure_logging()
config = Config.from_env()
system_prompt = load_system_prompt(os.environ.get("SYSTEM_PROMPT_FILE", "/app/system_prompt.txt"))
store = SessionStore(make_session_factory(config, system_prompt), config.session_idle_seconds, config.max_sessions)
app = BedrockAgentCoreApp()


@app.entrypoint
def invoke(payload, context):
    return handle(store, payload, context.session_id or "default")


if __name__ == "__main__":
    app.run()
