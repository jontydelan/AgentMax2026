import {
  ALL_CHANNELS,
  ALL_TIERS,
  AgentChannelDirective,
  AgentOptimizationDirectives,
  AgentSegmentDirective,
  AnnualPlanRow,
  AnomalyFinding,
  Channel,
  DailyMetricRow,
  DirectiveAction,
  GuardrailOverrides,
  MonthlyTrajectoryPoint,
  OperationalConstraints,
  ProductTier,
  ScenarioParams,
  SegmentAllocationRow,
  SegmentEfficiencyMetric,
} from './types.ts';
import { monthLabel, segmentKey } from './dataLoader.ts';

interface SegmentCalibration {
  key: string;
  channel: Channel;
  productTier: ProductTier;
  effectiveRoas: number;
  observed7dRoas: number;
  observed14dRoas: number;
  targetRoas: number;
  planRelativeEfficiency: number;
  beta: number; // diminishing returns elasticity (0 < beta < 1)
  alpha: number; // calibrated scale parameter so alpha * b_ref^beta = b_ref * effectiveRoas
  recentCac: number;
  targetCac: number;
  hardCacCeiling: number;
  hardRoasFloor: number;
  hardCacBreached: boolean;
  hardRoasBreached: boolean;
  cacZScore: number;
  excessCacRatio: number;
  priorityMultiplier: number;
  objectiveMultiplier: number;
  anomalySeverity: 'critical' | 'warning' | 'nominal';
}

export interface MonthlySegmentAllocation {
  month: string;
  channel: Channel;
  productTier: ProductTier;
  baselineInr: number;
  optimizedInr: number;
  baselineRevenueInr: number;
  optimizedRevenueInr: number;
}

export interface OptimizerOutput {
  remainingMonths: string[];
  monthlyAllocations: MonthlySegmentAllocation[];
  segmentRows: SegmentAllocationRow[];
  monthlyTrajectory: MonthlyTrajectoryPoint[];
  totalBaselineRemainingInr: number;
  totalOptimizedRemainingInr: number;
  totalBaselineRemainingRevenueInr: number;
  totalOptimizedRemainingRevenueInr: number;
  capitalReallocatedInr: number;
  maxSingleCycleShiftInr: number;
  relaxedConstraintsNote: string | null;
}

const CHANNEL_ELASTICITY: Record<Channel, number> = {
  Paid_Search: 0.78,
  Programmatic_Display: 0.72,
  Paid_Social: 0.82,
  Affiliate_Partners: 0.84,
};

/**
 * Calibrates diminishing-returns response curves R_i(b) = alpha_i * b^beta_i
 * using responsive 7-day / 14-day empirical telemetry, plan-relative efficiency,
 * attribution conservatism, and active anomaly / breach signals.
 */
