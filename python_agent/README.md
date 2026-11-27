# FinEdge Python + LangChain Agentic Service

Standalone FastAPI + LangChain microservice powering conversational scenario brainstorming, anomaly diagnostics, risk-gated budget optimization, and RBI guardrail verification for the FinEdge Budget War Room frontend.

## Architecture
- `engine.py` — Deterministic Python financial analytics, 14-day rolling Z-score shock detection, risk-gated diminishing-returns KKT optimizer, and 7-rule guardrail verifier.
- `agent.py` — 6 Pydantic-validated LangChain `StructuredTool`s bound to `ChatOpenAI` (Groq `openai/gpt-oss-120b` + fallbacks) with multi-turn session conversation memory and deterministic supervisor fallback.
- `app.py` — FastAPI REST service on port `8001`.

## Local / Standalone Run
```bash
python3 -m venv python_agent/.venv
python_agent/.venv/bin/pip install -r python_agent/requirements.txt
GROQ_API_KEY="your-key" python_agent/.venv/bin/uvicorn app:app --app-dir python_agent --host 127.0.0.1 --port 8001
```

## Plugging Into the Frontend
Set `PYTHON_AGENT_URL` in your environment (defaults to `http://127.0.0.1:8001`, which `server.ts` starts automatically when running locally). For a separately hosted Cloud Run / Docker Python service, simply set `PYTHON_AGENT_URL=https://your-python-agent-service.run.app`.
