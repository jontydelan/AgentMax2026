import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import {
  ALL_CHANNELS,
  ALL_TIERS,
  AgentChannelDirective,
  AgentOptimizationDirectives,
  AgentSegmentDirective,
  AnnualPlanRow,
  CHANNEL_LABELS,
  Channel,
  CustomShock,
  DailyMetricRow,
  GuardrailOverrides,
  McpToolDefinitionSummary,
  OperationalConstraints,
  OptimizationResult,
  ProductTier,
  ScenarioParams,
  ScenarioResult,
  TIER_LABELS,
} from '../engine/types.ts';
import { applyCustomShock, detectPerformanceAnomalies } from '../engine/anomalyDetector.ts';
import { evaluateSegmentEfficiencies } from '../engine/optimizer.ts';
import { runOptimizationWorkflow, runScenarioSandbox } from '../engine/agentWorkflow.ts';
import { formatInrCompact, formatInrExact, formatRoas } from '../engine/dataLoader.ts';

export const MCP_SERVER_NAME = 'finedge-budget-warroom-mcp';
export const MCP_SERVER_VERSION = '1.0.0';
export const MCP_PROTOCOL_LABEL = 'MCP 1.0 (JSON-RPC 2.0)';

const ChannelEnum = z.enum([
  'Paid_Search',
  'Programmatic_Display',
  'Paid_Social',
  'Affiliate_Partners',
]);

const TierEnum = z.enum(['Basic_Savings', 'Credit_Cards', 'Premium_Loans']);

const DirectiveActionEnum = z.enum(['trim', 'boost', 'freeze', 'auto']);

const ShockInputSchema = z
  .object({
    enabled: z.boolean().default(true),
    channel: ChannelEnum,
    productTier: TierEnum,
    cacIncreasePct: z.number().min(0.1).max(1.5),
    durationDays: z.number().int().min(4).max(30).default(14),
    label: z.string().max(80).optional(),
  })
  .nullable()
  .optional();

const GuardrailOverridesSchema = z
  .object({
    maxBudgetShiftPct: z.number().min(0.05).max(0.4).optional(),
    zScoreCriticalThreshold: z.number().min(1.5).max(4.0).optional(),
    lockedChannels: z.array(ChannelEnum).optional(),
  })
  .optional();

const SegmentActionSchema = z.object({
  segmentKey: z.string().describe('Format: Channel__ProductTier e.g. Affiliate_Partners__Premium_Loans'),
  action: DirectiveActionEnum,
  targetShiftPct: z.number().min(0.05).max(0.35).optional(),
  reason: z.string().max(180).optional(),
});

const ChannelActionSchema = z.object({
  channel: ChannelEnum,
  action: DirectiveActionEnum,
  targetShiftPct: z.number().min(0.05).max(0.35).optional(),
  reason: z.string().max(180).optional(),
});

export interface McpToolRawDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface BudgetMcpRuntime {
  serverName: string;
  protocolVersion: string;
  listToolsRaw: () => Promise<McpToolRawDefinition[]>;
  listToolSummaries: () => Promise<McpToolDefinitionSummary[]>;
  callTool: (
    name: string,
    args: Record<string, unknown>
  ) => Promise<{
    parsed: Record<string, unknown>;
    rawText: string;
    durationMs: number;
    isError: boolean;
  }>;
  getCachedOptimization: (runId: string) => OptimizationResult | undefined;
  getCachedScenario: (scenarioId: string) => ScenarioResult | undefined;
  close: () => Promise<void>;
}

const VALID_SEGMENT_KEYS = new Set<string>(
  ALL_CHANNELS.flatMap((c) => ALL_TIERS.map((t) => `${c}__${t}`))
);

