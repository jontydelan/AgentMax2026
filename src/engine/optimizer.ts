import {
  ALL_CHANNELS,
  ALL_TIERS,
  AnnualPlanRow,
  AnomalyFinding,
  Channel,
  DailyMetricRow,
  GuardrailOverrides,
  MonthlyTrajectoryPoint,
  OperationalConstraints,
  ProductTier,
  ScenarioParams,
  SegmentAllocationRow,
} from './types.ts';
import { monthLabel, segmentKey } from './dataLoader.ts';

interface SegmentCalibration {
  key: string;
  channel: Channel;
  productTier: ProductTier;
  effectiveRoas: number;
  beta: number; // diminishing returns elasticity (0 < beta < 1)
  alpha: number; // calibrated scale parameter so alpha * b_ref^beta = b_ref * effectiveRoas
  recentCac: number;
  priorityMultiplier: number;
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
 * from recent trailing telemetry (last 14 days up to cutoffDate) blended with
 * annual baseline expectations and attribution conservatism for Walled Gardens.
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

  // Group last 14 days up to cutoffDate
  const groupedRecent = new Map<string, DailyMetricRow[]>();
  for (const row of dailyMetrics) {
    if (row.date > cutoffDate) continue;
    const key = segmentKey(row.channel, row.product_tier);
    const list = groupedRecent.get(key);
    if (list) list.push(row);
    else groupedRecent.set(key, [row]);
  }

  // Average monthly planned budget per segment as calibration anchor
  const planSums = new Map<string, { budget: number; targetRoas: number; count: number }>();
  for (const row of annualPlan) {
    const key = segmentKey(row.channel, row.product_tier);
    const cur = planSums.get(key) ?? { budget: 0, targetRoas: 0, count: 0 };
    cur.budget += row.planned_budget_inr;
    cur.targetRoas += row.target_roas;
    cur.count += 1;
    planSums.set(key, cur);
  }

  const prioritySet = new Set<ProductTier>(priorityTiers);
  const calibrations = new Map<string, SegmentCalibration>();

  for (const channel of ALL_CHANNELS) {
    const attrRule = constraints.attribution_rules[channel];
    // Conservative discount for Walled Gardens / high view-through weight (Neuro-Symbolic governance)
    const attributionDiscount =
      attrRule.ecosystem === 'Walled_Garden'
        ? 1 - attrRule.view_through_weight * 0.25 - 0.03
        : 1 - attrRule.view_through_weight * 0.2;

    for (const productTier of ALL_TIERS) {
      const key = segmentKey(channel, productTier);
      const rows = (groupedRecent.get(key) ?? []).sort((a, b) => a.date.localeCompare(b.date));
      const recent14 = rows.slice(-14);
      const recentSpend = recent14.reduce((s, r) => s + r.spend_inr, 0);
      const recentRev = recent14.reduce((s, r) => s + r.revenue_inr, 0);
      const recentConv = recent14.reduce((s, r) => s + r.conversions, 0);

      const planInfo = planSums.get(key) ?? { budget: 1_500_000, targetRoas: 3.0, count: 1 };
      const avgMonthlyPlan = planInfo.budget / Math.max(1, planInfo.count);
      const targetRoas = planInfo.targetRoas / Math.max(1, planInfo.count);

      const observedRoas = recentSpend > 0 ? recentRev / recentSpend : targetRoas;
      const recentCac = recentConv > 0 ? recentSpend / recentConv : 0;

      // Blend 75% recent empirical performance + 25% annual structural prior
      const anomaly = anomalyMap.get(key);
      let effectiveRoas = (observedRoas * 0.75 + targetRoas * 0.25) * attributionDiscount;

      // Penalize efficiency further if segment is actively in critical CAC/ROAS breach
      if (anomaly?.severity === 'critical') {
        effectiveRoas *= 0.86;
      } else if (anomaly?.severity === 'warning') {
        effectiveRoas *= 0.94;
      }

      effectiveRoas = Math.max(0.6, effectiveRoas);

      // Priority tier boost for What-If strategic focus (e.g., "prioritize Premium Loans")
      let priorityMultiplier = 1.0;
      if (prioritySet.has(productTier)) {
        priorityMultiplier = 1.28;
      } else if (productTier === 'Premium_Loans') {
        priorityMultiplier = 1.03;
      }

      const beta = CHANNEL_ELASTICITY[channel];
      // Calibrate alpha so that at b = avgMonthlyPlan: alpha * b^beta = b * effectiveRoas
      const alpha = effectiveRoas * Math.pow(Math.max(1, avgMonthlyPlan), 1 - beta);

      calibrations.set(key, {
        key,
        channel,
        productTier,
        effectiveRoas,
        beta,
        alpha,
        recentCac,
        priorityMultiplier,
        anomalySeverity: anomaly?.severity ?? 'nominal',
      });
    }
  }

