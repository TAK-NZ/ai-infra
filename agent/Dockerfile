# The RELAY agent for AgentCore Runtime, which runs linux/arm64 containers.
# Build context: this directory (agent/).
FROM public.ecr.aws/docker/library/python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py ./
COPY relay_agent ./relay_agent
COPY system_prompt.txt ./
COPY data ./data
RUN useradd --system --uid 10001 agent && chown -R agent /app
USER agent
EXPOSE 8080
CMD ["python", "app.py"]
