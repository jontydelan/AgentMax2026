import {
  CHANNEL_LABELS,
  CustomShock,
  GuardrailOverrides,
  McpSessionMetadata,
  McpToolCallRecord,
  OperationalConstraints,
  OptimizationResult,
  ScenarioResult,
  ShockImpactResult,
  TIER_LABELS,
} from '../engine/types.ts';
import {
  buildShockImpactSummary,
  parseScenarioPromptDeterministic,
} from '../engine/agentWorkflow.ts';
import { BudgetMcpRuntime, McpToolRawDefinition } from './budgetMcpServer.ts';
import { logLlmApiCallNode, serializeChatMessagesForLog } from './llmCsvLogger.ts';

export const OPENAI_FALLBACK_MODELS = ['gpt-4o'] as const;
export const GROQ_PRIMARY_MODEL = 'openai/gpt-oss-120b';
export const GROQ_FALLBACK_MODELS = ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b'] as const;

export type LlmProvider = 'openai' | 'groq';

interface LlmCandidate {
  provider: LlmProvider;
  apiType: string;
  endpointUrl: string;
  apiKey: string;
  model: string;
}

interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
  name?: string;
}

interface LlmTurnResponse {
  provider: LlmProvider;
  modelUsed: string;
  message: {
    role: 'assistant';
    content: string | null;
    tool_calls?: OpenAiToolCall[];
  };
}

function sanitizeJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$schema') continue;
    if (Array.isArray(value)) {
      cleaned[key] = value.map((item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? sanitizeJsonSchema(item as Record<string, unknown>)
          : item
      );
    } else if (value && typeof value === 'object') {
      cleaned[key] = sanitizeJsonSchema(value as Record<string, unknown>);
    } else {
      cleaned[key] = value;
    }
  }
  if (!cleaned.type) {
    cleaned.type = 'object';
  }
  return cleaned;
}

function mcpToolsToOpenAiSchema(tools: McpToolRawDefinition[], allowList?: string[]) {
  const allowed = allowList ? new Set(allowList) : null;
  return tools
    .filter((t) => !allowed || allowed.has(t.name))
    .map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: sanitizeJsonSchema(t.inputSchema),
      },
    }));
}

function summarizeToolResult(
  toolName: string,
  parsed: Record<string, unknown>
): Record<string, string | number | boolean> {
  if (toolName === 'inspect_telemetry_and_anomalies') {
    return {
      criticalBreaches: Number(parsed.criticalCount ?? 0),
      warningAlerts: Number(parsed.warningCount ?? 0),
      capitalAtRisk: String(parsed.totalEstimatedCapitalAtRiskFormatted ?? '₹0'),
      shockActive: Boolean(parsed.shockActive),
    };
  }
  if (toolName === 'evaluate_segment_efficiency') {
    const segs = Array.isArray(parsed.segmentsSortedByStress)
      ? (parsed.segmentsSortedByStress as Record<string, unknown>[])
      : [];
    const mostStressed = segs[0];
    return {
      segmentsEvaluated: segs.length,
      mostStressedSegment: mostStressed ? String(mostStressed.segmentKey ?? 'None') : 'None',
      lowestPlanEfficiency: mostStressed
        ? String(mostStressed.planRelativeEfficiencyPct ?? '100%')
        : '100%',
      trimCandidates: segs.filter((s) => s.recommendedAction === 'trim').length,
    };
  }
  if (toolName === 'get_operational_guardrails') {
    return {
      maxShiftCapPct: `${Math.round(Number(parsed.activeMaxBudgetShiftPct ?? 0.2) * 100)}%`,
      channelFloorPct: `${Math.round(Number(parsed.minChannelSpendFloorPct ?? 0.1) * 100)}%`,
      maxConcentrationPct: `${Math.round(Number(parsed.maxSingleChannelConcentrationPct ?? 0.45) * 100)}%`,
      cfoGate: String(parsed.humanApprovalThreshold ?? '₹15.00 L'),
    };
  }
  if (toolName === 'run_constrained_rebalance') {
    const kpis = (parsed.kpis ?? {}) as Record<string, unknown>;
    return {
      runId: String(parsed.runId ?? ''),
      optimizedRoas: String(kpis.optimizedProjectedFyRoas ?? ''),
      incrementalRevenue: String(kpis.incrementalRevenue ?? ''),
      capitalReallocated: String(kpis.capitalReallocated ?? ''),
      hardGuardrailsPassed: Boolean(parsed.allHardGuardrailsPassed),
    };
  }
  if (toolName === 'validate_reallocation_guardrails') {
    const checks = Array.isArray(parsed.checks) ? parsed.checks : [];
    return {
      runId: String(parsed.runId ?? ''),
      allHardGuardrailsPassed: Boolean(parsed.allHardGuardrailsPassed),
      requiresCfoApproval: Boolean(parsed.requiresCfoApproval),
      rulesAudited: checks.length,
    };
  }
  if (toolName === 'simulate_executive_scenario') {
    return {
      scenarioId: String(parsed.scenarioId ?? ''),
      scenarioName: String(parsed.scenarioName ?? ''),
      guardrailsPassed: Boolean(parsed.guardrailsPassed),
      requiresCfoApproval: Boolean(parsed.requiresCfoApproval),
    };
  }
  return { status: 'ok' };
}

