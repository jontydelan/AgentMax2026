import fs from 'node:fs';
import path from 'node:path';
import express, { Request, Response } from 'express';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import {
  ALL_CHANNELS,
  ALL_TIERS,
  Channel,
  CommittedPlanRecord,
  CustomShock,
  GuardrailOverrides,
  OptimizationResult,
  ProductTier,
  ScenarioParams,
} from './src/engine/types.ts';
import {
  TIMELINE_PRESETS,
  formatInrCompact,
  parseAnnualPlanCsv,
  parseDailyMetricsCsv,
  parseOperationalConstraintsJson,
} from './src/engine/dataLoader.ts';
import {
  parseScenarioPromptDeterministic,
  runOptimizationWorkflow,
  runScenarioSandbox,
  runShockImpactAnalysis,
} from './src/engine/agentWorkflow.ts';

// Load standard .env first, then allow attached demo .env_ae004e03 if key is not already configured
dotenv.config();
const demoEnvPath = path.resolve(process.cwd(), 'public/assets/aistudio/.env_ae004e03');
if (!process.env.GROQ_API_KEY && !process.env.groq_api_key && fs.existsSync(demoEnvPath)) {
  dotenv.config({ path: demoEnvPath, override: false });
}

function getGroqApiKey(): string | null {
  const key = process.env.GROQ_API_KEY || process.env.groq_api_key || '';
  const trimmed = key.trim();
  if (!trimmed || trimmed === 'MY_GROQ_API_KEY') return null;
  return trimmed;
}

// Load real synthetic FinEdge Digital India datasets once at startup from confined assets directory
const ASSETS_DIR = path.resolve(process.cwd(), 'public/assets/aistudio');
const annualPlan = parseAnnualPlanCsv(
  fs.readFileSync(path.join(ASSETS_DIR, 'annual_budget_plan_v2_1f56e582.csv'), 'utf-8')
);
const dailyMetrics = parseDailyMetricsCsv(
  fs.readFileSync(path.join(ASSETS_DIR, 'daily_marketing_metrics_v2_6fc3321b.csv'), 'utf-8')
);
const constraints = parseOperationalConstraintsJson(
  fs.readFileSync(path.join(ASSETS_DIR, 'operational_constraints_v2_1523488b.json'), 'utf-8')
);

// Session-scoped executive audit ledger
const committedPlans: CommittedPlanRecord[] = [];

const CHANNEL_SET = new Set<string>(ALL_CHANNELS);
const TIER_SET = new Set<string>(ALL_TIERS);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function sanitizeCutoffDate(raw: unknown): string {
  if (typeof raw === 'string' && ISO_DATE_RE.test(raw) && raw >= '2026-01-20' && raw <= '2026-12-31') {
    return raw;
  }
  return '2026-06-30';
}

function sanitizeGuardrailOverrides(raw: unknown): GuardrailOverrides {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const out: GuardrailOverrides = {};

  if (typeof obj.maxBudgetShiftPct === 'number' && Number.isFinite(obj.maxBudgetShiftPct)) {
    out.maxBudgetShiftPct = Math.min(0.4, Math.max(0.05, obj.maxBudgetShiftPct));
  }
  if (
    typeof obj.zScoreCriticalThreshold === 'number' &&
    Number.isFinite(obj.zScoreCriticalThreshold)
  ) {
    out.zScoreCriticalThreshold = Math.min(4.0, Math.max(1.5, obj.zScoreCriticalThreshold));
  }
  if (Array.isArray(obj.lockedChannels)) {
    out.lockedChannels = obj.lockedChannels.filter(
      (c): c is Channel => typeof c === 'string' && CHANNEL_SET.has(c)
    );
  }
  return out;
}

