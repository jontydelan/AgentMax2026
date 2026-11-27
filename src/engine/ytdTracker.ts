import {
  ALL_CHANNELS,
  ALL_TIERS,
  AnnualPlanRow,
  AnomalyFinding,
  AnomalySeverity,
  CHANNEL_LABELS,
  DailyMetricRow,
  MonthlySegmentPlanActual,
  TIER_LABELS,
  YtdEntityPerformance,
  YtdTrackingSummary,
} from './types.ts';
import { monthLabel, segmentKey } from './dataLoader.ts';

function worstSeverity(severities: AnomalySeverity[]): AnomalySeverity {
  if (severities.includes('critical')) return 'critical';
  if (severities.includes('warning')) return 'warning';
  return 'nominal';
}

function buildEntityRow(
  id: string,
  label: string,
  planSpend: number,
  actualSpend: number,
  planRev: number,
  actualRev: number,
  planConv: number,
  actualConv: number,
  relatedAnomalies: AnomalyFinding[],
  extra?: Pick<YtdEntityPerformance, 'channel' | 'productTier'>
): YtdEntityPerformance {
  const spendVariancePct = planSpend > 0 ? (actualSpend - planSpend) / planSpend : 0;
  const revenueVariancePct = planRev > 0 ? (actualRev - planRev) / planRev : 0;
  const ytdPlanCacInr = planConv > 0 ? planSpend / planConv : 0;
  const ytdActualCacInr = actualConv > 0 ? actualSpend / actualConv : 0;
  const ytdPlanRoas = planSpend > 0 ? planRev / planSpend : 0;
  const ytdActualRoas = actualSpend > 0 ? actualRev / actualSpend : 0;

  const flagged = relatedAnomalies.filter((a) => a.severity !== 'nominal');
  const estimatedInrAtRisk = flagged.reduce((s, a) => s + a.estimatedInrAtRisk, 0);

  return {
    id,
    label,
    ...extra,
    ytdPlanSpendInr: Math.round(planSpend),
    ytdActualSpendInr: Math.round(actualSpend),
    spendVariancePct: Number(spendVariancePct.toFixed(4)),
    ytdPlanRevenueInr: Math.round(planRev),
    ytdActualRevenueInr: Math.round(actualRev),
    revenueVariancePct: Number(revenueVariancePct.toFixed(4)),
    ytdPlanConversions: Math.round(planConv),
    ytdActualConversions: Math.round(actualConv),
    ytdPlanCacInr: Math.round(ytdPlanCacInr),
    ytdActualCacInr: Math.round(ytdActualCacInr),
    ytdPlanRoas: Number(ytdPlanRoas.toFixed(2)),
    ytdActualRoas: Number(ytdActualRoas.toFixed(2)),
    anomalySeverity: worstSeverity(relatedAnomalies.map((a) => a.severity)),
    anomalyCount: flagged.length,
    estimatedInrAtRisk: Math.round(estimatedInrAtRisk),
  };
}

/**
 * Deterministically computes prorated YTD Plan vs YTD Actual performance
 * by Channel, by Product Tier, by Segment, and full 12-month segment trajectory
 * for cumulative Annual Plan vs YTD Actuals tracking.
 */
