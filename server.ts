import fs from 'node:fs';
import path from 'node:path';
import { ChildProcess, spawn } from 'node:child_process';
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
  ProductTier,
} from './src/engine/types.ts';
import {
  TIMELINE_PRESETS,
  parseAnnualPlanCsv,
  parseDailyMetricsCsv,
  parseOperationalConstraintsJson,
} from './src/engine/dataLoader.ts';
import { createBudgetMcpRuntime } from './src/mcp/budgetMcpServer.ts';
import { createAgentOrchestrator } from './src/mcp/agentOrchestrator.ts';
import { readLlmLogCsvNode } from './src/mcp/llmCsvLogger.ts';

// Load standard server-side environment variables (.env or injected runtime secrets)
dotenv.config();

function getOpenAiApiKey(): string | null {
  const key = process.env.OPENAI_API_KEY || process.env.openai_api_key || '';
  const trimmed = key.trim();
  if (!trimmed || trimmed === 'MY_OPENAI_API_KEY') return null;
  return trimmed;
}

function getGroqApiKey(): string | null {
  const key = process.env.GROQ_API_KEY || process.env.groq_api_key || '';
  const trimmed = key.trim();
  if (!trimmed || trimmed === 'MY_GROQ_API_KEY') return null;
  return trimmed;
}

function getDefaultLlmProvider(): 'openai' | 'groq' | 'deterministic' {
  if (getOpenAiApiKey()) return 'openai';
  if (getGroqApiKey()) return 'groq';
  return 'deterministic';
}

/**
 * Resolves and validates the configured Python FastAPI + LangChain service URL.
 * Only reads from server-side environment config (never from user request input).
 */
function resolvePythonAgentBaseUrl(): { baseUrl: string; isLocal: boolean; port: number } {
  const raw = (process.env.PYTHON_AGENT_URL || 'http://127.0.0.1:8001').trim();
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Invalid protocol');
    }
    const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    return {
      baseUrl: parsed.origin,
      isLocal,
      port: Number.isFinite(port) && port > 0 ? port : 8001,
    };
  } catch {
    return { baseUrl: 'http://127.0.0.1:8001', isLocal: true, port: 8001 };
  }
}

