"""
FinEdge Marketing Budget War Room — Python FastAPI + LangChain Microservice.

Run standalone:
  uvicorn app:app --host 127.0.0.1 --port 8001
"""

from __future__ import annotations

import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from agent import (
    FinEdgeLangChainRuntime,
    get_default_llm_provider,
    get_groq_api_key,
    get_openai_api_key,
)
from engine import (
    ALL_CHANNELS,
    ALL_TIERS,
    TIMELINE_PRESETS,
    generate_id,
    load_datasets,
)
from llm_logger import read_llm_log_csv

# Load .env from project root (secrets come strictly from environment)
PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(PROJECT_ROOT / ".env", override=False)

ASSETS_DIR = Path(os.environ.get("FINEDGE_ASSETS_DIR") or (PROJECT_ROOT / "public" / "assets" / "aistudio")).resolve()
ANNUAL_PLAN, DAILY_METRICS, CONSTRAINTS = load_datasets(ASSETS_DIR)
RUNTIME = FinEdgeLangChainRuntime(DAILY_METRICS, ANNUAL_PLAN, CONSTRAINTS)
COMMITTED_PLANS: list[dict[str, Any]] = []

ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def sanitize_cutoff_date(raw: str | None) -> str:
    if isinstance(raw, str) and ISO_DATE_RE.match(raw) and "2026-01-20" <= raw <= "2026-12-31":
        return raw
    return "2026-06-30"


# ---------------------------------------------------------------------------
# FastAPI Request Schemas (strict allowlists & bounded ranges)
# ---------------------------------------------------------------------------

ChannelLiteral = Literal["Paid_Search", "Programmatic_Display", "Paid_Social", "Affiliate_Partners"]
TierLiteral = Literal["Basic_Savings", "Credit_Cards", "Premium_Loans"]


class GuardrailOverridesReq(BaseModel):
    maxBudgetShiftPct: float | None = Field(default=None, ge=0.05, le=0.4)
    zScoreCriticalThreshold: float | None = Field(default=None, ge=1.5, le=4.0)
    lockedChannels: list[ChannelLiteral] | None = None


class CustomShockReq(BaseModel):
    enabled: bool = True
    channel: ChannelLiteral = "Paid_Search"
    productTier: TierLiteral = "Premium_Loans"
    cacIncreasePct: float = Field(default=0.45, ge=0.05, le=1.5)
    durationDays: int = Field(default=14, ge=3, le=30)
    label: str | None = Field(default=None, max_length=80)


class OptimizeRequest(BaseModel):
    cutoffDate: str | None = "2026-06-30"
    guardrailOverrides: GuardrailOverridesReq | None = None
    customShock: CustomShockReq | None = None


class ShockTestRequest(BaseModel):
    cutoffDate: str | None = "2026-06-30"
    guardrailOverrides: GuardrailOverridesReq | None = None
    customShock: CustomShockReq


class ChatTurnReq(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(max_length=1200)


class SimulateRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=600)
    cutoffDate: str | None = "2026-06-30"
    guardrailOverrides: GuardrailOverridesReq | None = None
    customShock: CustomShockReq | None = None
    sessionId: str | None = Field(default=None, max_length=64)
    history: list[ChatTurnReq] | None = None


class ToolCallRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    arguments: dict[str, Any] = Field(default_factory=dict)


class CommitPlanRequest(BaseModel):
    runId: str = Field(min_length=1, max_length=64)
    cutoffDate: str | None = "2026-06-30"
    approverName: str = Field(default="Ananya Deshmukh", max_length=80)
    approverRole: str = Field(default="VP Marketing & CFO Co-Sign", max_length=80)
    approvalNote: str = Field(default="Approved following deterministic guardrail verification.", max_length=240)
    capitalReallocatedInr: float = Field(default=0.0, ge=0.0)
    projectedRoasAfter: float = Field(default=0.0, ge=0.0)
    incrementalRevenueInr: float = 0.0
    source: Literal["autonomous_cycle", "promoted_scenario"] = "autonomous_cycle"
    scenarioName: str | None = Field(default=None, max_length=80)


# ---------------------------------------------------------------------------
# FastAPI Application
# ---------------------------------------------------------------------------

app = FastAPI(
    title="FinEdge Budget War Room — Python LangChain Agent Service",
    version="1.0.0",
)


@app.get("/health")
def health() -> dict[str, Any]:
    _, log_rows = read_llm_log_csv()
    return {
        "status": "ok",
        "service": RUNTIME.server_name,
        "framework": RUNTIME.protocol_version,
        "openaiConfigured": bool(get_openai_api_key()),
        "groqConfigured": bool(get_groq_api_key()),
        "defaultLlmProvider": get_default_llm_provider(),
        "toolCount": len(RUNTIME.tools),
        "llmLogRowCount": log_rows,
        "datasetRows": {"annualPlan": len(ANNUAL_PLAN), "dailyMetrics": len(DAILY_METRICS)},
    }


@app.get("/api/logs/llm-calls/summary")
def get_llm_logs_summary() -> dict[str, Any]:
    _, row_count = read_llm_log_csv()
    return {
        "fileName": "finedge_llm_api_calls.csv",
        "columns": ["date", "time", "api_type", "model", "input", "output"],
        "rowCount": row_count,
        "defaultLlmProvider": get_default_llm_provider(),
        "openaiConfigured": bool(get_openai_api_key()),
        "groqConfigured": bool(get_groq_api_key()),
    }


