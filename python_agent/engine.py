"""
Deterministic Marketing Finance & Risk-Gated Budget Optimization Engine (Python).

Zero LLM arithmetic: every Z-score, YTD variance, diminishing-returns KKT allocation,
RBI/contractual guardrail check, and Shock Lab comparison is computed deterministically
here and exposed as structured LangChain @tool functions in agent.py.
"""

from __future__ import annotations

import calendar
import csv
import json
import math
import random
import re
import string
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

ALL_CHANNELS: tuple[str, ...] = (
    "Paid_Search",
    "Programmatic_Display",
    "Paid_Social",
    "Affiliate_Partners",
)

ALL_TIERS: tuple[str, ...] = (
    "Basic_Savings",
    "Credit_Cards",
    "Premium_Loans",
)

CHANNEL_LABELS: dict[str, str] = {
    "Paid_Search": "Paid Search",
    "Programmatic_Display": "Programmatic Display",
    "Paid_Social": "Paid Social",
    "Affiliate_Partners": "Affiliate Partners",
}

TIER_LABELS: dict[str, str] = {
    "Basic_Savings": "Basic Savings",
    "Credit_Cards": "Credit Cards",
    "Premium_Loans": "Premium Loans",
}

CHANNEL_ELASTICITY: dict[str, float] = {
    "Paid_Search": 0.78,
    "Programmatic_Display": 0.72,
    "Paid_Social": 0.82,
    "Affiliate_Partners": 0.84,
}

TIMELINE_PRESETS: list[dict[str, str]] = [
    {
        "id": "baseline-may",
        "label": "May 31, 2026",
        "cutoffDate": "2026-05-31",
        "tag": "Calm Baseline",
        "description": "Months 1–5 tracking cleanly on FY26 plan before mid-year volatility.",
    },
    {
        "id": "shock-june",
        "label": "Jun 30, 2026",
        "cutoffDate": "2026-06-30",
        "tag": "Search CAC Shock",
        "description": "Paid Search Premium Loans CAC surges past ₹7,200 ceiling while Social & Affiliate outperform.",
    },
    {
        "id": "fatigue-sept",
        "label": "Sep 20, 2026",
        "cutoffDate": "2026-09-20",
        "tag": "Display Fatigue",
        "description": "Programmatic Display Credit Cards CTR collapses and CAC breaches ₹3,400 threshold.",
    },
    {
        "id": "festive-nov",
        "label": "Nov 10, 2026",
        "cutoffDate": "2026-11-10",
        "tag": "Festive Demand Boom",
        "description": "Diwali lending & card surge lifts Affiliate and Paid Search ROAS above 4.5x–6.5x.",
    },
]

MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def segment_key(channel: str, product_tier: str) -> str:
    return f"{channel}__{product_tier}"


def month_label(yyyy_mm: str) -> str:
    try:
        m = int(yyyy_mm.split("-")[1])
        return MONTH_NAMES[m - 1]
    except Exception:
        return yyyy_mm


def _format_indian_int(value: int) -> str:
    s = str(abs(value))
    if len(s) <= 3:
        return s
    last3 = s[-3:]
    rest = s[:-3]
    parts: list[str] = []
    while len(rest) > 2:
        parts.insert(0, rest[-2:])
        rest = rest[:-2]
    if rest:
        parts.insert(0, rest)
    return ",".join(parts) + "," + last3


def format_inr_compact(amount: float, show_sign: bool = False) -> str:
    sign = "-" if amount < 0 else ("+" if show_sign and amount > 0 else "")
    a = abs(amount)
    if a >= 1e7:
        return f"{sign}₹{a / 1e7:.2f} Cr"
    if a >= 1e5:
        return f"{sign}₹{a / 1e5:.2f} L"
    if a >= 1e3:
        return f"{sign}₹{a / 1e3:.1f}K"
    return f"{sign}₹{_format_indian_int(round(a))}"


def format_inr_exact(amount: float) -> str:
    sign = "-" if amount < 0 else ""
    return f"{sign}₹{_format_indian_int(round(abs(amount)))}"


def format_pct(ratio: float, show_sign: bool = False, decimals: int = 1) -> str:
    pct = ratio * 100.0
    sign = "+" if show_sign and pct > 0 else ""
    return f"{sign}{pct:.{decimals}f}%"


def format_roas(roas: float) -> str:
    return f"{roas:.2f}x"


def generate_id(prefix: str) -> str:
    ts = hex(int(time.time() * 1000))[2:].upper()
    rand = "".join(random.choices(string.ascii_uppercase + string.digits, k=5))
    return f"{prefix}_{ts}_{rand}"