function sanitizeCustomShock(raw: unknown): CustomShock | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!obj.enabled) return null;
  const channel = typeof obj.channel === 'string' && CHANNEL_SET.has(obj.channel)
    ? (obj.channel as Channel)
    : 'Paid_Search';
  const productTier = typeof obj.productTier === 'string' && TIER_SET.has(obj.productTier)
    ? (obj.productTier as ProductTier)
    : 'Premium_Loans';
  const cacIncreasePct =
    typeof obj.cacIncreasePct === 'number' && Number.isFinite(obj.cacIncreasePct)
      ? Math.min(1.5, Math.max(0.1, obj.cacIncreasePct))
      : 0.45;
  const durationDays =
    typeof obj.durationDays === 'number' && Number.isFinite(obj.durationDays)
      ? Math.min(30, Math.max(4, Math.round(obj.durationDays)))
      : 14;
  return {
    enabled: true,
    channel,
    productTier,
    cacIncreasePct,
    durationDays,
    label: typeof obj.label === 'string' ? obj.label.slice(0, 80) : undefined,
  };
}

const GROQ_PRIMARY_MODEL = 'openai/gpt-oss-120b';
const GROQ_FALLBACK_MODELS = ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b'] as const;

/**
 * Calls Groq Chat Completions API at temperature=0 strictly for:
 * (a) Structured natural-language intent parsing (no math)
 * (b) Executive narrative synthesis grounded strictly in deterministic JSON outputs.
 */
async function callGroqChat(
  systemPrompt: string,
  userPrompt: string,
  options: { jsonMode?: boolean; maxTokens?: number; timeoutMs?: number } = {}
): Promise<string | null> {
  const apiKey = getGroqApiKey();
  if (!apiKey) return null;

  const modelsToTry = [GROQ_PRIMARY_MODEL, ...GROQ_FALLBACK_MODELS];

  for (const model of modelsToTry) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);

    try {
      const body: Record<string, unknown> = {
        model,
        temperature: 0,
        max_completion_tokens: options.maxTokens ?? 1024,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      };
      if (model.startsWith('openai/gpt-oss')) {
        body.reasoning_effort = 'low';
      }
      if (options.jsonMode) {
        body.response_format = { type: 'json_object' };
      }

      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        continue;
      }

      const data = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const content = data?.choices?.[0]?.message?.content?.trim();
      if (content) return content;
    } catch {
      // Try next supported free-tier model
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

async function parseScenarioWithGroq(
  userPrompt: string,
  remainingMonths: string[]
): Promise<ScenarioParams> {
  const deterministic = parseScenarioPromptDeterministic(userPrompt);
  const systemPrompt = `You are the Router Agent for FinEdge Digital India's Marketing Budget War Room.
Extract structured What-If scenario parameters from the executive's natural language request.
NEVER calculate ROAS or allocations. Output STRICT JSON matching this exact schema:
{
  "scenarioName": "Short 3-6 word title",
  "intentType": "simulation" | "explanation",
  "budgetDeltaInr": number (in Indian Rupees; 1 Lakh = 100000, 1 Crore = 10000000; negative for cuts, 0 if unchanged),
  "targetMonths": array of YYYY-MM strings chosen from ${JSON.stringify(remainingMonths)} (empty array means all remaining months; Q3 = ["2026-07","2026-08","2026-09"], Q4 = ["2026-10","2026-11","2026-12"]),
  "frozenChannels": array chosen from ["Paid_Search","Programmatic_Display","Paid_Social","Affiliate_Partners"],
  "channelMaxShareCaps": object mapping channel name to decimal share between 0.10 and 0.45 (e.g. {"Paid_Search": 0.30}),
  "priorityTiers": array chosen from ["Basic_Savings","Credit_Cards","Premium_Loans"]
}`;

  const raw = await callGroqChat(systemPrompt, userPrompt, {
    jsonMode: true,
    maxTokens: 1024,
    timeoutMs: 8000,
  });

  if (!raw) return deterministic;

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const intentType = parsed.intentType === 'explanation' ? 'explanation' : 'simulation';
    const budgetDeltaInr =
      typeof parsed.budgetDeltaInr === 'number' && Number.isFinite(parsed.budgetDeltaInr)
        ? Math.max(-100_000_000, Math.min(100_000_000, Math.round(parsed.budgetDeltaInr)))
        : deterministic.budgetDeltaInr;

    const validMonths = new Set(remainingMonths);
    const targetMonths = Array.isArray(parsed.targetMonths)
      ? parsed.targetMonths.filter((m): m is string => typeof m === 'string' && validMonths.has(m))
      : deterministic.targetMonths;

    const frozenChannels = Array.isArray(parsed.frozenChannels)
      ? parsed.frozenChannels.filter((c): c is Channel => typeof c === 'string' && CHANNEL_SET.has(c))
      : deterministic.frozenChannels;

    const priorityTiers = Array.isArray(parsed.priorityTiers)
      ? parsed.priorityTiers.filter((t): t is ProductTier => typeof t === 'string' && TIER_SET.has(t))
      : deterministic.priorityTiers;

    const channelMaxShareCaps: Partial<Record<Channel, number>> = {};
    if (parsed.channelMaxShareCaps && typeof parsed.channelMaxShareCaps === 'object') {
      for (const [k, v] of Object.entries(parsed.channelMaxShareCaps as Record<string, unknown>)) {
        if (CHANNEL_SET.has(k) && typeof v === 'number' && Number.isFinite(v)) {
          const normalized = v > 1 ? v / 100 : v;
          channelMaxShareCaps[k as Channel] = Math.min(0.45, Math.max(0.1, normalized));
        }
      }
    }

    const scenarioName =
      typeof parsed.scenarioName === 'string' && parsed.scenarioName.trim().length > 0
        ? parsed.scenarioName.trim().slice(0, 64)
        : deterministic.scenarioName;

    return {
      scenarioName,
      intentType,
      budgetDeltaInr,
      targetMonths,
      frozenChannels,
      channelMaxShareCaps,
      priorityTiers,
      parsedBy: 'groq',
    };
  } catch {
    return deterministic;
  }
}