function buildLlmCandidates(
  openAiKey: string | null,
  groqKey: string | null
): LlmCandidate[] {
  const candidates: LlmCandidate[] = [];
  if (openAiKey) {
    const primaryOpenAi = (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim() || 'gpt-4o-mini';
    const openAiModels = Array.from(new Set([primaryOpenAi, ...OPENAI_FALLBACK_MODELS]));
    for (const model of openAiModels) {
      candidates.push({
        provider: 'openai',
        apiType: 'openai',
        endpointUrl: 'https://api.openai.com/v1/chat/completions',
        apiKey: openAiKey,
        model,
      });
    }
  }
  if (groqKey) {
    const groqModels = [GROQ_PRIMARY_MODEL, ...GROQ_FALLBACK_MODELS];
    for (const model of groqModels) {
      candidates.push({
        provider: 'groq',
        apiType: 'groq',
        endpointUrl: 'https://api.groq.com/openai/v1/chat/completions',
        apiKey: groqKey,
        model,
      });
    }
  }
  return candidates;
}

function modelSupportsTemperature(provider: LlmProvider, model: string): boolean {
  if (provider !== 'openai') return true;
  const norm = model.trim().toLowerCase();
  if (
    norm.startsWith('gpt-6') ||
    norm.startsWith('gpt-5') ||
    norm.startsWith('o1') ||
    norm.startsWith('o3') ||
    norm.startsWith('o4')
  ) {
    return false;
  }
  if (norm.includes('-luna') || norm.includes('-reasoning')) {
    return false;
  }
  return true;
}

async function callLlmWithTools(
  candidates: LlmCandidate[],
  messages: ChatMessage[],
  tools: ReturnType<typeof mcpToolsToOpenAiSchema>,
  options: { timeoutMs?: number; maxTokens?: number; toolChoice?: 'auto' | 'none' } = {}
): Promise<LlmTurnResponse | null> {
  const serializedInput = serializeChatMessagesForLog(messages);

  for (const cand of candidates) {
    const attemptFlags = modelSupportsTemperature(cand.provider, cand.model)
      ? [true, false]
      : [false];

    for (const includeTemp of attemptFlags) {
      const controller = new AbortController();
      const timeoutMs = !includeTemp ? Math.max(options.timeoutMs ?? 12000, 25000) : (options.timeoutMs ?? 15000);
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const body: Record<string, unknown> = {
          model: cand.model,
          messages,
          max_completion_tokens: !includeTemp ? Math.max(options.maxTokens ?? 1024, 2048) : (options.maxTokens ?? 1024),
        };
        if (includeTemp) {
          body.temperature = 0;
        }
        if (tools.length > 0 && options.toolChoice !== 'none') {
          body.tools = tools;
          body.tool_choice = 'auto';
        }
        if (cand.provider === 'groq' && cand.model.startsWith('openai/gpt-oss')) {
          body.reasoning_effort = 'low';
        }

        const res = await fetch(cand.endpointUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cand.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          logLlmApiCallNode(
            cand.apiType,
            cand.model,
            serializedInput,
            `ERROR HTTP ${res.status}: ${errText.slice(0, 400)}`
          );
          const errLower = errText.toLowerCase();
          if (
            includeTemp &&
            res.status === 400 &&
            errLower.includes('temperature') &&
            (errLower.includes('unsupported') || errLower.includes('not supported'))
          ) {
            continue;
          }
          break;
        }

        const data = (await res.json()) as {
          choices?: {
            message?: {
              role?: 'assistant';
              content?: string | null;
              tool_calls?: OpenAiToolCall[];
            };
          }[];
        };
        const msg = data?.choices?.[0]?.message;
        const serializedOutput = JSON.stringify({
          content: msg?.content ?? '',
          ...(msg?.tool_calls && msg.tool_calls.length > 0 ? { tool_calls: msg.tool_calls } : {}),
        });
        logLlmApiCallNode(cand.apiType, cand.model, serializedInput, serializedOutput);

        if (msg && (msg.content || (msg.tool_calls && msg.tool_calls.length > 0))) {
          return {
            provider: cand.provider,
            modelUsed: cand.model,
            message: {
              role: 'assistant',
              content: msg.content ?? null,
              tool_calls: msg.tool_calls,
            },
          };
        }
        break;
      } catch (err) {
        logLlmApiCallNode(
          cand.apiType,
          cand.model,
          serializedInput,
          `ERROR: ${err instanceof Error ? err.message : String(err)}`
        );
        break;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  return null;
}

export interface AgentOrchestratorConfig {
  mcpRuntime: BudgetMcpRuntime;
  constraints: OperationalConstraints;
  getOpenAiApiKey?: () => string | null;
  getApiKey: () => string | null;
}

/**
 * Real Agentic Framework backed by OpenAI (default) or Groq LLM Function-Calling + MCP.
 * The LLM discovers MCP tools dynamically, inspects telemetry & efficiency, issues strategic
 * segment/channel rebalancing directives to the MCP optimizer, validates guardrails via MCP,
 * logs every outbound LLM call to CSV, and synthesizes an executive brief strictly grounded
 * in MCP tool outputs.
 */
export function createAgentOrchestrator({
  mcpRuntime,
  constraints,
  getOpenAiApiKey,
  getApiKey,
}: AgentOrchestratorConfig) {
  /**
   * 1. Autonomous War Room Optimization Cycle (LLM + MCP Tool-Calling Loop)
   */
  async function runAgenticOptimization(params: {
    cutoffDate: string;
    guardrailOverrides?: GuardrailOverrides;
    customShock?: CustomShock | null;
    objectiveHint?: string;
    skipLlm?: boolean;
  }): Promise<OptimizationResult> {
    const startedAt = performance.now();
    const rawTools = await mcpRuntime.listToolsRaw();
    const availableTools = await mcpRuntime.listToolSummaries();
    const allowedToolNames = [
      'inspect_telemetry_and_anomalies',
      'evaluate_segment_efficiency',
      'get_operational_guardrails',
      'run_constrained_rebalance',
      'validate_reallocation_guardrails',
    ];
    const openAiTools = mcpToolsToOpenAiSchema(rawTools, allowedToolNames);

    const toolCallsLog: McpToolCallRecord[] = [];
    let latestRunId: string | null = null;
    let validatedRunId: string | null = null;
    let llmNarrative: string | null = null;
    let modelUsed = GROQ_PRIMARY_MODEL;
    let providerUsed: 'openai' | 'groq' | 'deterministic' = 'deterministic';
    let orchestrationMode: McpSessionMetadata['orchestrationMode'] = 'mcp_deterministic_fallback';

    const executeMcpTool = async (
      toolName: string,
      args: Record<string, unknown>,
      initiatedBy: 'llm_agent' | 'mcp_supervisor',
      agentReasoning?: string
    ) => {
      // Always inject authoritative request context (cutoffDate, guardrailOverrides, customShock)
      // so the LLM cannot accidentally drop the user's active shock or guardrail overrides.
      const enrichedArgs: Record<string, unknown> = { ...args };
      if (
        toolName === 'inspect_telemetry_and_anomalies' ||
        toolName === 'evaluate_segment_efficiency' ||
        toolName === 'run_constrained_rebalance'
      ) {
        enrichedArgs.cutoffDate = params.cutoffDate;
        if (params.customShock?.enabled) {
          enrichedArgs.customShock = params.customShock;
        }
      }
      if (toolName === 'run_constrained_rebalance' || toolName === 'get_operational_guardrails') {
        if (params.guardrailOverrides) {
          enrichedArgs.guardrailOverrides = params.guardrailOverrides;
        }
      }
      if (
        (toolName === 'inspect_telemetry_and_anomalies' ||
          toolName === 'evaluate_segment_efficiency') &&
        params.guardrailOverrides?.zScoreCriticalThreshold
      ) {
        enrichedArgs.zScoreCriticalThreshold = params.guardrailOverrides.zScoreCriticalThreshold;
      }

      const res = await mcpRuntime.callTool(toolName, enrichedArgs);

      if (toolName === 'run_constrained_rebalance' && typeof res.parsed.runId === 'string') {
        latestRunId = res.parsed.runId;
      }
      if (toolName === 'validate_reallocation_guardrails' && typeof res.parsed.runId === 'string') {
        validatedRunId = res.parsed.runId;
      }

      toolCallsLog.push({
        callId: `MCP_${toolCallsLog.length + 1}_${Date.now().toString(36).toUpperCase()}`,
        step: toolCallsLog.length + 1,
        toolName,
        serverName: mcpRuntime.serverName,
        initiatedBy,
        status: res.isError
          ? 'error'
          : toolName === 'inspect_telemetry_and_anomalies' && Number(res.parsed.criticalCount ?? 0) > 0
            ? 'warning'
            : 'ok',
        durationMs: res.durationMs,
        arguments: enrichedArgs,
        resultSummary: summarizeToolResult(toolName, res.parsed),
        agentReasoning,
      });

      return res;
    };

    const openAiKey = params.skipLlm ? null : (getOpenAiApiKey?.() ?? null);
    const groqKey = params.skipLlm ? null : getApiKey();
    const candidates = buildLlmCandidates(openAiKey, groqKey);

    if (candidates.length > 0) {
      const shockContext = params.customShock?.enabled
        ? `ACTIVE MARKET SHOCK OVERLAY: ${CHANNEL_LABELS[params.customShock.channel]} · ${TIER_LABELS[params.customShock.productTier]} (+${Math.round(params.customShock.cacIncreasePct * 100)}% CAC over ${params.customShock.durationDays} days).`
        : 'No synthetic shock overlay active; inspect live YTD telemetry for embedded shocks.';

      const systemPrompt = `You are the Chief Marketing Capital Strategist Agent for FinEdge Digital India Pvt. Ltd. (FY 2026).
You are connected to a real Model Context Protocol (MCP) financial calculation server. NEVER perform mental math — ALWAYS call the MCP tools to inspect data, solve optimization, and verify guardrails.

MANDATORY WORKFLOW:
1. Call inspect_telemetry_and_anomalies AND evaluate_segment_efficiency to diagnose breached or underperforming channels/segments.
2. Based on the tool results, decide explicit strategic directives:
   - Any critically shocked, ceiling-breaching, or severely underperforming segment (e.g. Affiliate_Partners__Premium_Loans or Paid_Search__Premium_Loans) MUST receive action="trim" with targetShiftPct up to the max shift cap (e.g., 0.20).
   - Healthy nominal segments with strong plan-relative efficiency should receive action="boost" so capital rebalances cleanly OUT of struggling channels into healthy performers.
3. Call run_constrained_rebalance passing your segmentActions and rationale.
4. Call validate_reallocation_guardrails with the returned runId.
5. Finally, write a crisp 2–3 sentence CFO-ready executive brief citing ONLY the exact verified INR/ROAS figures returned by the MCP tools. No markdown bullets or headers.`;

      const userPrompt = `Execute an autonomous budget balancing cycle as of ${params.cutoffDate}.
${shockContext}
Active Guardrails: maxBudgetShiftPct=${params.guardrailOverrides?.maxBudgetShiftPct ?? constraints.risk_guardrails.max_budget_shift_pct_per_cycle}, zScoreCriticalThreshold=${params.guardrailOverrides?.zScoreCriticalThreshold ?? constraints.anomaly_detection.z_score_critical_threshold}, lockedChannels=${JSON.stringify(params.guardrailOverrides?.lockedChannels ?? [])}.
${params.objectiveHint ? `Additional Executive Focus: ${params.objectiveHint}` : ''}`;

      const messages: ChatMessage[] = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ];

      let llmMadeToolCall = false;

      for (let turn = 0; turn < 5; turn++) {
        const turnRes = await callLlmWithTools(candidates, messages, openAiTools, {
          timeoutMs: 12000,
          maxTokens: 1024,
        });
        if (!turnRes) break;
        modelUsed = turnRes.modelUsed;
        providerUsed = turnRes.provider;

        const assistantMsg = turnRes.message;
        messages.push({
          role: 'assistant',
          content: assistantMsg.content,
          tool_calls: assistantMsg.tool_calls,
        });

        if (assistantMsg.tool_calls && assistantMsg.tool_calls.length > 0) {
          llmMadeToolCall = true;
          for (const tc of assistantMsg.tool_calls) {
            let parsedArgs: Record<string, unknown> = {};
            try {
              parsedArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
            } catch {
              parsedArgs = {};
            }
            const toolOut = await executeMcpTool(
              tc.function.name,
              parsedArgs,
              'llm_agent',
              assistantMsg.content?.trim() || undefined
            );
            messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              name: tc.function.name,
              content: toolOut.rawText,
            });
          }
          continue;
        }

        if (assistantMsg.content && assistantMsg.content.trim().length > 20) {
          llmNarrative = assistantMsg.content.trim();
        }
        break;
      }

      if (llmMadeToolCall) {
        orchestrationMode = 'llm_tool_calling';
      }
    }

    // MCP Supervisor Guarantee: Ensure all required MCP calculation & validation steps ran
    if (!latestRunId) {
      if (!toolCallsLog.some((c) => c.toolName === 'inspect_telemetry_and_anomalies')) {
        await executeMcpTool(
          'inspect_telemetry_and_anomalies',
          { cutoffDate: params.cutoffDate },
          'mcp_supervisor'
        );
      }
      const effOut = await executeMcpTool(
        'evaluate_segment_efficiency',
        { cutoffDate: params.cutoffDate },
        'mcp_supervisor'
      );
      const segs = Array.isArray(effOut.parsed.segmentsSortedByStress)
        ? (effOut.parsed.segmentsSortedByStress as Record<string, unknown>[])
        : [];
      const segmentActions = segs
        .filter((s) => s.recommendedAction === 'trim' || s.recommendedAction === 'boost')
        .slice(0, 6)
        .map((s) => ({
          segmentKey: String(s.segmentKey),
          action: String(s.recommendedAction),
          targetShiftPct:
            s.recommendedAction === 'trim'
              ? params.guardrailOverrides?.maxBudgetShiftPct ?? 0.2
              : undefined,
          reason: String(s.recommendationReason ?? ''),
        }));

      await executeMcpTool(
        'run_constrained_rebalance',
        {
          cutoffDate: params.cutoffDate,
          segmentActions,
          rationale:
            'MCP Supervisor trimmed critically shocked / underperforming segments and redeployed capital to healthy outperformers within guardrails.',
        },
        'mcp_supervisor'
      );
    }

    if (latestRunId && validatedRunId !== latestRunId) {
      await executeMcpTool(
        'validate_reallocation_guardrails',
        { runId: latestRunId },
        'mcp_supervisor'
      );
    }

    const result = latestRunId ? mcpRuntime.getCachedOptimization(latestRunId) : undefined;
    if (!result) {
      throw new Error('MCP optimization runtime did not produce a valid allocation result.');
    }

    // Clone shallowly so cached baseline isn't mutated
    const finalResult: OptimizationResult = {
      ...result,
      trace: [...result.trace],
    };

    if (llmNarrative && providerUsed !== 'deterministic') {
      const providerLabel = providerUsed === 'openai' ? 'OpenAI' : 'Groq';
      finalResult.executiveNarrative = llmNarrative;
      finalResult.narrativeSource = providerUsed;
      const synthStep = finalResult.trace[finalResult.trace.length - 1];
      if (synthStep) {
        synthStep.note = `${providerLabel} ${modelUsed} orchestrated ${toolCallsLog.length} live MCP tool calls and synthesized CFO brief strictly grounded in verified MCP outputs.`;
      }
    }

    finalResult.mcpSession = {
      serverName: mcpRuntime.serverName,
      protocolVersion: mcpRuntime.protocolVersion,
      orchestratorModel: orchestrationMode === 'llm_tool_calling' ? modelUsed : 'Deterministic MCP Supervisor',
      orchestratorProvider: orchestrationMode === 'llm_tool_calling' ? providerUsed : 'deterministic',
      orchestrationMode,
      totalDurationMs: Math.max(1, Math.round(performance.now() - startedAt)),
      toolCallCount: toolCallsLog.length,
      availableTools,
      toolCalls: toolCallsLog,
    };

    return finalResult;
  }

  /**
   * 2. Dedicated Shock Lab Stress-Test (Pre-Shock Baseline vs LLM + MCP Shock Mitigation)
   */
  async function runAgenticShockTest(params: {
    cutoffDate: string;
    guardrailOverrides?: GuardrailOverrides;
    customShock: CustomShock;
  }): Promise<ShockImpactResult> {
    const activeShock: CustomShock = { ...params.customShock, enabled: true };

    // Fast deterministic pre-shock baseline through MCP (no LLM latency wasted on baseline)
    const preShockRun = await runAgenticOptimization({
      cutoffDate: params.cutoffDate,
      guardrailOverrides: params.guardrailOverrides,
      customShock: null,
      skipLlm: true,
    });

    // Full LLM + MCP Tool-Calling Agent on the shocked dataset!
    const shockedRun = await runAgenticOptimization({
      cutoffDate: params.cutoffDate,
      guardrailOverrides: params.guardrailOverrides,
      customShock: activeShock,
      objectiveHint: `A synthetic market shock (${activeShock.label ?? 'CAC Spike'}) just hit ${CHANNEL_LABELS[activeShock.channel]} · ${TIER_LABELS[activeShock.productTier]} (+${Math.round(activeShock.cacIncreasePct * 100)}% CAC over ${activeShock.durationDays} days). Explicitly trim the shocked segment and rebalance freed capital OUT of ${CHANNEL_LABELS[activeShock.channel]} into healthy high-efficiency channels.`,
    });

    return buildShockImpactSummary(preShockRun, shockedRun, activeShock, constraints);
  }

  /**
   * 3. Executive Brainstorming Free-Chat Scenario Sandbox (LLM + MCP Tool-Calling)
   */
  async function runAgenticScenarioChat(params: {
    prompt: string;
    cutoffDate: string;
    guardrailOverrides?: GuardrailOverrides;
    customShock?: CustomShock | null;
  }): Promise<ScenarioResult> {
    const startedAt = performance.now();
    const rawTools = await mcpRuntime.listToolsRaw();
    const availableTools = await mcpRuntime.listToolSummaries();
    const allowedToolNames = [
      'inspect_telemetry_and_anomalies',
      'evaluate_segment_efficiency',
      'simulate_executive_scenario',
    ];
    const openAiTools = mcpToolsToOpenAiSchema(rawTools, allowedToolNames);

    const toolCallsLog: McpToolCallRecord[] = [];
    let latestScenarioId: string | null = null;
    let llmReply: string | null = null;
    let modelUsed = GROQ_PRIMARY_MODEL;
    let providerUsed: 'openai' | 'groq' | 'deterministic' = 'deterministic';
    let orchestrationMode: McpSessionMetadata['orchestrationMode'] = 'mcp_deterministic_fallback';

    const executeMcpTool = async (
      toolName: string,
      args: Record<string, unknown>,
      initiatedBy: 'llm_agent' | 'mcp_supervisor',
      agentReasoning?: string
    ) => {
      const enrichedArgs: Record<string, unknown> = { ...args, cutoffDate: params.cutoffDate };
      if (params.customShock?.enabled) {
        enrichedArgs.customShock = params.customShock;
      }
      if (toolName === 'simulate_executive_scenario') {
        enrichedArgs.userPrompt = params.prompt;
        if (params.guardrailOverrides) {
          enrichedArgs.guardrailOverrides = params.guardrailOverrides;
        }
        enrichedArgs.parsedBy =
          initiatedBy === 'llm_agent' && providerUsed !== 'deterministic'
            ? providerUsed
            : 'deterministic';
      }

      const res = await mcpRuntime.callTool(toolName, enrichedArgs);
      if (
        toolName === 'simulate_executive_scenario' &&
        typeof res.parsed.scenarioId === 'string'
      ) {
        latestScenarioId = res.parsed.scenarioId;
      }

      toolCallsLog.push({
        callId: `MCP_${toolCallsLog.length + 1}_${Date.now().toString(36).toUpperCase()}`,
        step: toolCallsLog.length + 1,
        toolName,
        serverName: mcpRuntime.serverName,
        initiatedBy,
        status: res.isError ? 'error' : 'ok',
        durationMs: res.durationMs,
        arguments: enrichedArgs,
        resultSummary: summarizeToolResult(toolName, res.parsed),
        agentReasoning,
      });
      return res;
    };

    const candidates = buildLlmCandidates(getOpenAiApiKey?.() ?? null, getApiKey());
    if (candidates.length > 0) {
      const systemPrompt = `You are the Executive Brainstorming Strategist Agent for FinEdge Digital India's Marketing Budget War Room.
You have access to live MCP calculation tools. NEVER invent financial numbers.

When an executive proposes ANY rebalancing scenario (e.g., adding/cutting ₹ budget, freezing a channel, capping channel share, prioritizing product tiers, OR cutting an underperforming channel like Affiliate_Partners and shifting budget into Paid_Social / Paid_Search / Programmatic_Display):
1. Optionally call evaluate_segment_efficiency if you need current segment ROAS/CAC context.
2. ALWAYS call simulate_executive_scenario with exact structured arguments:
   - Channels: "Paid_Search" | "Programmatic_Display" | "Paid_Social" | "Affiliate_Partners"
   - Product Tiers: "Basic_Savings" | "Credit_Cards" | "Premium_Loans"
   - Indian Rupees: 1 Lakh (L) = 100000, 1 Crore (Cr) = 10000000. Use budgetDeltaInr=0 for budget-neutral rebalances!
   - Quarters: Q3 = ["2026-07","2026-08","2026-09"], Q4 = ["2026-10","2026-11","2026-12"].
   - Use channelActions: [{ channel, action: "trim" | "boost" | "freeze", targetShiftPct: 0.20, reason }] whenever the executive says a channel is underperforming, should be cut, or should receive reallocated funds!
   - If the executive asks a purely explanatory "Why did you..." question without requesting changes, set intentType="explanation".
3. After receiving the verified MCP tool response, write a crisp 2–3 sentence executive reply citing ONLY the exact verified ROAS, revenue, and channel shift numbers returned by the tool.`;

      const messages: ChatMessage[] = [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `Cutoff Date: ${params.cutoffDate}\nExecutive Request: "${params.prompt}"`,
        },
      ];

      let llmCalledTool = false;
      for (let turn = 0; turn < 4; turn++) {
        const turnRes = await callLlmWithTools(candidates, messages, openAiTools, {
          timeoutMs: 12000,
          maxTokens: 1024,
        });
        if (!turnRes) break;
        modelUsed = turnRes.modelUsed;
        providerUsed = turnRes.provider;
        const assistantMsg = turnRes.message;
        messages.push({
          role: 'assistant',
          content: assistantMsg.content,
          tool_calls: assistantMsg.tool_calls,
        });

        if (assistantMsg.tool_calls && assistantMsg.tool_calls.length > 0) {
          llmCalledTool = true;
          for (const tc of assistantMsg.tool_calls) {
            let parsedArgs: Record<string, unknown> = {};
            try {
              parsedArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
            } catch {
              parsedArgs = {};
            }
            const toolOut = await executeMcpTool(
              tc.function.name,
              parsedArgs,
              'llm_agent',
              assistantMsg.content?.trim() || undefined
            );
            messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              name: tc.function.name,
              content: toolOut.rawText,
            });
          }
          continue;
        }

        if (assistantMsg.content && assistantMsg.content.trim().length > 15) {
          llmReply = assistantMsg.content.trim();
        }
        break;
      }

      if (llmCalledTool) {
        orchestrationMode = 'llm_tool_calling';
      }
    }

    // MCP Supervisor Fallback if LLM didn't invoke simulate_executive_scenario
    if (!latestScenarioId) {
      const det = parseScenarioPromptDeterministic(params.prompt);
      const channelActions = Object.entries(det.channelDirectives ?? {}).map(([ch, d]) => ({
        channel: ch,
        action: d?.action ?? 'auto',
        targetShiftPct: d?.targetShiftPct,
        reason: d?.reason,
      }));
      await executeMcpTool(
        'simulate_executive_scenario',
        {
          userPrompt: params.prompt,
          cutoffDate: params.cutoffDate,
          scenarioName: det.scenarioName,
          intentType: det.intentType,
          budgetDeltaInr: det.budgetDeltaInr,
          targetMonths: det.targetMonths,
          frozenChannels: det.frozenChannels,
          channelMaxShareCaps: det.channelMaxShareCaps,
          priorityTiers: det.priorityTiers,
          channelActions,
        },
        'mcp_supervisor'
      );
    }

    const scenario = latestScenarioId ? mcpRuntime.getCachedScenario(latestScenarioId) : undefined;
    if (!scenario) {
      throw new Error('MCP scenario simulation did not produce a valid result.');
    }

    const mcpSession: McpSessionMetadata = {
      serverName: mcpRuntime.serverName,
      protocolVersion: mcpRuntime.protocolVersion,
      orchestratorModel: orchestrationMode === 'llm_tool_calling' ? modelUsed : 'Deterministic MCP Supervisor',
      orchestratorProvider: orchestrationMode === 'llm_tool_calling' ? providerUsed : 'deterministic',
      orchestrationMode,
      totalDurationMs: Math.max(1, Math.round(performance.now() - startedAt)),
      toolCallCount: toolCallsLog.length,
      availableTools,
      toolCalls: toolCallsLog,
    };

    return {
      ...scenario,
      assistantReply: llmReply ?? scenario.assistantReply,
      replySource: llmReply && providerUsed !== 'deterministic' ? providerUsed : 'deterministic',
      simulatedOptimization: {
        ...scenario.simulatedOptimization,
        mcpSession,
      },
      mcpSession,
    };
  }

  return {
    runAgenticOptimization,
    runAgenticShockTest,
    runAgenticScenarioChat,
  };
}