function buildDirectivesFromToolArrays(
  segmentActionsList?: Array<z.infer<typeof SegmentActionSchema>>,
  channelActionsList?: Array<z.infer<typeof ChannelActionSchema>>,
  rationale?: string
): AgentOptimizationDirectives | null {
  const segmentActions: Record<string, AgentSegmentDirective> = {};
  if (Array.isArray(segmentActionsList)) {
    for (const item of segmentActionsList) {
      if (VALID_SEGMENT_KEYS.has(item.segmentKey)) {
        segmentActions[item.segmentKey] = {
          action: item.action,
          targetShiftPct: item.targetShiftPct,
          reason: item.reason,
        };
      }
    }
  }

  const channelActions: Partial<Record<Channel, AgentChannelDirective>> = {};
  if (Array.isArray(channelActionsList)) {
    for (const item of channelActionsList) {
      channelActions[item.channel] = {
        action: item.action,
        targetShiftPct: item.targetShiftPct,
        reason: item.reason,
      };
    }
  }

  if (
    Object.keys(segmentActions).length === 0 &&
    Object.keys(channelActions).length === 0 &&
    !rationale
  ) {
    return null;
  }

  return {
    rationale,
    segmentActions: Object.keys(segmentActions).length > 0 ? segmentActions : undefined,
    channelActions: Object.keys(channelActions).length > 0 ? channelActions : undefined,
  };
}

function summarizeRunForLlm(run: OptimizationResult) {
  const channelSummary = ALL_CHANNELS.map((ch) => {
    const rows = run.allocations.filter((a) => a.channel === ch);
    const base = rows.reduce((s, r) => s + r.remainingBaselineInr, 0);
    const opt = rows.reduce((s, r) => s + r.remainingOptimizedInr, 0);
    const delta = opt - base;
    return {
      channel: ch,
      label: CHANNEL_LABELS[ch],
      remainingBaseline: formatInrCompact(base),
      remainingOptimized: formatInrCompact(opt),
      netShiftInr: delta,
      netShiftFormatted: formatInrCompact(delta, true),
      netShiftPct: base > 0 ? `${((delta / base) * 100).toFixed(1)}%` : '0.0%',
    };
  });

  return {
    runId: run.runId,
    cutoffDate: run.cutoffDate,
    remainingMonthsCount: run.remainingMonths.length,
    kpis: {
      activeAnnualEnvelope: formatInrCompact(run.kpis.activeAnnualEnvelopeInr),
      baselineProjectedFyRoas: `${run.kpis.baselineProjectedFyRoas.toFixed(2)}x`,
      optimizedProjectedFyRoas: `${run.kpis.optimizedProjectedFyRoas.toFixed(2)}x`,
      roasLiftDelta: `${run.kpis.roasLiftDelta >= 0 ? '+' : ''}${run.kpis.roasLiftDelta.toFixed(2)}x`,
      baselineProjectedFyRevenue: formatInrCompact(run.kpis.baselineProjectedFyRevenueInr),
      optimizedProjectedFyRevenue: formatInrCompact(run.kpis.optimizedProjectedFyRevenueInr),
      incrementalRevenue: formatInrCompact(run.kpis.incrementalRevenueInr, true),
      capitalReallocated: formatInrCompact(run.kpis.capitalReallocatedInr),
      requiresCfoApproval: run.kpis.requiresHumanApproval,
    },
    channelSummary,
    topSegmentMoves: run.allocations.slice(0, 6).map((r) => ({
      segmentKey: r.key,
      channel: r.channel,
      productTier: r.productTier,
      severity: r.anomalySeverity,
      deltaInr: r.deltaInr,
      deltaFormatted: formatInrCompact(r.deltaInr, true),
      deltaPct: `${(r.deltaPct * 100).toFixed(1)}%`,
      projectedRoasAfter: formatRoas(r.optimizedProjectedRoas),
    })),
    guardrailsPassedCount: run.guardrailChecks.filter((g) => g.status === 'pass').length,
    guardrailsTotalCount: run.guardrailChecks.length,
    allHardGuardrailsPassed: run.allGuardrailsPassed,
  };
}

/**
 * Instantiates a real Model Context Protocol (MCP) Server + linked Client over InMemoryTransport.
 * Every financial, statistical, optimization, and governance calculation runs strictly inside
 * typed, Zod-validated MCP tools — zero LLM arithmetic.
 */