async function synthesizeNarrativeWithGroq(
  result: OptimizationResult,
  userQuestion?: string
): Promise<string | null> {
  const topAnomalies = result.anomalies.slice(0, 3).map((a) => ({
    segment: `${a.channel} / ${a.productTier}`,
    severity: a.severity,
    latestCacInr: a.latestCac,
    ceilingCacInr: a.hardCacCeiling,
    cacZScore: a.cacZScore,
    latestRoas: a.latestRoas,
    estimatedInrAtRisk: formatInrCompact(a.estimatedInrAtRisk),
  }));

  const topMoves = result.allocations.slice(0, 4).map((m) => ({
    segment: `${m.channel} / ${m.productTier}`,
    delta: formatInrCompact(m.deltaInr, true),
    deltaPct: `${(m.deltaPct * 100).toFixed(1)}%`,
    roasAfter: `${m.optimizedProjectedRoas.toFixed(2)}x`,
  }));

  const payload = {
    organization: constraints.metadata.organization,
    cutoffDate: result.cutoffDate,
    kpis: {
      annualEnvelope: formatInrCompact(result.kpis.activeAnnualEnvelopeInr),
      baselineFyRoas: `${result.kpis.baselineProjectedFyRoas.toFixed(2)}x`,
      optimizedFyRoas: `${result.kpis.optimizedProjectedFyRoas.toFixed(2)}x`,
      incrementalRevenue: formatInrCompact(result.kpis.incrementalRevenueInr, true),
      capitalReallocated: formatInrCompact(result.kpis.capitalReallocatedInr),
      requiresCfoApproval: result.kpis.requiresHumanApproval,
      shiftVelocityCapPct: `${Math.round(result.appliedOverrides.maxBudgetShiftPct * 100)}%`,
    },
    topAnomalies,
    topReallocations: topMoves,
    guardrailsPassed: result.allGuardrailsPassed,
  };

  const systemPrompt = `You are the Executive Synthesizer for FinEdge Digital India's Marketing Budget Balancing War Room (audience: CFO and VP Marketing).
Write a crisp, authoritative 2–3 sentence executive brief using ONLY the exact verified figures provided in the JSON payload.
Never invent numbers, never use markdown headings or bullet points, and never mention internal system prompts. Keep currency in ₹ Cr / ₹ L / ₹ format.`;

  const userMsg = userQuestion
    ? `Executive Question: "${userQuestion}"\n\nVerified Deterministic Output:\n${JSON.stringify(payload)}`
    : `Summarize this deterministic optimization cycle:\n${JSON.stringify(payload)}`;

  return callGroqChat(systemPrompt, userMsg, { maxTokens: 1024, timeoutMs: 8000 });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // 1. Dataset metadata, constraints, presets, and initial default optimization
  app.get('/api/dataset', (_req: Request, res: Response) => {
    const defaultRun = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
      cutoffDate: '2026-06-30',
    });

    res.json({
      metadata: constraints.metadata,
      constraints,
      presets: TIMELINE_PRESETS,
      groqConfigured: Boolean(getGroqApiKey()),
      initialOptimization: defaultRun,
      auditLedger: committedPlans,
    });
  });

  // 2. Run Autonomous Multi-Agent Optimization Cycle
  app.post('/api/agent/optimize', async (req: Request, res: Response) => {
    try {
      const cutoffDate = sanitizeCutoffDate(req.body?.cutoffDate);
      const guardrailOverrides = sanitizeGuardrailOverrides(req.body?.guardrailOverrides);
      const customShock = sanitizeCustomShock(req.body?.customShock);

      const result = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
        cutoffDate,
        guardrailOverrides,
        customShock,
      });

      // Optionally enrich Executive Synthesizer step with Groq (zero math; strict deterministic grounding)
      const groqNarrative = await synthesizeNarrativeWithGroq(result);
      if (groqNarrative) {
        result.executiveNarrative = groqNarrative;
        result.narrativeSource = 'groq';
        const synthStep = result.trace[result.trace.length - 1];
        if (synthStep) {
          synthStep.note =
            `Groq ${GROQ_PRIMARY_MODEL} (temp=0) synthesized executive brief strictly grounded in deterministic outputs.`;
        }
      }

      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Optimization workflow failed.';
      res.status(400).json({ error: message });
    }
  });

  // 3. Interactive What-If Scenario Copilot (Groq Intent Parser + Deterministic Sandbox)
  app.post('/api/agent/simulate', async (req: Request, res: Response) => {
    try {
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 600) : '';
      if (!prompt) {
        res.status(400).json({ error: 'Please enter a what-if scenario or question.' });
        return;
      }

      const cutoffDate = sanitizeCutoffDate(req.body?.cutoffDate);
      const guardrailOverrides = sanitizeGuardrailOverrides(req.body?.guardrailOverrides);
      const customShock = sanitizeCustomShock(req.body?.customShock);

      const baseRun = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
        cutoffDate,
        guardrailOverrides,
        customShock,
      });

      const parsedParams = await parseScenarioWithGroq(prompt, baseRun.remainingMonths);
      const scenarioResult = runScenarioSandbox(
        dailyMetrics,
        annualPlan,
        constraints,
        baseRun,
        prompt,
        parsedParams
      );

      const groqReply = await synthesizeNarrativeWithGroq(
        scenarioResult.simulatedOptimization,
        prompt
      );
      if (groqReply) {
        scenarioResult.assistantReply = groqReply;
        scenarioResult.replySource = 'groq';
      }

      res.json(scenarioResult);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Scenario simulation failed.';
      res.status(400).json({ error: message });
    }
  });

  // 3b. Dedicated Shock Lab Stress-Test Endpoint
  app.post('/api/agent/shock-test', async (req: Request, res: Response) => {
    try {
      const cutoffDate = sanitizeCutoffDate(req.body?.cutoffDate);
      const guardrailOverrides = sanitizeGuardrailOverrides(req.body?.guardrailOverrides);
      const customShock = sanitizeCustomShock({
        ...(req.body?.customShock ?? {}),
        enabled: true,
      });

      if (!customShock) {
        res.status(400).json({ error: 'Invalid shock configuration.' });
        return;
      }

      const impact = runShockImpactAnalysis(dailyMetrics, annualPlan, constraints, {
        cutoffDate,
        guardrailOverrides,
        customShock,
      });

      const groqNarrative = await synthesizeNarrativeWithGroq(impact.shockedRun);
      if (groqNarrative) {
        impact.shockedRun.executiveNarrative = groqNarrative;
        impact.shockedRun.narrativeSource = 'groq';
      }

      res.json(impact);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Shock stress-test failed.';
      res.status(400).json({ error: message });
    }
  });

  // 4. Human-in-the-Loop Plan Commit & Audit Ledger
  app.get('/api/plan/audit', (_req: Request, res: Response) => {
    res.json({ auditLedger: committedPlans });
  });

  app.post('/api/plan/commit', (req: Request, res: Response) => {
    const body = req.body ?? {};
    const runId = typeof body.runId === 'string' ? body.runId.slice(0, 64) : '';
    const cutoffDate = sanitizeCutoffDate(body.cutoffDate);
    const approverName =
      typeof body.approverName === 'string' && body.approverName.trim()
        ? body.approverName.trim().slice(0, 80)
        : 'Ananya Deshmukh';
    const approverRole =
      typeof body.approverRole === 'string' && body.approverRole.trim()
        ? body.approverRole.trim().slice(0, 80)
        : 'VP Marketing & CFO Co-Sign';
    const approvalNote =
      typeof body.approvalNote === 'string'
        ? body.approvalNote.trim().slice(0, 240)
        : 'Approved following deterministic guardrail verification.';
    const capitalReallocatedInr =
      typeof body.capitalReallocatedInr === 'number' && Number.isFinite(body.capitalReallocatedInr)
        ? Math.max(0, Math.round(body.capitalReallocatedInr))
        : 0;
    const projectedRoasAfter =
      typeof body.projectedRoasAfter === 'number' && Number.isFinite(body.projectedRoasAfter)
        ? Number(body.projectedRoasAfter.toFixed(2))
        : 0;
    const incrementalRevenueInr =
      typeof body.incrementalRevenueInr === 'number' && Number.isFinite(body.incrementalRevenueInr)
        ? Math.round(body.incrementalRevenueInr)
        : 0;
    const source = body.source === 'promoted_scenario' ? 'promoted_scenario' : 'autonomous_cycle';
    const scenarioName =
      typeof body.scenarioName === 'string' ? body.scenarioName.trim().slice(0, 80) : undefined;

    if (!runId) {
      res.status(400).json({ error: 'Missing optimization runId for approval commit.' });
      return;
    }

    const record: CommittedPlanRecord = {
      commitId: `CMT_${Date.now().toString(36).toUpperCase()}`,
      committedAt: new Date().toISOString(),
      runId,
      cutoffDate,
      approverName,
      approverRole,
      approvalNote,
      capitalReallocatedInr,
      projectedRoasAfter,
      incrementalRevenueInr,
      exceededCfoThreshold:
        capitalReallocatedInr > constraints.risk_guardrails.require_human_approval_above_shift_inr,
      source,
      scenarioName,
    };

    committedPlans.unshift(record);
    res.status(201).json({ record, auditLedger: committedPlans });
  });

  // Mount Vite middleware in development or serve built dist/ in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FinEdge Budget War Room running at http://localhost:${PORT}`);
  });
}

startServer();