function calibrateSegments(
  dailyMetrics: DailyMetricRow[],
  annualPlan: AnnualPlanRow[],
  anomalies: AnomalyFinding[],
  constraints: OperationalConstraints,
  cutoffDate: string,
  priorityTiers: ProductTier[]
): Map<string, SegmentCalibration> {
  const anomalyMap = new Map<string, AnomalyFinding>();
  for (const a of anomalies) {
    anomalyMap.set(segmentKey(a.channel, a.productTier), a);
  }

  // Group telemetry up to cutoffDate
  const groupedRecent = new Map<string, DailyMetricRow[]>();
  for (const row of dailyMetrics) {
    if (row.date > cutoffDate) continue;
    const key = segmentKey(row.channel, row.product_tier);
    const list = groupedRecent.get(key);
    if (list) list.push(row);
    else groupedRecent.set(key, [row]);
  }

  // Average monthly planned budget & target ROAS/CAC per segment
  const planSums = new Map<
    string,
    { budget: number; targetRoas: number; targetCac: number; count: number }
  >();
  for (const row of annualPlan) {
    const key = segmentKey(row.channel, row.product_tier);
    const cur = planSums.get(key) ?? { budget: 0, targetRoas: 0, targetCac: 0, count: 0 };
    cur.budget += row.planned_budget_inr;
    cur.targetRoas += row.target_roas;
    cur.targetCac += row.target_cac_inr;
    cur.count += 1;
    planSums.set(key, cur);
  }

  const prioritySet = new Set<ProductTier>(priorityTiers);
  const rawList: Omit<SegmentCalibration, 'objectiveMultiplier'>[] = [];

  for (const channel of ALL_CHANNELS) {
    const attrRule = constraints.attribution_rules[channel];
    const attributionDiscount =
      attrRule.ecosystem === 'Walled_Garden'
        ? 1 - attrRule.view_through_weight * 0.2 - 0.02
        : 1 - attrRule.view_through_weight * 0.15;

    for (const productTier of ALL_TIERS) {
      const key = segmentKey(channel, productTier);
      const rows = (groupedRecent.get(key) ?? []).sort((a, b) => a.date.localeCompare(b.date));
      const recent7 = rows.slice(-7);
      const recent14 = rows.slice(-14);

      const spend7 = recent7.reduce((s, r) => s + r.spend_inr, 0);
      const rev7 = recent7.reduce((s, r) => s + r.revenue_inr, 0);
      const conv7 = recent7.reduce((s, r) => s + r.conversions, 0);

      const spend14 = recent14.reduce((s, r) => s + r.spend_inr, 0);
      const rev14 = recent14.reduce((s, r) => s + r.revenue_inr, 0);

      const planInfo = planSums.get(key) ?? {
        budget: 1_500_000,
        targetRoas: 3.0,
        targetCac: 2000,
        count: 1,
      };
      const avgMonthlyPlan = planInfo.budget / Math.max(1, planInfo.count);
      const targetRoas = planInfo.targetRoas / Math.max(1, planInfo.count);
      const targetCac = planInfo.targetCac / Math.max(1, planInfo.count);

      const observed7dRoas = spend7 > 0 ? rev7 / spend7 : targetRoas;
      const observed14dRoas = spend14 > 0 ? rev14 / spend14 : targetRoas;
      const recentCac = conv7 > 0 ? spend7 / conv7 : targetCac;

      const anomaly = anomalyMap.get(key);
      const tierConstraint = constraints.product_tier_constraints[productTier];
      const hardCacCeiling = anomaly?.hardCacCeiling ?? tierConstraint.max_cac_inr;
      const hardRoasFloor = anomaly?.hardRoasFloor ?? tierConstraint.min_roas;
      const hardCacBreached = anomaly?.hardCacBreached ?? recentCac > hardCacCeiling;
      const hardRoasBreached = anomaly?.hardRoasBreached ?? observed7dRoas < hardRoasFloor;
      const severity = anomaly?.severity ?? 'nominal';

      // Use responsive 7-day signal when under shock so sudden disruptions register immediately
      const isStressed = severity !== 'nominal' || hardCacBreached || hardRoasBreached;
      const responsiveObservedRoas = isStressed
        ? observed7dRoas * 0.92 + targetRoas * 0.08
        : observed14dRoas * 0.8 + targetRoas * 0.2;

      let effectiveRoas = responsiveObservedRoas * attributionDiscount;
      if (severity === 'critical' || (hardCacBreached && hardRoasBreached)) {
        effectiveRoas *= 0.88;
      } else if (severity === 'warning' || hardCacBreached || hardRoasBreached) {
        effectiveRoas *= 0.94;
      }
      effectiveRoas = Math.max(0.5, effectiveRoas);

      const planRelativeEfficiency = Math.max(
        0.25,
        Math.min(1.8, (isStressed ? observed7dRoas : observed14dRoas) / Math.max(0.5, targetRoas))
      );

      const baselineRefCac = anomaly?.rollingMeanCac ?? targetCac;
      const excessCacRatio =
        recentCac > baselineRefCac ? Math.min(0.8, (recentCac - baselineRefCac) / recentCac) : 0;

      let priorityMultiplier = 1.0;
      if (prioritySet.has(productTier)) {
        priorityMultiplier = 1.32;
      }

      const beta = CHANNEL_ELASTICITY[channel];
      const alpha = effectiveRoas * Math.pow(Math.max(1, avgMonthlyPlan), 1 - beta);

      rawList.push({
        key,
        channel,
        productTier,
        effectiveRoas,
        observed7dRoas,
        observed14dRoas,
        targetRoas,
        planRelativeEfficiency,
        beta,
        alpha,
        recentCac,
        targetCac,
        hardCacCeiling,
        hardRoasFloor,
        hardCacBreached,
        hardRoasBreached,
        cacZScore: anomaly?.cacZScore ?? 0,
        excessCacRatio,
        priorityMultiplier,
        anomalySeverity: severity,
      });
    }
  }

  // Portfolio mean ROAS used for balanced cross-tier marginal yield tie-breaking
  const meanEffectiveRoas =
    rawList.reduce((s, c) => s + c.effectiveRoas, 0) / Math.max(1, rawList.length);

  const calibrations = new Map<string, SegmentCalibration>();
  for (const item of rawList) {
    // Plan-relative efficiency drives rebalancing direction; marginal ROAS lifts total FY revenue
    const relMomentum = Math.pow(item.planRelativeEfficiency, 1.4);
    const yieldTieBreaker = Math.pow(
      item.effectiveRoas / Math.max(0.5, meanEffectiveRoas),
      0.45
    );
    const riskPenalty =
      item.anomalySeverity === 'critical'
        ? 0.45
        : item.anomalySeverity === 'warning'
          ? 0.78
          : 1.0;

    const objectiveMultiplier = item.priorityMultiplier * relMomentum * yieldTieBreaker * riskPenalty;

    calibrations.set(item.key, {
      ...item,
      objectiveMultiplier,
    });
  }

  return calibrations;
}

/**
 * Public diagnostic helper exposed via MCP tool `evaluate_segment_efficiency`
 * so the LLM agent can inspect plan-relative efficiency, breach status, and marginal yield
 * across all 12 channel x product segments before issuing rebalancing directives.
 */
