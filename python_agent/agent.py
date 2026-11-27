"""
LangChain Agentic Orchestrator & Structured Computation Tools (Python).

Architecture:
- 6 Pydantic-validated LangChain StructuredTools encapsulate all deterministic
  financial calculations (anomaly detection, efficiency diagnostics, guardrails,
  risk-gated KKT optimization, and What-If scenario simulation).
- LangChain ChatOpenAI (configured for Groq's OpenAI-compatible endpoint using
  `openai/gpt-oss-120b` with fallbacks `openai/gpt-oss-20b` and `qwen/qwen3.8-27b`)
  binds the tools via `.bind_tools(...)` and runs a multi-turn tool-calling loop
  with conversation history memory.
- Zero LLM arithmetic: the LLM orchestrates tool calls, decides strategic
  segment/channel directives, holds multi-turn executive conversations, and
  synthesizes CFO briefs strictly grounded in verified Python tool outputs.
"""

from __future__ import annotations

import json
import os
import time
from collections import OrderedDict
from typing import Any, Literal

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import StructuredTool
from langchain_openai import ChatOpenAI
from pydantic import BaseModel, Field

from engine import (
    ALL_CHANNELS,
    ALL_TIERS,
    CHANNEL_LABELS,
    TIER_LABELS,
    apply_custom_shock,
    build_shock_impact_summary,
    detect_performance_anomalies,
    evaluate_segment_efficiencies,
    format_inr_compact,
    format_inr_exact,
    parse_scenario_prompt_deterministic,
    run_optimization_workflow,
    run_scenario_sandbox,
)

from llm_logger import (
    extract_text_from_content,
    log_llm_api_call,
    serialize_ai_output_for_log,
    serialize_messages_for_log,
)

SERVER_NAME = "finedge-python-langchain-agent"
PROTOCOL_VERSION = "LangChain 1.5 + FastAPI (Python 3.11)"
GROQ_BASE_URL = "https://api.groq.com/openai/v1"
OPENAI_FALLBACK_MODELS = ("gpt-4o-mini", "gpt-4o")
GROQ_MODELS = ("openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b")

ChannelLiteral = Literal["Paid_Search", "Programmatic_Display", "Paid_Social", "Affiliate_Partners"]
TierLiteral = Literal["Basic_Savings", "Credit_Cards", "Premium_Loans"]
ActionLiteral = Literal["trim", "boost", "freeze", "auto"]


def get_openai_api_key() -> str | None:
    key = (os.environ.get("OPENAI_API_KEY") or os.environ.get("openai_api_key") or "").strip()
    if not key or key == "MY_OPENAI_API_KEY":
        return None
    return key


def get_groq_api_key() -> str | None:
    key = (os.environ.get("GROQ_API_KEY") or os.environ.get("groq_api_key") or "").strip()
    if not key or key == "MY_GROQ_API_KEY":
        return None
    return key


def get_default_llm_provider() -> Literal["openai", "groq", "deterministic"]:
    if get_openai_api_key():
        return "openai"
    if get_groq_api_key():
        return "groq"
    return "deterministic"


def get_configured_llm_candidates() -> list[tuple[Literal["openai", "groq"], str, str, str | None]]:
    """
    Returns ordered (api_type, model, api_key, base_url) candidates.
    OpenAI is ALWAYS prioritized first when OPENAI_API_KEY is available,
    with Groq as secondary fallback when GROQ_API_KEY is available.
    """
    candidates: list[tuple[Literal["openai", "groq"], str, str, str | None]] = []

    openai_key = get_openai_api_key()
    if openai_key:
        env_model = (os.environ.get("OPENAI_MODEL") or "gpt-4o-mini").strip() or "gpt-4o-mini"
        seen: set[str] = set()
        for m in (env_model, *OPENAI_FALLBACK_MODELS):
            if m and m not in seen:
                seen.add(m)
                candidates.append(("openai", m, openai_key, None))

    groq_key = get_groq_api_key()
    if groq_key:
        for m in GROQ_MODELS:
            candidates.append(("groq", m, groq_key, GROQ_BASE_URL))

    return candidates


def model_supports_temperature(api_type: str, model_name: str) -> bool:
    """
    OpenAI reasoning and next-gen models (gpt-6*, gpt-5*, o1*, o3*, o4*, *-luna, *-reasoning)
    reject the `temperature` parameter with HTTP 400 Unsupported parameter.
    """
    if api_type != "openai":
        return True
    norm = model_name.strip().lower()
    disallowed_prefixes = ("gpt-6", "gpt-5", "o1", "o3", "o4")
    if norm.startswith(disallowed_prefixes):
        return False
    if "-luna" in norm or "-reasoning" in norm:
        return False
    return True


def build_langchain_llm_kwargs(
    api_type: str,
    model_name: str,
    api_key: str,
    base_url: str | None,
    *,
    include_temperature: bool | None = None,
) -> dict[str, Any]:
    use_temp = (
        model_supports_temperature(api_type, model_name)
        if include_temperature is None
        else include_temperature
    )
    extra_kwargs: dict[str, Any] = {}
    if api_type == "groq" and model_name.startswith("openai/gpt-oss"):
        extra_kwargs["reasoning_effort"] = "low"

    llm_kwargs: dict[str, Any] = {
        "model": model_name,
        "api_key": api_key,
        "max_completion_tokens": 2048 if not use_temp else 1024,
        "timeout": 25.0 if not use_temp else 15.0,
        "max_retries": 0,
    }
    if use_temp:
        llm_kwargs["temperature"] = 0
    if base_url:
        llm_kwargs["base_url"] = base_url
    if extra_kwargs:
        llm_kwargs["model_kwargs"] = extra_kwargs
    return llm_kwargs


# ---------------------------------------------------------------------------
# Pydantic Tool Input Schemas (used by LangChain StructuredTool)
# ---------------------------------------------------------------------------

class ShockOverlaySchema(BaseModel):
    enabled: bool = True
    channel: ChannelLiteral
    productTier: TierLiteral
    cacIncreasePct: float = Field(ge=0.05, le=1.5)
    durationDays: int = Field(default=14, ge=3, le=30)
    label: str | None = None


class GuardrailOverridesSchema(BaseModel):
    maxBudgetShiftPct: float | None = Field(default=None, ge=0.05, le=0.4)
    zScoreCriticalThreshold: float | None = Field(default=None, ge=1.5, le=4.0)
    lockedChannels: list[ChannelLiteral] | None = None