@app.get("/api/logs/llm-calls.csv")
def download_llm_logs_csv() -> FileResponse:
    csv_path, _ = read_llm_log_csv()
    return FileResponse(
        path=str(csv_path),
        media_type="text/csv; charset=utf-8",
        filename="finedge_llm_api_calls.csv",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/mcp/tools")
def list_tools() -> dict[str, Any]:
    tools = RUNTIME.list_tools_raw()
    return {
        "serverName": RUNTIME.server_name,
        "protocolVersion": RUNTIME.protocol_version,
        "toolCount": len(tools),
        "tools": tools,
    }


@app.post("/api/mcp/call")
def call_tool(req: ToolCallRequest) -> dict[str, Any]:
    if req.name not in RUNTIME.tools_by_name:
        raise HTTPException(status_code=400, detail=f"Unknown tool: {req.name}")
    res = RUNTIME.invoke_tool(req.name, req.arguments)
    return {
        "serverName": RUNTIME.server_name,
        "toolName": req.name,
        "durationMs": res["durationMs"],
        "isError": res["isError"],
        "result": res["parsed"],
    }


@app.get("/api/dataset")
def get_dataset() -> dict[str, Any]:
    default_run = RUNTIME.run_agentic_optimization(cutoff_date="2026-06-30", skip_llm=True)
    return {
        "metadata": CONSTRAINTS["metadata"],
        "constraints": CONSTRAINTS,
        "presets": TIMELINE_PRESETS,
        "openaiConfigured": bool(get_openai_api_key()),
        "groqConfigured": bool(get_groq_api_key()),
        "defaultLlmProvider": get_default_llm_provider(),
        "mcpServer": {
            "serverName": RUNTIME.server_name,
            "protocolVersion": RUNTIME.protocol_version,
            "tools": RUNTIME.list_tool_summaries(),
        },
        "initialOptimization": default_run,
        "auditLedger": COMMITTED_PLANS,
    }


@app.post("/api/agent/optimize")
def optimize(req: OptimizeRequest) -> dict[str, Any]:
    cutoff = sanitize_cutoff_date(req.cutoffDate)
    ov = req.guardrailOverrides.model_dump(exclude_none=True) if req.guardrailOverrides else None
    shock = req.customShock.model_dump() if (req.customShock and req.customShock.enabled) else None
    return RUNTIME.run_agentic_optimization(
        cutoff_date=cutoff,
        guardrail_overrides=ov,
        custom_shock=shock,
    )


@app.post("/api/agent/shock-test")
def shock_test(req: ShockTestRequest) -> dict[str, Any]:
    cutoff = sanitize_cutoff_date(req.cutoffDate)
    ov = req.guardrailOverrides.model_dump(exclude_none=True) if req.guardrailOverrides else None
    shock = {**req.customShock.model_dump(), "enabled": True}
    return RUNTIME.run_agentic_shock_test(
        cutoff_date=cutoff,
        custom_shock=shock,
        guardrail_overrides=ov,
    )


@app.post("/api/agent/simulate")
def simulate(req: SimulateRequest) -> dict[str, Any]:
    prompt = req.prompt.strip()
    if not prompt:
        raise HTTPException(status_code=400, detail="Please enter a what-if scenario or question.")
    cutoff = sanitize_cutoff_date(req.cutoffDate)
    ov = req.guardrailOverrides.model_dump(exclude_none=True) if req.guardrailOverrides else None
    shock = req.customShock.model_dump() if (req.customShock and req.customShock.enabled) else None
    hist = [t.model_dump() for t in req.history] if req.history else None
    return RUNTIME.run_agentic_scenario_chat(
        prompt=prompt,
        cutoff_date=cutoff,
        guardrail_overrides=ov,
        custom_shock=shock,
        session_id=req.sessionId,
        history=hist,
    )


@app.get("/api/plan/audit")
def get_audit() -> dict[str, Any]:
    return {"auditLedger": COMMITTED_PLANS}


@app.post("/api/plan/commit", status_code=201)
def commit_plan(req: CommitPlanRequest) -> dict[str, Any]:
    record = {
        "commitId": generate_id("CMT"),
        "committedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "runId": req.runId,
        "cutoffDate": sanitize_cutoff_date(req.cutoffDate),
        "approverName": req.approverName.strip() or "Ananya Deshmukh",
        "approverRole": req.approverRole.strip() or "VP Marketing & CFO Co-Sign",
        "approvalNote": req.approvalNote.strip(),
        "capitalReallocatedInr": round(req.capitalReallocatedInr),
        "projectedRoasAfter": round(req.projectedRoasAfter, 2),
        "incrementalRevenueInr": round(req.incrementalRevenueInr),
        "exceededCfoThreshold": (
            round(req.capitalReallocatedInr)
            > CONSTRAINTS["risk_guardrails"]["require_human_approval_above_shift_inr"]
        ),
        "source": req.source,
        "scenarioName": req.scenarioName.strip() if req.scenarioName else None,
    }
    COMMITTED_PLANS.insert(0, record)
    return {"record": record, "auditLedger": COMMITTED_PLANS}