export function evaluateSegmentEfficiencies(
  dailyMetrics: DailyMetricRow[],
  annualPlan: AnnualPlanRow[],
  anomalies: AnomalyFinding[],
  constraints: OperationalConstraints,
  cutoffDate: string
): SegmentEfficiencyMetric[] {
  const cutoffMonth = cutoffDate.slice(0, 7);
  const calibrations = calibrateSegments(
    dailyMetrics,
    annualPlan,
    anomalies,
    constraints,
    cutoffDate,
    []
  );

  const remainingBySeg = new Map<string, number>();
  for (const row of annualPlan) {
    if (row.month > cutoffMonth) {
      const k = segmentKey(row.channel, row.product_tier);
      remainingBySeg.set(k, (remainingBySeg.get(k) ?? 0) + row.planned_budget_inr);
    }
  }

  const metrics: SegmentEfficiencyMetric[] = [];
  for (const cal of calibrations.values()) {
    let recommendedAction: DirectiveAction = 'auto';
    let recommendationReason = 'Tracking near plan target; eligible for marginal optimization.';

    if (cal.anomalySeverity === 'critical' || cal.hardCacBreached || cal.hardRoasBreached) {
      recommendedAction = 'trim';
      recommendationReason = `Critical/hard breach: 7d CAC ₹${Math.round(cal.recentCac)} (cap ₹${cal.hardCacCeiling}), 7d ROAS ${cal.observed7dRoas.toFixed(2)}x (floor ${cal.hardRoasFloor.toFixed(1)}x), ${(cal.planRelativeEfficiency * 100).toFixed(0)}% of plan efficiency.`;
    } else if (cal.anomalySeverity === 'warning' || cal.planRelativeEfficiency < 0.9) {
      recommendedAction = 'trim';
      recommendationReason = `Underperforming plan at ${(cal.planRelativeEfficiency * 100).toFixed(0)}% efficiency (7d ROAS ${cal.observed7dRoas.toFixed(2)}x vs ${cal.targetRoas.toFixed(2)}x target).`;
    } else if (cal.planRelativeEfficiency >= 1.02 && cal.effectiveRoas >= 3.0) {
      recommendedAction = 'boost';
      recommendationReason = `Healthy outperformer at ${(cal.planRelativeEfficiency * 100).toFixed(0)}% of plan ROAS (${cal.observed14dRoas.toFixed(2)}x) with no breaches.`;
    }

    metrics.push({
      key: cal.key,
      channel: cal.channel,
      productTier: cal.productTier,
      plannedRemainingInr: Math.round(remainingBySeg.get(cal.key) ?? 0),
      targetRoas: Number(cal.targetRoas.toFixed(2)),
      observed7dRoas: Number(cal.observed7dRoas.toFixed(2)),
      observed14dRoas: Number(cal.observed14dRoas.toFixed(2)),
      effectiveRoas: Number(cal.effectiveRoas.toFixed(2)),
      planRelativeEfficiency: Number(cal.planRelativeEfficiency.toFixed(3)),
      recent7dCacInr: Math.round(cal.recentCac),
      targetCacInr: Math.round(cal.targetCac),
      hardCacCeilingInr: cal.hardCacCeiling,
      hardRoasFloor: cal.hardRoasFloor,
      anomalySeverity: cal.anomalySeverity,
      cacZScore: cal.cacZScore,
      recommendedAction,
      recommendationReason,
    });
  }

  // Sort most stressed / lowest plan-relative efficiency first so LLM sees problems immediately
  metrics.sort((a, b) => a.planRelativeEfficiency - b.planRelativeEfficiency);
  return metrics;
}

/**
 * Computes deterministic diminishing-returns revenue R(b) = alpha * b^beta.
 */
function projectedRevenue(cal: SegmentCalibration, budgetInr: number): number {
  if (budgetInr <= 0) return 0;
  return cal.alpha * Math.pow(budgetInr, cal.beta);
}

/**
 * Marginal objective derivative used by the risk-gated KKT water-filling solver:
 * d/db [objectiveMultiplier * b^beta] = objectiveMultiplier * beta * b^(beta - 1)
 * normalized around planned budget scale so small & large segments compete fairly on efficiency.
 */
function marginalObjectiveValue(
  cal: SegmentCalibration,
  plannedBudgetInr: number,
  budgetInr: number,
  boostFactor = 1.0
): number {
  const ratio = Math.max(0.05, budgetInr / Math.max(1, plannedBudgetInr));
  return boostFactor * cal.objectiveMultiplier * cal.beta * Math.pow(ratio, cal.beta - 1);
}

/**
 * Resolves effective directive for a segment by merging scenario directives + LLM agent directives.
 * Segment-level directive takes precedence over channel-level directive.
 */
function resolveEffectiveDirective(
  key: string,
  channel: Channel,
  agentDirectives?: AgentOptimizationDirectives | null,
  scenarioParams?: ScenarioParams | null
): AgentSegmentDirective | AgentChannelDirective | null {
  const segDir =
    scenarioParams?.segmentDirectives?.[key] ?? agentDirectives?.segmentActions?.[key];
  if (segDir && segDir.action !== 'auto') return segDir;

  const chDir =
    scenarioParams?.channelDirectives?.[channel] ?? agentDirectives?.channelActions?.[channel];
  if (chDir && chDir.action !== 'auto') return chDir;

  return null;
}

