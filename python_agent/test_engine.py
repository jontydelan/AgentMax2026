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

    def test_openai_is_default_provider_when_configured(self) -> None:
        import os
        from unittest.mock import patch
        from agent import get_configured_llm_candidates, get_default_llm_provider

        with patch.dict(
            os.environ,
            {
                "OPENAI_API_KEY": "sk-test-openai-key",
                "OPENAI_MODEL": "gpt-4o-mini",
                "GROQ_API_KEY": "gsk-test-groq-key",
            },
            clear=False,
        ):
            self.assertEqual(get_default_llm_provider(), "openai")
            candidates = get_configured_llm_candidates()
            self.assertGreaterEqual(len(candidates), 3)
            self.assertEqual(candidates[0][0], "openai")
            self.assertEqual(candidates[0][1], "gpt-4o-mini")
            # Groq remains available as secondary fallback
            self.assertTrue(any(c[0] == "groq" for c in candidates))

        with patch.dict(
            os.environ,
            {"OPENAI_API_KEY": "", "GROQ_API_KEY": "gsk-test-groq-key"},
            clear=False,
        ):
            self.assertEqual(get_default_llm_provider(), "groq")
            candidates = get_configured_llm_candidates()
            self.assertEqual(candidates[0][0], "groq")

    def test_llm_csv_logger_and_download_endpoints(self) -> None:
        import csv
        import io
        import tempfile
        from unittest.mock import patch
        import llm_logger

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_logs = Path(tmpdir).resolve()
            tmp_csv = (tmp_logs / "llm_api_calls.csv").resolve()
            with (
                patch.object(llm_logger, "LOGS_DIR", tmp_logs),
                patch.object(llm_logger, "LOG_CSV_PATH", tmp_csv),
            ):
                llm_logger.log_llm_api_call(
                    api_type="openai",
                    model="gpt-4o-mini",
                    input_payload="=SUM(A1:A2) test prompt",
                    output_payload="Recommended shifting ₹12L out of Affiliate.",
                )

                client = TestClient(app)
                summary = client.get("/api/logs/llm-calls/summary")
                self.assertEqual(summary.status_code, 200)
                s_body = summary.json()
                self.assertEqual(s_body["rowCount"], 1)
                self.assertEqual(
                    s_body["columns"],
                    ["date", "time", "api_type", "model", "input", "output"],
                )

                csv_res = client.get("/api/logs/llm-calls.csv")
                self.assertEqual(csv_res.status_code, 200)
                self.assertIn("text/csv", csv_res.headers.get("content-type", ""))

                rows = list(csv.reader(io.StringIO(csv_res.text)))
                self.assertEqual(rows[0], ["date", "time", "api_type", "model", "input", "output"])
                self.assertEqual(len(rows), 2)
                self.assertEqual(rows[1][2], "openai")
                self.assertEqual(rows[1][3], "gpt-4o-mini")
                # Formula-injection guard prefixes leading '=' with single quote
                self.assertTrue(rows[1][4].startswith("'=SUM"))
                self.assertIn("Recommended shifting", rows[1][5])

    def test_gpt_6_luna_omits_temperature_and_retries_unsupported_temp(self) -> None:
        import os
        import tempfile
        from unittest.mock import MagicMock, patch
        from langchain_core.messages import AIMessage, HumanMessage
        from langchain_openai import ChatOpenAI
        import agent as agent_mod
        import llm_logger

        self.assertFalse(agent_mod.model_supports_temperature("openai", "gpt-6-luna"))
        self.assertFalse(agent_mod.model_supports_temperature("openai", "gpt-5-mini"))
        self.assertFalse(agent_mod.model_supports_temperature("openai", "o3-mini"))
        self.assertTrue(agent_mod.model_supports_temperature("openai", "gpt-4o-mini"))
        self.assertTrue(agent_mod.model_supports_temperature("groq", "openai/gpt-oss-120b"))

        luna_kwargs = agent_mod.build_langchain_llm_kwargs("openai", "gpt-6-luna", "sk-test", None)
        self.assertNotIn("temperature", luna_kwargs)
        self.assertGreaterEqual(luna_kwargs["max_completion_tokens"], 2048)
        client_obj = ChatOpenAI(**luna_kwargs)
        self.assertNotIn("temperature", client_obj._default_params)

        # Verify self-healing retry for any future model name that unexpectedly rejects `temperature`
        seen_kwargs: list[dict] = []

        def fake_chat_openai(**kwargs):
            seen_kwargs.append(dict(kwargs))
            bound = MagicMock()
            if "temperature" in kwargs:
                bound.invoke.side_effect = Exception(
                    "Error code: 400 - Unsupported parameter: 'temperature' is not supported with this model."
                )
            else:
                bound.invoke.return_value = AIMessage(content="Verified executive synthesis.")
            inst = MagicMock()
            inst.bind_tools.return_value = bound
            return inst

        rt = FinEdgeLangChainRuntime(DAILY_METRICS, ANNUAL_PLAN, CONSTRAINTS)
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_logs = Path(tmpdir).resolve()
            tmp_csv = (tmp_logs / "llm_api_calls.csv").resolve()
            with (
                patch.object(llm_logger, "LOGS_DIR", tmp_logs),
                patch.object(llm_logger, "LOG_CSV_PATH", tmp_csv),
                patch.dict(
                    os.environ,
                    {"OPENAI_API_KEY": "sk-test", "OPENAI_MODEL": "gpt-custom-future", "GROQ_API_KEY": ""},
                    clear=False,
                ),
                patch.object(agent_mod, "ChatOpenAI", side_effect=fake_chat_openai),
            ):
                ai_msg, model_used, provider_used = rt._invoke_langchain_llm(
                    [HumanMessage(content="Test")], ["inspect_telemetry_and_anomalies"]
                )
                self.assertIsNotNone(ai_msg)
                self.assertEqual(model_used, "gpt-custom-future")
                self.assertEqual(provider_used, "openai")
                self.assertEqual(len(seen_kwargs), 2)
                self.assertIn("temperature", seen_kwargs[0])
                self.assertNotIn("temperature", seen_kwargs[1])

        # Verify Responses API reasoning blocks with encrypted_content are stripped cleanly
        structured_content = [
            {"id": "rs_123", "type": "reasoning", "summary": [], "encrypted_content": "gAAAA_opaque"},
            {"type": "text", "text": "Shifted ₹1.21 Cr out of Paid Search to lift FY26 ROAS to 3.74x."},
        ]
        extracted = llm_logger.extract_text_from_content(structured_content)
        self.assertEqual(extracted, "Shifted ₹1.21 Cr out of Paid Search to lift FY26 ROAS to 3.74x.")
        self.assertNotIn("encrypted_content", extracted)


if __name__ == "__main__":
    unittest.main()