async function checkPythonHealth(baseUrl: string): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`${baseUrl}/health`, { signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function ensurePythonAgentService(): Promise<{
  baseUrl: string;
  available: boolean;
  health: Record<string, unknown> | null;
  child: ChildProcess | null;
}> {
  const cfg = resolvePythonAgentBaseUrl();
  const existing = await checkPythonHealth(cfg.baseUrl);
  if (existing) {
    return { baseUrl: cfg.baseUrl, available: true, health: existing, child: null };
  }

  if (!cfg.isLocal) {
    return { baseUrl: cfg.baseUrl, available: false, health: null, child: null };
  }

  const venvUvicorn = path.resolve(process.cwd(), 'python_agent/.venv/bin/uvicorn');
  const pythonAppFile = path.resolve(process.cwd(), 'python_agent/app.py');
  if (!fs.existsSync(venvUvicorn) || !fs.existsSync(pythonAppFile)) {
    return { baseUrl: cfg.baseUrl, available: false, health: null, child: null };
  }

  const child = spawn(
    venvUvicorn,
    ['app:app', '--app-dir', 'python_agent', '--host', '127.0.0.1', '--port', String(cfg.port)],
    {
      cwd: process.cwd(),
      env: { ...process.env },
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  child.on('error', () => {
    // Fallback will engage cleanly if spawn fails
  });

  // Wait up to 8 seconds for FastAPI + LangChain service to become ready
  for (let i = 0; i < 32; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const h = await checkPythonHealth(cfg.baseUrl);
    if (h) {
      return { baseUrl: cfg.baseUrl, available: true, health: h, child };
    }
  }

  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
  return { baseUrl: cfg.baseUrl, available: false, health: null, child: null };
}

async function proxyToPython<T = unknown>(
  baseUrl: string,
  endpointPath: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number } = {}
): Promise<{ ok: true; status: number; data: T } | { ok: false }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 25000);
  try {
    const res = await fetch(`${baseUrl}${endpointPath}`, {
      method: options.method ?? 'GET',
      headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

// Load real synthetic FinEdge Digital India datasets once for resilience fallback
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
  const channel =
    typeof obj.channel === 'string' && CHANNEL_SET.has(obj.channel)
      ? (obj.channel as Channel)
      : 'Paid_Search';
  const productTier =
    typeof obj.productTier === 'string' && TIER_SET.has(obj.productTier)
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

async function startServer() {
  // 1. Start or connect to the Python FastAPI + LangChain microservice
  const pythonSvc = await ensurePythonAgentService();

  const cleanupPython = () => {
    if (pythonSvc.child && !pythonSvc.child.killed) {
      try {
        pythonSvc.child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  };
  process.on('exit', cleanupPython);
  process.on('SIGINT', () => {
    cleanupPython();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanupPython();
    process.exit(0);
  });

  // 2. Keep TypeScript MCP runtime ready purely as a resilience fallback
  const mcpRuntime = await createBudgetMcpRuntime(dailyMetrics, annualPlan, constraints);
  const orchestrator = createAgentOrchestrator({
    mcpRuntime,
    constraints,
    getOpenAiApiKey,
    getApiKey: getGroqApiKey,
  });
  const allowedMcpToolNames = new Set((await mcpRuntime.listToolsRaw()).map((t) => t.name));

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Service status endpoint for architecture transparency
  app.get('/api/agent/status', async (_req: Request, res: Response) => {
    const liveHealth = await checkPythonHealth(pythonSvc.baseUrl);
    res.json({
      activeBackend: liveHealth ? 'python_langchain' : 'node_mcp_fallback',
      pythonAgentUrl: pythonSvc.baseUrl,
      pythonHealth: liveHealth,
      openaiConfigured: Boolean(getOpenAiApiKey()),
      groqConfigured: Boolean(getGroqApiKey()),
      defaultLlmProvider: getDefaultLlmProvider(),
    });
  });

  // Audited LLM API Call CSV Log Summary & Download
  app.get('/api/logs/llm-calls/summary', async (_req: Request, res: Response) => {
    const proxied = await proxyToPython(pythonSvc.baseUrl, '/api/logs/llm-calls/summary');
    if (proxied.ok) {
      res.status(proxied.status).json(proxied.data);
      return;
    }
    try {
      const { rowCount } = readLlmLogCsvNode();
      res.json({
        filename: 'finedge_llm_api_calls.csv',
        columns: ['date', 'time', 'api_type', 'model', 'input', 'output'],
        rowCount,
        downloadPath: '/api/logs/llm-calls.csv',
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect LLM call log.',
      });
    }
  });

  app.get('/api/logs/llm-calls.csv', async (_req: Request, res: Response) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const pyRes = await fetch(`${pythonSvc.baseUrl}/api/logs/llm-calls.csv`, {
        signal: controller.signal,
      });
      if (pyRes.ok) {
        const csvText = await pyRes.text();
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="finedge_llm_api_calls.csv"');
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).send(csvText);
        return;
      }
    } catch {
      // Fall back to shared local CSV file
    } finally {
      clearTimeout(timer);
    }

    try {
      const { content } = readLlmLogCsvNode();
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="finedge_llm_api_calls.csv"');
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(content);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to read LLM call CSV log.',
      });
    }
  });

  // 0. Tool Discovery & Direct Tool Invocation
  app.get('/api/mcp/tools', async (_req: Request, res: Response) => {
    const proxied = await proxyToPython(pythonSvc.baseUrl, '/api/mcp/tools');
    if (proxied.ok) {
      res.status(proxied.status).json(proxied.data);
      return;
    }
    try {
      const tools = await mcpRuntime.listToolsRaw();
      res.json({
        serverName: mcpRuntime.serverName,
        protocolVersion: mcpRuntime.protocolVersion,
        toolCount: tools.length,
        tools,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to list tools.',
      });
    }
  });

  app.post('/api/mcp/call', async (req: Request, res: Response) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || !allowedMcpToolNames.has(name)) {
      res.status(400).json({ error: `Unknown tool: ${name}` });
      return;
    }
    const rawArgs =
      req.body?.arguments && typeof req.body.arguments === 'object'
        ? (req.body.arguments as Record<string, unknown>)
        : {};

    const proxied = await proxyToPython(pythonSvc.baseUrl, '/api/mcp/call', {
      method: 'POST',
      body: { name, arguments: rawArgs },
    });
    if (proxied.ok) {
      res.status(proxied.status).json(proxied.data);
      return;
    }

    try {
      const toolResult = await mcpRuntime.callTool(name, rawArgs);
      res.json({
        serverName: mcpRuntime.serverName,
        toolName: name,
        durationMs: toolResult.durationMs,
        isError: toolResult.isError,
        result: toolResult.parsed,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Tool invocation failed.',
      });
    }
  });

  // 1. Dataset metadata, constraints, presets, and initial optimization
  app.get('/api/dataset', async (_req: Request, res: Response) => {
    const proxied = await proxyToPython(pythonSvc.baseUrl, '/api/dataset');
    if (proxied.ok) {
      res.status(proxied.status).json(proxied.data);
      return;
    }
    try {
      const defaultRun = await orchestrator.runAgenticOptimization({
        cutoffDate: '2026-06-30',
        skipLlm: true,
      });
      const mcpTools = await mcpRuntime.listToolSummaries();

      res.json({
        metadata: constraints.metadata,
        constraints,
        presets: TIMELINE_PRESETS,
        openaiConfigured: Boolean(getOpenAiApiKey()),
        groqConfigured: Boolean(getGroqApiKey()),
        defaultLlmProvider: getDefaultLlmProvider(),
        mcpServer: {
          serverName: mcpRuntime.serverName,
          protocolVersion: mcpRuntime.protocolVersion,
          tools: mcpTools,
        },
        initialOptimization: defaultRun,
        auditLedger: committedPlans,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to initialize dataset.',
      });
    }
  });

  // 2. Autonomous Multi-Agent Optimization Cycle
  app.post('/api/agent/optimize', async (req: Request, res: Response) => {
    const cutoffDate = sanitizeCutoffDate(req.body?.cutoffDate);
    const guardrailOverrides = sanitizeGuardrailOverrides(req.body?.guardrailOverrides);
    const customShock = sanitizeCustomShock(req.body?.customShock);

    const proxied = await proxyToPython(pythonSvc.baseUrl, '/api/agent/optimize', {
      method: 'POST',
      body: { cutoffDate, guardrailOverrides, customShock },
    });
    if (proxied.ok) {
      res.status(proxied.status).json(proxied.data);
      return;
    }

    try {
      const result = await orchestrator.runAgenticOptimization({
        cutoffDate,
        guardrailOverrides,
        customShock,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Optimization failed.' });
    }
  });

  // 3. Executive Brainstorming Free-Chat Scenario Sandbox (Multi-turn Conversation + Tools)
  app.post('/api/agent/simulate', async (req: Request, res: Response) => {
    const prompt =
      typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 600) : '';
    if (!prompt) {
      res.status(400).json({ error: 'Please enter a what-if scenario or question.' });
      return;
    }

    const cutoffDate = sanitizeCutoffDate(req.body?.cutoffDate);
    const guardrailOverrides = sanitizeGuardrailOverrides(req.body?.guardrailOverrides);
    const customShock = sanitizeCustomShock(req.body?.customShock);
    const sessionId =
      typeof req.body?.sessionId === 'string' ? req.body.sessionId.slice(0, 64) : undefined;
    const history = Array.isArray(req.body?.history)
      ? req.body.history
          .filter(
            (t: unknown): t is { role: 'user' | 'assistant'; text: string } =>
              Boolean(t) &&
              typeof t === 'object' &&
              ((t as { role?: unknown }).role === 'user' ||
                (t as { role?: unknown }).role === 'assistant') &&
              typeof (t as { text?: unknown }).text === 'string'
          )
          .slice(-6)
          .map((t: { role: 'user' | 'assistant'; text: string }) => ({
            role: t.role,
            text: t.text.slice(0, 1200),
          }))
      : undefined;

    const proxied = await proxyToPython(pythonSvc.baseUrl, '/api/agent/simulate', {
      method: 'POST',
      body: { prompt, cutoffDate, guardrailOverrides, customShock, sessionId, history },
    });
    if (proxied.ok) {
      res.status(proxied.status).json(proxied.data);
      return;
    }

    try {
      const scenarioResult = await orchestrator.runAgenticScenarioChat({
        prompt,
        cutoffDate,
        guardrailOverrides,
        customShock,
      });
      res.json(scenarioResult);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Scenario simulation failed.',
      });
    }
  });

  // 3b. Dedicated Shock Lab Stress-Test Endpoint
  app.post('/api/agent/shock-test', async (req: Request, res: Response) => {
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

    const proxied = await proxyToPython(pythonSvc.baseUrl, '/api/agent/shock-test', {
      method: 'POST',
      body: { cutoffDate, guardrailOverrides, customShock },
    });
    if (proxied.ok) {
      res.status(proxied.status).json(proxied.data);
      return;
    }

    try {
      const impact = await orchestrator.runAgenticShockTest({
        cutoffDate,
        guardrailOverrides,
        customShock,
      });
      res.json(impact);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Shock stress-test failed.',
      });
    }
  });

  // 4. Human-in-the-Loop Plan Commit & Audit Ledger
  app.get('/api/plan/audit', async (_req: Request, res: Response) => {
    const proxied = await proxyToPython(pythonSvc.baseUrl, '/api/plan/audit');
    if (proxied.ok) {
      res.status(proxied.status).json(proxied.data);
      return;
    }
    res.json({ auditLedger: committedPlans });
  });

  app.post('/api/plan/commit', async (req: Request, res: Response) => {
    const body = req.body ?? {};
    const runId = typeof body.runId === 'string' ? body.runId.slice(0, 64) : '';
    if (!runId) {
      res.status(400).json({ error: 'Missing optimization runId for approval commit.' });
      return;
    }

    const sanitizedPayload = {
      runId,
      cutoffDate: sanitizeCutoffDate(body.cutoffDate),
      approverName:
        typeof body.approverName === 'string' && body.approverName.trim()
          ? body.approverName.trim().slice(0, 80)
          : 'Ananya Deshmukh',
      approverRole:
        typeof body.approverRole === 'string' && body.approverRole.trim()
          ? body.approverRole.trim().slice(0, 80)
          : 'VP Marketing & CFO Co-Sign',
      approvalNote:
        typeof body.approvalNote === 'string'
          ? body.approvalNote.trim().slice(0, 240)
          : 'Approved following deterministic guardrail verification.',
      capitalReallocatedInr:
        typeof body.capitalReallocatedInr === 'number' &&
        Number.isFinite(body.capitalReallocatedInr)
          ? Math.max(0, Math.round(body.capitalReallocatedInr))
          : 0,
      projectedRoasAfter:
        typeof body.projectedRoasAfter === 'number' && Number.isFinite(body.projectedRoasAfter)
          ? Number(body.projectedRoasAfter.toFixed(2))
          : 0,
      incrementalRevenueInr:
        typeof body.incrementalRevenueInr === 'number' &&
        Number.isFinite(body.incrementalRevenueInr)
          ? Math.round(body.incrementalRevenueInr)
          : 0,
      source: (body.source === 'promoted_scenario'
        ? 'promoted_scenario'
        : 'autonomous_cycle') as CommittedPlanRecord['source'],
      scenarioName:
        typeof body.scenarioName === 'string' ? body.scenarioName.trim().slice(0, 80) : undefined,
    };

    const proxied = await proxyToPython(pythonSvc.baseUrl, '/api/plan/commit', {
      method: 'POST',
      body: sanitizedPayload,
    });
    if (proxied.ok) {
      res.status(proxied.status).json(proxied.data);
      return;
    }

    const record: CommittedPlanRecord = {
      commitId: `CMT_${Date.now().toString(36).toUpperCase()}`,
      committedAt: new Date().toISOString(),
      ...sanitizedPayload,
      exceededCfoThreshold:
        sanitizedPayload.capitalReallocatedInr >
        constraints.risk_guardrails.require_human_approval_above_shift_inr,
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
    console.log(
      `FinEdge Budget War Room running at http://localhost:${PORT} (Backend: ${
        pythonSvc.available
          ? `Python LangChain FastAPI @ ${pythonSvc.baseUrl}`
          : `Node MCP Fallback (${mcpRuntime.serverName})`
      })`
    );
  });
}

startServer();
