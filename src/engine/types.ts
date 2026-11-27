export type Channel =
  | 'Paid_Search'
  | 'Programmatic_Display'
  | 'Paid_Social'
  | 'Affiliate_Partners';

export type ProductTier = 'Basic_Savings' | 'Credit_Cards' | 'Premium_Loans';

export const ALL_CHANNELS: readonly Channel[] = [
  'Paid_Search',
  'Programmatic_Display',
  'Paid_Social',
  'Affiliate_Partners',
] as const;

export const ALL_TIERS: readonly ProductTier[] = [
  'Basic_Savings',
  'Credit_Cards',
  'Premium_Loans',
] as const;

export const CHANNEL_LABELS: Record<Channel, string> = {
  Paid_Search: 'Paid Search',
  Programmatic_Display: 'Programmatic Display',
  Paid_Social: 'Paid Social',
  Affiliate_Partners: 'Affiliate Partners',
};

export const TIER_LABELS: Record<ProductTier, string> = {
  Basic_Savings: 'Basic Savings',
  Credit_Cards: 'Credit Cards',
  Premium_Loans: 'Premium Loans',
};

export interface AnnualPlanRow {
  month: string; // YYYY-MM
  channel: Channel;
  product_tier: ProductTier;
  planned_budget_inr: number;
  target_cac_inr: number;
  max_cac_threshold_inr: number;
  target_roas: number;
  expected_conversions: number;
  expected_revenue_inr: number;
  priority_tier: string;
}

export interface DailyMetricRow {
  date: string; // YYYY-MM-DD
  month: string; // YYYY-MM
  channel: Channel;
  product_tier: ProductTier;
  campaign_id: string;
  region: string;
  spend_inr: number;
  impressions: number;
  clicks: number;
  conversions: number;
  revenue_inr: number;
  cpc_inr: number;
  ctr_pct: number;
  cvr_pct: number;
  cac_inr: number;
  roas: number;
}

export interface OperationalConstraints {
  metadata: {
    organization: string;
    fiscal_year: string;
    currency: string;
    total_annual_budget_inr: number;
    reallocation_cadence: string;
    plan_alignment_cadence: string;
  };
  risk_guardrails: {
    max_budget_shift_pct_per_cycle: number;
    min_channel_spend_floor_pct: number;
    max_single_channel_concentration_pct: number;
    max_monthly_plan_variance_pct: number;
    require_human_approval_above_shift_inr: number;
  };
  anomaly_detection: {
    method: string;
    rolling_window_days: number;
    z_score_warning_threshold: number;
    z_score_critical_threshold: number;
    min_consecutive_breach_days: number;
    monitored_metrics: string[];
  };
  product_tier_constraints: Record<
    ProductTier,
    {
      max_cac_inr: number;
      min_roas: number;
      regulatory_compliance_level: string;
    }
  >;
  attribution_rules: Record<
    Channel,
    {
      ecosystem: 'Walled_Garden' | 'Open_Web';
      click_lookback_days: number;
      view_through_weight: number;
    }
  >;
}

export interface GuardrailOverrides {
  maxBudgetShiftPct?: number; // e.g., 0.20
  zScoreCriticalThreshold?: number; // e.g., 2.5
  lockedChannels?: Channel[];
}

export interface CustomShock {
  enabled: boolean;
  channel: Channel;
  productTier: ProductTier;
  cacIncreasePct: number; // e.g., 0.45 for +45% CAC
  durationDays: number; // e.g., 14
  label?: string;
}

export type AnomalySeverity = 'critical' | 'warning' | 'nominal';