export async function createBudgetMcpRuntime(
  dailyMetrics: DailyMetricRow[],
  annualPlan: AnnualPlanRow[],
  constraints: OperationalConstraints
): Promise<BudgetMcpRuntime> {
  const server = new McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });

  // Bounded LRU-like caches so LLM gets concise JSON tool results while the API returns full telemetry
  const optimizationCache = new Map<string, OptimizationResult>();
  const scenarioCache = new Map<string, ScenarioResult>();

  const rememberOptimization = (res: OptimizationResult) => {
    optimizationCache.set(res.runId, res);
    if (optimizationCache.size > 60) {
      const oldest = optimizationCache.keys().next().value;
      if (oldest) optimizationCache.delete(oldest);
    }
  };

  const rememberScenario = (res: ScenarioResult) => {
    scenarioCache.set(res.scenarioId, res);
    if (scenarioCache.size > 40) {
      const oldest = scenarioCache.keys().next().value;
      if (oldest) scenarioCache.delete(oldest);
    }
  };

  // TOOL 1: inspect_telemetry_and_anomalies
  server.registerTool(
    'inspect_telemetry_and_anomalies',
    {
      title: 'Inspect Telemetry & Statistical Anomalies',
      description:
        'Analyzes FinEdge FY26 daily marketing telemetry up to cutoffDate (with optional shock overlay) using rolling 14-day Z-scores and RBI product-tier CAC ceilings / ROAS floors. Call this first to identify every breached or underperforming channel-tier segment.',
      inputSchema: {
        cutoffDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        zScoreCriticalThreshold: z.number().min(1.5).max(4.0).optional(),
        customShock: ShockInputSchema,
      },
    },
    async ({ cutoffDate, zScoreCriticalThreshold, customShock }) => {
      const working = applyCustomShock(
        dailyMetrics,
        cutoffDate,
        customShock ? (customShock as CustomShock) : null
      );
      const { findings } = detectPerformanceAnomalies(
        working,
        annualPlan,
        constraints,
        cutoffDate,
        zScoreCriticalThreshold
      );

      const criticals = findings.filter((f) => f.severity === 'critical');
      const warnings = findings.filter((f) => f.severity === 'warning');
      const totalAtRiskInr = findings.reduce((s, f) => s + f.estimatedInrAtRisk, 0);

      const payload = {
        cutoffDate,
        shockActive: Boolean(customShock?.enabled),
        criticalCount: criticals.length,
        warningCount: warnings.length,
        totalEstimatedCapitalAtRiskInr: totalAtRiskInr,
        totalEstimatedCapitalAtRiskFormatted: formatInrCompact(totalAtRiskInr),
        flaggedSegments: findings
          .filter((f) => f.severity !== 'nominal')
          .map((f) => ({
            segmentKey: `${f.channel}__${f.productTier}`,
            channel: f.channel,
            productTier: f.productTier,
            severity: f.severity,
            latest7dCacInr: f.latestCac,
            hardCacCeilingInr: f.hardCacCeiling,
            hardCacBreached: f.hardCacBreached,
            cacZScore: f.cacZScore,
            latest7dRoas: f.latestRoas,
            hardRoasFloor: f.hardRoasFloor,
            hardRoasBreached: f.hardRoasBreached,
            estimatedInrAtRisk: formatInrCompact(f.estimatedInrAtRisk),
            rootCauseSummary: f.rootCauseSummary,
          })),
        topNominalSegments: findings
          .filter((f) => f.severity === 'nominal')
          .slice(0, 4)
          .map((f) => ({
            segmentKey: `${f.channel}__${f.productTier}`,
            latest7dCacInr: f.latestCac,
            latest7dRoas: f.latestRoas,
            cacZScore: f.cacZScore,
          })),
      };

      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
      };
    }
  );

  // TOOL 2: evaluate_segment_efficiency
  server.registerTool(
    'evaluate_segment_efficiency',
    {
      title: 'Evaluate Plan-Relative Channel & Segment Efficiency',
      description:
        'Evaluates all 12 channel x product-tier segments on Plan-Relative Efficiency (observed ROAS vs Annual Plan target ROAS), 7d CAC vs RBI ceiling, and recommends which underperforming segments should be trimmed and which healthy outperformers can absorb capital.',
      inputSchema: {
        cutoffDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        zScoreCriticalThreshold: z.number().min(1.5).max(4.0).optional(),
        customShock: ShockInputSchema,
      },
    },
    async ({ cutoffDate, zScoreCriticalThreshold, customShock }) => {
      const working = applyCustomShock(
        dailyMetrics,
        cutoffDate,
        customShock ? (customShock as CustomShock) : null
      );
      const { findings } = detectPerformanceAnomalies(
        working,
        annualPlan,
        constraints,
        cutoffDate,
        zScoreCriticalThreshold
      );
      const metrics = evaluateSegmentEfficiencies(
        working,
        annualPlan,
        findings,
        constraints,
        cutoffDate
      );

      const payload = {
        cutoffDate,
        segmentsSortedByStress: metrics.map((m) => ({
          segmentKey: m.key,
          channel: m.channel,
          productTier: m.productTier,
          plannedRemaining: formatInrCompact(m.plannedRemainingInr),
          targetRoas: m.targetRoas,
          observed7dRoas: m.observed7dRoas,
          planRelativeEfficiencyPct: `${Math.round(m.planRelativeEfficiency * 100)}%`,
          recent7dCacInr: m.recent7dCacInr,
          hardCacCeilingInr: m.hardCacCeilingInr,
          anomalySeverity: m.anomalySeverity,
          recommendedAction: m.recommendedAction,
          recommendationReason: m.recommendationReason,
        })),
      };

      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
      };
    }
  );

  // TOOL 3: get_operational_guardrails
  server.registerTool(
    'get_operational_guardrails',
    {
      title: 'Get Operational & RBI Compliance Guardrails',
      description:
        'Retrieves FinEdge Digital India FY26 operational_constraints_v2 risk bounds, RBI product-tier ceilings, attribution rules, and active executive overrides.',
      inputSchema: {
        guardrailOverrides: GuardrailOverridesSchema,
      },
    },
    async ({ guardrailOverrides }) => {
      const payload = {
        organization: constraints.metadata.organization,
        totalAnnualBudget: formatInrCompact(constraints.metadata.total_annual_budget_inr),
        activeMaxBudgetShiftPct:
          guardrailOverrides?.maxBudgetShiftPct ??
          constraints.risk_guardrails.max_budget_shift_pct_per_cycle,
        minChannelSpendFloorPct: constraints.risk_guardrails.min_channel_spend_floor_pct,
        maxSingleChannelConcentrationPct:
          constraints.risk_guardrails.max_single_channel_concentration_pct,
        humanApprovalThreshold: formatInrCompact(
          constraints.risk_guardrails.require_human_approval_above_shift_inr
        ),
        lockedChannels: guardrailOverrides?.lockedChannels ?? [],
        tierCeilings: constraints.product_tier_constraints,
      };

      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
      };
    }
  );

  // TOOL 4: run_constrained_rebalance
  server.registerTool(
    'run_constrained_rebalance',
    {
      title: 'Run Risk-Gated Constrained Budget Rebalance',
      description:
        'Solves the deterministic diminishing-returns convex budget allocation across remaining FY26 months. Enforces mandatory trims on breached/shocked segments AND applies explicit agent segmentActions / channelActions (trim, boost, freeze) while conserving total budget and all RBI/concentration guardrails. Returns runId and full channel/KPI impact.',
      inputSchema: {
        cutoffDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        guardrailOverrides: GuardrailOverridesSchema,
        customShock: ShockInputSchema,
        segmentActions: z.array(SegmentActionSchema).optional(),
        channelActions: z.array(ChannelActionSchema).optional(),
        rationale: z.string().max(300).optional(),
      },
    },
    async ({
      cutoffDate,
      guardrailOverrides,
      customShock,
      segmentActions,
      channelActions,
      rationale,
    }) => {
      const directives = buildDirectivesFromToolArrays(segmentActions, channelActions, rationale);
      const result = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
        cutoffDate,
        guardrailOverrides: guardrailOverrides as GuardrailOverrides | undefined,
        customShock: customShock ? (customShock as CustomShock) : null,
        agentDirectives: directives,
      });

      rememberOptimization(result);
      const summary = summarizeRunForLlm(result);

      return {
        content: [{ type: 'text', text: JSON.stringify(summary) }],
      };
    }
  );

  // TOOL 5: validate_reallocation_guardrails
  server.registerTool(
    'validate_reallocation_guardrails',
    {
      title: 'Validate Proposed Reallocation Against All Guardrails',
      description:
        'Audits a computed optimization runId against all 7 hard financial conservation, shift velocity, channel floor/concentration, contractual lock, and CFO approval gate rules.',
      inputSchema: {
        runId: z.string().min(3),
      },
    },
    async ({ runId }) => {
      const run = optimizationCache.get(runId);
      if (!run) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error: `Unknown runId: ${runId}` }) }],
        };
      }

      const payload = {
        runId,
        allHardGuardrailsPassed: run.allGuardrailsPassed,
        requiresCfoApproval: run.kpis.requiresHumanApproval,
        checks: run.guardrailChecks.map((c) => ({
          rule: c.rule,
          category: c.category,
          status: c.status,
          limit: c.limitDisplay,
          observed: c.observedDisplay,
        })),
      };

      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
      };
    }
  );

  // TOOL 6: simulate_executive_scenario
  server.registerTool(
    'simulate_executive_scenario',
    {
      title: 'Simulate Executive What-If Rebalancing Scenario',
      description:
        'Runs an isolated What-If budget scenario sandbox (supporting budget additions/cuts in INR, target months/quarters, frozen channels, channel concentration caps, priority product tiers, AND explicit channelActions/segmentActions such as trimming an underperforming channel like Affiliate_Partners and shifting capital to Paid_Social). Returns scenarioId and 3-way comparison against Static Plan and War Room Recommendation.',
      inputSchema: {
        userPrompt: z.string().max(600),
        cutoffDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        scenarioName: z.string().max(64),
        intentType: z.enum(['simulation', 'explanation']).default('simulation'),
        budgetDeltaInr: z.number().min(-100_000_000).max(100_000_000).default(0),
        targetMonths: z.array(z.string().regex(/^\d{4}-\d{2}$/)).optional(),
        frozenChannels: z.array(ChannelEnum).optional(),
        channelMaxShareCaps: z.record(z.string(), z.number().min(0.1).max(0.45)).optional(),
        priorityTiers: z.array(TierEnum).optional(),
        channelActions: z.array(ChannelActionSchema).optional(),
        segmentActions: z.array(SegmentActionSchema).optional(),
        guardrailOverrides: GuardrailOverridesSchema,
        customShock: ShockInputSchema,
        parsedBy: z.enum(['openai', 'groq', 'deterministic']).default('openai'),
      },
    },
    async ({
      userPrompt,
      cutoffDate,
      scenarioName,
      intentType,
      budgetDeltaInr,
      targetMonths,
      frozenChannels,
      channelMaxShareCaps,
      priorityTiers,
      channelActions,
      segmentActions,
      guardrailOverrides,
      customShock,
      parsedBy,
    }) => {
      const baseRun = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
        cutoffDate,
        guardrailOverrides: guardrailOverrides as GuardrailOverrides | undefined,
        customShock: customShock ? (customShock as CustomShock) : null,
      });

      const validMonths = new Set(baseRun.remainingMonths);
      const cleanMonths = (targetMonths ?? []).filter((m) => validMonths.has(m));

      const cleanCaps: Partial<Record<Channel, number>> = {};
      if (channelMaxShareCaps) {
        for (const [k, v] of Object.entries(channelMaxShareCaps)) {
          if ((ALL_CHANNELS as readonly string[]).includes(k) && typeof v === 'number') {
            cleanCaps[k as Channel] = Math.min(0.45, Math.max(0.1, v > 1 ? v / 100 : v));
          }
        }
      }

      const directives = buildDirectivesFromToolArrays(
        segmentActions,
        channelActions,
        `Executive brainstorming scenario: ${scenarioName}`
      );

      const params: ScenarioParams = {
        scenarioName,
        intentType,
        budgetDeltaInr: Math.round(budgetDeltaInr),
        targetMonths: cleanMonths,
        frozenChannels: (frozenChannels ?? []) as Channel[],
        channelMaxShareCaps: cleanCaps,
        priorityTiers: (priorityTiers ?? []) as ProductTier[],
        channelDirectives: directives?.channelActions,
        segmentDirectives: directives?.segmentActions,
        parsedBy,
      };

      const scenarioResult = runScenarioSandbox(
        dailyMetrics,
        annualPlan,
        constraints,
        baseRun,
        userPrompt,
        params
      );

      rememberOptimization(scenarioResult.simulatedOptimization);
      rememberScenario(scenarioResult);

      const payload = {
        scenarioId: scenarioResult.scenarioId,
        runId: scenarioResult.simulatedOptimization.runId,
        scenarioName: scenarioResult.params.scenarioName,
        intentType: scenarioResult.params.intentType,
        comparison: scenarioResult.comparison,
        channelComparison: scenarioResult.channelComparison.map((c) => ({
          channel: c.channel,
          baseline: formatInrCompact(c.baselineInr),
          warRoomRecommended: formatInrCompact(c.recommendedInr),
          simulated: formatInrCompact(c.simulatedInr),
          deltaVsBaseline: formatInrCompact(c.simulatedInr - c.baselineInr, true),
        })),
        guardrailsPassed: scenarioResult.simulatedOptimization.allGuardrailsPassed,
        requiresCfoApproval: scenarioResult.simulatedOptimization.kpis.requiresHumanApproval,
      };

      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
      };
    }
  );

  // Connect real MCP Client <-> MCP Server via InMemoryTransport (full JSON-RPC 2.0 MCP protocol)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'finedge-agent-orchestrator', version: '1.0.0' },
    { capabilities: {} }
  );

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const listToolsRaw = async (): Promise<McpToolRawDefinition[]> => {
    const res = await client.listTools();
    return res.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} },
    }));
  };

  const listToolSummaries = async (): Promise<McpToolDefinitionSummary[]> => {
    const raw = await listToolsRaw();
    return raw.map((t) => {
      const props = (t.inputSchema?.properties ?? {}) as Record<string, unknown>;
      return {
        name: t.name,
        description: t.description,
        inputKeys: Object.keys(props),
      };
    });
  };

  const callTool = async (name: string, args: Record<string, unknown>) => {
    const t0 = performance.now();
    const res = await client.callTool({ name, arguments: args });
    const durationMs = Math.max(1, Math.round(performance.now() - t0));
    const contentArr = Array.isArray(res.content) ? res.content : [];
    const textPart = contentArr.find(
      (c): c is { type: 'text'; text: string } =>
        typeof c === 'object' && c !== null && (c as { type?: string }).type === 'text'
    );
    const rawText = textPart?.text ?? '{}';
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsed = { rawText };
    }
    return {
      parsed,
      rawText,
      durationMs,
      isError: Boolean(res.isError),
    };
  };

  return {
    serverName: MCP_SERVER_NAME,
    protocolVersion: MCP_PROTOCOL_LABEL,
    listToolsRaw,
    listToolSummaries,
    callTool,
    getCachedOptimization: (runId: string) => optimizationCache.get(runId),
    getCachedScenario: (scenarioId: string) => scenarioCache.get(scenarioId),
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}