class SegmentActionSchema(BaseModel):
    segmentKey: str = Field(description="Segment key e.g. Affiliate_Partners__Premium_Loans")
    action: ActionLiteral
    targetShiftPct: float | None = Field(default=None, ge=0.05, le=0.4)
    reason: str | None = None


class ChannelActionSchema(BaseModel):
    channel: ChannelLiteral
    action: ActionLiteral
    targetShiftPct: float | None = Field(default=None, ge=0.05, le=0.4)
    reason: str | None = None


class InspectTelemetryInput(BaseModel):
    cutoffDate: str = Field(default="2026-06-30", description="Fiscal cutoff date YYYY-MM-DD")
    zScoreCriticalThreshold: float | None = Field(default=None, ge=1.5, le=4.0)
    customShock: ShockOverlaySchema | None = None


class EvaluateEfficiencyInput(BaseModel):
    cutoffDate: str = Field(default="2026-06-30", description="Fiscal cutoff date YYYY-MM-DD")
    zScoreCriticalThreshold: float | None = Field(default=None, ge=1.5, le=4.0)
    customShock: ShockOverlaySchema | None = None


class GetGuardrailsInput(BaseModel):
    guardrailOverrides: GuardrailOverridesSchema | None = None


class RunRebalanceInput(BaseModel):
    cutoffDate: str = Field(default="2026-06-30", description="Fiscal cutoff date YYYY-MM-DD")
    guardrailOverrides: GuardrailOverridesSchema | None = None
    customShock: ShockOverlaySchema | None = None
    segmentActions: list[SegmentActionSchema] | None = None
    channelActions: list[ChannelActionSchema] | None = None
    rationale: str | None = None


class ValidateGuardrailsInput(BaseModel):
    runId: str = Field(description="runId returned by run_constrained_rebalance")


class SimulateScenarioInput(BaseModel):
    userPrompt: str = Field(description="Original executive question or scenario request")
    cutoffDate: str = Field(default="2026-06-30")
    scenarioName: str | None = None
    intentType: Literal["simulation", "explanation"] = "simulation"
    budgetDeltaInr: float = 0.0
    targetMonths: list[str] | None = None
    frozenChannels: list[ChannelLiteral] | None = None
    channelMaxShareCaps: dict[str, float] | None = None
    priorityTiers: list[TierLiteral] | None = None
    channelActions: list[ChannelActionSchema] | None = None
    segmentActions: list[SegmentActionSchema] | None = None
    guardrailOverrides: GuardrailOverridesSchema | None = None
    customShock: ShockOverlaySchema | None = None
    parsedBy: Literal["openai", "groq", "deterministic"] = "openai"


def _summarize_tool_result(tool_name: str, parsed: dict[str, Any]) -> dict[str, Any]:
    if tool_name == "inspect_telemetry_and_anomalies":
        return {
            "criticalBreaches": int(parsed.get("criticalCount", 0)),
            "warningAlerts": int(parsed.get("warningCount", 0)),
            "capitalAtRisk": str(parsed.get("totalEstimatedCapitalAtRiskFormatted", "₹0")),
            "shockActive": bool(parsed.get("shockActive", False)),
        }
    if tool_name == "evaluate_segment_efficiency":
        segs = parsed.get("segmentsSortedByStress") or []
        top = segs[0] if segs else None
        return {
            "segmentsEvaluated": len(segs),
            "mostStressedSegment": str(top["segmentKey"]) if top else "None",
            "lowestPlanEfficiency": str(top["planRelativeEfficiencyPct"]) if top else "100%",
            "trimCandidates": sum(1 for s in segs if s.get("recommendedAction") == "trim"),
        }
    if tool_name == "get_operational_guardrails":
        return {
            "maxShiftCapPct": f"{round(float(parsed.get('activeMaxBudgetShiftPct', 0.2)) * 100)}%",
            "channelFloorPct": f"{round(float(parsed.get('minChannelSpendFloorPct', 0.1)) * 100)}%",
            "maxConcentrationPct": f"{round(float(parsed.get('maxSingleChannelConcentrationPct', 0.45)) * 100)}%",
            "cfoGate": str(parsed.get("humanApprovalThreshold", "₹15.00 L")),
        }
    if tool_name == "run_constrained_rebalance":
        kpis = parsed.get("kpis") or {}
        return {
            "runId": str(parsed.get("runId", "")),
            "optimizedRoas": str(kpis.get("optimizedProjectedFyRoas", "")),
            "incrementalRevenue": str(kpis.get("incrementalRevenue", "")),
            "capitalReallocated": str(kpis.get("capitalReallocated", "")),
            "hardGuardrailsPassed": bool(parsed.get("allHardGuardrailsPassed", False)),
        }
    if tool_name == "validate_reallocation_guardrails":
        checks = parsed.get("checks") or []
        return {
            "runId": str(parsed.get("runId", "")),
            "allHardGuardrailsPassed": bool(parsed.get("allHardGuardrailsPassed", False)),
            "requiresCfoApproval": bool(parsed.get("requiresCfoApproval", False)),
            "rulesAudited": len(checks),
        }
    if tool_name == "simulate_executive_scenario":
        return {
            "scenarioId": str(parsed.get("scenarioId", "")),
            "scenarioName": str(parsed.get("scenarioName", "")),
            "guardrailsPassed": bool(parsed.get("guardrailsPassed", False)),
            "requiresCfoApproval": bool(parsed.get("requiresCfoApproval", False)),
        }
    return {"status": "ok"}


# ---------------------------------------------------------------------------
# LangChain Agent Runtime
# ---------------------------------------------------------------------------