/**
 * Risk-Gated, Directive-Aware Convex Rebalancing Solver for a single fiscal month.
 * Guarantees:
 *   1. Critically shocked or ceiling-breaching segments are MANDATORILY trimmed (never boosted).
 *   2. Explicit LLM/Executive channel or segment trim/boost/freeze directives are strictly honored within guardrails.
 *   3. Sibling tiers of a critically shocked channel face a contagion upside cap so capital rebalances OUT of struggling channels.
 *   4. Exact monthly budget conservation + 10% channel floor + 45% (or custom) channel concentration ceiling.
 */
function solveMonthlyConvexAllocation(
  monthRows: AnnualPlanRow[],
  calibrations: Map<string, SegmentCalibration>,
  targetTotal: number,
  maxShiftPct: number,
  lockedChannels: Set<Channel>,
  channelMinFloorPct: number,
  channelMaxCaps: Record<Channel, number>,
  agentDirectives?: AgentOptimizationDirectives | null,
  scenarioParams?: ScenarioParams | null
): { allocations: Map<string, number>; relaxedNote: string | null } {
  // Detect channels experiencing a critical shock so sibling tiers don't soak up the channel's own cuts
  const criticallyShockedChannels = new Set<Channel>();
  for (const row of monthRows) {
    const cal = calibrations.get(segmentKey(row.channel, row.product_tier));
    if (
      cal &&
      (cal.anomalySeverity === 'critical' || (cal.hardCacBreached && cal.hardRoasBreached))
    ) {
      criticallyShockedChannels.add(row.channel);
    }
  }

  // Step 1: Compute risk-gated and directive-aware box bounds [lo, hi]
  const items = monthRows.map((row) => {
    const key = segmentKey(row.channel, row.product_tier);
    const cal = calibrations.get(key)!;
    const directive = resolveEffectiveDirective(key, row.channel, agentDirectives, scenarioParams);
    const isLocked = lockedChannels.has(row.channel) || directive?.action === 'freeze';

    let lo = isLocked
      ? row.planned_budget_inr
      : row.planned_budget_inr * Math.max(0.05, 1 - maxShiftPct);
    let hi = isLocked ? row.planned_budget_inr : row.planned_budget_inr * (1 + maxShiftPct);
    let boostFactor = 1.0;

    if (!isLocked) {
      const isCriticalBreach =
        cal.anomalySeverity === 'critical' || cal.hardCacBreached || cal.hardRoasBreached;
      const isWarning = cal.anomalySeverity === 'warning';

      if (isCriticalBreach) {
        // Hard Risk Gate: critically shocked / ceiling-breaching segments MUST be cut
        const requestedTrim =
          directive?.action === 'trim' && directive.targetShiftPct
            ? Math.min(maxShiftPct, Math.max(0.05, directive.targetShiftPct))
            : Math.min(
                maxShiftPct,
                Math.max(maxShiftPct * 0.78, Math.min(maxShiftPct, cal.excessCacRatio * 1.15))
              );
        hi = row.planned_budget_inr * Math.max(0.05, 1 - requestedTrim);
        lo = row.planned_budget_inr * Math.max(0.05, 1 - maxShiftPct);
        boostFactor = 0.25;
      } else if (directive?.action === 'trim') {
        // Explicit agent or user trim directive (e.g., "Affiliate channel is underperforming")
        const cutPct = Math.min(
          maxShiftPct,
          Math.max(0.05, directive.targetShiftPct ?? maxShiftPct * 0.85)
        );
        hi = row.planned_budget_inr * Math.max(0.05, 1 - cutPct);
        lo = row.planned_budget_inr * Math.max(0.05, 1 - maxShiftPct);
        boostFactor = 0.35;
      } else if (isWarning) {
        // Warning state: cap strictly below baseline
        const warnCut = Math.min(maxShiftPct * 0.4, 0.08);
        hi = row.planned_budget_inr * (1 - warnCut);
        boostFactor = 0.6;
      } else if (directive?.action === 'boost') {
        // Explicit healthy recipient boost requested by LLM agent or user
        const desiredBoost = Math.min(
          maxShiftPct,
          Math.max(0.05, directive.targetShiftPct ?? maxShiftPct * 0.75)
        );
        lo = Math.min(hi, row.planned_budget_inr * (1 + desiredBoost * 0.25));
        boostFactor = 1.65;
      } else if (criticallyShockedChannels.has(row.channel)) {
        // Contagion discipline: cap sibling tiers inside a shocked channel at +2% max
        // so freed capital rebalances OUT of the struggling channel into healthy channels
        hi = row.planned_budget_inr * (1 + Math.min(0.02, maxShiftPct * 0.1));
        boostFactor = 0.85;
      }
    }

    if (lo > hi) lo = hi;
    return { row, key, cal, isLocked, lo, hi, boostFactor };
  });

  let relaxedNote: string | null = null;

  // Ensure box bounds are feasible for targetTotal
  const sumLo = items.reduce((s, it) => s + it.lo, 0);
  const sumHi = items.reduce((s, it) => s + it.hi, 0);

  if (targetTotal > sumHi + 1) {
    const deficit = targetTotal - sumHi;
    // Prefer relaxing upper bounds on healthy unlocked segments first
    const healthyUnlocked = items.filter(
      (it) => !it.isLocked && it.cal.anomalySeverity === 'nominal' && !it.cal.hardCacBreached
    );
    const pool =
      healthyUnlocked.length > 0
        ? healthyUnlocked
        : items.filter((it) => !it.isLocked).length > 0
          ? items.filter((it) => !it.isLocked)
          : items;
    const poolSum = pool.reduce((s, it) => s + it.row.planned_budget_inr, 0);
    for (const it of pool) {
      it.hi += deficit * (it.row.planned_budget_inr / Math.max(1, poolSum)) * 1.35;
    }
    relaxedNote = `Relaxed upper shift cap on healthy unlocked segments to absorb +₹${Math.round(deficit).toLocaleString('en-IN')} capital while protecting breached ceilings.`;
  } else if (targetTotal < sumLo - 1) {
    const excess = sumLo - targetTotal;
    const unlocked = items.filter((it) => !it.isLocked);
    const pool = unlocked.length > 0 ? unlocked : items;
    const poolSum = pool.reduce((s, it) => s + it.row.planned_budget_inr, 0);
    for (const it of pool) {
      it.lo = Math.max(
        10_000,
        it.lo - excess * (it.row.planned_budget_inr / Math.max(1, poolSum)) * 1.35
      );
    }
    relaxedNote = `Relaxed lower shift floor on unlocked channels to accommodate budget reduction.`;
  }

  // Step 2: Water-filling KKT solver on risk-gated box bounds
  // At interior optimum: boostFactor * objectiveMultiplier * beta * (b / planned)^(beta - 1) = lambda
  const evalBudgetForLambda = (
    it: (typeof items)[number],
    lambda: number
  ): number => {
    const coeff = Math.max(1e-9, it.boostFactor * it.cal.objectiveMultiplier * it.cal.beta);
    const ratio = Math.pow(lambda / coeff, 1 / (it.cal.beta - 1));
    const raw = it.row.planned_budget_inr * ratio;
    return Math.min(it.hi, Math.max(it.lo, raw));
  };

  const evalSum = (lambda: number): number => {
    let total = 0;
    for (const it of items) {
      total += evalBudgetForLambda(it, lambda);
    }
    return total;
  };

  let loLambda = 1e-6;
  let hiLambda = 1e4;
  while (evalSum(loLambda) < targetTotal && loLambda > 1e-12) loLambda *= 0.1;
  while (evalSum(hiLambda) > targetTotal && hiLambda < 1e9) hiLambda *= 10;

  for (let iter = 0; iter < 70; iter++) {
    const mid = (loLambda + hiLambda) / 2;
    if (evalSum(mid) > targetTotal) {
      loLambda = mid;
    } else {
      hiLambda = mid;
    }
  }
  const optLambda = (loLambda + hiLambda) / 2;

  const allocMap = new Map<string, number>();
  for (const it of items) {
    allocMap.set(it.key, evalBudgetForLambda(it, optLambda));
  }

  // Step 3: Enforce Channel-level floor (10%) and concentration ceiling (45% or custom cap)
  for (let pass = 0; pass < 12; pass++) {
    let adjusted = false;

    for (const channel of ALL_CHANNELS) {
      const channelItems = items.filter((it) => it.row.channel === channel);
      const currentChannelSum = channelItems.reduce((s, it) => s + (allocMap.get(it.key) ?? 0), 0);
      const maxAllowed = channelMaxCaps[channel] * targetTotal;
      const minAllowed = channelMinFloorPct * targetTotal;

      if (currentChannelSum > maxAllowed + 1 && !lockedChannels.has(channel)) {
        const overflow = currentChannelSum - maxAllowed;
        const reducible = channelItems.reduce(
          (s, it) => s + Math.max(0, (allocMap.get(it.key) ?? 0) - it.lo),
          0
        );
        const actualTrim = Math.min(overflow, reducible);
        if (actualTrim > 1) {
          for (const it of channelItems) {
            const cur = allocMap.get(it.key) ?? 0;
            const room = Math.max(0, cur - it.lo);
            allocMap.set(it.key, cur - actualTrim * (room / Math.max(1, reducible)));
          }
          const candidates = items
            .filter((it) => it.row.channel !== channel && !it.isLocked)
            .sort(
              (a, b) =>
                marginalObjectiveValue(
                  b.cal,
                  b.row.planned_budget_inr,
                  allocMap.get(b.key) ?? 1,
                  b.boostFactor
                ) -
                marginalObjectiveValue(
                  a.cal,
                  a.row.planned_budget_inr,
                  allocMap.get(a.key) ?? 1,
                  a.boostFactor
                )
            );

          let remaining = actualTrim;
          for (const cand of candidates) {
            if (remaining <= 0.5) break;
            const chSum = items
              .filter((x) => x.row.channel === cand.row.channel)
              .reduce((s, x) => s + (allocMap.get(x.key) ?? 0), 0);
            const chCapRoom = Math.max(0, channelMaxCaps[cand.row.channel] * targetTotal - chSum);
            const segRoom = Math.max(0, cand.hi - (allocMap.get(cand.key) ?? 0));
            const add = Math.min(remaining, chCapRoom, segRoom);
            if (add > 0) {
              allocMap.set(cand.key, (allocMap.get(cand.key) ?? 0) + add);
              remaining -= add;
            }
          }
          adjusted = true;
        }
      } else if (currentChannelSum < minAllowed - 1 && !lockedChannels.has(channel)) {
        const shortfall = minAllowed - currentChannelSum;
        const addable = channelItems.reduce(
          (s, it) => s + Math.max(0, it.hi - (allocMap.get(it.key) ?? 0)),
          0
        );
        const actualAdd = Math.min(shortfall, addable);
        if (actualAdd > 1) {
          for (const it of channelItems) {
            const cur = allocMap.get(it.key) ?? 0;
            const room = Math.max(0, it.hi - cur);
            allocMap.set(it.key, cur + actualAdd * (room / Math.max(1, addable)));
          }
          const donors = items
            .filter((it) => it.row.channel !== channel && !it.isLocked)
            .sort(
              (a, b) =>
                marginalObjectiveValue(
                  a.cal,
                  a.row.planned_budget_inr,
                  allocMap.get(a.key) ?? 1,
                  a.boostFactor
                ) -
                marginalObjectiveValue(
                  b.cal,
                  b.row.planned_budget_inr,
                  allocMap.get(b.key) ?? 1,
                  b.boostFactor
                )
            );

          let remaining = actualAdd;
          for (const donor of donors) {
            if (remaining <= 0.5) break;
            const chSum = items
              .filter((x) => x.row.channel === donor.row.channel)
              .reduce((s, x) => s + (allocMap.get(x.key) ?? 0), 0);
            const chFloorRoom = Math.max(0, chSum - channelMinFloorPct * targetTotal);
            const segRoom = Math.max(0, (allocMap.get(donor.key) ?? 0) - donor.lo);
            const take = Math.min(remaining, chFloorRoom, segRoom);
            if (take > 0) {
              allocMap.set(donor.key, (allocMap.get(donor.key) ?? 0) - take);
              remaining -= take;
            }
          }
          adjusted = true;
        }
      }
    }

    if (!adjusted) break;
  }

  // Step 4: Final exact conservation polish respecting [lo, hi] where possible
  const currentSum = items.reduce((s, it) => s + (allocMap.get(it.key) ?? 0), 0);
  const residual = targetTotal - currentSum;
  if (Math.abs(residual) > 0.01) {
    const unlocked = items.filter((it) => !it.isLocked);
    const targetPool =
      residual > 0
        ? unlocked.filter((it) => it.cal.anomalySeverity === 'nominal' && !it.cal.hardCacBreached)
        : unlocked;
    const pool = targetPool.length > 0 ? targetPool : unlocked.length > 0 ? unlocked : items;
    const poolSum = pool.reduce((s, it) => s + (allocMap.get(it.key) ?? 0), 0);
    for (const it of pool) {
      const cur = allocMap.get(it.key) ?? 0;
      allocMap.set(it.key, Math.max(0, cur + residual * (cur / Math.max(1, poolSum))));
    }
  }

  return { allocations: allocMap, relaxedNote };
}

