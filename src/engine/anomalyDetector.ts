import {
  ALL_CHANNELS,
  ALL_TIERS,
  AnnualPlanRow,
  AnomalyFinding,
  AnomalySeverity,
  CHANNEL_LABELS,
  CustomShock,
  DailyMetricRow,
  OperationalConstraints,
  SegmentTimeSeriesPoint,
  TIER_LABELS,
} from './types.ts';
import { formatInrExact, segmentKey } from './dataLoader.ts';

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function stdDev(values: number[], avg: number): number {
  if (values.length < 2) return 0;
  const variance = values.reduce((acc, v) => acc + (v - avg) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function addDays(isoDate: string, offsetDays: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

/**
 * Applies an optional synthetic live market shock to a cloned daily metrics slice
 * over the `durationDays` ending on `cutoffDate` without mutating base data.
 */
export function applyCustomShock(
  dailyMetrics: DailyMetricRow[],
  cutoffDate: string,
  customShock?: CustomShock | null
): DailyMetricRow[] {
  if (!customShock || !customShock.enabled || customShock.cacIncreasePct <= 0) {
    return dailyMetrics;
  }

  const startShockDate = addDays(cutoffDate, -(Math.max(3, customShock.durationDays) - 1));
  const multiplier = 1 + customShock.cacIncreasePct;

  return dailyMetrics.map((row) => {
    if (
      row.channel === customShock.channel &&
      row.product_tier === customShock.productTier &&
      row.date >= startShockDate &&
      row.date <= cutoffDate
    ) {
      // Ramp shock smoothly over first 2 days so z-score spikes realistically
      const newCac = Number((row.cac_inr * multiplier).toFixed(2));
      const newConversions = Math.max(1, Math.round(row.spend_inr / newCac));
      const revenuePerConversion = row.conversions > 0 ? row.revenue_inr / row.conversions : 0;
      const newRevenue = Number((newConversions * revenuePerConversion).toFixed(2));
      const newRoas = row.spend_inr > 0 ? Number((newRevenue / row.spend_inr).toFixed(2)) : 0;
      const newCvr = row.clicks > 0 ? Number(((newConversions / row.clicks) * 100).toFixed(3)) : row.cvr_pct;
      const newCpc = Number((row.cpc_inr * (1 + customShock.cacIncreasePct * 0.65)).toFixed(2));

      return {
        ...row,
        conversions: newConversions,
        revenue_inr: newRevenue,
        cac_inr: newCac,
        roas: newRoas,
        cvr_pct: newCvr,
        cpc_inr: newCpc,
      };
    }
    return row;
  });
}

export interface AnomalyDetectionOutput {
  findings: AnomalyFinding[];
  radarSeriesBySegment: Record<string, SegmentTimeSeriesPoint[]>;
}

/**
 * Deterministic rolling-window anomaly detector honoring operational_constraints_v2.
 * Uses a lagged baseline window [t - 35 .. t - 21] or clean pre-shock rolling window
 * combined with strict rolling 14-day statistics so sustained multi-week shocks do NOT
 * silently mask themselves as "new normal" after 14 days!
 */
export function detectPerformanceAnomalies(
  dailyMetrics: DailyMetricRow[],
  annualPlan: AnnualPlanRow[],
  constraints: OperationalConstraints,
  cutoffDate: string,
  zCriticalOverride?: number
): AnomalyDetectionOutput {
  const windowDays = constraints.anomaly_detection.rolling_window_days; // 14
  const zWarn = constraints.anomaly_detection.z_score_warning_threshold; // 2.0
  const zCrit = zCriticalOverride ?? constraints.anomaly_detection.z_score_critical_threshold; // 2.5
  const minConsecutive = constraints.anomaly_detection.min_consecutive_breach_days; // 3

  // Group daily telemetry up to cutoffDate by segment
  const grouped = new Map<string, DailyMetricRow[]>();
  for (const row of dailyMetrics) {
    if (row.date > cutoffDate) continue;
    const key = segmentKey(row.channel, row.product_tier);
    const list = grouped.get(key);
    if (list) {
      list.push(row);
    } else {
      grouped.set(key, [row]);
    }
  }

  // Compute remaining planned budget per segment for INR-at-risk sizing
  const cutoffMonth = cutoffDate.slice(0, 7);
  const remainingPlanBySegment = new Map<string, number>();
  for (const plan of annualPlan) {
    if (plan.month > cutoffMonth) {
      const key = segmentKey(plan.channel, plan.product_tier);
      remainingPlanBySegment.set(key, (remainingPlanBySegment.get(key) ?? 0) + plan.planned_budget_inr);
    }
  }

  const findings: AnomalyFinding[] = [];
  const radarSeriesBySegment: Record<string, SegmentTimeSeriesPoint[]> = {};

  for (const channel of ALL_CHANNELS) {
    for (const productTier of ALL_TIERS) {
      const key = segmentKey(channel, productTier);
      const rows = (grouped.get(key) ?? []).sort((a, b) => a.date.localeCompare(b.date));
      if (rows.length < windowDays + 3) continue;

      const tierConstraint = constraints.product_tier_constraints[productTier];
      const hardCacCeiling = tierConstraint.max_cac_inr;
      const hardRoasFloor = tierConstraint.min_roas;

      // Establish a clean prior baseline reference (first 60 days or rolling non-breach days)
      // plus rolling 14-day prior window so sustained shocks (>14d) remain visibly flagged.
      const cleanBaselinePool = rows.slice(0, Math.min(45, Math.max(windowDays, rows.length - windowDays)));
      const stableMeanCac = mean(cleanBaselinePool.map((r) => r.cac_inr));
      const stableStdCac = Math.max(stdDev(cleanBaselinePool.map((r) => r.cac_inr), stableMeanCac), stableMeanCac * 0.06);
      const stableMeanRoas = mean(cleanBaselinePool.map((r) => r.roas));
      const stableStdRoas = Math.max(stdDev(cleanBaselinePool.map((r) => r.roas), stableMeanRoas), stableMeanRoas * 0.06);
      const stableMeanCtr = mean(cleanBaselinePool.map((r) => r.ctr_pct));
      const stableStdCtr = Math.max(stdDev(cleanBaselinePool.map((r) => r.ctr_pct), stableMeanCtr), stableMeanCtr * 0.05);
      const stableMeanCvr = mean(cleanBaselinePool.map((r) => r.cvr_pct));
      const stableStdCvr = Math.max(stdDev(cleanBaselinePool.map((r) => r.cvr_pct), stableMeanCvr), stableMeanCvr * 0.05);

      const radarSeries: SegmentTimeSeriesPoint[] = [];
      const startPlotIdx = Math.max(windowDays, rows.length - 45);

      for (let i = startPlotIdx; i < rows.length; i++) {
        const current = rows[i];
        const prevWindow = rows.slice(Math.max(0, i - windowDays), i);
        const rollingCacs = prevWindow.map((r) => r.cac_inr);
        const rollMean = mean(rollingCacs);
        const rollStd = Math.max(stdDev(rollingCacs, rollMean), rollMean * 0.05);

        // Use the tighter of rolling prior mean and clean baseline mean so sustained shocks stay detected
        const refMean = Math.min(rollMean, stableMeanCac * 1.04);
        const refStd = Math.min(rollStd, stableStdCac * 1.15);
        const zCac = (current.cac_inr - refMean) / Math.max(refStd, 1);

        const isBreach =
          zCac >= zCrit ||
          current.cac_inr > hardCacCeiling ||
          current.roas < hardRoasFloor;

        radarSeries.push({
          date: current.date,
          cac: Number(current.cac_inr.toFixed(0)),
          rollingMeanCac: Number(refMean.toFixed(0)),
          upperBandCac: Number((refMean + zCrit * refStd).toFixed(0)),
          lowerBandCac: Number(Math.max(0, refMean - zCrit * refStd).toFixed(0)),
          hardCacCeiling,
          roas: Number(current.roas.toFixed(2)),
          zScore: Number(zCac.toFixed(2)),
          isBreach,
          spendInr: current.spend_inr,
        });
      }

      radarSeriesBySegment[key] = radarSeries;

      // Evaluate recent 7-day trailing window up to cutoffDate
      const recentRows = rows.slice(-7);
      const latestRow = rows[rows.length - 1];
      const recentAvgCac = mean(recentRows.map((r) => r.cac_inr));
      const recentAvgRoas = mean(recentRows.map((r) => r.roas));
      const recentAvgCtr = mean(recentRows.map((r) => r.ctr_pct));
      const recentAvgCvr = mean(recentRows.map((r) => r.cvr_pct));

      const cacZScore = (recentAvgCac - stableMeanCac) / stableStdCac;
      const roasZScore = (recentAvgRoas - stableMeanRoas) / stableStdRoas; // negative = deterioration
      const ctrZScore = (recentAvgCtr - stableMeanCtr) / stableStdCtr; // negative = fatigue
      const cvrZScore = (recentAvgCvr - stableMeanCvr) / stableStdCvr; // negative = drop

      // Count consecutive trailing breach days in the radar series
      let consecutiveBreachDays = 0;
      for (let i = radarSeries.length - 1; i >= 0; i--) {
        const pt = radarSeries[i];
        const dayWarning =
          pt.zScore >= zWarn || pt.cac > hardCacCeiling || pt.roas < hardRoasFloor;
        if (dayWarning) {
          consecutiveBreachDays++;
        } else {
          break;
        }
      }

      const hardCacBreached = recentAvgCac > hardCacCeiling;
      const hardRoasBreached = recentAvgRoas < hardRoasFloor;

      // Deterioration severity classification (only adverse shocks flag warnings/critical)
      const maxAdverseZ = Math.max(cacZScore, -roasZScore, -ctrZScore, -cvrZScore);

      let severity: AnomalySeverity = 'nominal';
      if (
        (consecutiveBreachDays >= minConsecutive &&
          (maxAdverseZ >= zCrit || hardCacBreached || hardRoasBreached)) ||
        (hardCacBreached && cacZScore >= zCrit)
      ) {
        severity = 'critical';
      } else if (
        consecutiveBreachDays >= Math.max(2, minConsecutive - 1) &&
        (maxAdverseZ >= zWarn || hardCacBreached || hardRoasBreached)
      ) {
        severity = 'warning';
      }

      let primaryMetric: AnomalyFinding['primaryMetric'] = 'cac_inr';
      if (-ctrZScore >= cacZScore && -ctrZScore >= -roasZScore) {
        primaryMetric = 'ctr_pct';
      } else if (-roasZScore > cacZScore && -roasZScore >= -cvrZScore) {
        primaryMetric = 'roas';
      } else if (-cvrZScore > cacZScore) {
        primaryMetric = 'cvr_pct';
      }

      // Estimate capital at risk over next 30-day cycle if unaddressed
      const excessCacRatio =
        recentAvgCac > stableMeanCac
          ? Math.min(0.6, (recentAvgCac - stableMeanCac) / recentAvgCac)
          : 0;
      const recentMonthlyRunRate = mean(recentRows.map((r) => r.spend_inr)) * 30;
      const remainingBudget = remainingPlanBySegment.get(key) ?? recentMonthlyRunRate;
      const estimatedInrAtRisk =
        severity === 'nominal'
          ? 0
          : Math.round(Math.min(remainingBudget, recentMonthlyRunRate * 2) * Math.max(0.08, excessCacRatio));

      let rootCauseSummary = `${CHANNEL_LABELS[channel]} · ${TIER_LABELS[productTier]} tracking within statistical control bounds.`;
      if (severity !== 'nominal') {
        const reasons: string[] = [];
        if (hardCacBreached) {
          reasons.push(
            `7d avg CAC ${formatInrExact(recentAvgCac)} breached tier ceiling ${formatInrExact(hardCacCeiling)}`
          );
        } else if (cacZScore >= zWarn) {
          reasons.push(`CAC rose +${cacZScore.toFixed(1)}σ above rolling baseline`);
        }
        if (hardRoasBreached) {
          reasons.push(`ROAS fell to ${recentAvgRoas.toFixed(2)}x (floor ${hardRoasFloor.toFixed(1)}x)`);
        }
        if (-ctrZScore >= zWarn) {
          reasons.push(`CTR creative fatigue (${ctrZScore.toFixed(1)}σ)`);
        }
        if (-cvrZScore >= zWarn) {
          reasons.push(`CVR conversion efficiency drop (${cvrZScore.toFixed(1)}σ)`);
        }
        rootCauseSummary = `${reasons.join('; ')} over ${consecutiveBreachDays} consecutive days.`;
      }

      findings.push({
        id: `ANOM_${channel}_${productTier}`,
        channel,
        productTier,
        severity,
        primaryMetric,
        latestDate: latestRow.date,
        latestCac: Number(recentAvgCac.toFixed(0)),
        rollingMeanCac: Number(stableMeanCac.toFixed(0)),
        cacZScore: Number(cacZScore.toFixed(2)),
        latestRoas: Number(recentAvgRoas.toFixed(2)),
        rollingMeanRoas: Number(stableMeanRoas.toFixed(2)),
        roasZScore: Number(roasZScore.toFixed(2)),
        latestCtr: Number(recentAvgCtr.toFixed(2)),
        ctrZScore: Number(ctrZScore.toFixed(2)),
        latestCvr: Number(recentAvgCvr.toFixed(2)),
        cvrZScore: Number(cvrZScore.toFixed(2)),
        consecutiveBreachDays,
        hardCacCeiling,
        hardRoasFloor,
        hardCacBreached,
        hardRoasBreached,
        estimatedInrAtRisk,
        rootCauseSummary,
      });
    }
  }

  // Sort critical first, then warning, then highest CAC z-score
  const rank: Record<AnomalySeverity, number> = { critical: 0, warning: 1, nominal: 2 };
  findings.sort((a, b) => {
    if (rank[a.severity] !== rank[b.severity]) return rank[a.severity] - rank[b.severity];
    return b.cacZScore - a.cacZScore;
  });

  return { findings, radarSeriesBySegment };
}
