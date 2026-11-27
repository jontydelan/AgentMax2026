"""Unit & FastAPI contract tests for the Python + LangChain Agentic Service."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient

from agent import FinEdgeLangChainRuntime
from app import app
from engine import (
    ALL_CHANNELS,
    load_datasets,
    parse_scenario_prompt_deterministic,
    run_optimization_workflow,
    run_scenario_sandbox,
)

ASSETS_DIR = Path(__file__).resolve().parent.parent / "public" / "assets" / "aistudio"
ANNUAL_PLAN, DAILY_METRICS, CONSTRAINTS = load_datasets(ASSETS_DIR)


class PythonLangChainServiceTests(unittest.TestCase):
    def test_datasets_loaded_with_exact_counts(self) -> None:
        self.assertEqual(len(ANNUAL_PLAN), 144)
        self.assertEqual(len(DAILY_METRICS), 4380)
        self.assertEqual(CONSTRAINTS["metadata"]["organization"], "FinEdge Digital India Pvt. Ltd.")
        total_plan = sum(r["planned_budget_inr"] for r in ANNUAL_PLAN)
        self.assertAlmostEqual(total_plan, CONSTRAINTS["metadata"]["total_annual_budget_inr"], delta=1.0)

    def test_affiliate_shock_trims_affiliate_and_recovers_revenue(self) -> None:
        rt = FinEdgeLangChainRuntime(DAILY_METRICS, ANNUAL_PLAN, CONSTRAINTS)
        impact = rt.run_agentic_shock_test(
            cutoff_date="2026-06-30",
            custom_shock={
                "enabled": True,
                "channel": "Affiliate_Partners",
                "productTier": "Premium_Loans",
                "cacIncreasePct": 0.60,
                "durationDays": 14,
                "label": "Affiliate Conversion Drop",
            },
        )
        self.assertLess(impact["shockedSegmentTrimInr"], -500_000)
        aff = next(c for c in impact["channelShifts"] if c["channel"] == "Affiliate_Partners")
        self.assertLess(aff["netShiftInr"], -500_000)
        self.assertGreater(impact["revenueRecoveredInr"], 0)
        self.assertGreater(impact["mitigatedFyRoas"], impact["unmitigatedFyRoas"])
        self.assertTrue(impact["shockedRun"]["allGuardrailsPassed"])

    def test_every_channel_trims_out_when_shocked(self) -> None:
        rt = FinEdgeLangChainRuntime(DAILY_METRICS, ANNUAL_PLAN, CONSTRAINTS)
        tier_map = {
            "Paid_Search": "Premium_Loans",
            "Programmatic_Display": "Credit_Cards",
            "Paid_Social": "Credit_Cards",
            "Affiliate_Partners": "Premium_Loans",
        }
        for ch in ALL_CHANNELS:
            impact = rt.run_agentic_shock_test(
                cutoff_date="2026-05-31",
                custom_shock={
                    "enabled": True,
                    "channel": ch,
                    "productTier": tier_map[ch],
                    "cacIncreasePct": 0.55,
                    "durationDays": 14,
                    "label": f"{ch} Shock",
                },
            )
            self.assertLess(impact["shockedSegmentTrimInr"], 0, f"{ch} segment must be trimmed")
            ch_shift = next(c for c in impact["channelShifts"] if c["channel"] == ch)
            self.assertLess(ch_shift["netShiftInr"], 0, f"{ch} net shift must be negative")
            self.assertTrue(impact["shockedRun"]["allGuardrailsPassed"])

    def test_langchain_tools_and_affiliate_prompt(self) -> None:
        rt = FinEdgeLangChainRuntime(DAILY_METRICS, ANNUAL_PLAN, CONSTRAINTS)
        self.assertEqual(len(rt.tools), 6)

        prompt = "Affiliate Partners is underperforming — cut Affiliate by 20% and shift capital to Paid Social"
        parsed = parse_scenario_prompt_deterministic(prompt)
        self.assertEqual(parsed["channelDirectives"]["Affiliate_Partners"]["action"], "trim")
        self.assertEqual(parsed["channelDirectives"]["Paid_Social"]["action"], "boost")

        base = run_optimization_workflow(DAILY_METRICS, ANNUAL_PLAN, CONSTRAINTS, cutoff_date="2026-06-30")
        scn = run_scenario_sandbox(DAILY_METRICS, ANNUAL_PLAN, CONSTRAINTS, base, prompt, parsed)
        aff_delta = sum(a["deltaInr"] for a in scn["simulatedOptimization"]["allocations"] if a["channel"] == "Affiliate_Partners")
        soc_delta = sum(a["deltaInr"] for a in scn["simulatedOptimization"]["allocations"] if a["channel"] == "Paid_Social")
        self.assertLess(aff_delta, -1_000_000)
        self.assertGreater(soc_delta, 1_000_000)

    def test_fastapi_endpoints_end_to_end(self) -> None:
        client = TestClient(app)
        h = client.get("/health")
        self.assertEqual(h.status_code, 200)
        self.assertEqual(h.json()["toolCount"], 6)

        tools = client.get("/api/mcp/tools")
        self.assertEqual(tools.status_code, 200)
        self.assertEqual(tools.json()["toolCount"], 6)

        ds = client.get("/api/dataset")
        self.assertEqual(ds.status_code, 200)
        self.assertEqual(ds.json()["mcpServer"]["serverName"], "finedge-python-langchain-agent")

        sim = client.post(
            "/api/agent/simulate",
            json={
                "prompt": "Affiliate Partners is underperforming — cut Affiliate by 20% and shift capital to Paid Social",
                "cutoffDate": "2026-06-30",
                "sessionId": "test-session-1",
            },
        )
        self.assertEqual(sim.status_code, 200)
        body = sim.json()
        self.assertEqual(body["mcpSession"]["serverName"], "finedge-python-langchain-agent")
        aff_c = next(c for c in body["channelComparison"] if c["channel"] == "Affiliate_Partners")
        soc_c = next(c for c in body["channelComparison"] if c["channel"] == "Paid_Social")
        self.assertLess(aff_c["simulatedInr"], aff_c["baselineInr"])
        self.assertGreater(soc_c["simulatedInr"], soc_c["baselineInr"])


if __name__ == "__main__":
    unittest.main()