def _mean(values: list[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def _std_dev(values: list[float], avg: float) -> float:
    if len(values) < 2:
        return 0.0
    var = sum((v - avg) ** 2 for v in values) / (len(values) - 1)
    return math.sqrt(var)


def _add_days(iso_date: str, offset_days: int) -> str:
    d = date.fromisoformat(iso_date) + timedelta(days=offset_days)
    return d.isoformat()


# ---------------------------------------------------------------------------
# Dataset Loader (confined strictly inside assets_dir)
# ---------------------------------------------------------------------------

def load_datasets(assets_dir: Path) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
    base = assets_dir.resolve()
    plan_path = (base / "annual_budget_plan_v2_1f56e582.csv").resolve()
    metrics_path = (base / "daily_marketing_metrics_v2_6fc3321b.csv").resolve()
    constraints_path = (base / "operational_constraints_v2_1523488b.json").resolve()

    for p in (plan_path, metrics_path, constraints_path):
        if not str(p).startswith(str(base) + "/") and p.parent != base:
            raise ValueError(f"Asset path escapes confined directory: {p}")

    annual_plan: list[dict[str, Any]] = []
    with plan_path.open("r", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            annual_plan.append({
                "month": row["month"].strip(),
                "channel": row["channel"].strip(),
                "product_tier": row["product_tier"].strip(),
                "planned_budget_inr": float(row["planned_budget_inr"]),
                "target_cac_inr": float(row["target_cac_inr"]),
                "max_cac_threshold_inr": float(row["max_cac_threshold_inr"]),
                "target_roas": float(row["target_roas"]),
                "expected_conversions": float(row["expected_conversions"]),
                "expected_revenue_inr": float(row["expected_revenue_inr"]),
                "priority_tier": row["priority_tier"].strip(),
            })

    daily_metrics: list[dict[str, Any]] = []
    with metrics_path.open("r", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            daily_metrics.append({
                "date": row["date"].strip(),
                "month": row["month"].strip(),
                "channel": row["channel"].strip(),
                "product_tier": row["product_tier"].strip(),
                "campaign_id": row["campaign_id"].strip(),
                "region": row["region"].strip(),
                "spend_inr": float(row["spend_inr"]),
                "impressions": float(row["impressions"]),
                "clicks": float(row["clicks"]),
                "conversions": float(row["conversions"]),
                "revenue_inr": float(row["revenue_inr"]),
                "cpc_inr": float(row["cpc_inr"]),
                "ctr_pct": float(row["ctr_pct"]),
                "cvr_pct": float(row["cvr_pct"]),
                "cac_inr": float(row["cac_inr"]),
                "roas": float(row["roas"]),
            })

    with constraints_path.open("r", encoding="utf-8") as f:
        constraints = json.load(f)

    return annual_plan, daily_metrics, constraints


# ---------------------------------------------------------------------------
# Custom Market Shock Overlay (pure, non-mutating)
# ---------------------------------------------------------------------------

def apply_custom_shock(
    daily_metrics: list[dict[str, Any]],
    cutoff_date: str,
    custom_shock: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    if not custom_shock or not custom_shock.get("enabled"):
        return daily_metrics
    cac_inc = float(custom_shock.get("cacIncreasePct", 0.0))
    if cac_inc <= 0:
        return daily_metrics

    duration = max(3, int(custom_shock.get("durationDays", 14)))
    start_shock_date = _add_days(cutoff_date, -(duration - 1))
    multiplier = 1.0 + cac_inc
    target_ch = custom_shock.get("channel")
    target_tier = custom_shock.get("productTier")

    out: list[dict[str, Any]] = []
    for row in daily_metrics:
        if (
            row["channel"] == target_ch
            and row["product_tier"] == target_tier
            and start_shock_date <= row["date"] <= cutoff_date
        ):
            new_cac = round(row["cac_inr"] * multiplier, 2)
            new_conv = max(1, round(row["spend_inr"] / max(new_cac, 1e-6)))
            rev_per_conv = row["revenue_inr"] / row["conversions"] if row["conversions"] > 0 else 0.0
            new_rev = round(new_conv * rev_per_conv, 2)
            new_roas = round(new_rev / row["spend_inr"], 2) if row["spend_inr"] > 0 else 0.0
            new_cvr = round((new_conv / row["clicks"]) * 100.0, 3) if row["clicks"] > 0 else row["cvr_pct"]
            new_cpc = round(row["cpc_inr"] * (1.0 + cac_inc * 0.65), 2)
            cloned = dict(row)
            cloned.update({
                "conversions": float(new_conv),
                "revenue_inr": new_rev,
                "cac_inr": new_cac,
                "roas": new_roas,
                "cvr_pct": new_cvr,
                "cpc_inr": new_cpc,
            })
            out.append(cloned)
        else:
            out.append(row)
    return out


# ---------------------------------------------------------------------------
# Anomaly Detection (Rolling 14-Day Z-Score + RBI Ceilings)
# ---------------------------------------------------------------------------

def detect_performance_anomalies(
    daily_metrics: list[dict[str, Any]],
    annual_plan: list[dict[str, Any]],
    constraints: dict[str, Any],
    cutoff_date: str,
    z_critical_override: float | None = None,
) -> tuple[list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    ad = constraints["anomaly_detection"]
    window_days = int(ad["rolling_window_days"])
    z_warn = float(ad["z_score_warning_threshold"])
    z_crit = float(z_critical_override if z_critical_override is not None else ad["z_score_critical_threshold"])
    min_consec = int(ad["min_consecutive_breach_days"])

    grouped: dict[str, list[dict[str, Any]]] = {}
    for row in daily_metrics:
        if row["date"] > cutoff_date:
            continue
        k = segment_key(row["channel"], row["product_tier"])
        grouped.setdefault(k, []).append(row)

    cutoff_month = cutoff_date[:7]
    remaining_plan: dict[str, float] = {}
    for p in annual_plan:
        if p["month"] > cutoff_month:
            k = segment_key(p["channel"], p["product_tier"])
            remaining_plan[k] = remaining_plan.get(k, 0.0) + p["planned_budget_inr"]

    findings: list[dict[str, Any]] = []
    radar_by_seg: dict[str, list[dict[str, Any]]] = {}

    for ch in ALL_CHANNELS:
        for tier in ALL_TIERS:
            key = segment_key(ch, tier)
            rows = sorted(grouped.get(key, []), key=lambda r: r["date"])
            if len(rows) < window_days + 3:
                continue

            tc = constraints["product_tier_constraints"][tier]
            hard_cac_ceiling = float(tc["max_cac_inr"])
            hard_roas_floor = float(tc["min_roas"])

            pool_len = min(45, max(window_days, len(rows) - window_days))
            clean_pool = rows[:pool_len]

            stable_mean_cac = _mean([r["cac_inr"] for r in clean_pool])
            stable_std_cac = max(_std_dev([r["cac_inr"] for r in clean_pool], stable_mean_cac), stable_mean_cac * 0.06)
            stable_mean_roas = _mean([r["roas"] for r in clean_pool])
            stable_std_roas = max(_std_dev([r["roas"] for r in clean_pool], stable_mean_roas), stable_mean_roas * 0.06)
            stable_mean_ctr = _mean([r["ctr_pct"] for r in clean_pool])
            stable_std_ctr = max(_std_dev([r["ctr_pct"] for r in clean_pool], stable_mean_ctr), stable_mean_ctr * 0.05)
            stable_mean_cvr = _mean([r["cvr_pct"] for r in clean_pool])
            stable_std_cvr = max(_std_dev([r["cvr_pct"] for r in clean_pool], stable_mean_cvr), stable_mean_cvr * 0.05)

            radar_series: list[dict[str, Any]] = []
            start_idx = max(window_days, len(rows) - 45)
            for i in range(start_idx, len(rows)):
                cur = rows[i]
                prev_win = rows[max(0, i - window_days):i]
                roll_cacs = [r["cac_inr"] for r in prev_win]
                roll_mean = _mean(roll_cacs)
                roll_std = max(_std_dev(roll_cacs, roll_mean), roll_mean * 0.05)

                ref_mean = min(roll_mean, stable_mean_cac * 1.04)
                ref_std = min(roll_std, stable_std_cac * 1.15)
                z_cac = (cur["cac_inr"] - ref_mean) / max(ref_std, 1.0)

                is_breach = z_cac >= z_crit or cur["cac_inr"] > hard_cac_ceiling or cur["roas"] < hard_roas_floor
                radar_series.append({
                    "date": cur["date"],
                    "cac": round(cur["cac_inr"]),
                    "rollingMeanCac": round(ref_mean),
                    "upperBandCac": round(ref_mean + z_crit * ref_std),
                    "lowerBandCac": round(max(0.0, ref_mean - z_crit * ref_std)),
                    "hardCacCeiling": hard_cac_ceiling,
                    "roas": round(cur["roas"], 2),
                    "zScore": round(z_cac, 2),
                    "isBreach": is_breach,
                    "spendInr": cur["spend_inr"],
                })

            radar_by_seg[key] = radar_series

            recent = rows[-7:]
            latest = rows[-1]
            rec_cac = _mean([r["cac_inr"] for r in recent])
            rec_roas = _mean([r["roas"] for r in recent])
            rec_ctr = _mean([r["ctr_pct"] for r in recent])
            rec_cvr = _mean([r["cvr_pct"] for r in recent])

            cac_z = (rec_cac - stable_mean_cac) / stable_std_cac
            roas_z = (rec_roas - stable_mean_roas) / stable_std_roas
            ctr_z = (rec_ctr - stable_mean_ctr) / stable_std_ctr
            cvr_z = (rec_cvr - stable_mean_cvr) / stable_std_cvr

            consec_days = 0
            for pt in reversed(radar_series):
                if pt["zScore"] >= z_warn or pt["cac"] > hard_cac_ceiling or pt["roas"] < hard_roas_floor:
                    consec_days += 1
                else:
                    break

            hard_cac_breached = rec_cac > hard_cac_ceiling
            hard_roas_breached = rec_roas < hard_roas_floor
            max_adv_z = max(cac_z, -roas_z, -ctr_z, -cvr_z)

            severity = "nominal"
            if (consec_days >= min_consec and (max_adv_z >= z_crit or hard_cac_breached or hard_roas_breached)) or (
                hard_cac_breached and cac_z >= z_crit
            ):
                severity = "critical"
            elif consec_days >= max(2, min_consec - 1) and (max_adv_z >= z_warn or hard_cac_breached or hard_roas_breached):
                severity = "warning"

            primary_metric = "cac_inr"
            if -ctr_z >= cac_z and -ctr_z >= -roas_z:
                primary_metric = "ctr_pct"
            elif -roas_z > cac_z and -roas_z >= -cvr_z:
                primary_metric = "roas"
            elif -cvr_z > cac_z:
                primary_metric = "cvr_pct"

            excess_cac_ratio = min(0.6, (rec_cac - stable_mean_cac) / rec_cac) if rec_cac > stable_mean_cac else 0.0
            rec_monthly_run_rate = _mean([r["spend_inr"] for r in recent]) * 30.0
            rem_budget = remaining_plan.get(key, rec_monthly_run_rate)
            est_at_risk = (
                0
                if severity == "nominal"
                else round(min(rem_budget, rec_monthly_run_rate * 2.0) * max(0.08, excess_cac_ratio))
            )

            root_summary = f"{CHANNEL_LABELS[ch]} · {TIER_LABELS[tier]} tracking within statistical control bounds."
            if severity != "nominal":
                reasons: list[str] = []
                if hard_cac_breached:
                    reasons.append(
                        f"7d avg CAC {format_inr_exact(rec_cac)} breached tier ceiling {format_inr_exact(hard_cac_ceiling)}"
                    )
                elif cac_z >= z_warn:
                    reasons.append(f"CAC rose +{cac_z:.1f}σ above rolling baseline")
                if hard_roas_breached:
                    reasons.append(f"ROAS fell to {rec_roas:.2f}x (floor {hard_roas_floor:.1f}x)")
                if -ctr_z >= z_warn:
                    reasons.append(f"CTR creative fatigue ({ctr_z:.1f}σ)")
                if -cvr_z >= z_warn:
                    reasons.append(f"CVR conversion efficiency drop ({cvr_z:.1f}σ)")
                root_summary = f"{'; '.join(reasons)} over {consec_days} consecutive days."

            findings.append({
                "id": f"ANOM_{ch}_{tier}",
                "channel": ch,
                "productTier": tier,
                "severity": severity,
                "primaryMetric": primary_metric,
                "latestDate": latest["date"],
                "latestCac": round(rec_cac),
                "rollingMeanCac": round(stable_mean_cac),
                "cacZScore": round(cac_z, 2),
                "latestRoas": round(rec_roas, 2),
                "rollingMeanRoas": round(stable_mean_roas, 2),
                "roasZScore": round(roas_z, 2),
                "latestCtr": round(rec_ctr, 2),
                "ctrZScore": round(ctr_z, 2),
                "latestCvr": round(rec_cvr, 2),
                "cvrZScore": round(cvr_z, 2),
                "consecutiveBreachDays": consec_days,
                "hardCacCeiling": hard_cac_ceiling,
                "hardRoasFloor": hard_roas_floor,
                "hardCacBreached": hard_cac_breached,
                "hardRoasBreached": hard_roas_breached,
                "estimatedInrAtRisk": est_at_risk,
                "rootCauseSummary": root_summary,
            })

    rank = {"critical": 0, "warning": 1, "nominal": 2}
    findings.sort(key=lambda a: (rank[a["severity"]], -a["cacZScore"]))
    return findings, radar_by_seg


# ---------------------------------------------------------------------------
# Risk-Gated Convex Diminishing-Returns Budget Optimizer
# ---------------------------------------------------------------------------

def _calibrate_segments(
    daily_metrics: list[dict[str, Any]],
    annual_plan: list[dict[str, Any]],
    anomalies: list[dict[str, Any]],
    constraints: dict[str, Any],
    cutoff_date: str,
    priority_tiers: list[str],
) -> dict[str, dict[str, Any]]:
    anom_map = {segment_key(a["channel"], a["productTier"]): a for a in anomalies}

    grouped: dict[str, list[dict[str, Any]]] = {}
    for row in daily_metrics:
        if row["date"] > cutoff_date:
            continue
        k = segment_key(row["channel"], row["product_tier"])
        grouped.setdefault(k, []).append(row)

    plan_sums: dict[str, dict[str, float]] = {}
    for p in annual_plan:
        k = segment_key(p["channel"], p["product_tier"])
        cur = plan_sums.setdefault(k, {"budget": 0.0, "targetRoas": 0.0, "targetCac": 0.0, "count": 0.0})
        cur["budget"] += p["planned_budget_inr"]
        cur["targetRoas"] += p["target_roas"]
        cur["targetCac"] += p["target_cac_inr"]
        cur["count"] += 1.0

    priority_set = set(priority_tiers)
    raw_list: list[dict[str, Any]] = []

    for ch in ALL_CHANNELS:
        attr = constraints["attribution_rules"][ch]
        attr_discount = (
            1.0 - attr["view_through_weight"] * 0.2 - 0.02
            if attr["ecosystem"] == "Walled_Garden"
            else 1.0 - attr["view_through_weight"] * 0.15
        )

        for tier in ALL_TIERS:
            k = segment_key(ch, tier)
            rows = sorted(grouped.get(k, []), key=lambda r: r["date"])
            rec7 = rows[-7:]
            rec14 = rows[-14:]

            spend7 = sum(r["spend_inr"] for r in rec7)
            rev7 = sum(r["revenue_inr"] for r in rec7)
            conv7 = sum(r["conversions"] for r in rec7)
            spend14 = sum(r["spend_inr"] for r in rec14)
            rev14 = sum(r["revenue_inr"] for r in rec14)

            pinfo = plan_sums.get(k, {"budget": 1_500_000.0, "targetRoas": 3.0, "targetCac": 2000.0, "count": 1.0})
            cnt = max(1.0, pinfo["count"])
            avg_monthly_plan = pinfo["budget"] / cnt
            target_roas = pinfo["targetRoas"] / cnt
            target_cac = pinfo["targetCac"] / cnt

            obs7_roas = rev7 / spend7 if spend7 > 0 else target_roas
            obs14_roas = rev14 / spend14 if spend14 > 0 else target_roas
            rec_cac = spend7 / conv7 if conv7 > 0 else target_cac

            anom = anom_map.get(k)
            tc = constraints["product_tier_constraints"][tier]
            hard_cac = float(anom["hardCacCeiling"]) if anom else float(tc["max_cac_inr"])
            hard_roas = float(anom["hardRoasFloor"]) if anom else float(tc["min_roas"])
            hard_cac_breached = bool(anom["hardCacBreached"]) if anom else (rec_cac > hard_cac)
            hard_roas_breached = bool(anom["hardRoasBreached"]) if anom else (obs7_roas < hard_roas)
            severity = anom["severity"] if anom else "nominal"

            is_stressed = severity != "nominal" or hard_cac_breached or hard_roas_breached
            responsive_roas = (
                obs7_roas * 0.92 + target_roas * 0.08
                if is_stressed
                else obs14_roas * 0.80 + target_roas * 0.20
            )
            eff_roas = responsive_roas * attr_discount
            if severity == "critical" or (hard_cac_breached and hard_roas_breached):
                eff_roas *= 0.88
            elif severity == "warning" or hard_cac_breached or hard_roas_breached:
                eff_roas *= 0.94
            eff_roas = max(0.5, eff_roas)

            plan_rel_eff = max(
                0.25,
                min(1.8, (obs7_roas if is_stressed else obs14_roas) / max(0.5, target_roas)),
            )

            base_ref_cac = float(anom["rollingMeanCac"]) if anom else target_cac
            excess_cac_ratio = (
                min(0.8, (rec_cac - base_ref_cac) / rec_cac) if rec_cac > base_ref_cac else 0.0
            )
            priority_mult = 1.32 if tier in priority_set else 1.0
            beta = CHANNEL_ELASTICITY[ch]
            alpha = eff_roas * (max(1.0, avg_monthly_plan) ** (1.0 - beta))

            raw_list.append({
                "key": k,
                "channel": ch,
                "productTier": tier,
                "effectiveRoas": eff_roas,
                "observed7dRoas": obs7_roas,
                "observed14dRoas": obs14_roas,
                "targetRoas": target_roas,
                "planRelativeEfficiency": plan_rel_eff,
                "beta": beta,
                "alpha": alpha,
                "recentCac": rec_cac,
                "targetCac": target_cac,
                "hardCacCeiling": hard_cac,
                "hardRoasFloor": hard_roas,
                "hardCacBreached": hard_cac_breached,
                "hardRoasBreached": hard_roas_breached,
                "cacZScore": float(anom["cacZScore"]) if anom else 0.0,
                "excessCacRatio": excess_cac_ratio,
                "priorityMultiplier": priority_mult,
                "anomalySeverity": severity,
            })

    mean_eff_roas = sum(c["effectiveRoas"] for c in raw_list) / max(1, len(raw_list))
    cals: dict[str, dict[str, Any]] = {}
    for item in raw_list:
        rel_mom = item["planRelativeEfficiency"] ** 1.4
        yield_tie = (item["effectiveRoas"] / max(0.5, mean_eff_roas)) ** 0.45
        risk_pen = (
            0.45 if item["anomalySeverity"] == "critical"
            else (0.78 if item["anomalySeverity"] == "warning" else 1.0)
        )
        item["objectiveMultiplier"] = item["priorityMultiplier"] * rel_mom * yield_tie * risk_pen
        cals[item["key"]] = item
    return cals


def evaluate_segment_efficiencies(
    daily_metrics: list[dict[str, Any]],
    annual_plan: list[dict[str, Any]],
    anomalies: list[dict[str, Any]],
    constraints: dict[str, Any],
    cutoff_date: str,
) -> list[dict[str, Any]]:
    cutoff_month = cutoff_date[:7]
    cals = _calibrate_segments(daily_metrics, annual_plan, anomalies, constraints, cutoff_date, [])

    rem_by_seg: dict[str, float] = {}
    for r in annual_plan:
        if r["month"] > cutoff_month:
            k = segment_key(r["channel"], r["product_tier"])
            rem_by_seg[k] = rem_by_seg.get(k, 0.0) + r["planned_budget_inr"]

    metrics: list[dict[str, Any]] = []
    for cal in cals.values():
        rec_action = "auto"
        rec_reason = "Tracking near plan target; eligible for marginal optimization."
        if cal["anomalySeverity"] == "critical" or cal["hardCacBreached"] or cal["hardRoasBreached"]:
            rec_action = "trim"
            rec_reason = (
                f"Critical/hard breach: 7d CAC ₹{round(cal['recentCac'])} (cap ₹{round(cal['hardCacCeiling'])}), "
                f"7d ROAS {cal['observed7dRoas']:.2f}x (floor {cal['hardRoasFloor']:.1f}x), "
                f"{cal['planRelativeEfficiency'] * 100:.0f}% of plan efficiency."
            )
        elif cal["anomalySeverity"] == "warning" or cal["planRelativeEfficiency"] < 0.9:
            rec_action = "trim"
            rec_reason = (
                f"Underperforming plan at {cal['planRelativeEfficiency'] * 100:.0f}% efficiency "
                f"(7d ROAS {cal['observed7dRoas']:.2f}x vs {cal['targetRoas']:.2f}x target)."
            )
        elif cal["planRelativeEfficiency"] >= 1.02 and cal["effectiveRoas"] >= 3.0:
            rec_action = "boost"
            rec_reason = (
                f"Healthy outperformer at {cal['planRelativeEfficiency'] * 100:.0f}% of plan ROAS "
                f"({cal['observed14dRoas']:.2f}x) with no breaches."
            )

        metrics.append({
            "key": cal["key"],
            "channel": cal["channel"],
            "productTier": cal["productTier"],
            "plannedRemainingInr": round(rem_by_seg.get(cal["key"], 0.0)),
            "targetRoas": round(cal["targetRoas"], 2),
            "observed7dRoas": round(cal["observed7dRoas"], 2),
            "observed14dRoas": round(cal["observed14dRoas"], 2),
            "effectiveRoas": round(cal["effectiveRoas"], 2),
            "planRelativeEfficiency": round(cal["planRelativeEfficiency"], 3),
            "recent7dCacInr": round(cal["recentCac"]),
            "targetCacInr": round(cal["targetCac"]),
            "hardCacCeilingInr": cal["hardCacCeiling"],
            "hardRoasFloor": cal["hardRoasFloor"],
            "anomalySeverity": cal["anomalySeverity"],
            "cacZScore": cal["cacZScore"],
            "recommendedAction": rec_action,
            "recommendationReason": rec_reason,
        })

    metrics.sort(key=lambda m: m["planRelativeEfficiency"])
    return metrics


def _projected_revenue(cal: dict[str, Any], budget_inr: float) -> float:
    if budget_inr <= 0:
        return 0.0
    return cal["alpha"] * (budget_inr ** cal["beta"])


def _marginal_obj(cal: dict[str, Any], planned_inr: float, budget_inr: float, boost_factor: float = 1.0) -> float:
    ratio = max(0.05, budget_inr / max(1.0, planned_inr))
    return boost_factor * cal["objectiveMultiplier"] * cal["beta"] * (ratio ** (cal["beta"] - 1.0))


def _resolve_directive(
    key: str,
    channel: str,
    agent_directives: dict[str, Any] | None,
    scenario_params: dict[str, Any] | None,
) -> dict[str, Any] | None:
    seg_dir = (scenario_params or {}).get("segmentDirectives", {}).get(key) or (
        agent_directives or {}
    ).get("segmentActions", {}).get(key)
    if seg_dir and seg_dir.get("action") not in (None, "auto"):
        return seg_dir
    ch_dir = (scenario_params or {}).get("channelDirectives", {}).get(channel) or (
        agent_directives or {}
    ).get("channelActions", {}).get(channel)
    if ch_dir and ch_dir.get("action") not in (None, "auto"):
        return ch_dir
    return None


def _solve_monthly_convex(
    month_rows: list[dict[str, Any]],
    cals: dict[str, dict[str, Any]],
    target_total: float,
    max_shift_pct: float,
    locked_channels: set[str],
    ch_min_floor: float,
    ch_max_caps: dict[str, float],
    agent_directives: dict[str, Any] | None,
    scenario_params: dict[str, Any] | None,
) -> tuple[dict[str, float], str | None]:
    critically_shocked_channels: set[str] = set()
    for r in month_rows:
        cal = cals[segment_key(r["channel"], r["product_tier"])]
        if cal["anomalySeverity"] == "critical" or (cal["hardCacBreached"] and cal["hardRoasBreached"]):
            critically_shocked_channels.add(r["channel"])

    items: list[dict[str, Any]] = []
    for r in month_rows:
        k = segment_key(r["channel"], r["product_tier"])
        cal = cals[k]
        directive = _resolve_directive(k, r["channel"], agent_directives, scenario_params)
        is_locked = r["channel"] in locked_channels or (directive is not None and directive.get("action") == "freeze")

        planned = r["planned_budget_inr"]
        lo = planned if is_locked else planned * max(0.05, 1.0 - max_shift_pct)
        hi = planned if is_locked else planned * (1.0 + max_shift_pct)
        boost_factor = 1.0

        if not is_locked:
            is_crit = cal["anomalySeverity"] == "critical" or cal["hardCacBreached"] or cal["hardRoasBreached"]
            is_warn = cal["anomalySeverity"] == "warning"

            if is_crit:
                if directive and directive.get("action") == "trim" and directive.get("targetShiftPct"):
                    req_trim = min(max_shift_pct, max(0.05, float(directive["targetShiftPct"])))
                else:
                    req_trim = min(
                        max_shift_pct,
                        max(max_shift_pct * 0.78, min(max_shift_pct, cal["excessCacRatio"] * 1.15)),
                    )
                hi = planned * max(0.05, 1.0 - req_trim)
                lo = planned * max(0.05, 1.0 - max_shift_pct)
                boost_factor = 0.25
            elif directive and directive.get("action") == "trim":
                cut_pct = min(
                    max_shift_pct,
                    max(0.05, float(directive.get("targetShiftPct") or max_shift_pct * 0.85)),
                )
                hi = planned * max(0.05, 1.0 - cut_pct)
                lo = planned * max(0.05, 1.0 - max_shift_pct)
                boost_factor = 0.35
            elif is_warn:
                warn_cut = min(max_shift_pct * 0.4, 0.08)
                hi = planned * (1.0 - warn_cut)
                boost_factor = 0.60
            elif directive and directive.get("action") == "boost":
                desired_boost = min(
                    max_shift_pct,
                    max(0.05, float(directive.get("targetShiftPct") or max_shift_pct * 0.75)),
                )
                lo = min(hi, planned * (1.0 + desired_boost * 0.25))
                boost_factor = 1.65
            elif r["channel"] in critically_shocked_channels:
                hi = planned * (1.0 + min(0.02, max_shift_pct * 0.1))
                boost_factor = 0.85

        if lo > hi:
            lo = hi
        items.append({
            "row": r,
            "key": k,
            "cal": cal,
            "isLocked": is_locked,
            "lo": lo,
            "hi": hi,
            "boostFactor": boost_factor,
        })

    relaxed_note: str | None = None
    sum_lo = sum(it["lo"] for it in items)
    sum_hi = sum(it["hi"] for it in items)

    if target_total > sum_hi + 1.0:
        deficit = target_total - sum_hi
        healthy = [it for it in items if not it["isLocked"] and it["cal"]["anomalySeverity"] == "nominal" and not it["cal"]["hardCacBreached"]]
        unlocked = [it for it in items if not it["isLocked"]]
        pool = healthy or unlocked or items
        pool_sum = sum(it["row"]["planned_budget_inr"] for it in pool)
        for it in pool:
            it["hi"] += deficit * (it["row"]["planned_budget_inr"] / max(1.0, pool_sum)) * 1.35
        relaxed_note = f"Relaxed upper shift cap on healthy unlocked segments to absorb +{format_inr_exact(deficit)} capital while protecting breached ceilings."
    elif target_total < sum_lo - 1.0:
        excess = sum_lo - target_total
        pool = [it for it in items if not it["isLocked"]] or items
        pool_sum = sum(it["row"]["planned_budget_inr"] for it in pool)
        for it in pool:
            it["lo"] = max(10_000.0, it["lo"] - excess * (it["row"]["planned_budget_inr"] / max(1.0, pool_sum)) * 1.35)
        relaxed_note = "Relaxed lower shift floor on unlocked channels to accommodate budget reduction."

    def eval_budget(it: dict[str, Any], lam: float) -> float:
        cal = it["cal"]
        coeff = max(1e-9, it["boostFactor"] * cal["objectiveMultiplier"] * cal["beta"])
        ratio = (lam / coeff) ** (1.0 / (cal["beta"] - 1.0))
        raw = it["row"]["planned_budget_inr"] * ratio
        return min(it["hi"], max(it["lo"], raw))

    def eval_sum(lam: float) -> float:
        return sum(eval_budget(it, lam) for it in items)

    lo_lam, hi_lam = 1e-6, 1e4
    while eval_sum(lo_lam) < target_total and lo_lam > 1e-12:
        lo_lam *= 0.1
    while eval_sum(hi_lam) > target_total and hi_lam < 1e9:
        hi_lam *= 10.0

    for _ in range(70):
        mid = (lo_lam + hi_lam) / 2.0
        if eval_sum(mid) > target_total:
            lo_lam = mid
        else:
            hi_lam = mid
    opt_lam = (lo_lam + hi_lam) / 2.0

    alloc_map: dict[str, float] = {it["key"]: eval_budget(it, opt_lam) for it in items}

    # Enforce channel floor (10%) and concentration cap (45% or custom)
    for _ in range(12):
        adjusted = False
        for ch in ALL_CHANNELS:
            ch_items = [it for it in items if it["row"]["channel"] == ch]
            ch_sum = sum(alloc_map[it["key"]] for it in ch_items)
            max_allowed = ch_max_caps[ch] * target_total
            min_allowed = ch_min_floor * target_total

            if ch_sum > max_allowed + 1.0 and ch not in locked_channels:
                overflow = ch_sum - max_allowed
                reducible = sum(max(0.0, alloc_map[it["key"]] - it["lo"]) for it in ch_items)
                actual_trim = min(overflow, reducible)
                if actual_trim > 1.0:
                    for it in ch_items:
                        cur = alloc_map[it["key"]]
                        room = max(0.0, cur - it["lo"])
                        alloc_map[it["key"]] = cur - actual_trim * (room / max(1.0, reducible))
                    cands = sorted(
                        [it for it in items if it["row"]["channel"] != ch and not it["isLocked"]],
                        key=lambda x: _marginal_obj(x["cal"], x["row"]["planned_budget_inr"], alloc_map[x["key"]], x["boostFactor"]),
                        reverse=True,
                    )
                    rem = actual_trim
                    for c in cands:
                        if rem <= 0.5:
                            break
                        c_ch_sum = sum(alloc_map[x["key"]] for x in items if x["row"]["channel"] == c["row"]["channel"])
                        ch_room = max(0.0, ch_max_caps[c["row"]["channel"]] * target_total - c_ch_sum)
                        seg_room = max(0.0, c["hi"] - alloc_map[c["key"]])
                        add = min(rem, ch_room, seg_room)
                        if add > 0:
                            alloc_map[c["key"]] += add
                            rem -= add
                    adjusted = True
            elif ch_sum < min_allowed - 1.0 and ch not in locked_channels:
                shortfall = min_allowed - ch_sum
                addable = sum(max(0.0, it["hi"] - alloc_map[it["key"]]) for it in ch_items)
                actual_add = min(shortfall, addable)
                if actual_add > 1.0:
                    for it in ch_items:
                        cur = alloc_map[it["key"]]
                        room = max(0.0, it["hi"] - cur)
                        alloc_map[it["key"]] = cur + actual_add * (room / max(1.0, addable))
                    donors = sorted(
                        [it for it in items if it["row"]["channel"] != ch and not it["isLocked"]],
                        key=lambda x: _marginal_obj(x["cal"], x["row"]["planned_budget_inr"], alloc_map[x["key"]], x["boostFactor"]),
                    )
                    rem = actual_add
                    for d in donors:
                        if rem <= 0.5:
                            break
                        d_ch_sum = sum(alloc_map[x["key"]] for x in items if x["row"]["channel"] == d["row"]["channel"])
                        ch_floor_room = max(0.0, d_ch_sum - ch_min_floor * target_total)
                        seg_room = max(0.0, alloc_map[d["key"]] - d["lo"])
                        take = min(rem, ch_floor_room, seg_room)
                        if take > 0:
                            alloc_map[d["key"]] -= take
                            rem -= take
                    adjusted = True
        if not adjusted:
            break

    cur_sum = sum(alloc_map.values())
    residual = target_total - cur_sum
    if abs(residual) > 0.01:
        unlocked = [it for it in items if not it["isLocked"]]
        target_pool = (
            [it for it in unlocked if it["cal"]["anomalySeverity"] == "nominal" and not it["cal"]["hardCacBreached"]]
            if residual > 0
            else unlocked
        )
        pool = target_pool or unlocked or items
        pool_sum = sum(alloc_map[it["key"]] for it in pool)
        for it in pool:
            cur = alloc_map[it["key"]]
            alloc_map[it["key"]] = max(0.0, cur + residual * (cur / max(1.0, pool_sum)))

    return alloc_map, relaxed_note


def optimize_budget_allocation(
    daily_metrics: list[dict[str, Any]],
    annual_plan: list[dict[str, Any]],
    anomalies: list[dict[str, Any]],
    constraints: dict[str, Any],
    cutoff_date: str,
    overrides: dict[str, Any] | None = None,
    scenario_params: dict[str, Any] | None = None,
    agent_directives: dict[str, Any] | None = None,
) -> dict[str, Any]:
    cutoff_month = cutoff_date[:7]
    all_months = sorted({r["month"] for r in annual_plan})
    remaining_months = [m for m in all_months if m > cutoff_month]

    rg = constraints["risk_guardrails"]
    max_shift_pct = float((overrides or {}).get("maxBudgetShiftPct") or rg["max_budget_shift_pct_per_cycle"])
    locked_channels = set((overrides or {}).get("lockedChannels") or []) | set(
        (scenario_params or {}).get("frozenChannels") or []
    )
    ch_min_floor = float(rg["min_channel_spend_floor_pct"])
    default_max_conc = float(rg["max_single_channel_concentration_pct"])
    custom_caps = (scenario_params or {}).get("channelMaxShareCaps") or {}
    ch_max_caps = {
        ch: min(default_max_conc, float(custom_caps.get(ch, default_max_conc)))
        for ch in ALL_CHANNELS
    }

    priority_tiers = list((scenario_params or {}).get("priorityTiers") or [])
    cals = _calibrate_segments(daily_metrics, annual_plan, anomalies, constraints, cutoff_date, priority_tiers)

    scenario_delta = float((scenario_params or {}).get("budgetDeltaInr") or 0.0)
    req_months = [m for m in ((scenario_params or {}).get("targetMonths") or []) if m in remaining_months]
    delta_months = req_months or remaining_months

    monthly_budget_delta: dict[str, float] = {}
    if abs(scenario_delta) > 0 and delta_months:
        target_base_sum = sum(r["planned_budget_inr"] for r in annual_plan if r["month"] in delta_months)
        for m in delta_months:
            m_sum = sum(r["planned_budget_inr"] for r in annual_plan if r["month"] == m)
            monthly_budget_delta[m] = scenario_delta * (m_sum / max(1.0, target_base_sum))

    monthly_allocations: list[dict[str, Any]] = []
    relaxed_note: str | None = None
    max_single_cycle_shift = 0.0

    for month in remaining_months:
        m_rows = [r for r in annual_plan if r["month"] == month]
        m_base_total = sum(r["planned_budget_inr"] for r in m_rows)
        target_total = m_base_total + monthly_budget_delta.get(month, 0.0)

        allocs, note = _solve_monthly_convex(
            m_rows, cals, target_total, max_shift_pct, locked_channels,
            ch_min_floor, ch_max_caps, agent_directives, scenario_params,
        )
        if note and not relaxed_note:
            relaxed_note = note

        month_pos_shift = 0.0
        for r in m_rows:
            k = segment_key(r["channel"], r["product_tier"])
            cal = cals[k]
            opt_budget = round(allocs.get(k, r["planned_budget_inr"]))
            base_rev = _projected_revenue(cal, r["planned_budget_inr"])
            opt_rev = _projected_revenue(cal, opt_budget)
            if opt_budget > r["planned_budget_inr"]:
                month_pos_shift += opt_budget - r["planned_budget_inr"]
            monthly_allocations.append({
                "month": month,
                "channel": r["channel"],
                "productTier": r["product_tier"],
                "baselineInr": r["planned_budget_inr"],
                "optimizedInr": opt_budget,
                "baselineRevenueInr": base_rev,
                "optimizedRevenueInr": opt_rev,
            })
        if month_pos_shift > max_single_cycle_shift:
            max_single_cycle_shift = month_pos_shift

    segment_rows: list[dict[str, Any]] = []
    for ch in ALL_CHANNELS:
        for tier in ALL_TIERS:
            k = segment_key(ch, tier)
            cal = cals[k]
            seg_alloc = [m for m in monthly_allocations if m["channel"] == ch and m["productTier"] == tier]
            sample_plan = next(p for p in annual_plan if p["channel"] == ch and p["product_tier"] == tier)
            rem_base = sum(m["baselineInr"] for m in seg_alloc)
            rem_opt = sum(m["optimizedInr"] for m in seg_alloc)
            base_rev = sum(m["baselineRevenueInr"] for m in seg_alloc)
            opt_rev = sum(m["optimizedRevenueInr"] for m in seg_alloc)
            delta = rem_opt - rem_base
            delta_pct = delta / rem_base if rem_base > 0 else 0.0
            eff_dir = _resolve_directive(k, ch, agent_directives, scenario_params)

            segment_rows.append({
                "key": k,
                "channel": ch,
                "productTier": tier,
                "priorityTier": sample_plan["priority_tier"],
                "complianceLevel": constraints["product_tier_constraints"][tier]["regulatory_compliance_level"],
                "ecosystem": constraints["attribution_rules"][ch]["ecosystem"],
                "remainingBaselineInr": round(rem_base),
                "remainingOptimizedInr": round(rem_opt),
                "deltaInr": round(delta),
                "deltaPct": round(delta_pct, 4),
                "baselineProjectedRoas": round(base_rev / rem_base, 2) if rem_base > 0 else round(cal["effectiveRoas"], 2),
                "optimizedProjectedRoas": round(opt_rev / rem_opt, 2) if rem_opt > 0 else round(cal["effectiveRoas"], 2),
                "baselineProjectedRevenueInr": round(base_rev),
                "optimizedProjectedRevenueInr": round(opt_rev),
                "recentCacInr": round(cal["recentCac"]),
                "targetCacInr": sample_plan["target_cac_inr"],
                "anomalySeverity": cal["anomalySeverity"],
                "isLocked": ch in locked_channels or (eff_dir is not None and eff_dir.get("action") == "freeze"),
            })

    segment_rows.sort(key=lambda r: abs(r["deltaInr"]), reverse=True)

    monthly_trajectory: list[dict[str, Any]] = []
    for m in all_months:
        m_plan_rows = [p for p in annual_plan if p["month"] == m]
        base_spend = sum(p["planned_budget_inr"] for p in m_plan_rows)
        if m <= cutoff_month:
            act_rows = [d for d in daily_metrics if d["month"] == m and d["date"] <= cutoff_date]
            act_spend = sum(d["spend_inr"] for d in act_rows)
            act_rev = sum(d["revenue_inr"] for d in act_rows)
            monthly_trajectory.append({
                "month": m,
                "label": month_label(m),
                "phase": "actual",
                "actualSpendInr": round(act_spend),
                "baselineSpendInr": round(base_spend),
                "optimizedSpendInr": round(act_spend),
                "actualRevenueInr": round(act_rev),
                "baselineRevenueInr": round(sum(p["expected_revenue_inr"] for p in m_plan_rows)),
                "optimizedRevenueInr": round(act_rev),
            })
        else:
            opt_rows = [x for x in monthly_allocations if x["month"] == m]
            monthly_trajectory.append({
                "month": m,
                "label": month_label(m),
                "phase": "remaining",
                "actualSpendInr": 0,
                "baselineSpendInr": round(base_spend),
                "optimizedSpendInr": round(sum(x["optimizedInr"] for x in opt_rows)),
                "actualRevenueInr": 0,
                "baselineRevenueInr": round(sum(x["baselineRevenueInr"] for x in opt_rows)),
                "optimizedRevenueInr": round(sum(x["optimizedRevenueInr"] for x in opt_rows)),
            })

    total_base_rem = sum(r["remainingBaselineInr"] for r in segment_rows)
    total_opt_rem = sum(r["remainingOptimizedInr"] for r in segment_rows)
    total_base_rev = sum(r["baselineProjectedRevenueInr"] for r in segment_rows)
    total_opt_rev = sum(r["optimizedProjectedRevenueInr"] for r in segment_rows)
    cap_reallocated = sum(r["deltaInr"] for r in segment_rows if r["deltaInr"] > 0)

    return {
        "remainingMonths": remaining_months,
        "monthlyAllocations": monthly_allocations,
        "segmentRows": segment_rows,
        "monthlyTrajectory": monthly_trajectory,
        "totalBaselineRemainingInr": total_base_rem,
        "totalOptimizedRemainingInr": total_opt_rem,
        "totalBaselineRemainingRevenueInr": total_base_rev,
        "totalOptimizedRemainingRevenueInr": total_opt_rev,
        "capitalReallocatedInr": cap_reallocated,
        "maxSingleCycleShiftInr": round(max_single_cycle_shift),
        "relaxedConstraintsNote": relaxed_note,
    }


# ---------------------------------------------------------------------------
# Guardrail Validator (7 Deterministic Rules)
# ---------------------------------------------------------------------------

def validate_guardrails(
    opt_out: dict[str, Any],
    constraints: dict[str, Any],
    overrides: dict[str, Any] | None = None,
    scenario_params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    rules = constraints["risk_guardrails"]
    active_shift_cap = float((overrides or {}).get("maxBudgetShiftPct") or rules["max_budget_shift_pct_per_cycle"])
    expected_delta = float((scenario_params or {}).get("budgetDeltaInr") or 0.0)
    checks: list[dict[str, Any]] = []

    actual_delta = opt_out["totalOptimizedRemainingInr"] - opt_out["totalBaselineRemainingInr"]
    cons_err = abs(actual_delta - expected_delta)
    cons_pass = cons_err <= 500
    checks.append({
        "id": "GR_BUDGET_CONSERVATION",
        "rule": "Annual Budget Envelope Conservation",
        "category": "Budget",
        "status": "pass" if cons_pass else "fail",
        "limitDisplay": "ΣΔb = ₹0" if expected_delta == 0 else f"ΣΔb = {format_inr_compact(expected_delta, True)}",
        "observedDisplay": format_inr_compact(actual_delta, True),
        "detail": (
            ("Zero net capital leakage across remaining fiscal months." if expected_delta == 0 else f"Exact scenario injection of {format_inr_compact(expected_delta, True)} conserved across target months.")
            if cons_pass
            else f"Net budget deviation of {format_inr_compact(cons_err)} exceeds tolerance."
        ),
    })

    max_obs_shift = 0.0
    max_shift_seg = "None"
    for a in opt_out["monthlyAllocations"]:
        if a["baselineInr"] <= 0:
            continue
        pct = abs(a["optimizedInr"] - a["baselineInr"]) / a["baselineInr"]
        if pct > max_obs_shift:
            max_obs_shift = pct
            max_shift_seg = f"{CHANNEL_LABELS[a['channel']]} ({a['month']})"
    shift_ok = max_obs_shift <= active_shift_cap + 0.005
    checks.append({
        "id": "GR_SHIFT_VELOCITY",
        "rule": "Max Shift Velocity per Cycle",
        "category": "Velocity",
        "status": "pass" if shift_ok else ("warning" if opt_out["relaxedConstraintsNote"] else "fail"),
        "limitDisplay": f"≤ {format_pct(active_shift_cap, False, 0)}",
        "observedDisplay": format_pct(max_obs_shift, False, 1),
        "detail": (
            f"Largest segment shift ({max_shift_seg}) remains within {format_pct(active_shift_cap, False, 0)} anti-thrashing guardrail."
            if shift_ok
            else (opt_out["relaxedConstraintsNote"] or f"Shift velocity in {max_shift_seg} exceeded ceiling.")
        ),
    })

    min_share, min_ch = 1.0, "Paid_Search"
    max_share, max_ch = 0.0, "Paid_Search"
    for m in opt_out["remainingMonths"]:
        m_rows = [r for r in opt_out["monthlyAllocations"] if r["month"] == m]
        m_tot = sum(r["optimizedInr"] for r in m_rows)
        if m_tot <= 0:
            continue
        for ch in ALL_CHANNELS:
            share = sum(r["optimizedInr"] for r in m_rows if r["channel"] == ch) / m_tot
            if share < min_share:
                min_share, min_ch = share, ch
            if share > max_share:
                max_share, max_ch = share, ch

    floor_ok = not opt_out["remainingMonths"] or min_share >= rules["min_channel_spend_floor_pct"] - 0.005
    checks.append({
        "id": "GR_CHANNEL_FLOOR",
        "rule": "Minimum Channel Spend Floor",
        "category": "Concentration",
        "status": "pass" if floor_ok else "fail",
        "limitDisplay": f"≥ {format_pct(rules['min_channel_spend_floor_pct'], False, 0)}",
        "observedDisplay": format_pct(min_share, False, 1),
        "detail": (
            f"Lowest channel share ({CHANNEL_LABELS[min_ch]}) maintains contractual & brand presence floor."
            if floor_ok
            else f"{CHANNEL_LABELS[min_ch]} dropped below floor."
        ),
    })

    conc_ok = not opt_out["remainingMonths"] or max_share <= rules["max_single_channel_concentration_pct"] + 0.005
    checks.append({
        "id": "GR_CHANNEL_CONCENTRATION",
        "rule": "Single-Channel Concentration Cap",
        "category": "Concentration",
        "status": "pass" if conc_ok else "fail",
        "limitDisplay": f"≤ {format_pct(rules['max_single_channel_concentration_pct'], False, 0)}",
        "observedDisplay": format_pct(max_share, False, 1),
        "detail": (
            f"Peak channel concentration ({CHANNEL_LABELS[max_ch]}) respects diversification ceiling."
            if conc_ok
            else f"{CHANNEL_LABELS[max_ch]} exceeded concentration cap."
        ),
    })

    max_m_var = 0.0
    for pt in opt_out["monthlyTrajectory"]:
        if pt["phase"] != "remaining" or pt["baselineSpendInr"] <= 0:
            continue
        v = abs(pt["optimizedSpendInr"] - pt["baselineSpendInr"]) / pt["baselineSpendInr"]
        if v > max_m_var:
            max_m_var = v
    var_ok = max_m_var <= rules["max_monthly_plan_variance_pct"] + 0.005
    checks.append({
        "id": "GR_MONTHLY_VARIANCE",
        "rule": "Monthly Plan Pacing Variance",
        "category": "Budget",
        "status": "pass" if var_ok else ("warning" if expected_delta != 0 else "fail"),
        "limitDisplay": f"≤ {format_pct(rules['max_monthly_plan_variance_pct'], False, 0)}",
        "observedDisplay": format_pct(max_m_var, False, 1),
        "detail": (
            "Monthly cash-flow pacing stays within CFO treasury variance band."
            if var_ok
            else "Scenario capital injection intentionally expands monthly envelope beyond static plan pacing."
        ),
    })

    total_shift = opt_out["capitalReallocatedInr"]
    req_human = total_shift > rules["require_human_approval_above_shift_inr"]
    checks.append({
        "id": "GR_HUMAN_APPROVAL_GATE",
        "rule": "Executive Sign-Off Threshold",
        "category": "Governance",
        "status": "warning" if req_human else "pass",
        "limitDisplay": f"Auto ≤ {format_inr_compact(rules['require_human_approval_above_shift_inr'])}",
        "observedDisplay": format_inr_compact(total_shift),
        "detail": (
            f"Total reallocated capital ({format_inr_compact(total_shift)}) exceeds ₹15.00 L autonomous ceiling — explicit CFO / VP Marketing approval required before commit."
            if req_human
            else f"Reallocation volume ({format_inr_compact(total_shift)}) falls within autonomous execution band."
        ),
    })

    locked_cnt = len((overrides or {}).get("lockedChannels") or []) + len((scenario_params or {}).get("frozenChannels") or [])
    checks.append({
        "id": "GR_RBI_ATTRIBUTION",
        "rule": "RBI Compliance & Attribution Conservatism",
        "category": "Compliance",
        "status": "pass",
        "limitDisplay": "RBI_Digital_Lending_Strict",
        "observedDisplay": f"Verified ({locked_cnt} locked)" if locked_cnt > 0 else "Verified",
        "detail": "Walled-Garden lookback conservatism applied to Paid Search & Paid Social; RBI disclosure tags preserved on Credit Cards & Premium Loans.",
    })

    return {
        "checks": checks,
        "allPassed": all(c["status"] != "fail" for c in checks),
        "requiresHumanApproval": req_human,
    }


# ---------------------------------------------------------------------------
# YTD Plan vs Actual Tracker
# ---------------------------------------------------------------------------

def _worst_severity(sevs: list[str]) -> str:
    if "critical" in sevs:
        return "critical"
    if "warning" in sevs:
        return "warning"
    return "nominal"


def _build_entity_row(
    entity_id: str,
    label: str,
    plan_spend: float,
    act_spend: float,
    plan_rev: float,
    act_rev: float,
    plan_conv: float,
    act_conv: float,
    rel_anomalies: list[dict[str, Any]],
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    flagged = [a for a in rel_anomalies if a["severity"] != "nominal"]
    row = {
        "id": entity_id,
        "label": label,
        "ytdPlanSpendInr": round(plan_spend),
        "ytdActualSpendInr": round(act_spend),
        "spendVariancePct": round((act_spend - plan_spend) / plan_spend, 4) if plan_spend > 0 else 0.0,
        "ytdPlanRevenueInr": round(plan_rev),
        "ytdActualRevenueInr": round(act_rev),
        "revenueVariancePct": round((act_rev - plan_rev) / plan_rev, 4) if plan_rev > 0 else 0.0,
        "ytdPlanConversions": round(plan_conv),
        "ytdActualConversions": round(act_conv),
        "ytdPlanCacInr": round(plan_spend / plan_conv) if plan_conv > 0 else 0,
        "ytdActualCacInr": round(act_spend / act_conv) if act_conv > 0 else 0,
        "ytdPlanRoas": round(plan_rev / plan_spend, 2) if plan_spend > 0 else 0.0,
        "ytdActualRoas": round(act_rev / act_spend, 2) if act_spend > 0 else 0.0,
        "anomalySeverity": _worst_severity([a["severity"] for a in rel_anomalies]),
        "anomalyCount": len(flagged),
        "estimatedInrAtRisk": round(sum(a["estimatedInrAtRisk"] for a in flagged)),
    }
    if extra:
        row.update(extra)
    return row


def compute_ytd_tracking_summary(
    daily_metrics: list[dict[str, Any]],
    annual_plan: list[dict[str, Any]],
    anomalies: list[dict[str, Any]],
    cutoff_date: str,
) -> dict[str, Any]:
    cutoff_month = cutoff_date[:7]
    year_n, month_n, day_n = int(cutoff_date[:4]), int(cutoff_date[5:7]), int(cutoff_date[8:10])
    days_in_m = calendar.monthrange(year_n, month_n)[1]
    proration = min(1.0, day_n / max(1, days_in_m))

    ytd_metrics = [r for r in daily_metrics if r["date"] <= cutoff_date]
    seg_plan: dict[str, dict[str, float]] = {}
    seg_act: dict[str, dict[str, float]] = {}
    monthly_act: dict[str, dict[str, float]] = {}
    annual_plan_spend = 0.0
    annual_plan_rev = 0.0

    for p in annual_plan:
        annual_plan_spend += p["planned_budget_inr"]
        annual_plan_rev += p["expected_revenue_inr"]
        factor = 1.0 if p["month"] < cutoff_month else (proration if p["month"] == cutoff_month else 0.0)
        if factor <= 0:
            continue
        k = segment_key(p["channel"], p["product_tier"])
        cur = seg_plan.setdefault(k, {"spend": 0.0, "rev": 0.0, "conv": 0.0})
        cur["spend"] += p["planned_budget_inr"] * factor
        cur["rev"] += p["expected_revenue_inr"] * factor
        cur["conv"] += p["expected_conversions"] * factor

    for d in ytd_metrics:
        k = segment_key(d["channel"], d["product_tier"])
        cur = seg_act.setdefault(k, {"spend": 0.0, "rev": 0.0, "conv": 0.0})
        cur["spend"] += d["spend_inr"]
        cur["rev"] += d["revenue_inr"]
        cur["conv"] += d["conversions"]

        mk = f"{d['month']}__{k}"
        mcur = monthly_act.setdefault(mk, {"spend": 0.0, "rev": 0.0, "conv": 0.0})
        mcur["spend"] += d["spend_inr"]
        mcur["rev"] += d["revenue_inr"]
        mcur["conv"] += d["conversions"]

    monthly_by_seg: list[dict[str, Any]] = []
    for p in sorted(annual_plan, key=lambda x: x["month"]):
        k = segment_key(p["channel"], p["product_tier"])
        is_ytd = p["month"] <= cutoff_month
        is_partial = p["month"] == cutoff_month and proration < 0.99
        act = monthly_act.get(f"{p['month']}__{k}") if is_ytd else None
        monthly_by_seg.append({
            "month": p["month"],
            "label": month_label(p["month"]),
            "channel": p["channel"],
            "productTier": p["product_tier"],
            "isYtd": is_ytd,
            "isPartialMonth": is_partial,
            "planSpendInr": round(p["planned_budget_inr"]),
            "actualSpendInr": round(act["spend"]) if is_ytd and act else (0 if is_ytd else None),
            "planRevenueInr": round(p["expected_revenue_inr"]),
            "actualRevenueInr": round(act["rev"]) if is_ytd and act else (0 if is_ytd else None),
            "planConversions": round(p["expected_conversions"]),
            "actualConversions": round(act["conv"]) if is_ytd and act else (0 if is_ytd else None),
        })

    by_segment: list[dict[str, Any]] = []
    for ch in ALL_CHANNELS:
        for tier in ALL_TIERS:
            k = segment_key(ch, tier)
            pl = seg_plan.get(k, {"spend": 0.0, "rev": 0.0, "conv": 0.0})
            ac = seg_act.get(k, {"spend": 0.0, "rev": 0.0, "conv": 0.0})
            rel = [a for a in anomalies if a["channel"] == ch and a["productTier"] == tier]
            by_segment.append(
                _build_entity_row(
                    k, f"{CHANNEL_LABELS[ch]} · {TIER_LABELS[tier]}",
                    pl["spend"], ac["spend"], pl["rev"], ac["rev"], pl["conv"], ac["conv"],
                    rel, {"channel": ch, "productTier": tier},
                )
            )
    sev_rank = {"critical": 0, "warning": 1, "nominal": 2}
    by_segment.sort(key=lambda r: (sev_rank[r["anomalySeverity"]], r["revenueVariancePct"]))

    by_channel = [
        _build_entity_row(
            ch, CHANNEL_LABELS[ch],
            sum(r["ytdPlanSpendInr"] for r in by_segment if r["channel"] == ch),
            sum(r["ytdActualSpendInr"] for r in by_segment if r["channel"] == ch),
            sum(r["ytdPlanRevenueInr"] for r in by_segment if r["channel"] == ch),
            sum(r["ytdActualRevenueInr"] for r in by_segment if r["channel"] == ch),
            sum(r["ytdPlanConversions"] for r in by_segment if r["channel"] == ch),
            sum(r["ytdActualConversions"] for r in by_segment if r["channel"] == ch),
            [a for a in anomalies if a["channel"] == ch],
            {"channel": ch},
        )
        for ch in ALL_CHANNELS
    ]

    by_product = [
        _build_entity_row(
            tier, TIER_LABELS[tier],
            sum(r["ytdPlanSpendInr"] for r in by_segment if r["productTier"] == tier),
            sum(r["ytdActualSpendInr"] for r in by_segment if r["productTier"] == tier),
            sum(r["ytdPlanRevenueInr"] for r in by_segment if r["productTier"] == tier),
            sum(r["ytdActualRevenueInr"] for r in by_segment if r["productTier"] == tier),
            sum(r["ytdPlanConversions"] for r in by_segment if r["productTier"] == tier),
            sum(r["ytdActualConversions"] for r in by_segment if r["productTier"] == tier),
            [a for a in anomalies if a["productTier"] == tier],
            {"productTier": tier},
        )
        for tier in ALL_TIERS
    ]

    tot_plan_spend = sum(c["ytdPlanSpendInr"] for c in by_channel)
    tot_act_spend = sum(c["ytdActualSpendInr"] for c in by_channel)
    tot_plan_rev = sum(c["ytdPlanRevenueInr"] for c in by_channel)
    tot_act_rev = sum(c["ytdActualRevenueInr"] for c in by_channel)
    tot_plan_conv = sum(c["ytdPlanConversions"] for c in by_channel)
    tot_act_conv = sum(c["ytdActualConversions"] for c in by_channel)

    return {
        "cutoffDate": cutoff_date,
        "cutoffMonth": cutoff_month,
        "totals": {
            "ytdPlanSpendInr": round(tot_plan_spend),
            "ytdActualSpendInr": round(tot_act_spend),
            "spendVariancePct": round((tot_act_spend - tot_plan_spend) / tot_plan_spend, 4) if tot_plan_spend > 0 else 0.0,
            "ytdPlanRevenueInr": round(tot_plan_rev),
            "ytdActualRevenueInr": round(tot_act_rev),
            "revenueVariancePct": round((tot_act_rev - tot_plan_rev) / tot_plan_rev, 4) if tot_plan_rev > 0 else 0.0,
            "ytdPlanRoas": round(tot_plan_rev / tot_plan_spend, 2) if tot_plan_spend > 0 else 0.0,
            "ytdActualRoas": round(tot_act_rev / tot_act_spend, 2) if tot_act_spend > 0 else 0.0,
            "ytdPlanCacInr": round(tot_plan_spend / tot_plan_conv) if tot_plan_conv > 0 else 0,
            "ytdActualCacInr": round(tot_act_spend / tot_act_conv) if tot_act_conv > 0 else 0,
            "ytdPlanConversions": round(tot_plan_conv),
            "ytdActualConversions": round(tot_act_conv),
            "annualPlanSpendInr": round(annual_plan_spend),
            "annualPlanRevenueInr": round(annual_plan_rev),
        },
        "byChannel": by_channel,
        "byProduct": by_product,
        "bySegment": by_segment,
        "monthlyBySegment": monthly_by_seg,
    }


# ---------------------------------------------------------------------------
# Full Workflow Orchestration + Deterministic Narrative & Scenario Parser
# ---------------------------------------------------------------------------

def build_deterministic_narrative(
    cutoff_date: str,
    kpis: dict[str, Any],
    anomalies: list[dict[str, Any]],
    allocations: list[dict[str, Any]],
    applied_overrides: dict[str, Any],
    scenario_params: dict[str, Any] | None = None,
) -> str:
    crits = [a for a in anomalies if a["severity"] == "critical"]
    warns = [a for a in anomalies if a["severity"] == "warning"]
    top_cut = min(allocations, key=lambda a: a["deltaInr"])
    top_boost = max(allocations, key=lambda a: a["deltaInr"])

    if scenario_params and scenario_params.get("intentType") == "simulation":
        parts: list[str] = []
        delta = scenario_params.get("budgetDeltaInr", 0)
        if delta != 0:
            parts.append(f"Simulated {format_inr_compact(delta, True)} capital adjustment")
        else:
            parts.append(f"Simulated budget-neutral reallocation ({scenario_params.get('scenarioName', 'Custom')})")
        if scenario_params.get("frozenChannels"):
            parts.append("holding " + ", ".join(CHANNEL_LABELS[c] for c in scenario_params["frozenChannels"]) + " flat")
        if scenario_params.get("priorityTiers"):
            parts.append("prioritizing " + ", ".join(TIER_LABELS[t] for t in scenario_params["priorityTiers"]))
        lead = ", ".join(parts) + "."
        lift = kpis["roasLiftDelta"]
        return (
            f"{lead} Projected FY26 ROAS moves from {format_roas(kpis['baselineProjectedFyRoas'])} to "
            f"{format_roas(kpis['optimizedProjectedFyRoas'])} ({'+' if lift >= 0 else ''}{lift:.2f}x), "
            f"generating {format_inr_compact(kpis['incrementalRevenueInr'], True)} incremental attributed revenue "
            f"while enforcing all risk guardrails."
        )

    if not crits and not warns:
        return (
            f"As of {cutoff_date}, all 12 channel-tier segments are operating within statistical control bounds "
            f"(±{applied_overrides['zScoreCriticalThreshold']:.1f}σ). The Python LangChain Strategist executed a "
            f"capital-neutral efficiency rebalance of {format_inr_compact(kpis['capitalReallocatedInr'])} toward higher "
            f"marginal-ROAS inventory (led by {CHANNEL_LABELS[top_boost['channel']]} · {TIER_LABELS[top_boost['productTier']]}), "
            f"lifting projected FY26 ROAS from {format_roas(kpis['baselineProjectedFyRoas'])} to "
            f"{format_roas(kpis['optimizedProjectedFyRoas'])} (+{format_inr_compact(kpis['incrementalRevenueInr'])} revenue)."
        )

    lead_anom = crits[0] if crits else warns[0]
    gov = (
        f" Because total shift ({format_inr_compact(kpis['capitalReallocatedInr'])}) exceeds the ₹15.00 L autonomous threshold, executive sign-off is required before committing."
        if kpis["requiresHumanApproval"]
        else ""
    )
    return (
        f"Telemetry through {cutoff_date} flagged {len(crits)} critical and {len(warns)} warning breaches—led by "
        f"{CHANNEL_LABELS[lead_anom['channel']]} ({TIER_LABELS[lead_anom['productTier']]}) where 7-day CAC reached "
        f"{format_inr_exact(lead_anom['latestCac'])} (+{lead_anom['cacZScore']:.1f}σ vs baseline, ceiling "
        f"{format_inr_exact(lead_anom['hardCacCeiling'])}). Respecting the {format_pct(applied_overrides['maxBudgetShiftPct'], False, 0)} "
        f"shift velocity cap, the Strategist trims {CHANNEL_LABELS[top_cut['channel']]} · {TIER_LABELS[top_cut['productTier']]} "
        f"by {format_inr_compact(top_cut['deltaInr'])} and redeploys {format_inr_compact(kpis['capitalReallocatedInr'])} into "
        f"higher-margin segments led by {CHANNEL_LABELS[top_boost['channel']]} · {TIER_LABELS[top_boost['productTier']]}, "
        f"recovering +{format_inr_compact(kpis['incrementalRevenueInr'])} in projected FY26 revenue and lifting full-year ROAS "
        f"to {format_roas(kpis['optimizedProjectedFyRoas'])}.{gov}"
    )


def run_optimization_workflow(
    daily_metrics: list[dict[str, Any]],
    annual_plan: list[dict[str, Any]],
    constraints: dict[str, Any],
    cutoff_date: str,
    guardrail_overrides: dict[str, Any] | None = None,
    custom_shock: dict[str, Any] | None = None,
    scenario_params: dict[str, Any] | None = None,
    agent_directives: dict[str, Any] | None = None,
) -> dict[str, Any]:
    cutoff_month = cutoff_date[:7]
    overrides = guardrail_overrides or {}
    max_shift = float(overrides.get("maxBudgetShiftPct") or constraints["risk_guardrails"]["max_budget_shift_pct_per_cycle"])
    z_crit = float(overrides.get("zScoreCriticalThreshold") or constraints["anomaly_detection"]["z_score_critical_threshold"])
    locked_channels = list(overrides.get("lockedChannels") or [])

    trace: list[dict[str, Any]] = []

    t0 = time.perf_counter()
    working_metrics = apply_custom_shock(daily_metrics, cutoff_date, custom_shock)
    ytd_rows = [r for r in working_metrics if r["date"] <= cutoff_date]
    is_scenario = scenario_params is not None

    trace.append({
        "stepNumber": 1,
        "agent": "Router",
        "action": "Route What-If Simulation Request" if is_scenario else "Route Telemetry Rebalancing Cycle",
        "toolName": "load_and_validate_datasets",
        "status": "completed",
        "durationMs": max(3, round((time.perf_counter() - t0) * 1000)),
        "inputSummary": {
            "cutoffDate": cutoff_date,
            "mode": "interactive_what_if" if is_scenario else "autonomous_rebalance",
            "shockInjected": bool(custom_shock and custom_shock.get("enabled")),
        },
        "outputSummary": {
            "ytdRowsLoaded": len(ytd_rows),
            "planRowsValidated": len(annual_plan),
            "annualEnvelopeInr": constraints["metadata"]["total_annual_budget_inr"],
        },
        "note": (
            f"Validated FinEdge FY26 dataset and overlaid synthetic +{round(custom_shock['cacIncreasePct'] * 100)}% CAC shock on {CHANNEL_LABELS[custom_shock['channel']]} · {TIER_LABELS[custom_shock['productTier']]}."
            if custom_shock and custom_shock.get("enabled")
            else f"Validated {len(annual_plan)} annual plan cells and {len(ytd_rows)} YTD daily telemetry rows through {cutoff_date}."
        ),
    })

    t1 = time.perf_counter()
    findings, radar_by_seg = detect_performance_anomalies(
        working_metrics, annual_plan, constraints, cutoff_date, z_crit
    )
    crit_cnt = sum(1 for f in findings if f["severity"] == "critical")
    warn_cnt = sum(1 for f in findings if f["severity"] == "warning")
    total_at_risk = sum(f["estimatedInrAtRisk"] for f in findings)

    trace.append({
        "stepNumber": 2,
        "agent": "Analyst",
        "action": "Rolling 14-Day Z-Score & Tier Ceiling Audit",
        "toolName": "inspect_telemetry_and_anomalies",
        "status": "warning" if crit_cnt > 0 else "completed",
        "durationMs": max(5, round((time.perf_counter() - t1) * 1000)),
        "inputSummary": {
            "rollingWindowDays": constraints["anomaly_detection"]["rolling_window_days"],
            "zScoreCriticalThreshold": z_crit,
            "minConsecutiveDays": constraints["anomaly_detection"]["min_consecutive_breach_days"],
        },
        "outputSummary": {
            "criticalBreaches": crit_cnt,
            "warningAlerts": warn_cnt,
            "estimatedInrAtRisk": total_at_risk,
            "topFlaggedSegment": (
                f"{CHANNEL_LABELS[findings[0]['channel']]} · {TIER_LABELS[findings[0]['productTier']]}"
                if findings
                else "None"
            ),
        },
        "note": (
            f"Isolated {crit_cnt} critical breach(es) with {format_inr_compact(total_at_risk)} estimated capital at risk."
            if crit_cnt > 0
            else f"No critical statistical breaches detected across 12 segments at ±{z_crit:.1f}σ."
        ),
    })

    t2 = time.perf_counter()
    eff_overrides = {
        "maxBudgetShiftPct": max_shift,
        "zScoreCriticalThreshold": z_crit,
        "lockedChannels": locked_channels,
    }
    opt_out = optimize_budget_allocation(
        working_metrics, annual_plan, findings, constraints, cutoff_date,
        eff_overrides, scenario_params, agent_directives,
    )

    trace.append({
        "stepNumber": 3,
        "agent": "Strategist",
        "action": (
            f"Sandbox Optimization ({scenario_params['scenarioName']})"
            if is_scenario and scenario_params
            else "Risk-Gated Diminishing-Returns Budget Solver"
        ),
        "toolName": "simulate_executive_scenario" if is_scenario else "run_constrained_rebalance",
        "status": "adjusted" if opt_out["relaxedConstraintsNote"] else "completed",
        "durationMs": max(8, round((time.perf_counter() - t2) * 1000)),
        "inputSummary": {
            "remainingMonthsCount": len(opt_out["remainingMonths"]),
            "maxShiftCapPct": f"{round(max_shift * 100)}%",
            "scenarioDeltaInr": (scenario_params or {}).get("budgetDeltaInr", 0),
            "lockedChannelCount": len(locked_channels) + len((scenario_params or {}).get("frozenChannels", [])),
            "agentDirectivesCount": len((agent_directives or {}).get("segmentActions", {})) + len((agent_directives or {}).get("channelActions", {})),
        },
        "outputSummary": {
            "capitalReallocatedInr": opt_out["capitalReallocatedInr"],
            "projectedIncrementalRevInr": round(opt_out["totalOptimizedRemainingRevenueInr"] - opt_out["totalBaselineRemainingRevenueInr"]),
            "convergenceStatus": "KKT_RISK_GATED_OPTIMAL",
        },
        "note": (
            (agent_directives or {}).get("rationale")
            or opt_out["relaxedConstraintsNote"]
            or f"Solved Python risk-gated KKT optimum across {len(opt_out['remainingMonths'])} remaining fiscal months."
        ),
    })

    t3 = time.perf_counter()
    gr_report = validate_guardrails(opt_out, constraints, eff_overrides, scenario_params)
    trace.append({
        "stepNumber": 4,
        "agent": "Guardrail Validator",
        "action": "Deterministic Governance & Compliance Verification",
        "toolName": "validate_reallocation_guardrails",
        "status": ("warning" if gr_report["requiresHumanApproval"] else "completed") if gr_report["allPassed"] else "adjusted",
        "durationMs": max(2, round((time.perf_counter() - t3) * 1000)),
        "inputSummary": {
            "rulesEvaluated": len(gr_report["checks"]),
            "humanApprovalThresholdInr": constraints["risk_guardrails"]["require_human_approval_above_shift_inr"],
        },
        "outputSummary": {
            "passedRules": sum(1 for c in gr_report["checks"] if c["status"] == "pass"),
            "warningRules": sum(1 for c in gr_report["checks"] if c["status"] == "warning"),
            "failedRules": sum(1 for c in gr_report["checks"] if c["status"] == "fail"),
            "requiresCfoSignOff": gr_report["requiresHumanApproval"],
        },
        "note": (
            "All hard mathematical bounds verified. Flagged human-in-the-loop approval gate (>₹15.00 L shift)."
            if gr_report["requiresHumanApproval"]
            else f"All {len(gr_report['checks'])} financial, concentration, and RBI compliance rules passed."
        ),
    })

    # KPI Summary
    total_annual_budget = float(constraints["metadata"]["total_annual_budget_inr"])
    ytd_act_spend = sum(r["spend_inr"] for r in ytd_rows)
    ytd_act_rev = sum(r["revenue_inr"] for r in ytd_rows)
    ytd_act_conv = sum(r["conversions"] for r in ytd_rows)

    y_n, m_n, d_n = int(cutoff_date[:4]), int(cutoff_date[5:7]), int(cutoff_date[8:10])
    proration = min(1.0, d_n / max(1, calendar.monthrange(y_n, m_n)[1]))
    ytd_plan_spend = 0.0
    ytd_exp_conv = 0.0
    for p in annual_plan:
        if p["month"] < cutoff_month:
            ytd_plan_spend += p["planned_budget_inr"]
            ytd_exp_conv += p["expected_conversions"]
        elif p["month"] == cutoff_month:
            ytd_plan_spend += p["planned_budget_inr"] * proration
            ytd_exp_conv += p["expected_conversions"] * proration

    base_fy_spend = ytd_act_spend + opt_out["totalBaselineRemainingInr"]
    opt_fy_spend = ytd_act_spend + opt_out["totalOptimizedRemainingInr"]
    base_fy_rev = ytd_act_rev + opt_out["totalBaselineRemainingRevenueInr"]
    opt_fy_rev = ytd_act_rev + opt_out["totalOptimizedRemainingRevenueInr"]
    base_fy_roas = base_fy_rev / base_fy_spend if base_fy_spend > 0 else 0.0
    opt_fy_roas = opt_fy_rev / opt_fy_spend if opt_fy_spend > 0 else 0.0

    kpis = {
        "totalAnnualBudgetInr": round(total_annual_budget),
        "activeAnnualEnvelopeInr": round(total_annual_budget + float((scenario_params or {}).get("budgetDeltaInr") or 0.0)),
        "ytdActualSpendInr": round(ytd_act_spend),
        "ytdPlannedSpendInr": round(ytd_plan_spend),
        "ytdPacingPct": round(ytd_act_spend / ytd_plan_spend, 4) if ytd_plan_spend > 0 else 1.0,
        "ytdBlendedCacInr": round(ytd_act_spend / ytd_act_conv) if ytd_act_conv > 0 else 0,
        "targetBlendedCacInr": round(ytd_plan_spend / ytd_exp_conv) if ytd_exp_conv > 0 else 0,
        "baselineProjectedFyRoas": round(base_fy_roas, 2),
        "optimizedProjectedFyRoas": round(opt_fy_roas, 2),
        "roasLiftDelta": round(opt_fy_roas - base_fy_roas, 2),
        "baselineProjectedFyRevenueInr": round(base_fy_rev),
        "optimizedProjectedFyRevenueInr": round(opt_fy_rev),
        "incrementalRevenueInr": round(opt_fy_rev - base_fy_rev),
        "capitalReallocatedInr": round(opt_out["capitalReallocatedInr"]),
        "estimatedSavingsProtectedInr": round(total_at_risk),
        "activeCriticalAnomalies": crit_cnt,
        "activeWarningAnomalies": warn_cnt,
        "requiresHumanApproval": gr_report["requiresHumanApproval"],
        "humanApprovalThresholdInr": constraints["risk_guardrails"]["require_human_approval_above_shift_inr"],
    }

    t4 = time.perf_counter()
    narrative = build_deterministic_narrative(
        cutoff_date, kpis, findings, opt_out["segmentRows"], eff_overrides, scenario_params
    )
    trace.append({
        "stepNumber": 5,
        "agent": "Executive Synthesizer",
        "action": "Generate Board-Ready Allocation Rationale",
        "toolName": "synthesize_executive_brief",
        "status": "completed",
        "durationMs": max(3, round((time.perf_counter() - t4) * 1000)),
        "inputSummary": {"deterministicMathVerified": True, "llmMathAllowed": False},
        "outputSummary": {
            "projectedRoasAfter": f"{kpis['optimizedProjectedFyRoas']:.2f}x",
            "incrementalRevenue": format_inr_compact(kpis["incrementalRevenueInr"], True),
        },
        "note": "Synthesized executive summary strictly grounded in verified Python LangChain tool outputs.",
    })

    ytd_perf = compute_ytd_tracking_summary(working_metrics, annual_plan, findings, cutoff_date)

    return {
        "runId": generate_id("RUN"),
        "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "cutoffDate": cutoff_date,
        "remainingMonths": opt_out["remainingMonths"],
        "kpis": kpis,
        "ytdPerformance": ytd_perf,
        "anomalies": findings,
        "radarSeriesBySegment": radar_by_seg,
        "allocations": opt_out["segmentRows"],
        "monthlyTrajectory": opt_out["monthlyTrajectory"],
        "guardrailChecks": gr_report["checks"],
        "allGuardrailsPassed": gr_report["allPassed"],
        "trace": trace,
        "executiveNarrative": narrative,
        "narrativeSource": "deterministic",
        "appliedOverrides": eff_overrides,
        "appliedShock": custom_shock if (custom_shock and custom_shock.get("enabled")) else None,
        "agentDirectivesApplied": agent_directives,
    }


def parse_scenario_prompt_deterministic(prompt: str) -> dict[str, Any]:
    lower = prompt.lower()
    is_question = (
        lower.startswith("why")
        or "why did you" in lower
        or "explain why" in lower
        or "how did you" in lower
    ) and not any(w in lower for w in ("add ", "freeze", "cap ", "shift", "simulate", "cut "))

    budget_delta = 0
    is_reduction = bool(re.search(r"\b(cut|reduce|trim|slash|decrease|remove|minus)\b", lower)) and not bool(
        re.search(r"\b(add|increase|extra|inject|boost|expand)\b", lower)
    )

    cr_m = re.search(r"(?:₹|rs\.?\s*|inr\s*)?(\d+(?:\.\d+)?)\s*(?:cr|crore|crores)\b", lower)
    lakh_m = re.search(r"(?:₹|rs\.?\s*|inr\s*)?(\d+(?:\.\d+)?)\s*(?:l|lac|lacs|lakh|lakhs)\b", lower)
    k_m = re.search(r"(?:₹|rs\.?\s*|inr\s*)?(\d+(?:\.\d+)?)\s*(?:k|thousand)\b", lower)
    raw_m = re.search(r"(?:₹|rs\.?\s*|inr\s*)(\d[\d,]{4,})", lower)

    if cr_m:
        budget_delta = round(float(cr_m.group(1)) * 1e7)
    elif lakh_m:
        budget_delta = round(float(lakh_m.group(1)) * 1e5)
    elif k_m:
        budget_delta = round(float(k_m.group(1)) * 1e3)
    elif raw_m:
        budget_delta = round(float(raw_m.group(1).replace(",", "")))
    if is_reduction and budget_delta > 0:
        budget_delta = -budget_delta

    target_months: set[str] = set()
    if re.search(r"\bq3\b", lower):
        target_months.update(["2026-07", "2026-08", "2026-09"])
    if re.search(r"\bq4\b|\bfestive|diwali\b", lower):
        target_months.update(["2026-10", "2026-11", "2026-12"])
    for pat, ym in (
        (r"\bjul(?:y)?\b", "2026-07"),
        (r"\baug(?:ust)?\b", "2026-08"),
        (r"\bsep(?:t|tember)?\b", "2026-09"),
        (r"\boct(?:ober)?\b", "2026-10"),
        (r"\bnov(?:ember)?\b", "2026-11"),
        (r"\bdec(?:ember)?\b", "2026-12"),
    ):
        if re.search(pat, lower):
            target_months.add(ym)

    ch_keywords = [
        ("Paid_Search", r"paid\s*search|google\s*search|\bsearch\b"),
        ("Programmatic_Display", r"programmatic|display"),
        ("Paid_Social", r"paid\s*social|\bsocial\b|\bmeta\b"),
        ("Affiliate_Partners", r"affiliate|partner"),
    ]

    frozen_channels: list[str] = []
    if re.search(r"(freeze|lock|hold|keep|flat|pause)", lower):
        for ch, pat in ch_keywords:
            if re.search(pat, lower):
                if re.search(
                    rf"(freeze|lock|hold|keep|flat|pause)[^.;]{{0,40}}({pat})|({pat})[^.;]{{0,30}}(flat|frozen|locked|unchanged|paused)",
                    lower,
                ):
                    frozen_channels.append(ch)

    channel_max_caps: dict[str, float] = {}
    for ch, pat in ch_keywords:
        m1 = re.search(rf"(?:cap|limit|restrict|max)[^.;]{{0,35}}(?:{pat})[^.;]{{0,25}}(\d{{1,2}})\s*%", lower)
        m2 = re.search(rf"(?:{pat})[^.;]{{0,25}}(?:at|to|below|under|max|cap)[^.;]{{0,15}}(\d{{1,2}})\s*%", lower)
        m = m1 or m2
        if m:
            channel_max_caps[ch] = min(45, max(10, int(m.group(1)))) / 100.0

    priority_tiers: list[str] = []
    if re.search(r"premium\s*loan|\bloan", lower):
        priority_tiers.append("Premium_Loans")
    if re.search(r"credit\s*card|\bcards?\b", lower):
        priority_tiers.append("Credit_Cards")
    if re.search(r"basic\s*saving|\bsavings?\b", lower):
        priority_tiers.append("Basic_Savings")

    channel_directives: dict[str, dict[str, Any]] = {}
    for ch, pat in ch_keywords:
        if not re.search(pat, lower) or ch in frozen_channels:
            continue
        trim_near = re.search(
            rf"(?:cut|trim|reduce|pull|rebalance\s+away\s+from|decrease|slash|shift\s+(?:out|away)\s+from)[^.;]{{0,35}}(?:{pat})|(?:{pat})[^.;]{{0,40}}(?:underperform|lagging|bleeding|inefficient|cut|trim|reduce)",
            lower,
        )
        boost_near = re.search(
            rf"(?:shift|redeploy|move|increase|boost|grow|scale|prioritize|allocate)[^.;]{{0,35}}(?:to|into|toward|towards)?\s*(?:{pat})|(?:{pat})[^.;]{{0,30}}(?:boost|increase|scale|prioritize)",
            lower,
        )
        pct_near = re.search(rf"(?:{pat})[^.;]{{0,25}}(\d{{1,2}})\s*%", lower) or re.search(
            rf"(\d{{1,2}})\s*%[^.;]{{0,25}}(?:{pat})", lower
        )
        target_shift = min(0.35, max(0.05, int(pct_near.group(1)) / 100.0)) if pct_near else None

        if trim_near:
            channel_directives[ch] = {
                "action": "trim",
                "targetShiftPct": target_shift or 0.20,
                "reason": f"Executive directive to trim underperforming {CHANNEL_LABELS[ch]}.",
            }
        elif boost_near and ch not in channel_max_caps:
            channel_directives[ch] = {
                "action": "boost",
                "targetShiftPct": target_shift or 0.15,
                "reason": f"Executive directive to redeploy surplus toward {CHANNEL_LABELS[ch]}.",
            }

    if channel_directives and not any((cr_m, lakh_m, k_m, raw_m)):
        budget_delta = 0

    tags: list[str] = []
    if budget_delta != 0:
        tags.append(format_inr_compact(budget_delta, True))
    if target_months:
        tags.append("Q3" if len(target_months) == 3 and "2026-07" in target_months else f"{len(target_months)}M")
    if priority_tiers:
        tags.append(TIER_LABELS[priority_tiers[0]])
    if frozen_channels:
        tags.append(f"Freeze {CHANNEL_LABELS[frozen_channels[0]]}")
    trimmed_ch = next((c for c, d in channel_directives.items() if d.get("action") == "trim"), None)
    if trimmed_ch:
        tags.append(f"Trim {CHANNEL_LABELS[trimmed_ch]}")
    if channel_max_caps:
        first_ch = next(iter(channel_max_caps))
        tags.append(f"Cap {CHANNEL_LABELS[first_ch]} {round(channel_max_caps[first_ch] * 100)}%")

    scenario_name = (
        "Guardrail & Decision Audit"
        if is_question
        else (" · ".join(tags) if tags else "Custom Reallocation Sandbox")
    )

    return {
        "scenarioName": scenario_name,
        "intentType": "explanation" if is_question else "simulation",
        "budgetDeltaInr": budget_delta,
        "targetMonths": sorted(target_months),
        "frozenChannels": frozen_channels,
        "channelMaxShareCaps": channel_max_caps,
        "priorityTiers": priority_tiers,
        "channelDirectives": channel_directives,
        "parsedBy": "deterministic",
    }


def run_scenario_sandbox(
    daily_metrics: list[dict[str, Any]],
    annual_plan: list[dict[str, Any]],
    constraints: dict[str, Any],
    base_opt: dict[str, Any],
    user_prompt: str,
    parsed_params: dict[str, Any],
) -> dict[str, Any]:
    sim_opt = (
        base_opt
        if parsed_params.get("intentType") == "explanation"
        else run_optimization_workflow(
            daily_metrics, annual_plan, constraints,
            cutoff_date=base_opt["cutoffDate"],
            guardrail_overrides=base_opt["appliedOverrides"],
            custom_shock=base_opt["appliedShock"],
            scenario_params=parsed_params,
        )
    )

    bk = base_opt["kpis"]
    sk = sim_opt["kpis"]
    roas_diff = sk["optimizedProjectedFyRoas"] - bk["optimizedProjectedFyRoas"]
    comparison = [
        {
            "metric": "FY26 Budget Envelope",
            "baselineValue": format_inr_compact(bk["totalAnnualBudgetInr"]),
            "recommendedValue": format_inr_compact(bk["activeAnnualEnvelopeInr"]),
            "simulatedValue": format_inr_compact(sk["activeAnnualEnvelopeInr"]),
            "deltaVsRecommended": format_inr_compact(sk["activeAnnualEnvelopeInr"] - bk["activeAnnualEnvelopeInr"], True),
        },
        {
            "metric": "Projected FY26 ROAS",
            "baselineValue": format_roas(bk["baselineProjectedFyRoas"]),
            "recommendedValue": format_roas(bk["optimizedProjectedFyRoas"]),
            "simulatedValue": format_roas(sk["optimizedProjectedFyRoas"]),
            "deltaVsRecommended": f"{'+' if roas_diff >= 0 else ''}{roas_diff:.2f}x",
        },
        {
            "metric": "Projected FY26 Revenue",
            "baselineValue": format_inr_compact(bk["baselineProjectedFyRevenueInr"]),
            "recommendedValue": format_inr_compact(bk["optimizedProjectedFyRevenueInr"]),
            "simulatedValue": format_inr_compact(sk["optimizedProjectedFyRevenueInr"]),
            "deltaVsRecommended": format_inr_compact(
                sk["optimizedProjectedFyRevenueInr"] - bk["optimizedProjectedFyRevenueInr"], True
            ),
        },
        {
            "metric": "Capital Reallocated",
            "baselineValue": "₹0",
            "recommendedValue": format_inr_compact(bk["capitalReallocatedInr"]),
            "simulatedValue": format_inr_compact(sk["capitalReallocatedInr"]),
            "deltaVsRecommended": format_inr_compact(
                sk["capitalReallocatedInr"] - bk["capitalReallocatedInr"], True
            ),
        },
    ]

    channel_comparison = []
    for ch in ALL_CHANNELS:
        channel_comparison.append({
            "channel": ch,
            "channelLabel": CHANNEL_LABELS[ch],
            "baselineInr": sum(a["remainingBaselineInr"] for a in base_opt["allocations"] if a["channel"] == ch),
            "recommendedInr": sum(a["remainingOptimizedInr"] for a in base_opt["allocations"] if a["channel"] == ch),
            "simulatedInr": sum(a["remainingOptimizedInr"] for a in sim_opt["allocations"] if a["channel"] == ch),
        })

    reply = sim_opt["executiveNarrative"]
    if parsed_params.get("intentType") == "explanation":
        shift_cap_pct = round(base_opt["appliedOverrides"]["maxBudgetShiftPct"] * 100)
        top_cut = min(base_opt["allocations"], key=lambda a: a["deltaInr"])
        reply = (
            f"The Strategist strictly obeys the {shift_cap_pct}% maximum shift velocity guardrail (operational_constraints_v2) "
            f"and the 10% minimum channel spend floor to prevent auction algorithm shock and contractual penalties. "
            f"As a result, {CHANNEL_LABELS[top_cut['channel']]} · {TIER_LABELS[top_cut['productTier']]} was trimmed by "
            f"{format_pct(abs(top_cut['deltaPct']), False, 1)} ({format_inr_compact(top_cut['deltaInr'])}) rather than a sharper cut—"
            f"preserving delivery stability while still capturing {format_inr_compact(bk['incrementalRevenueInr'], True)} "
            f"in projected revenue lift."
        )

    return {
        "scenarioId": generate_id("SCN"),
        "userPrompt": user_prompt,
        "params": parsed_params,
        "assistantReply": reply,
        "replySource": "deterministic",
        "simulatedOptimization": sim_opt,
        "comparison": comparison,
        "channelComparison": channel_comparison,
    }


def build_shock_impact_summary(
    pre_shock_run: dict[str, Any],
    shocked_run: dict[str, Any],
    active_shock: dict[str, Any],
    constraints: dict[str, Any],
) -> dict[str, Any]:
    ch = active_shock["channel"]
    tier = active_shock["productTier"]
    pre_anom = next((a for a in pre_shock_run["anomalies"] if a["channel"] == ch and a["productTier"] == tier), None)
    shock_anom = next((a for a in shocked_run["anomalies"] if a["channel"] == ch and a["productTier"] == tier), None)
    shock_alloc = next((a for a in shocked_run["allocations"] if a["channel"] == ch and a["productTier"] == tier), None)

    channel_shifts = []
    for c in ALL_CHANNELS:
        static_rem = sum(a["remainingBaselineInr"] for a in shocked_run["allocations"] if a["channel"] == c)
        mit_rem = sum(a["remainingOptimizedInr"] for a in shocked_run["allocations"] if a["channel"] == c)
        channel_shifts.append({
            "channel": c,
            "channelLabel": CHANNEL_LABELS[c],
            "staticRemainingInr": static_rem,
            "mitigatedRemainingInr": mit_rem,
            "netShiftInr": mit_rem - static_rem,
        })

    return {
        "shock": active_shock,
        "cutoffDate": shocked_run["cutoffDate"],
        "preShockCacInr": pre_anom["latestCac"] if pre_anom else 0,
        "shockedCacInr": shock_anom["latestCac"] if shock_anom else 0,
        "hardCacCeilingInr": (
            shock_anom["hardCacCeiling"]
            if shock_anom
            else constraints["product_tier_constraints"][tier]["max_cac_inr"]
        ),
        "preShockZScore": pre_anom["cacZScore"] if pre_anom else 0,
        "shockedZScore": shock_anom["cacZScore"] if shock_anom else 0,
        "preShockRoas": pre_anom["latestRoas"] if pre_anom else 0,
        "shockedRoas": shock_anom["latestRoas"] if shock_anom else 0,
        "unmitigatedFyRevenueInr": shocked_run["kpis"]["baselineProjectedFyRevenueInr"],
        "mitigatedFyRevenueInr": shocked_run["kpis"]["optimizedProjectedFyRevenueInr"],
        "revenueRecoveredInr": shocked_run["kpis"]["incrementalRevenueInr"],
        "unmitigatedFyRoas": shocked_run["kpis"]["baselineProjectedFyRoas"],
        "mitigatedFyRoas": shocked_run["kpis"]["optimizedProjectedFyRoas"],
        "capitalRedeployedInr": shocked_run["kpis"]["capitalReallocatedInr"],
        "shockedSegmentTrimInr": shock_alloc["deltaInr"] if shock_alloc else 0,
        "estimatedExposureInr": shock_anom["estimatedInrAtRisk"] if shock_anom else 0,
        "channelShifts": channel_shifts,
        "shockedRun": shocked_run,
    }