  return calibrations;
}

/**
 * Computes deterministic diminishing-returns revenue R(b) = alpha * b^beta
 * normalized smoothly around segment plan spend.
 */
function projectedRevenue(cal: SegmentCalibration, budgetInr: number): number {
  if (budgetInr <= 0) return 0;
  return cal.alpha * Math.pow(budgetInr, cal.beta);
}

/**
 * Marginal objective derivative d/db [priorityMultiplier * alpha * b^beta].
 */
function marginalValue(cal: SegmentCalibration, budgetInr: number): number {
  const safeB = Math.max(1, budgetInr);
  return cal.priorityMultiplier * cal.alpha * cal.beta * Math.pow(safeB, cal.beta - 1);
}

/**
 * Projects a vector of 12 segment budgets onto:
 *   1. Segment box bounds [lo_i, hi_i]
 *   2. Exact total monthly budget sum = targetTotal
 *   3. Channel-level floor (>= minChannelFloorPct * targetTotal) and ceiling (<= maxChannelShare_c * targetTotal)
 * Uses exact water-filling (bisection on Lagrangian multiplier lambda) for concave maximization.
 */
function solveMonthlyConvexAllocation(
  monthRows: AnnualPlanRow[],
  calibrations: Map<string, SegmentCalibration>,
  targetTotal: number,
  maxShiftPct: number,
  lockedChannels: Set<Channel>,
  channelMinFloorPct: number,
  channelMaxCaps: Record<Channel, number>
): { allocations: Map<string, number>; relaxedNote: string | null } {
  // Step 1: Compute per-segment box bounds [lo, hi]
  const items = monthRows.map((row) => {
    const key = segmentKey(row.channel, row.product_tier);
    const cal = calibrations.get(key)!;
    const isLocked = lockedChannels.has(row.channel);
    const lo = isLocked ? row.planned_budget_inr : row.planned_budget_inr * Math.max(0.05, 1 - maxShiftPct);
    const hi = isLocked ? row.planned_budget_inr : row.planned_budget_inr * (1 + maxShiftPct);
    return { row, key, cal, isLocked, lo, hi };
  });

  let relaxedNote: string | null = null;

  // Ensure box bounds are feasible for targetTotal (e.g. if user injected a large What-If delta)
  const sumLo = items.reduce((s, it) => s + it.lo, 0);
  const sumHi = items.reduce((s, it) => s + it.hi, 0);

  if (targetTotal > sumHi + 1) {
    const deficit = targetTotal - sumHi;
    const unlocked = items.filter((it) => !it.isLocked);
    const pool = unlocked.length > 0 ? unlocked : items;
    const poolSum = pool.reduce((s, it) => s + it.row.planned_budget_inr, 0);
    for (const it of pool) {
      it.hi += deficit * (it.row.planned_budget_inr / Math.max(1, poolSum)) * 1.35;
    }
    relaxedNote = `Relaxed upper shift cap on unlocked channels to absorb +₹${Math.round(deficit).toLocaleString('en-IN')} incremental capital.`;
  } else if (targetTotal < sumLo - 1) {
    const excess = sumLo - targetTotal;
    const unlocked = items.filter((it) => !it.isLocked);
    const pool = unlocked.length > 0 ? unlocked : items;
    const poolSum = pool.reduce((s, it) => s + it.row.planned_budget_inr, 0);
    for (const it of pool) {
      it.lo = Math.max(10_000, it.lo - excess * (it.row.planned_budget_inr / Math.max(1, poolSum)) * 1.35);
    }
    relaxedNote = `Relaxed lower shift floor on unlocked channels to accommodate budget reduction.`;
  }

  // Step 2: Water-filling KKT solver for unconstrained-by-channel concave maximization
  // At optimum, for every interior segment: priority * alpha * beta * b^(beta - 1) = lambda
  // => b(lambda) = clamp( (lambda / (priority * alpha * beta))^(1 / (beta - 1)), lo, hi )
  const evalSum = (lambda: number): number => {
    let total = 0;
    for (const it of items) {
      const denom = Math.max(1e-9, it.cal.priorityMultiplier * it.cal.alpha * it.cal.beta);
      const raw = Math.pow(lambda / denom, 1 / (it.cal.beta - 1));
      const clamped = Math.min(it.hi, Math.max(it.lo, raw));
      total += clamped;
    }
    return total;
  };

  let loLambda = 1e-6;
  let hiLambda = 1e4;
  // Bracket root cleanly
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
    const denom = Math.max(1e-9, it.cal.priorityMultiplier * it.cal.alpha * it.cal.beta);
    const raw = Math.pow(optLambda / denom, 1 / (it.cal.beta - 1));
    allocMap.set(it.key, Math.min(it.hi, Math.max(it.lo, raw)));
  }

  // Step 3: Enforce Channel-level floor (10%) and concentration ceiling (45% or custom cap)
  // via iterative feasible redistribution preserving total budget and segment bounds.
  for (let pass = 0; pass < 12; pass++) {
    let adjusted = false;

    for (const channel of ALL_CHANNELS) {
      const channelItems = items.filter((it) => it.row.channel === channel);
      const currentChannelSum = channelItems.reduce((s, it) => s + (allocMap.get(it.key) ?? 0), 0);
      const maxAllowed = channelMaxCaps[channel] * targetTotal;
      const minAllowed = channelMinFloorPct * targetTotal;

      if (currentChannelSum > maxAllowed + 1 && !lockedChannels.has(channel)) {
        const overflow = currentChannelSum - maxAllowed;
        // Trim proportionally within this channel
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
          // Redistribute actualTrim to other channels with headroom sorted by marginal value
          const candidates = items
            .filter((it) => it.row.channel !== channel && !lockedChannels.has(it.row.channel))
            .sort((a, b) => marginalValue(b.cal, allocMap.get(b.key) ?? 1) - marginalValue(a.cal, allocMap.get(a.key) ?? 1));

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
          // Fund from other channels with lowest marginal value above floor
          const donors = items
            .filter((it) => it.row.channel !== channel && !lockedChannels.has(it.row.channel))
            .sort((a, b) => marginalValue(a.cal, allocMap.get(a.key) ?? 1) - marginalValue(b.cal, allocMap.get(b.key) ?? 1));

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

  // Step 4: Final conservation polish so sum matches targetTotal to < ₹0.01
  const currentSum = items.reduce((s, it) => s + (allocMap.get(it.key) ?? 0), 0);
  const residual = targetTotal - currentSum;
  if (Math.abs(residual) > 0.01) {
    const unlocked = items.filter((it) => !it.isLocked);
    const targetPool = unlocked.length > 0 ? unlocked : items;
    const poolSum = targetPool.reduce((s, it) => s + (allocMap.get(it.key) ?? 0), 0);
    for (const it of targetPool) {
      const cur = allocMap.get(it.key) ?? 0;
      allocMap.set(it.key, Math.max(0, cur + residual * (cur / Math.max(1, poolSum))));
    }
  }

  return { allocations: allocMap, relaxedNote };
}

/**
 * Deterministic constrained budget optimizer across all remaining fiscal months.
 */
export function optimizeBudgetAllocation(
  dailyMetrics: DailyMetricRow[],
  annualPlan: AnnualPlanRow[],
  anomalies: AnomalyFinding[],
  constraints: OperationalConstraints,
  cutoffDate: string,
  overrides?: GuardrailOverrides,
  scenarioParams?: ScenarioParams | null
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
    Paid_Search: Math.min(defaultMaxConcentration, scenarioParams?.channelMaxShareCaps?.Paid_Search ?? defaultMaxConcentration),
    Programmatic_Display: Math.min(
      defaultMaxConcentration,
      scenarioParams?.channelMaxShareCaps?.Programmatic_Display ?? defaultMaxConcentration
    ),
    Paid_Social: Math.min(defaultMaxConcentration, scenarioParams?.channelMaxShareCaps?.Paid_Social ?? defaultMaxConcentration),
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

  // Determine how any What-If budget delta is distributed across target remaining months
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
      channelMaxCaps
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
        isLocked: lockedChannels.has(channel),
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
        baselineRevenueInr: Math.round(monthPlanRows.reduce((s, p) => s + p.expected_revenue_inr, 0)),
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