/**
 * Deterministic risk-gated constrained budget optimizer across all remaining fiscal months.
 * Invoked by the MCP `run_constrained_rebalance` and `simulate_executive_scenario` tools.
 */
export function optimizeBudgetAllocation(
  dailyMetrics: DailyMetricRow[],
  annualPlan: AnnualPlanRow[],
  anomalies: AnomalyFinding[],
  constraints: OperationalConstraints,
  cutoffDate: string,
  overrides?: GuardrailOverrides,
  scenarioParams?: ScenarioParams | null,
  agentDirectives?: AgentOptimizationDirectives | null
): OptimizerOutput {
  const cutoffMonth = cutoffDate.slice(0, 7);
  const allMonths = Array.from(new Set(annualPlan.map((r) => r.month))).sort();
  const remainingMonths = allMonths.filter((m) => m > cutoffMonth);

  const maxShiftPct =
    overrides?.maxBudgetShiftPct ?? constraints.risk_guardrails.max_budget_shift_pct_per_cycle;
  const lockedChannels = new Set<Channel>([
    ...(overrides?.lockedChannels ?? []),
    ...(scenarioParams?.frozenChannels ?? []),
  ]);

  const channelMinFloorPct = constraints.risk_guardrails.min_channel_spend_floor_pct;
  const defaultMaxConcentration = constraints.risk_guardrails.max_single_channel_concentration_pct;
  const channelMaxCaps: Record<Channel, number> = {
    Paid_Search: Math.min(
      defaultMaxConcentration,
      scenarioParams?.channelMaxShareCaps?.Paid_Search ?? defaultMaxConcentration
    ),
    Programmatic_Display: Math.min(
      defaultMaxConcentration,
      scenarioParams?.channelMaxShareCaps?.Programmatic_Display ?? defaultMaxConcentration
    ),
    Paid_Social: Math.min(
      defaultMaxConcentration,
      scenarioParams?.channelMaxShareCaps?.Paid_Social ?? defaultMaxConcentration
    ),
    Affiliate_Partners: Math.min(
      defaultMaxConcentration,
      scenarioParams?.channelMaxShareCaps?.Affiliate_Partners ?? defaultMaxConcentration
    ),
  };

  const priorityTiers = scenarioParams?.priorityTiers ?? [];
  const calibrations = calibrateSegments(
    dailyMetrics,
    annualPlan,
    anomalies,
    constraints,
    cutoffDate,
    priorityTiers
  );

  // Distribute any What-If budget delta across target remaining months
  const scenarioDeltaInr = scenarioParams?.budgetDeltaInr ?? 0;
  const requestedTargetMonths = (scenarioParams?.targetMonths ?? []).filter((m) =>
    remainingMonths.includes(m)
  );
  const deltaTargetMonths =
    requestedTargetMonths.length > 0 ? requestedTargetMonths : remainingMonths;

  const monthlyBudgetDelta = new Map<string, number>();
  if (Math.abs(scenarioDeltaInr) > 0 && deltaTargetMonths.length > 0) {
    const targetBaselineSum = annualPlan
      .filter((r) => deltaTargetMonths.includes(r.month))
      .reduce((s, r) => s + r.planned_budget_inr, 0);
    for (const m of deltaTargetMonths) {
      const mSum = annualPlan
        .filter((r) => r.month === m)
        .reduce((s, r) => s + r.planned_budget_inr, 0);
      monthlyBudgetDelta.set(m, scenarioDeltaInr * (mSum / Math.max(1, targetBaselineSum)));
    }
  }

  const monthlyAllocations: MonthlySegmentAllocation[] = [];
  let relaxedConstraintsNote: string | null = null;
  let maxSingleCycleShiftInr = 0;

  for (const month of remainingMonths) {
    const monthRows = annualPlan.filter((r) => r.month === month);
    const monthBaselineTotal = monthRows.reduce((s, r) => s + r.planned_budget_inr, 0);
    const targetMonthTotal = monthBaselineTotal + (monthlyBudgetDelta.get(month) ?? 0);

    const { allocations, relaxedNote } = solveMonthlyConvexAllocation(
      monthRows,
      calibrations,
      targetMonthTotal,
      maxShiftPct,
      lockedChannels,
      channelMinFloorPct,
      channelMaxCaps,
      agentDirectives,
      scenarioParams
    );

    if (relaxedNote && !relaxedConstraintsNote) {
      relaxedConstraintsNote = relaxedNote;
    }

    let monthPositiveShift = 0;
    for (const row of monthRows) {
      const key = segmentKey(row.channel, row.product_tier);
      const cal = calibrations.get(key)!;
      const optBudget = Math.round(allocations.get(key) ?? row.planned_budget_inr);
      const baseRev = projectedRevenue(cal, row.planned_budget_inr);
      const optRev = projectedRevenue(cal, optBudget);

      if (optBudget > row.planned_budget_inr) {
        monthPositiveShift += optBudget - row.planned_budget_inr;
      }

      monthlyAllocations.push({
        month,
        channel: row.channel,
        productTier: row.product_tier,
        baselineInr: row.planned_budget_inr,
        optimizedInr: optBudget,
        baselineRevenueInr: baseRev,
        optimizedRevenueInr: optRev,
      });
    }

    if (monthPositiveShift > maxSingleCycleShiftInr) {
      maxSingleCycleShiftInr = monthPositiveShift;
    }
  }

  // Aggregate remaining-months segment rows for Reallocation Matrix
  const segmentRows: SegmentAllocationRow[] = [];
  for (const channel of ALL_CHANNELS) {
    for (const productTier of ALL_TIERS) {
      const key = segmentKey(channel, productTier);
      const cal = calibrations.get(key)!;
      const segAlloc = monthlyAllocations.filter(
        (m) => m.channel === channel && m.productTier === productTier
      );
      const samplePlan = annualPlan.find(
        (p) => p.channel === channel && p.product_tier === productTier
      )!;

      const remainingBaselineInr = segAlloc.reduce((s, m) => s + m.baselineInr, 0);
      const remainingOptimizedInr = segAlloc.reduce((s, m) => s + m.optimizedInr, 0);
      const baselineProjectedRevenueInr = segAlloc.reduce((s, m) => s + m.baselineRevenueInr, 0);
      const optimizedProjectedRevenueInr = segAlloc.reduce((s, m) => s + m.optimizedRevenueInr, 0);
      const deltaInr = remainingOptimizedInr - remainingBaselineInr;
      const deltaPct = remainingBaselineInr > 0 ? deltaInr / remainingBaselineInr : 0;

      const effectiveDirective = resolveEffectiveDirective(
        key,
        channel,
        agentDirectives,
        scenarioParams
      );

      segmentRows.push({
        key,
        channel,
        productTier,
        priorityTier: samplePlan.priority_tier,
        complianceLevel: constraints.product_tier_constraints[productTier].regulatory_compliance_level,
        ecosystem: constraints.attribution_rules[channel].ecosystem,
        remainingBaselineInr: Math.round(remainingBaselineInr),
        remainingOptimizedInr: Math.round(remainingOptimizedInr),
        deltaInr: Math.round(deltaInr),
        deltaPct: Number(deltaPct.toFixed(4)),
        baselineProjectedRoas:
          remainingBaselineInr > 0
            ? Number((baselineProjectedRevenueInr / remainingBaselineInr).toFixed(2))
            : Number(cal.effectiveRoas.toFixed(2)),
        optimizedProjectedRoas:
          remainingOptimizedInr > 0
            ? Number((optimizedProjectedRevenueInr / remainingOptimizedInr).toFixed(2))
            : Number(cal.effectiveRoas.toFixed(2)),
        baselineProjectedRevenueInr: Math.round(baselineProjectedRevenueInr),
        optimizedProjectedRevenueInr: Math.round(optimizedProjectedRevenueInr),
        recentCacInr: Math.round(cal.recentCac),
        targetCacInr: samplePlan.target_cac_inr,
        anomalySeverity: cal.anomalySeverity,
        isLocked: lockedChannels.has(channel) || effectiveDirective?.action === 'freeze',
      });
    }
  }

  // Sort by absolute delta descending so biggest strategic moves sit cleanly at top
  segmentRows.sort((a, b) => Math.abs(b.deltaInr) - Math.abs(a.deltaInr));

  // Build 12-month trajectory (Actuals up to cutoffMonth + Remaining Static vs Optimized)
  const monthlyTrajectory: MonthlyTrajectoryPoint[] = allMonths.map((month) => {
    const monthPlanRows = annualPlan.filter((p) => p.month === month);
    const baselineSpend = monthPlanRows.reduce((s, p) => s + p.planned_budget_inr, 0);

    if (month <= cutoffMonth) {
      const actualRows = dailyMetrics.filter((d) => d.month === month && d.date <= cutoffDate);
      const actualSpend = actualRows.reduce((s, d) => s + d.spend_inr, 0);
      const actualRev = actualRows.reduce((s, d) => s + d.revenue_inr, 0);
      return {
        month,
        label: monthLabel(month),
        phase: 'actual',
        actualSpendInr: Math.round(actualSpend),
        baselineSpendInr: Math.round(baselineSpend),
        optimizedSpendInr: Math.round(actualSpend),
        actualRevenueInr: Math.round(actualRev),
        baselineRevenueInr: Math.round(
          monthPlanRows.reduce((s, p) => s + p.expected_revenue_inr, 0)
        ),
        optimizedRevenueInr: Math.round(actualRev),
      };
    }

    const optRows = monthlyAllocations.filter((m) => m.month === month);
    const optSpend = optRows.reduce((s, m) => s + m.optimizedInr, 0);
    const baseRev = optRows.reduce((s, m) => s + m.baselineRevenueInr, 0);
    const optRev = optRows.reduce((s, m) => s + m.optimizedRevenueInr, 0);

    return {
      month,
      label: monthLabel(month),
      phase: 'remaining',
      actualSpendInr: 0,
      baselineSpendInr: Math.round(baselineSpend),
      optimizedSpendInr: Math.round(optSpend),
      actualRevenueInr: 0,
      baselineRevenueInr: Math.round(baseRev),
      optimizedRevenueInr: Math.round(optRev),
    };
  });

  const totalBaselineRemainingInr = segmentRows.reduce((s, r) => s + r.remainingBaselineInr, 0);
  const totalOptimizedRemainingInr = segmentRows.reduce((s, r) => s + r.remainingOptimizedInr, 0);
  const totalBaselineRemainingRevenueInr = segmentRows.reduce(
    (s, r) => s + r.baselineProjectedRevenueInr,
    0
  );
  const totalOptimizedRemainingRevenueInr = segmentRows.reduce(
    (s, r) => s + r.optimizedProjectedRevenueInr,
    0
  );
  const capitalReallocatedInr = segmentRows
    .filter((r) => r.deltaInr > 0)
    .reduce((s, r) => s + r.deltaInr, 0);

  return {
    remainingMonths,
    monthlyAllocations,
    segmentRows,
    monthlyTrajectory,
    totalBaselineRemainingInr,
    totalOptimizedRemainingInr,
    totalBaselineRemainingRevenueInr,
    totalOptimizedRemainingRevenueInr,
    capitalReallocatedInr,
    maxSingleCycleShiftInr: Math.round(maxSingleCycleShiftInr),
    relaxedConstraintsNote,
  };
}