export interface AnomalyFinding {
  id: string;
  channel: Channel;
  productTier: ProductTier;
  severity: AnomalySeverity;
  primaryMetric: 'cac_inr' | 'roas' | 'ctr_pct' | 'cvr_pct';
  latestDate: string;
  latestCac: number;
  rollingMeanCac: number;
  cacZScore: number;
  latestRoas: number;
  rollingMeanRoas: number;
  roasZScore: number;
  latestCtr: number;
  ctrZScore: number;
  latestCvr: number;
  cvrZScore: number;
  consecutiveBreachDays: number;
  hardCacCeiling: number;
  hardRoasFloor: number;
  hardCacBreached: boolean;
  hardRoasBreached: boolean;
  estimatedInrAtRisk: number;
  rootCauseSummary: string;
}

export interface SegmentTimeSeriesPoint {
  date: string;
  cac: number;
  rollingMeanCac: number;
  upperBandCac: number;
  lowerBandCac: number;
  hardCacCeiling: number;
  roas: number;
  zScore: number;
  isBreach: boolean;
  spendInr: number;
}

export interface SegmentAllocationRow {
  key: string; // `${channel}__${productTier}`
  channel: Channel;
  productTier: ProductTier;
  priorityTier: string;
  complianceLevel: string;
  ecosystem: 'Walled_Garden' | 'Open_Web';
  remainingBaselineInr: number;
  remainingOptimizedInr: number;
  deltaInr: number;
  deltaPct: number;
  baselineProjectedRoas: number;
  optimizedProjectedRoas: number;
  baselineProjectedRevenueInr: number;
  optimizedProjectedRevenueInr: number;
  recentCacInr: number;
  targetCacInr: number;
  anomalySeverity: AnomalySeverity;
  isLocked: boolean;
}

export interface MonthlyTrajectoryPoint {
  month: string; // YYYY-MM
  label: string; // Jan, Feb...
  phase: 'actual' | 'remaining';
  actualSpendInr: number;
  baselineSpendInr: number;
  optimizedSpendInr: number;
  actualRevenueInr: number;
  baselineRevenueInr: number;
  optimizedRevenueInr: number;
}

export interface GuardrailCheck {
  id: string;
  rule: string;
  category: 'Budget' | 'Concentration' | 'Velocity' | 'Governance' | 'Compliance';
  status: 'pass' | 'warning' | 'fail';
  limitDisplay: string;
  observedDisplay: string;
  detail: string;
}

export interface AgentTraceStep {
  stepNumber: number;
  agent: 'Router' | 'Analyst' | 'Strategist' | 'Guardrail Validator' | 'Executive Synthesizer';
  action: string;
  toolName: string;
  status: 'completed' | 'adjusted' | 'warning';
  durationMs: number;
  inputSummary: Record<string, string | number | boolean>;
  outputSummary: Record<string, string | number | boolean>;
  note: string;
}

export type DirectiveAction = 'trim' | 'boost' | 'freeze' | 'auto';

export interface AgentSegmentDirective {
  action: DirectiveAction;
  targetShiftPct?: number; // e.g. 0.20 for 20% trim or boost
  reason?: string;
}

export interface AgentChannelDirective {
  action: DirectiveAction;
  targetShiftPct?: number; // e.g. 0.20 for 20% trim or boost
  reason?: string;
}

export interface AgentOptimizationDirectives {
  rationale?: string;
  segmentActions?: Record<string, AgentSegmentDirective>;
  channelActions?: Partial<Record<Channel, AgentChannelDirective>>;
}

export interface SegmentEfficiencyMetric {
  key: string;
  channel: Channel;
  productTier: ProductTier;
  plannedRemainingInr: number;
  targetRoas: number;
  observed7dRoas: number;
  observed14dRoas: number;
  effectiveRoas: number;
  planRelativeEfficiency: number; // observed / target (< 1.0 means underperforming plan)
  recent7dCacInr: number;
  targetCacInr: number;
  hardCacCeilingInr: number;
  hardRoasFloor: number;
  anomalySeverity: AnomalySeverity;
  cacZScore: number;
  recommendedAction: DirectiveAction;
  recommendationReason: string;
}