export function computeYtdTrackingSummary(
  dailyMetrics: DailyMetricRow[],
  annualPlan: AnnualPlanRow[],
  anomalies: AnomalyFinding[],
  cutoffDate: string
): YtdTrackingSummary {
  const cutoffMonth = cutoffDate.slice(0, 7);
  const cutoffDay = Number(cutoffDate.slice(8, 10));
  const daysInCutoffMonth = new Date(
    Date.UTC(Number(cutoffDate.slice(0, 4)), Number(cutoffDate.slice(5, 7)), 0)
  ).getUTCDate();
  const monthProration = Math.min(1, cutoffDay / Math.max(1, daysInCutoffMonth));

  const ytdMetrics = dailyMetrics.filter((r) => r.date <= cutoffDate);

  const planFactor = (month: string): number => {
    if (month < cutoffMonth) return 1;
    if (month === cutoffMonth) return monthProration;
    return 0;
  };

  // Pre-aggregate YTD Plan and Actual per segment
  const segPlan = new Map<string, { spend: number; rev: number; conv: number }>();
  const segAct = new Map<string, { spend: number; rev: number; conv: number }>();

  // Pre-aggregate monthly actuals up to cutoffDate by month + segment
  const monthlyAct = new Map<string, { spend: number; rev: number; conv: number }>();

  let annualPlanSpendInr = 0;
  let annualPlanRevenueInr = 0;

  for (const p of annualPlan) {
    annualPlanSpendInr += p.planned_budget_inr;
    annualPlanRevenueInr += p.expected_revenue_inr;
    const f = planFactor(p.month);
    if (f <= 0) continue;
    const key = segmentKey(p.channel, p.product_tier);
    const cur = segPlan.get(key) ?? { spend: 0, rev: 0, conv: 0 };
    cur.spend += p.planned_budget_inr * f;
    cur.rev += p.expected_revenue_inr * f;
    cur.conv += p.expected_conversions * f;
    segPlan.set(key, cur);
  }

  for (const d of ytdMetrics) {
    const key = segmentKey(d.channel, d.product_tier);
    const cur = segAct.get(key) ?? { spend: 0, rev: 0, conv: 0 };
    cur.spend += d.spend_inr;
    cur.rev += d.revenue_inr;
    cur.conv += d.conversions;
    segAct.set(key, cur);

    const mKey = `${d.month}__${key}`;
    const mCur = monthlyAct.get(mKey) ?? { spend: 0, rev: 0, conv: 0 };
    mCur.spend += d.spend_inr;
    mCur.rev += d.revenue_inr;
    mCur.conv += d.conversions;
    monthlyAct.set(mKey, mCur);
  }

  // Full 12-month × 12-segment plan vs YTD actuals table for interactive cumulative line chart
  const monthlyBySegment: MonthlySegmentPlanActual[] = annualPlan
    .map((p) => {
      const key = segmentKey(p.channel, p.product_tier);
      const isYtd = p.month <= cutoffMonth;
      const isPartialMonth = p.month === cutoffMonth && monthProration < 0.99;
      const act = isYtd ? monthlyAct.get(`${p.month}__${key}`) : undefined;
      return {
        month: p.month,
        label: monthLabel(p.month),
        channel: p.channel,
        productTier: p.product_tier,
        isYtd,
        isPartialMonth,
        planSpendInr: Math.round(p.planned_budget_inr),
        actualSpendInr: isYtd ? Math.round(act?.spend ?? 0) : null,
        planRevenueInr: Math.round(p.expected_revenue_inr),
        actualRevenueInr: isYtd ? Math.round(act?.rev ?? 0) : null,
        planConversions: Math.round(p.expected_conversions),
        actualConversions: isYtd ? Math.round(act?.conv ?? 0) : null,
      };
    })
    .sort((a, b) => a.month.localeCompare(b.month));

  const bySegment: YtdEntityPerformance[] = [];
  for (const ch of ALL_CHANNELS) {
    for (const tier of ALL_TIERS) {
      const key = segmentKey(ch, tier);
      const pl = segPlan.get(key) ?? { spend: 0, rev: 0, conv: 0 };
      const ac = segAct.get(key) ?? { spend: 0, rev: 0, conv: 0 };
      const rel = anomalies.filter((a) => a.channel === ch && a.productTier === tier);
      bySegment.push(
        buildEntityRow(
          key,
          `${CHANNEL_LABELS[ch]} · ${TIER_LABELS[tier]}`,
          pl.spend,
          ac.spend,
          pl.rev,
          ac.rev,
          pl.conv,
          ac.conv,
          rel,
          { channel: ch, productTier: tier }
        )
      );
    }
  }

  const sevRank: Record<AnomalySeverity, number> = { critical: 0, warning: 1, nominal: 2 };
  bySegment.sort((a, b) => {
    if (sevRank[a.anomalySeverity] !== sevRank[b.anomalySeverity]) {
      return sevRank[a.anomalySeverity] - sevRank[b.anomalySeverity];
    }
    return a.revenueVariancePct - b.revenueVariancePct;
  });

  const byChannel: YtdEntityPerformance[] = ALL_CHANNELS.map((ch) => {
    const segs = bySegment.filter((s) => s.channel === ch);
    const rel = anomalies.filter((a) => a.channel === ch);
    return buildEntityRow(
      ch,
      CHANNEL_LABELS[ch],
      segs.reduce((s, r) => s + r.ytdPlanSpendInr, 0),
      segs.reduce((s, r) => s + r.ytdActualSpendInr, 0),
      segs.reduce((s, r) => s + r.ytdPlanRevenueInr, 0),
      segs.reduce((s, r) => s + r.ytdActualRevenueInr, 0),
      segs.reduce((s, r) => s + r.ytdPlanConversions, 0),
      segs.reduce((s, r) => s + r.ytdActualConversions, 0),
      rel,
      { channel: ch }
    );
  });

  const byProduct: YtdEntityPerformance[] = ALL_TIERS.map((tier) => {
    const segs = bySegment.filter((s) => s.productTier === tier);
    const rel = anomalies.filter((a) => a.productTier === tier);
    return buildEntityRow(
      tier,
      TIER_LABELS[tier],
      segs.reduce((s, r) => s + r.ytdPlanSpendInr, 0),
      segs.reduce((s, r) => s + r.ytdActualSpendInr, 0),
      segs.reduce((s, r) => s + r.ytdPlanRevenueInr, 0),
      segs.reduce((s, r) => s + r.ytdActualRevenueInr, 0),
      segs.reduce((s, r) => s + r.ytdPlanConversions, 0),
      segs.reduce((s, r) => s + r.ytdActualConversions, 0),
      rel,
      { productTier: tier }
    );
  });

  const totalPlanSpend = byChannel.reduce((s, c) => s + c.ytdPlanSpendInr, 0);
  const totalActSpend = byChannel.reduce((s, c) => s + c.ytdActualSpendInr, 0);
  const totalPlanRev = byChannel.reduce((s, c) => s + c.ytdPlanRevenueInr, 0);
  const totalActRev = byChannel.reduce((s, c) => s + c.ytdActualRevenueInr, 0);
  const totalPlanConv = byChannel.reduce((s, c) => s + c.ytdPlanConversions, 0);
  const totalActConv = byChannel.reduce((s, c) => s + c.ytdActualConversions, 0);

  return {
    cutoffDate,
    cutoffMonth,
    totals: {
      ytdPlanSpendInr: Math.round(totalPlanSpend),
      ytdActualSpendInr: Math.round(totalActSpend),
      spendVariancePct:
        totalPlanSpend > 0 ? Number(((totalActSpend - totalPlanSpend) / totalPlanSpend).toFixed(4)) : 0,
      ytdPlanRevenueInr: Math.round(totalPlanRev),
      ytdActualRevenueInr: Math.round(totalActRev),
      revenueVariancePct:
        totalPlanRev > 0 ? Number(((totalActRev - totalPlanRev) / totalPlanRev).toFixed(4)) : 0,
      ytdPlanRoas: totalPlanSpend > 0 ? Number((totalPlanRev / totalPlanSpend).toFixed(2)) : 0,
      ytdActualRoas: totalActSpend > 0 ? Number((totalActRev / totalActSpend).toFixed(2)) : 0,
      ytdPlanCacInr: totalPlanConv > 0 ? Math.round(totalPlanSpend / totalPlanConv) : 0,
      ytdActualCacInr: totalActConv > 0 ? Math.round(totalActSpend / totalActConv) : 0,
      ytdPlanConversions: Math.round(totalPlanConv),
      ytdActualConversions: Math.round(totalActConv),
      annualPlanSpendInr: Math.round(annualPlanSpendInr),
      annualPlanRevenueInr: Math.round(annualPlanRevenueInr),
    },
    byChannel,
    byProduct,
    bySegment,
    monthlyBySegment,
  };
}