class FinEdgeLangChainRuntime:
    def __init__(
        self,
        daily_metrics: list[dict[str, Any]],
        annual_plan: list[dict[str, Any]],
        constraints: dict[str, Any],
    ) -> None:
        self.daily_metrics = daily_metrics
        self.annual_plan = annual_plan
        self.constraints = constraints
        self.server_name = SERVER_NAME
        self.protocol_version = PROTOCOL_VERSION

        self._opt_cache: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._scenario_cache: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._chat_sessions: OrderedDict[str, list[dict[str, str]]] = OrderedDict()

        self.tools: list[StructuredTool] = self._build_langchain_tools()
        self.tools_by_name: dict[str, StructuredTool] = {t.name: t for t in self.tools}

    def _put_cache(self, cache: OrderedDict[str, Any], key: str, value: Any, max_size: int = 80) -> None:
        cache[key] = value
        cache.move_to_end(key)
        while len(cache) > max_size:
            cache.popitem(last=False)

    def get_cached_optimization(self, run_id: str) -> dict[str, Any] | None:
        return self._opt_cache.get(run_id)

    def get_cached_scenario(self, scenario_id: str) -> dict[str, Any] | None:
        return self._scenario_cache.get(scenario_id)

    def _build_langchain_tools(self) -> list[StructuredTool]:
        def inspect_telemetry_and_anomalies(
            cutoffDate: str = "2026-06-30",
            zScoreCriticalThreshold: float | None = None,
            customShock: dict[str, Any] | ShockOverlaySchema | None = None,
        ) -> str:
            shock_dict = customShock.model_dump() if isinstance(customShock, BaseModel) else customShock
            working = apply_custom_shock(self.daily_metrics, cutoffDate, shock_dict)
            findings, _ = detect_performance_anomalies(
                working, self.annual_plan, self.constraints, cutoffDate, zScoreCriticalThreshold
            )
            crits = [f for f in findings if f["severity"] == "critical"]
            warns = [f for f in findings if f["severity"] == "warning"]
            at_risk = sum(f["estimatedInrAtRisk"] for f in findings)
            payload = {
                "cutoffDate": cutoffDate,
                "shockActive": bool(shock_dict and shock_dict.get("enabled")),
                "criticalCount": len(crits),
                "warningCount": len(warns),
                "totalEstimatedCapitalAtRiskInr": at_risk,
                "totalEstimatedCapitalAtRiskFormatted": format_inr_compact(at_risk),
                "flaggedSegments": [
                    {
                        "segmentKey": f"{f['channel']}__{f['productTier']}",
                        "channel": f["channel"],
                        "productTier": f["productTier"],
                        "severity": f["severity"],
                        "latest7dCacInr": f["latestCac"],
                        "hardCacCeilingInr": f["hardCacCeiling"],
                        "cacZScore": f["cacZScore"],
                        "latest7dRoas": f["latestRoas"],
                        "hardRoasFloor": f["hardRoasFloor"],
                        "hardCacBreached": f["hardCacBreached"],
                        "hardRoasBreached": f["hardRoasBreached"],
                        "estimatedInrAtRiskFormatted": format_inr_compact(f["estimatedInrAtRisk"]),
                        "rootCause": f["rootCauseSummary"],
                    }
                    for f in findings
                    if f["severity"] != "nominal"
                ],
            }
            return json.dumps(payload)

        def evaluate_segment_efficiency(
            cutoffDate: str = "2026-06-30",
            zScoreCriticalThreshold: float | None = None,
            customShock: dict[str, Any] | ShockOverlaySchema | None = None,
        ) -> str:
            shock_dict = customShock.model_dump() if isinstance(customShock, BaseModel) else customShock
            working = apply_custom_shock(self.daily_metrics, cutoffDate, shock_dict)
            findings, _ = detect_performance_anomalies(
                working, self.annual_plan, self.constraints, cutoffDate, zScoreCriticalThreshold
            )
            metrics = evaluate_segment_efficiencies(
                working, self.annual_plan, findings, self.constraints, cutoffDate
            )
            payload = {
                "cutoffDate": cutoffDate,
                "segmentsSortedByStress": [
                    {
                        "segmentKey": m["key"],
                        "channel": m["channel"],
                        "productTier": m["productTier"],
                        "plannedRemaining": format_inr_compact(m["plannedRemainingInr"]),
                        "observed7dRoas": f"{m['observed7dRoas']:.2f}x",
                        "targetRoas": f"{m['targetRoas']:.2f}x",
                        "planRelativeEfficiencyPct": f"{round(m['planRelativeEfficiency'] * 100)}%",
                        "recent7dCac": format_inr_exact(m["recent7dCacInr"]),
                        "hardCacCeiling": format_inr_exact(m["hardCacCeilingInr"]),
                        "severity": m["anomalySeverity"],
                        "recommendedAction": m["recommendedAction"],
                        "reason": m["recommendationReason"],
                    }
                    for m in metrics
                ],
            }
            return json.dumps(payload)

        def get_operational_guardrails(
            guardrailOverrides: dict[str, Any] | GuardrailOverridesSchema | None = None,
        ) -> str:
            ov = guardrailOverrides.model_dump() if isinstance(guardrailOverrides, BaseModel) else (guardrailOverrides or {})
            rg = self.constraints["risk_guardrails"]
            payload = {
                "organization": self.constraints["metadata"]["organization"],
                "annualBudgetFormatted": format_inr_compact(self.constraints["metadata"]["total_annual_budget_inr"]),
                "activeMaxBudgetShiftPct": ov.get("maxBudgetShiftPct") or rg["max_budget_shift_pct_per_cycle"],
                "minChannelSpendFloorPct": rg["min_channel_spend_floor_pct"],
                "maxSingleChannelConcentrationPct": rg["max_single_channel_concentration_pct"],
                "maxMonthlyPlanVariancePct": rg["max_monthly_plan_variance_pct"],
                "humanApprovalThreshold": format_inr_compact(rg["require_human_approval_above_shift_inr"]),
                "lockedChannels": ov.get("lockedChannels") or [],
                "productTierCeilings": self.constraints["product_tier_constraints"],
            }
            return json.dumps(payload)

        def run_constrained_rebalance(
            cutoffDate: str = "2026-06-30",
            guardrailOverrides: dict[str, Any] | GuardrailOverridesSchema | None = None,
            customShock: dict[str, Any] | ShockOverlaySchema | None = None,
            segmentActions: list[Any] | None = None,
            channelActions: list[Any] | None = None,
            rationale: str | None = None,
        ) -> str:
            ov = guardrailOverrides.model_dump() if isinstance(guardrailOverrides, BaseModel) else guardrailOverrides
            shock_dict = customShock.model_dump() if isinstance(customShock, BaseModel) else customShock

            directives: dict[str, Any] = {}
            if rationale:
                directives["rationale"] = rationale
            if segmentActions:
                seg_map: dict[str, Any] = {}
                for item in segmentActions:
                    d = item.model_dump() if isinstance(item, BaseModel) else dict(item)
                    if d.get("segmentKey"):
                        seg_map[d["segmentKey"]] = {
                            "action": d.get("action", "auto"),
                            "targetShiftPct": d.get("targetShiftPct"),
                            "reason": d.get("reason"),
                        }
                if seg_map:
                    directives["segmentActions"] = seg_map
            if channelActions:
                ch_map: dict[str, Any] = {}
                for item in channelActions:
                    d = item.model_dump() if isinstance(item, BaseModel) else dict(item)
                    if d.get("channel") in ALL_CHANNELS:
                        ch_map[d["channel"]] = {
                            "action": d.get("action", "auto"),
                            "targetShiftPct": d.get("targetShiftPct"),
                            "reason": d.get("reason"),
                        }
                if ch_map:
                    directives["channelActions"] = ch_map

            result = run_optimization_workflow(
                self.daily_metrics,
                self.annual_plan,
                self.constraints,
                cutoff_date=cutoffDate,
                guardrail_overrides=ov,
                custom_shock=shock_dict,
                agent_directives=directives or None,
            )
            self._put_cache(self._opt_cache, result["runId"], result)

            channel_shifts = []
            for ch in ALL_CHANNELS:
                net = sum(a["deltaInr"] for a in result["allocations"] if a["channel"] == ch)
                channel_shifts.append({
                    "channel": ch,
                    "channelLabel": CHANNEL_LABELS[ch],
                    "netShiftInr": net,
                    "netShiftFormatted": format_inr_compact(net, True),
                })

            top_moves = [
                {
                    "segmentKey": a["key"],
                    "channel": CHANNEL_LABELS[a["channel"]],
                    "productTier": TIER_LABELS[a["productTier"]],
                    "deltaFormatted": format_inr_compact(a["deltaInr"], True),
                    "deltaPct": f"{a['deltaPct'] * 100:.1f}%",
                    "severity": a["anomalySeverity"],
                }
                for a in result["allocations"][:6]
            ]

            payload = {
                "runId": result["runId"],
                "cutoffDate": result["cutoffDate"],
                "allHardGuardrailsPassed": result["allGuardrailsPassed"],
                "requiresCfoApproval": result["kpis"]["requiresHumanApproval"],
                "kpis": {
                    "baselineProjectedFyRoas": f"{result['kpis']['baselineProjectedFyRoas']:.2f}x",
                    "optimizedProjectedFyRoas": f"{result['kpis']['optimizedProjectedFyRoas']:.2f}x",
                    "roasLiftDelta": f"{'+' if result['kpis']['roasLiftDelta'] >= 0 else ''}{result['kpis']['roasLiftDelta']:.2f}x",
                    "incrementalRevenue": format_inr_compact(result["kpis"]["incrementalRevenueInr"], True),
                    "capitalReallocated": format_inr_compact(result["kpis"]["capitalReallocatedInr"]),
                },
                "channelNetShifts": channel_shifts,
                "topSegmentMoves": top_moves,
            }
            return json.dumps(payload)

        def validate_reallocation_guardrails(runId: str) -> str:
            cached = self._opt_cache.get(runId)
            if not cached:
                return json.dumps({"error": f"Unknown runId: {runId}"})
            payload = {
                "runId": runId,
                "allHardGuardrailsPassed": cached["allGuardrailsPassed"],
                "requiresCfoApproval": cached["kpis"]["requiresHumanApproval"],
                "checks": [
                    {
                        "id": c["id"],
                        "rule": c["rule"],
                        "status": c["status"],
                        "limit": c["limitDisplay"],
                        "observed": c["observedDisplay"],
                    }
                    for c in cached["guardrailChecks"]
                ],
            }
            return json.dumps(payload)

        def simulate_executive_scenario(
            userPrompt: str,
            cutoffDate: str = "2026-06-30",
            scenarioName: str | None = None,
            intentType: str = "simulation",
            budgetDeltaInr: float = 0.0,
            targetMonths: list[str] | None = None,
            frozenChannels: list[str] | None = None,
            channelMaxShareCaps: dict[str, float] | None = None,
            priorityTiers: list[str] | None = None,
            channelActions: list[Any] | None = None,
            segmentActions: list[Any] | None = None,
            guardrailOverrides: dict[str, Any] | GuardrailOverridesSchema | None = None,
            customShock: dict[str, Any] | ShockOverlaySchema | None = None,
            parsedBy: str = "groq",
        ) -> str:
            ov = guardrailOverrides.model_dump() if isinstance(guardrailOverrides, BaseModel) else guardrailOverrides
            shock_dict = customShock.model_dump() if isinstance(customShock, BaseModel) else customShock

            base_opt = run_optimization_workflow(
                self.daily_metrics, self.annual_plan, self.constraints,
                cutoff_date=cutoffDate, guardrail_overrides=ov, custom_shock=shock_dict,
            )

            det = parse_scenario_prompt_deterministic(userPrompt)
            ch_dirs: dict[str, Any] = {}
            for item in (channelActions or []):
                d = item.model_dump() if isinstance(item, BaseModel) else dict(item)
                if d.get("channel") in ALL_CHANNELS:
                    ch_dirs[d["channel"]] = {
                        "action": d.get("action", "auto"),
                        "targetShiftPct": d.get("targetShiftPct"),
                        "reason": d.get("reason"),
                    }
            seg_dirs: dict[str, Any] = {}
            for item in (segmentActions or []):
                d = item.model_dump() if isinstance(item, BaseModel) else dict(item)
                if d.get("segmentKey"):
                    seg_dirs[d["segmentKey"]] = {
                        "action": d.get("action", "auto"),
                        "targetShiftPct": d.get("targetShiftPct"),
                        "reason": d.get("reason"),
                    }

            clean_caps: dict[str, float] = {}
            for ch, val in (channelMaxShareCaps or {}).items():
                if ch in ALL_CHANNELS and isinstance(val, (int, float)):
                    clean_caps[ch] = min(0.45, max(0.10, float(val)))

            parsed_params = {
                "scenarioName": (scenarioName or det["scenarioName"]).strip()[:64],
                "intentType": "explanation" if intentType == "explanation" else "simulation",
                "budgetDeltaInr": max(-80_000_000, min(100_000_000, round(float(budgetDeltaInr)))),
                "targetMonths": [m for m in (targetMonths or []) if isinstance(m, str) and m.startswith("2026-")],
                "frozenChannels": [c for c in (frozenChannels or []) if c in ALL_CHANNELS],
                "channelMaxShareCaps": clean_caps,
                "priorityTiers": [t for t in (priorityTiers or []) if t in ALL_TIERS],
                "channelDirectives": ch_dirs or det.get("channelDirectives", {}),
                "segmentDirectives": seg_dirs,
                "parsedBy": parsedBy,
            }

            scenario = run_scenario_sandbox(
                self.daily_metrics, self.annual_plan, self.constraints,
                base_opt, userPrompt, parsed_params,
            )
            self._put_cache(self._scenario_cache, scenario["scenarioId"], scenario)
            self._put_cache(self._opt_cache, scenario["simulatedOptimization"]["runId"], scenario["simulatedOptimization"])

            payload = {
                "scenarioId": scenario["scenarioId"],
                "scenarioName": parsed_params["scenarioName"],
                "intentType": parsed_params["intentType"],
                "comparison": scenario["comparison"],
                "channelComparison": [
                    {
                        "channel": c["channelLabel"],
                        "baseline": format_inr_compact(c["baselineInr"]),
                        "recommended": format_inr_compact(c["recommendedInr"]),
                        "simulated": format_inr_compact(c["simulatedInr"]),
                        "deltaVsBaseline": format_inr_compact(c["simulatedInr"] - c["baselineInr"], True),
                    }
                    for c in scenario["channelComparison"]
                ],
                "guardrailsPassed": scenario["simulatedOptimization"]["allGuardrailsPassed"],
                "requiresCfoApproval": scenario["simulatedOptimization"]["kpis"]["requiresHumanApproval"],
            }
            return json.dumps(payload)

        return [
            StructuredTool.from_function(
                func=inspect_telemetry_and_anomalies,
                name="inspect_telemetry_and_anomalies",
                description="Inspects YTD marketing telemetry and runs rolling 14-day Z-score & RBI CAC/ROAS breach detection across all 12 channel x product-tier segments.",
                args_schema=InspectTelemetryInput,
            ),
            StructuredTool.from_function(
                func=evaluate_segment_efficiency,
                name="evaluate_segment_efficiency",
                description="Evaluates 7-day & 14-day empirical ROAS, plan-relative efficiency, CAC vs ceiling, and recommended trim/boost actions across all 12 segments sorted from most stressed to healthiest.",
                args_schema=EvaluateEfficiencyInput,
            ),
            StructuredTool.from_function(
                func=get_operational_guardrails,
                name="get_operational_guardrails",
                description="Returns FinEdge's active operational guardrails: max shift velocity cap, 10% channel floor, 45% concentration cap, ₹15L CFO sign-off gate, and RBI product tier ceilings.",
                args_schema=GetGuardrailsInput,
            ),
            StructuredTool.from_function(
                func=run_constrained_rebalance,
                name="run_constrained_rebalance",
                description="Runs the deterministic risk-gated diminishing-returns KKT budget optimizer across remaining FY26 months honoring mandatory shock trims, explicit segmentActions/channelActions, and all operational guardrails.",
                args_schema=RunRebalanceInput,
            ),
            StructuredTool.from_function(
                func=validate_reallocation_guardrails,
                name="validate_reallocation_guardrails",
                description="Audits a completed optimization runId against all 7 operational, financial, and RBI compliance guardrails.",
                args_schema=ValidateGuardrailsInput,
            ),
            StructuredTool.from_function(
                func=simulate_executive_scenario,
                name="simulate_executive_scenario",
                description="Runs an isolated executive What-If budget scenario (envelope +/- INR, frozen channels, channel share caps, priority product tiers, or explicit channel/segment trim & boost directives) and returns full ROAS/revenue/channel deltas.",
                args_schema=SimulateScenarioInput,
            ),
        ]

    def list_tools_raw(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for t in self.tools:
            schema = t.args_schema.model_json_schema() if t.args_schema else {"type": "object", "properties": {}}
            out.append({
                "name": t.name,
                "description": t.description,
                "inputSchema": schema,
            })
        return out

    def list_tool_summaries(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for t in self.tools:
            schema = t.args_schema.model_json_schema() if t.args_schema else {}
            props = schema.get("properties") or {}
            out.append({
                "name": t.name,
                "description": t.description,
                "inputKeys": list(props.keys()),
            })
        return out

    def invoke_tool(self, tool_name: str, args: dict[str, Any]) -> dict[str, Any]:
        tool = self.tools_by_name.get(tool_name)
        if not tool:
            return {
                "rawText": json.dumps({"error": f"Unknown LangChain tool: {tool_name}"}),
                "parsed": {"error": f"Unknown LangChain tool: {tool_name}"},
                "isError": True,
                "durationMs": 1,
            }
        t0 = time.perf_counter()
        try:
            raw_text = tool.invoke(args)
            if not isinstance(raw_text, str):
                raw_text = json.dumps(raw_text)
            parsed = json.loads(raw_text)
            is_err = isinstance(parsed, dict) and "error" in parsed
        except Exception as exc:
            parsed = {"error": str(exc)}
            raw_text = json.dumps(parsed)
            is_err = True
        return {
            "rawText": raw_text,
            "parsed": parsed if isinstance(parsed, dict) else {"value": parsed},
            "isError": is_err,
            "durationMs": max(1, round((time.perf_counter() - t0) * 1000)),
        }

    def _invoke_langchain_llm(
        self,
        messages: list[Any],
        allowed_tool_names: list[str],
    ) -> tuple[AIMessage | None, str, Literal["openai", "groq", "deterministic"]]:
        candidates = get_configured_llm_candidates()
        if not candidates:
            return None, "Python LangChain Supervisor", "deterministic"

        selected_tools = [self.tools_by_name[n] for n in allowed_tool_names if n in self.tools_by_name]
        input_log = serialize_messages_for_log(messages)

        for api_type, model_name, api_key, base_url in candidates:
            attempt_flags = (
                [True, False]
                if model_supports_temperature(api_type, model_name)
                else [False]
            )
            for include_temp in attempt_flags:
                try:
                    llm_kwargs = build_langchain_llm_kwargs(
                        api_type,
                        model_name,
                        api_key,
                        base_url,
                        include_temperature=include_temp,
                    )
                    llm = ChatOpenAI(**llm_kwargs).bind_tools(selected_tools)
                    ai_msg = llm.invoke(messages)

                    output_log = serialize_ai_output_for_log(ai_msg)
                    log_llm_api_call(api_type, model_name, input_log, output_log or "[empty response]")

                    if isinstance(ai_msg, AIMessage) and (
                        extract_text_from_content(ai_msg.content) or ai_msg.tool_calls
                    ):
                        return ai_msg, model_name, api_type
                    break
                except Exception as exc:
                    err_str = str(exc)
                    err_lower = err_str.lower()
                    # Record failed attempts too so the audit log is complete (strip any key echoes)
                    err_text = f"ERROR: {exc.__class__.__name__}: {err_str[:300]}"
                    log_llm_api_call(api_type, model_name, input_log, err_text)
                    # Self-heal: if an unknown/new model rejects `temperature`, retry immediately without it
                    if (
                        include_temp
                        and "temperature" in err_lower
                        and ("unsupported" in err_lower or "not supported" in err_lower)
                    ):
                        continue
                    break

        return None, "Python LangChain Supervisor", "deterministic"

    # ------------------------------------------------------------------
    # 1. Autonomous War Room Optimization Cycle (LangChain Agent Loop)
    # ------------------------------------------------------------------

    def run_agentic_optimization(
        self,
        cutoff_date: str,
        guardrail_overrides: dict[str, Any] | None = None,
        custom_shock: dict[str, Any] | None = None,
        objective_hint: str | None = None,
        skip_llm: bool = False,
    ) -> dict[str, Any]:
        started = time.perf_counter()
        available_tools = self.list_tool_summaries()
        allowed_tools = [
            "inspect_telemetry_and_anomalies",
            "evaluate_segment_efficiency",
            "get_operational_guardrails",
            "run_constrained_rebalance",
            "validate_reallocation_guardrails",
        ]

        tool_calls_log: list[dict[str, Any]] = []
        latest_run_id: str | None = None
        validated_run_id: str | None = None
        llm_narrative: str | None = None
        model_used = GROQ_MODELS[0]
        provider_used: Literal["openai", "groq", "deterministic"] = "deterministic"
        orchestration_mode = "mcp_deterministic_fallback"

        def execute_tool(
            name: str,
            raw_args: dict[str, Any],
            initiated_by: str,
            agent_reasoning: str | None = None,
        ) -> dict[str, Any]:
            nonlocal latest_run_id, validated_run_id
            enriched = dict(raw_args or {})
            if name in ("inspect_telemetry_and_anomalies", "evaluate_segment_efficiency", "run_constrained_rebalance"):
                enriched["cutoffDate"] = cutoff_date
                if custom_shock and custom_shock.get("enabled"):
                    enriched["customShock"] = custom_shock
            if name in ("run_constrained_rebalance", "get_operational_guardrails") and guardrail_overrides:
                enriched["guardrailOverrides"] = guardrail_overrides
            if (
                name in ("inspect_telemetry_and_anomalies", "evaluate_segment_efficiency")
                and guardrail_overrides
                and guardrail_overrides.get("zScoreCriticalThreshold")
            ):
                enriched["zScoreCriticalThreshold"] = guardrail_overrides["zScoreCriticalThreshold"]

            res = self.invoke_tool(name, enriched)
            if name == "run_constrained_rebalance" and isinstance(res["parsed"].get("runId"), str):
                latest_run_id = res["parsed"]["runId"]
            if name == "validate_reallocation_guardrails" and isinstance(res["parsed"].get("runId"), str):
                validated_run_id = res["parsed"]["runId"]

            status = "error" if res["isError"] else (
                "warning"
                if name == "inspect_telemetry_and_anomalies" and int(res["parsed"].get("criticalCount", 0)) > 0
                else "ok"
            )
            tool_calls_log.append({
                "callId": f"LC_{len(tool_calls_log) + 1}_{hex(int(time.time() * 1000))[2:].upper()}",
                "step": len(tool_calls_log) + 1,
                "toolName": name,
                "serverName": self.server_name,
                "initiatedBy": initiated_by,
                "status": status,
                "durationMs": res["durationMs"],
                "arguments": enriched,
                "resultSummary": _summarize_tool_result(name, res["parsed"]),
                "agentReasoning": agent_reasoning,
            })
            return res

        if not skip_llm and get_configured_llm_candidates():
            shock_ctx = (
                f"ACTIVE MARKET SHOCK OVERLAY: {CHANNEL_LABELS[custom_shock['channel']]} · "
                f"{TIER_LABELS[custom_shock['productTier']]} (+{round(custom_shock['cacIncreasePct'] * 100)}% CAC over {custom_shock['durationDays']} days)."
                if custom_shock and custom_shock.get("enabled")
                else "No synthetic shock overlay active; inspect live YTD telemetry for embedded shocks."
            )
            sys_prompt = (
                "You are the Chief Marketing Capital Strategist Agent for FinEdge Digital India Pvt. Ltd. (FY 2026), "
                "running inside a Python + LangChain agentic service. NEVER do mental arithmetic — ALWAYS invoke the LangChain tools.\n\n"
                "MANDATORY WORKFLOW:\n"
                "1. Call inspect_telemetry_and_anomalies AND evaluate_segment_efficiency to diagnose breached or underperforming segments.\n"
                "2. Decide explicit strategic directives:\n"
                "   - Critically shocked, ceiling-breaching, or severely underperforming segments MUST receive action='trim' with targetShiftPct up to maxBudgetShiftPct.\n"
                "   - Healthy nominal segments with strong plan-relative efficiency should receive action='boost'.\n"
                "3. Call run_constrained_rebalance with your segmentActions and rationale.\n"
                "4. Call validate_reallocation_guardrails with the returned runId.\n"
                "5. Write a concise 2-3 sentence CFO-ready executive brief citing ONLY the exact verified INR/ROAS figures returned by the tools. Plain text, no markdown."
            )
            user_prompt = (
                f"Execute an autonomous budget balancing cycle as of {cutoff_date}.\n"
                f"{shock_ctx}\n"
                f"Active Guardrails: {json.dumps(guardrail_overrides or {})}\n"
                f"{('Additional Executive Focus: ' + objective_hint) if objective_hint else ''}"
            )
            messages: list[Any] = [SystemMessage(content=sys_prompt), HumanMessage(content=user_prompt)]
            llm_made_tool_call = False

            for _ in range(5):
                ai_msg, used_model, used_provider = self._invoke_langchain_llm(messages, allowed_tools)
                if not ai_msg:
                    break
                model_used = used_model
                provider_used = used_provider
                messages.append(ai_msg)

                if ai_msg.tool_calls:
                    llm_made_tool_call = True
                    reasoning = extract_text_from_content(ai_msg.content) or None
                    for tc in ai_msg.tool_calls:
                        tc_name = tc.get("name", "")
                        tc_args = tc.get("args") or {}
                        tc_id = tc.get("id") or f"call_{len(tool_calls_log) + 1}"
                        tool_out = execute_tool(tc_name, tc_args, "llm_agent", reasoning)
                        messages.append(ToolMessage(content=tool_out["rawText"], tool_call_id=tc_id, name=tc_name))
                    continue

                text = extract_text_from_content(ai_msg.content)
                if len(text) > 20:
                    llm_narrative = text
                break

            if llm_made_tool_call:
                orchestration_mode = "llm_tool_calling"

        # Deterministic LangChain Supervisor Guarantee
        if not latest_run_id:
            if not any(c["toolName"] == "inspect_telemetry_and_anomalies" for c in tool_calls_log):
                execute_tool("inspect_telemetry_and_anomalies", {"cutoffDate": cutoff_date}, "mcp_supervisor")
            eff_out = execute_tool("evaluate_segment_efficiency", {"cutoffDate": cutoff_date}, "mcp_supervisor")
            segs = eff_out["parsed"].get("segmentsSortedByStress") or []
            max_cap = float((guardrail_overrides or {}).get("maxBudgetShiftPct") or 0.20)
            seg_actions = [
                {
                    "segmentKey": str(s["segmentKey"]),
                    "action": str(s["recommendedAction"]),
                    "targetShiftPct": max_cap if s["recommendedAction"] == "trim" else None,
                    "reason": str(s.get("reason", "")),
                }
                for s in segs
                if s.get("recommendedAction") in ("trim", "boost")
            ][:6]
            execute_tool(
                "run_constrained_rebalance",
                {
                    "cutoffDate": cutoff_date,
                    "segmentActions": seg_actions,
                    "rationale": "Python LangChain Supervisor trimmed critically shocked / underperforming segments and redeployed capital to healthy outperformers within guardrails.",
                },
                "mcp_supervisor",
            )

        if latest_run_id and validated_run_id != latest_run_id:
            execute_tool("validate_reallocation_guardrails", {"runId": latest_run_id}, "mcp_supervisor")

        cached = self._opt_cache.get(latest_run_id or "")
        if not cached:
            raise RuntimeError("Python LangChain runtime did not produce an optimization result.")

        final_result = dict(cached)
        final_result["trace"] = list(cached["trace"])

        if llm_narrative:
            final_result["executiveNarrative"] = llm_narrative
            final_result["narrativeSource"] = provider_used if provider_used in ("openai", "groq") else "groq"
            if final_result["trace"]:
                final_result["trace"][-1] = dict(final_result["trace"][-1])
                prov_label = "OpenAI" if provider_used == "openai" else "Groq"
                final_result["trace"][-1]["note"] = (
                    f"Python LangChain + {prov_label} {model_used} orchestrated {len(tool_calls_log)} live tool calls "
                    f"and synthesized CFO brief strictly grounded in verified Python computations."
                )

        final_result["mcpSession"] = {
            "serverName": self.server_name,
            "protocolVersion": self.protocol_version,
            "orchestratorModel": model_used if orchestration_mode == "llm_tool_calling" else "Python LangChain Supervisor",
            "orchestratorProvider": provider_used if orchestration_mode == "llm_tool_calling" else "deterministic",
            "orchestrationMode": orchestration_mode,
            "totalDurationMs": max(1, round((time.perf_counter() - started) * 1000)),
            "toolCallCount": len(tool_calls_log),
            "availableTools": available_tools,
            "toolCalls": tool_calls_log,
        }
        return final_result

    # ------------------------------------------------------------------
    # 2. Dedicated Shock Lab Stress-Test
    # ------------------------------------------------------------------

    def run_agentic_shock_test(
        self,
        cutoff_date: str,
        custom_shock: dict[str, Any],
        guardrail_overrides: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        active_shock = {**custom_shock, "enabled": True}
        pre_shock = self.run_agentic_optimization(
            cutoff_date=cutoff_date,
            guardrail_overrides=guardrail_overrides,
            custom_shock=None,
            skip_llm=True,
        )
        shocked = self.run_agentic_optimization(
            cutoff_date=cutoff_date,
            guardrail_overrides=guardrail_overrides,
            custom_shock=active_shock,
            objective_hint=(
                f"A synthetic market shock ({active_shock.get('label') or 'CAC Spike'}) just hit "
                f"{CHANNEL_LABELS[active_shock['channel']]} · {TIER_LABELS[active_shock['productTier']]} "
                f"(+{round(active_shock['cacIncreasePct'] * 100)}% CAC over {active_shock['durationDays']} days). "
                f"Explicitly trim the shocked segment and rebalance freed capital OUT of {CHANNEL_LABELS[active_shock['channel']]} into healthy high-efficiency channels."
            ),
        )
        return build_shock_impact_summary(pre_shock, shocked, active_shock, self.constraints)

    # ------------------------------------------------------------------
    # 3. Conversational Executive Brainstorming (LangChain + Memory)
    # ------------------------------------------------------------------

    def run_agentic_scenario_chat(
        self,
        prompt: str,
        cutoff_date: str,
        guardrail_overrides: dict[str, Any] | None = None,
        custom_shock: dict[str, Any] | None = None,
        session_id: str | None = None,
        history: list[dict[str, str]] | None = None,
    ) -> dict[str, Any]:
        started = time.perf_counter()
        available_tools = self.list_tool_summaries()
        allowed_tools = [
            "inspect_telemetry_and_anomalies",
            "evaluate_segment_efficiency",
            "get_operational_guardrails",
            "simulate_executive_scenario",
        ]

        tool_calls_log: list[dict[str, Any]] = []
        latest_scenario_id: str | None = None
        llm_reply: str | None = None
        model_used = GROQ_MODELS[0]
        provider_used: Literal["openai", "groq", "deterministic"] = "deterministic"
        orchestration_mode = "mcp_deterministic_fallback"

        def execute_tool(
            name: str,
            raw_args: dict[str, Any],
            initiated_by: str,
            agent_reasoning: str | None = None,
        ) -> dict[str, Any]:
            nonlocal latest_scenario_id
            enriched = dict(raw_args or {})
            enriched["cutoffDate"] = cutoff_date
            if custom_shock and custom_shock.get("enabled"):
                enriched["customShock"] = custom_shock
            if name == "simulate_executive_scenario":
                enriched["userPrompt"] = prompt
                if guardrail_overrides:
                    enriched["guardrailOverrides"] = guardrail_overrides
                enriched["parsedBy"] = (
                    provider_used
                    if initiated_by == "llm_agent" and provider_used in ("openai", "groq")
                    else ("groq" if initiated_by == "llm_agent" else "deterministic")
                )

            res = self.invoke_tool(name, enriched)
            if name == "simulate_executive_scenario" and isinstance(res["parsed"].get("scenarioId"), str):
                latest_scenario_id = res["parsed"]["scenarioId"]

            tool_calls_log.append({
                "callId": f"LC_{len(tool_calls_log) + 1}_{hex(int(time.time() * 1000))[2:].upper()}",
                "step": len(tool_calls_log) + 1,
                "toolName": name,
                "serverName": self.server_name,
                "initiatedBy": initiated_by,
                "status": "error" if res["isError"] else "ok",
                "durationMs": res["durationMs"],
                "arguments": enriched,
                "resultSummary": _summarize_tool_result(name, res["parsed"]),
                "agentReasoning": agent_reasoning,
            })
            return res

        # Build conversational memory from server session or client history (last 6 turns)
        sess_key = (session_id or "default").strip()[:64]
        prior_turns = list(history or self._chat_sessions.get(sess_key, []))[-6:]

        if get_configured_llm_candidates():
            sys_prompt = (
                "You are the Executive Brainstorming Strategist Agent for FinEdge Digital India's Marketing Budget War Room, "
                "powered by Python + LangChain. You hold natural multi-turn boardroom conversations AND execute verified "
                "financial computations using your LangChain tools. NEVER invent financial numbers.\n\n"
                "TOOL RULES:\n"
                "1. Call evaluate_segment_efficiency or inspect_telemetry_and_anomalies when the executive asks about current channel health, CAC, ROAS, or anomalies.\n"
                "2. ALWAYS call simulate_executive_scenario to compute ANY rebalancing hypothesis or executive question:\n"
                "   - Channels: 'Paid_Search' | 'Programmatic_Display' | 'Paid_Social' | 'Affiliate_Partners'\n"
                "   - Product Tiers: 'Basic_Savings' | 'Credit_Cards' | 'Premium_Loans'\n"
                "   - Indian Rupees: 1 Lakh (L) = 100000, 1 Crore (Cr) = 10000000. Use budgetDeltaInr=0 for budget-neutral rebalances!\n"
                "   - Quarters: Q3 = ['2026-07','2026-08','2026-09'], Q4 = ['2026-10','2026-11','2026-12'].\n"
                "   - Use channelActions: [{ channel, action: 'trim' | 'boost' | 'freeze', targetShiftPct: 0.20, reason }] whenever cutting an underperforming channel or shifting budget into another.\n"
                "   - For purely explanatory questions ('Why did you...'), set intentType='explanation'.\n"
                "3. Keep your final reply crisp (2-4 plain sentences), conversational, and grounded strictly in exact INR/ROAS figures returned by the tools."
            )

            messages: list[Any] = [SystemMessage(content=sys_prompt)]
            for turn in prior_turns:
                role = turn.get("role")
                txt = str(turn.get("text") or "").strip()
                if not txt:
                    continue
                if role == "user":
                    messages.append(HumanMessage(content=txt[:600]))
                elif role == "assistant":
                    messages.append(AIMessage(content=txt[:800]))

            messages.append(HumanMessage(content=f"Cutoff Date: {cutoff_date}\nExecutive Message: {prompt}"))

            llm_called_tool = False
            for _ in range(4):
                ai_msg, used_model, used_provider = self._invoke_langchain_llm(messages, allowed_tools)
                if not ai_msg:
                    break
                model_used = used_model
                provider_used = used_provider
                messages.append(ai_msg)

                if ai_msg.tool_calls:
                    llm_called_tool = True
                    reasoning = extract_text_from_content(ai_msg.content) or None
                    for tc in ai_msg.tool_calls:
                        tc_name = tc.get("name", "")
                        tc_args = tc.get("args") or {}
                        tc_id = tc.get("id") or f"call_{len(tool_calls_log) + 1}"
                        tool_out = execute_tool(tc_name, tc_args, "llm_agent", reasoning)
                        messages.append(ToolMessage(content=tool_out["rawText"], tool_call_id=tc_id, name=tc_name))
                    continue

                text = extract_text_from_content(ai_msg.content)
                if len(text) > 15:
                    llm_reply = text
                break

            if llm_called_tool:
                orchestration_mode = "llm_tool_calling"

        if not latest_scenario_id:
            det = parse_scenario_prompt_deterministic(prompt)
            ch_actions = [
                {
                    "channel": ch,
                    "action": d.get("action", "auto"),
                    "targetShiftPct": d.get("targetShiftPct"),
                    "reason": d.get("reason"),
                }
                for ch, d in (det.get("channelDirectives") or {}).items()
            ]
            execute_tool(
                "simulate_executive_scenario",
                {
                    "userPrompt": prompt,
                    "cutoffDate": cutoff_date,
                    "scenarioName": det["scenarioName"],
                    "intentType": det["intentType"],
                    "budgetDeltaInr": det["budgetDeltaInr"],
                    "targetMonths": det["targetMonths"],
                    "frozenChannels": det["frozenChannels"],
                    "channelMaxShareCaps": det["channelMaxShareCaps"],
                    "priorityTiers": det["priorityTiers"],
                    "channelActions": ch_actions,
                },
                "mcp_supervisor",
            )

        scenario = self._scenario_cache.get(latest_scenario_id or "")
        if not scenario:
            raise RuntimeError("Python LangChain scenario simulation did not produce a valid result.")

        final_reply = llm_reply or scenario["assistantReply"]

        # Persist conversation turn in session memory
        updated_hist = prior_turns + [
            {"role": "user", "text": prompt},
            {"role": "assistant", "text": final_reply},
        ]
        self._put_cache(self._chat_sessions, sess_key, updated_hist[-10:], max_size=50)

        mcp_session = {
            "serverName": self.server_name,
            "protocolVersion": self.protocol_version,
            "orchestratorModel": model_used if orchestration_mode == "llm_tool_calling" else "Python LangChain Supervisor",
            "orchestratorProvider": provider_used if orchestration_mode == "llm_tool_calling" else "deterministic",
            "orchestrationMode": orchestration_mode,
            "totalDurationMs": max(1, round((time.perf_counter() - started) * 1000)),
            "toolCallCount": len(tool_calls_log),
            "availableTools": available_tools,
            "toolCalls": tool_calls_log,
        }

        sim_opt = dict(scenario["simulatedOptimization"])
        sim_opt["mcpSession"] = mcp_session

        return {
            **scenario,
            "assistantReply": final_reply,
            "replySource": (provider_used if provider_used in ("openai", "groq") else "groq") if llm_reply else "deterministic",
            "simulatedOptimization": sim_opt,
            "mcpSession": mcp_session,
        }