export interface McpToolDefinitionSummary {
  name: string;
  description: string;
  inputKeys: string[];
}

export interface McpToolCallRecord {
  callId: string;
  step: number;
  toolName: string;
  serverName: string;
  initiatedBy: 'llm_agent' | 'mcp_supervisor';
  status: 'ok' | 'warning' | 'error';
  durationMs: number;
  arguments: Record<string, unknown>;
  resultSummary: Record<string, string | number | boolean>;
  agentReasoning?: string;
}

export interface McpSessionMetadata {
  serverName: string;
  protocolVersion: string;
  orchestratorModel: string;
  orchestratorProvider?: 'openai' | 'groq' | 'deterministic';
  orchestrationMode: 'llm_tool_calling' | 'mcp_deterministic_fallback';
  totalDurationMs: number;
  toolCallCount: number;
  availableTools: McpToolDefinitionSummary[];
  toolCalls: McpToolCallRecord[];
}

export interface KpiSummary {
  totalAnnualBudgetInr: number;
  activeAnnualEnvelopeInr: number;
  ytdActualSpendInr: number;
  ytdPlannedSpendInr: number;
  ytdPacingPct: number;
  ytdBlendedCacInr: number;
  targetBlendedCacInr: number;
  baselineProjectedFyRoas: number;
  optimizedProjectedFyRoas: number;
  roasLiftDelta: number;
  baselineProjectedFyRevenueInr: number;
  optimizedProjectedFyRevenueInr: number;
  incrementalRevenueInr: number;
  capitalReallocatedInr: number;
  estimatedSavingsProtectedInr: number;
  activeCriticalAnomalies: number;
  activeWarningAnomalies: number;
  requiresHumanApproval: boolean;
  humanApprovalThresholdInr: number;
}

export interface OptimizationRequest {
  cutoffDate: string; // YYYY-MM-DD
  guardrailOverrides?: GuardrailOverrides;
  customShock?: CustomShock | null;
  scenarioParams?: ScenarioParams | null;
  agentDirectives?: AgentOptimizationDirectives | null;
}

export interface ScenarioParams {
  scenarioName: string;
  intentType: 'simulation' | 'explanation';
  budgetDeltaInr: number; // positive = add capital, negative = trim capital, 0 = conserve
  targetMonths: string[]; // empty means all remaining months
  frozenChannels: Channel[];
  channelMaxShareCaps: Partial<Record<Channel, number>>; // e.g. { Paid_Search: 0.30 }
  priorityTiers: ProductTier[]; // boost weight on specified product tiers
  channelDirectives?: Partial<Record<Channel, AgentChannelDirective>>;
  segmentDirectives?: Record<string, AgentSegmentDirective>;
  parsedBy: 'openai' | 'groq' | 'deterministic';
}

export interface YtdEntityPerformance {
  id: string;
  label: string;
  channel?: Channel;
  productTier?: ProductTier;
  ytdPlanSpendInr: number;
  ytdActualSpendInr: number;
  spendVariancePct: number;
  ytdPlanRevenueInr: number;
  ytdActualRevenueInr: number;
  revenueVariancePct: number;
  ytdPlanConversions: number;
  ytdActualConversions: number;
  ytdPlanCacInr: number;
  ytdActualCacInr: number;
  ytdPlanRoas: number;
  ytdActualRoas: number;
  anomalySeverity: AnomalySeverity;
  anomalyCount: number;
  estimatedInrAtRisk: number;
}

export interface MonthlySegmentPlanActual {
  month: string; // YYYY-MM
  label: string; // Jan..Dec
  channel: Channel;
  productTier: ProductTier;
  isYtd: boolean;
  isPartialMonth: boolean;
  planSpendInr: number;
  actualSpendInr: number | null;
  planRevenueInr: number;
  actualRevenueInr: number | null;
  planConversions: number;
  actualConversions: number | null;
}

export interface YtdTrackingSummary {
  cutoffDate: string;
  cutoffMonth: string;
  totals: {
    ytdPlanSpendInr: number;
    ytdActualSpendInr: number;
    spendVariancePct: number;
    ytdPlanRevenueInr: number;
    ytdActualRevenueInr: number;
    revenueVariancePct: number;
    ytdPlanRoas: number;
    ytdActualRoas: number;
    ytdPlanCacInr: number;
    ytdActualCacInr: number;
    ytdPlanConversions: number;
    ytdActualConversions: number;
    annualPlanSpendInr: number;
    annualPlanRevenueInr: number;
  };
  byChannel: YtdEntityPerformance[];
  byProduct: YtdEntityPerformance[];
  bySegment: YtdEntityPerformance[];
  monthlyBySegment: MonthlySegmentPlanActual[];
}

export interface ShockImpactResult {
  shock: CustomShock;
  cutoffDate: string;
  preShockCacInr: number;
  shockedCacInr: number;
  hardCacCeilingInr: number;
  preShockZScore: number;
  shockedZScore: number;
  preShockRoas: number;
  shockedRoas: number;
  unmitigatedFyRevenueInr: number;
  mitigatedFyRevenueInr: number;
  revenueRecoveredInr: number;
  unmitigatedFyRoas: number;
  mitigatedFyRoas: number;
  capitalRedeployedInr: number;
  shockedSegmentTrimInr: number;
  estimatedExposureInr: number;
  channelShifts: {
    channel: Channel;
    channelLabel: string;
    staticRemainingInr: number;
    mitigatedRemainingInr: number;
    netShiftInr: number;
  }[];
  shockedRun: OptimizationResult;
}

export interface OptimizationResult {
  runId: string;
  timestamp: string;
  cutoffDate: string;
  remainingMonths: string[];
  kpis: KpiSummary;
  ytdPerformance: YtdTrackingSummary;
  anomalies: AnomalyFinding[];
  radarSeriesBySegment: Record<string, SegmentTimeSeriesPoint[]>;
  allocations: SegmentAllocationRow[];
  monthlyTrajectory: MonthlyTrajectoryPoint[];
  guardrailChecks: GuardrailCheck[];
  allGuardrailsPassed: boolean;
  trace: AgentTraceStep[];
  executiveNarrative: string;
  narrativeSource: 'openai' | 'groq' | 'deterministic';
  appliedOverrides: {
    maxBudgetShiftPct: number;
    zScoreCriticalThreshold: number;
    lockedChannels: Channel[];
  };
  appliedShock: CustomShock | null;
  agentDirectivesApplied?: AgentOptimizationDirectives | null;
  mcpSession?: McpSessionMetadata;
}

export interface ScenarioResult {
  scenarioId: string;
  userPrompt: string;
  params: ScenarioParams;
  assistantReply: string;
  replySource: 'openai' | 'groq' | 'deterministic';
  simulatedOptimization: OptimizationResult;
  comparison: {
    metric: string;
    baselineValue: string;
    recommendedValue: string;
    simulatedValue: string;
    deltaVsRecommended: string;
  }[];
  channelComparison: {
    channel: Channel;
    channelLabel: string;
    baselineInr: number;
    recommendedInr: number;
    simulatedInr: number;
  }[];
  mcpSession?: McpSessionMetadata;
}

export interface CommittedPlanRecord {
  commitId: string;
  committedAt: string;
  runId: string;
  cutoffDate: string;
  approverName: string;
  approverRole: string;
  approvalNote: string;
  capitalReallocatedInr: number;
  projectedRoasAfter: number;
  incrementalRevenueInr: number;
  exceededCfoThreshold: boolean;
  source: 'autonomous_cycle' | 'promoted_scenario';
  scenarioName?: string;
}

export interface TimelinePreset {
  id: string;
  label: string;
  cutoffDate: string;
  tag: string;
  description: string;
}
