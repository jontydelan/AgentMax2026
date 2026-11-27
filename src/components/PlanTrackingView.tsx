import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, ShieldAlert } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ALL_CHANNELS,
  ALL_TIERS,
  CHANNEL_LABELS,
  Channel,
  OptimizationResult,
  ProductTier,
  TIER_LABELS,
  YtdEntityPerformance,
} from '../engine/types.ts';
import {
  formatInrCompact,
  formatInrExact,
  formatPct,
  formatRoas,
  monthLabel,
  segmentKey,
} from '../engine/dataLoader.ts';

interface PlanTrackingViewProps {
  optimization: OptimizationResult;
  onOpenWarRoom: (focusSegmentKey?: string) => void;
  onOpenShockLab: () => void;
}

type LineMetric = 'revenue' | 'spend' | 'roas';
type TableScope = 'segment' | 'channel' | 'product' | 'flagged';

export function PlanTrackingView({
  optimization,
  onOpenWarRoom,
  onOpenShockLab,
}: PlanTrackingViewProps) {
  const [lineMetric, setLineMetric] = useState<LineMetric>('revenue');
  const [channelFilter, setChannelFilter] = useState<Channel | 'ALL'>('ALL');
  const [productFilter, setProductFilter] = useState<ProductTier | 'ALL'>('ALL');
  const [tableScope, setTableScope] = useState<TableScope>('segment');

  const { ytdPerformance, kpis, anomalies } = optimization;
  const detectedShocks = anomalies.filter((a) => a.severity === 'critical');
  const warningAnomalies = anomalies.filter((a) => a.severity === 'warning');
  const totalRiskCount = detectedShocks.length + warningAnomalies.length;
  const leadShock = detectedShocks[0] ?? warningAnomalies[0] ?? null;

  // Compute filtered cumulative Annual Plan (Jan..Dec) vs YTD Actuals (Jan..cutoffMonth) line series
  const { cumulativeSeries, filteredSummary } = useMemo(() => {
    const matching = ytdPerformance.monthlyBySegment.filter((row) => {
      if (channelFilter !== 'ALL' && row.channel !== channelFilter) return false;
      if (productFilter !== 'ALL' && row.productTier !== productFilter) return false;
      return true;
    });

    const months = Array.from(new Set(matching.map((m) => m.month))).sort();

    let cumPlanSpend = 0;
    let cumActualSpend = 0;
    let cumPlanRev = 0;
    let cumActualRev = 0;
    let ytdPlanSpend = 0;
    let ytdActualSpend = 0;
    let ytdPlanRev = 0;
    let ytdActualRev = 0;
    let ytdPlanConv = 0;
    let ytdActualConv = 0;

    // Prorate cutoff month for exact YTD Plan comparison
    const cutoffDay = Number(optimization.cutoffDate.slice(8, 10));
    const daysInCutoffMonth = new Date(
      Date.UTC(
        Number(optimization.cutoffDate.slice(0, 4)),
        Number(optimization.cutoffDate.slice(5, 7)),
        0
      )
    ).getUTCDate();
    const proration = Math.min(1, cutoffDay / Math.max(1, daysInCutoffMonth));

    const series = months.map((month) => {
      const mRows = matching.filter((r) => r.month === month);
      const isYtd = mRows.some((r) => r.isYtd);
      const isCutoff = month === ytdPerformance.cutoffMonth;

      const mPlanSpend = mRows.reduce((s, r) => s + r.planSpendInr, 0);
      const mPlanRev = mRows.reduce((s, r) => s + r.planRevenueInr, 0);
      const mPlanConv = mRows.reduce((s, r) => s + r.planConversions, 0);

      cumPlanSpend += mPlanSpend;
      cumPlanRev += mPlanRev;

      let actualPoint: number | null = null;
      if (isYtd) {
        const mActSpend = mRows.reduce((s, r) => s + (r.actualSpendInr ?? 0), 0);
        const mActRev = mRows.reduce((s, r) => s + (r.actualRevenueInr ?? 0), 0);
        const mActConv = mRows.reduce((s, r) => s + (r.actualConversions ?? 0), 0);

        cumActualSpend += mActSpend;
        cumActualRev += mActRev;

        const factor = isCutoff ? proration : 1;
        ytdPlanSpend += mPlanSpend * factor;
        ytdPlanRev += mPlanRev * factor;
        ytdPlanConv += mPlanConv * factor;
        ytdActualSpend += mActSpend;
        ytdActualRev += mActRev;
        ytdActualConv += mActConv;

        actualPoint =
          lineMetric === 'revenue'
            ? cumActualRev
            : lineMetric === 'spend'
              ? cumActualSpend
              : cumActualSpend > 0
                ? Number((cumActualRev / cumActualSpend).toFixed(2))
                : 0;
      }

      const planPoint =
        lineMetric === 'revenue'
          ? cumPlanRev
          : lineMetric === 'spend'
            ? cumPlanSpend
            : cumPlanSpend > 0
              ? Number((cumPlanRev / cumPlanSpend).toFixed(2))
              : 0;

      return {
        month,
        label: monthLabel(month),
        planValue: Math.round(planPoint * 100) / 100,
        actualValue: actualPoint !== null ? Math.round(actualPoint * 100) / 100 : null,
      };
    });

    const annualTarget =
      lineMetric === 'revenue'
        ? cumPlanRev
        : lineMetric === 'spend'
          ? cumPlanSpend
          : cumPlanSpend > 0
            ? cumPlanRev / cumPlanSpend
            : 0;

    return {
      cumulativeSeries: series,
      filteredSummary: {
        annualTargetSpend: cumPlanSpend,
        annualTargetRev: cumPlanRev,
        annualTarget,
        ytdPlanSpend,
        ytdActualSpend,
        spendVariancePct: ytdPlanSpend > 0 ? (ytdActualSpend - ytdPlanSpend) / ytdPlanSpend : 0,
        ytdPlanRev,
        ytdActualRev,
        revVariancePct: ytdPlanRev > 0 ? (ytdActualRev - ytdPlanRev) / ytdPlanRev : 0,
        ytdPlanRoas: ytdPlanSpend > 0 ? ytdPlanRev / ytdPlanSpend : 0,
        ytdActualRoas: ytdActualSpend > 0 ? ytdActualRev / ytdActualSpend : 0,
        ytdPlanCac: ytdPlanConv > 0 ? ytdPlanSpend / ytdPlanConv : 0,
        ytdActualCac: ytdActualConv > 0 ? ytdActualSpend / ytdActualConv : 0,
        annualCompletionPct:
          cumPlanRev > 0
            ? lineMetric === 'spend'
              ? ytdActualSpend / Math.max(1, cumPlanSpend)
              : ytdActualRev / cumPlanRev
            : 0,
      },
    };
  }, [ytdPerformance, channelFilter, productFilter, lineMetric, optimization.cutoffDate]);

  const tableRows: YtdEntityPerformance[] = useMemo(() => {
    const base =
      tableScope === 'channel'
        ? ytdPerformance.byChannel
        : tableScope === 'product'
          ? ytdPerformance.byProduct
          : tableScope === 'flagged'
            ? ytdPerformance.bySegment.filter((s) => s.anomalySeverity !== 'nominal')
            : ytdPerformance.bySegment;

    return base.filter((row) => {
      if (channelFilter !== 'ALL' && row.channel && row.channel !== channelFilter) return false;
      if (productFilter !== 'ALL' && row.productTier && row.productTier !== productFilter) return false;
      return true;
    });
  }, [ytdPerformance, tableScope, channelFilter, productFilter]);

  const cutoffMonthShort = monthLabel(ytdPerformance.cutoffMonth);

  const formatYAxis = (v: number): string => {
    if (lineMetric === 'roas') return `${v.toFixed(1)}x`;
    if (v >= 1e7) return `₹${(v / 1e7).toFixed(0)}Cr`;
    return `₹${(v / 1e5).toFixed(0)}L`;
  };

  const activeScopeLabel =
    channelFilter === 'ALL' && productFilter === 'ALL'
      ? 'Full Organization (All Channels & Products)'
      : `${channelFilter === 'ALL' ? 'All Channels' : CHANNEL_LABELS[channelFilter]} · ${
          productFilter === 'ALL' ? 'All Products' : TIER_LABELS[productFilter]
        }`;

  return (
    <div className="space-y-6">
      {/* Purpose-Built Hero Header & Selling Point */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-widest text-teal-400">
            Executive Plan Tracking
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-50 tracking-tight mt-1">
            Annual Plan Trajectory vs YTD Performance
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-2xl">
            Monitor cumulative progress against FinEdge&apos;s FY 2026 plan in real time and catch budget-draining channel anomalies before quarterly close.
          </p>
        </div>

        {/* Clean Relevant Filters */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label htmlFor="pt-channel-filter" className="sr-only">
            Filter by channel
          </label>
          <select
            id="pt-channel-filter"
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value as Channel | 'ALL')}
            className="text-xs bg-[#111827] border border-slate-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:border-teal-500 cursor-pointer"
          >
            <option value="ALL">All Channels</option>
            {ALL_CHANNELS.map((ch) => (
              <option key={ch} value={ch}>
                {CHANNEL_LABELS[ch]}
              </option>
            ))}
          </select>

          <label htmlFor="pt-product-filter" className="sr-only">
            Filter by product tier
          </label>
          <select
            id="pt-product-filter"
            value={productFilter}
            onChange={(e) => setProductFilter(e.target.value as ProductTier | 'ALL')}
            className="text-xs bg-[#111827] border border-slate-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:border-teal-500 cursor-pointer"
          >
            <option value="ALL">All Products</option>
            {ALL_TIERS.map((tier) => (
              <option key={tier} value={tier}>
                {TIER_LABELS[tier]}
              </option>
            ))}
          </select>

          {(channelFilter !== 'ALL' || productFilter !== 'ALL') && (
            <button
              type="button"
              onClick={() => {
                setChannelFilter('ALL');
                setProductFilter('ALL');
              }}
              className="text-xs text-slate-400 hover:text-slate-100 px-2.5 py-2 cursor-pointer"
            >
              Clear Filters
            </button>
          )}
        </div>
      </div>

      {/* Hero Cumulative Line Chart Card: Yearly Plan (Jan-Dec) vs YTD Actuals (Jan-Cutoff) */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              FY 2026 Cumulative Annual Plan vs YTD Actuals
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {activeScopeLabel} · Actuals recorded through{' '}
              <span className="font-mono text-slate-200">{optimization.cutoffDate}</span>
            </p>
          </div>

          <div
            role="group"
            aria-label="Tracking metric selector"
            className="inline-flex items-center bg-[#0B1120] border border-slate-800 p-1 rounded-lg text-xs font-medium shrink-0"
          >
            {(
              [
                ['revenue', 'Cumulative Revenue'],
                ['spend', 'Cumulative Spend'],
                ['roas', 'Cumulative ROAS'],
              ] as [LineMetric, string][]
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => setLineMetric(m)}
                className={`px-3 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  lineMetric === m
                    ? 'bg-slate-800 text-teal-300 ring-1 ring-slate-700'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* 4-Column Filtered KPI Ribbon attached cleanly to the Hero Line Chart */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-800 border-b border-slate-800 bg-[#0F172A]/60">
          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium text-slate-400">
              FY26 Annual Plan ({lineMetric === 'spend' ? 'Budget' : lineMetric === 'roas' ? 'Target ROAS' : 'Revenue'})
            </div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-50">
              {lineMetric === 'roas'
                ? formatRoas(filteredSummary.annualTarget)
                : formatInrCompact(filteredSummary.annualTarget)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400 font-mono tabular-nums">
              {lineMetric === 'roas'
                ? `Plan Spend ${formatInrCompact(filteredSummary.annualTargetSpend)}`
                : `${formatPct(filteredSummary.annualCompletionPct, false, 1)} achieved YTD`}
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium text-slate-400">YTD Actual Spend vs Plan</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-xl font-bold font-mono tabular-nums text-slate-50">
                {formatInrCompact(filteredSummary.ytdActualSpend)}
              </span>
              <span
                className={`text-xs font-mono tabular-nums font-semibold ${
                  Math.abs(filteredSummary.spendVariancePct) <= 0.05
                    ? 'text-emerald-400'
                    : 'text-amber-400'
                }`}
              >
                {formatPct(filteredSummary.spendVariancePct, true, 1)}
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400 font-mono tabular-nums">
              YTD Plan: {formatInrCompact(filteredSummary.ytdPlanSpend)}
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium text-slate-400">YTD Actual Revenue vs Plan</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-xl font-bold font-mono tabular-nums text-slate-50">
                {formatInrCompact(filteredSummary.ytdActualRev)}
              </span>
              <span
                className={`text-xs font-mono tabular-nums font-semibold ${
                  filteredSummary.revVariancePct >= 0 ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                {formatPct(filteredSummary.revVariancePct, true, 1)}
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400 font-mono tabular-nums">
              YTD Plan: {formatInrCompact(filteredSummary.ytdPlanRev)}
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium text-slate-400">YTD Blended ROAS &amp; CAC</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-xl font-bold font-mono tabular-nums text-slate-50">
                {formatRoas(filteredSummary.ytdActualRoas)}
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                (Plan {formatRoas(filteredSummary.ytdPlanRoas)})
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400 font-mono tabular-nums">
              CAC {formatInrExact(filteredSummary.ytdActualCac)} · Tgt {formatInrExact(filteredSummary.ytdPlanCac)}
            </div>
          </div>
        </div>

        {/* Full-Width 12-Month Cumulative Line Chart */}
        <div className="p-5 h-[340px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={cumulativeSeries} margin={{ top: 14, right: 24, left: 8, bottom: 6 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: '#94A3B8', fontFamily: 'IBM Plex Mono' }}
                tickLine={false}
                axisLine={{ stroke: '#334155' }}
              />
              <YAxis
                tick={{ fontSize: 11, fill: '#94A3B8', fontFamily: 'IBM Plex Mono' }}
                tickLine={false}
                axisLine={false}
                tickFormatter={formatYAxis}
                width={62}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0F172A',
                  borderColor: '#334155',
                  borderRadius: '8px',
                  fontSize: '12px',
                  fontFamily: 'IBM Plex Mono',
                  color: '#F8FAFC',
                }}
                formatter={(value, name) => {
                  if (value == null) return ['—', String(name ?? '')];
                  const num = Number(value);
                  const label =
                    String(name ?? '') === 'planValue'
                      ? 'Annual Plan Trajectory'
                      : 'YTD Actual Cumulative';
                  return [
                    lineMetric === 'roas' ? formatRoas(num) : formatInrCompact(num),
                    label,
                  ];
                }}
              />
              <ReferenceLine
                x={cutoffMonthShort}
                stroke="#475569"
                strokeDasharray="4 4"
                label={{
                  value: `YTD Cutoff (${cutoffMonthShort})`,
                  position: 'insideTopRight',
                  fill: '#94A3B8',
                  fontSize: 10,
                  fontFamily: 'IBM Plex Mono',
                }}
              />
              <Line
                type="monotone"
                dataKey="planValue"
                stroke="#64748B"
                strokeWidth={2}
                strokeDasharray="6 4"
                dot={{ r: 3, fill: '#64748B', strokeWidth: 0 }}
                activeDot={{ r: 5, fill: '#94A3B8' }}
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="actualValue"
                stroke="#2DD4BF"
                strokeWidth={2.75}
                connectNulls={false}
                dot={{ r: 4, fill: '#2DD4BF', stroke: '#0B1120', strokeWidth: 1.5 }}
                activeDot={{ r: 6, fill: '#5EEAD4', stroke: '#0B1120', strokeWidth: 2 }}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>

        {/* Clean Chart Legend Footer */}
        <div className="px-5 py-3 border-t border-slate-800 bg-[#0F172A]/40 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-6">
            <span className="inline-flex items-center gap-2">
              <span className="w-4 h-0.5 bg-teal-400 inline-block" /> YTD Actuals (Jan–{cutoffMonthShort})
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="w-4 h-0.5 border-t-2 border-dashed border-slate-500 inline-block" /> Full-Year FY26 Annual Plan (Jan–Dec)
            </span>
          </div>
          <span className="font-mono text-[11px] text-slate-500">
            12-Month Envelope: {formatInrCompact(kpis.totalAnnualBudgetInr)}
          </span>
        </div>
      </section>

      {/* Shock Detection & Mitigation Teaser Callout */}
      <section
        aria-label="Shock Detection Teaser"
        className={`rounded-xl border px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
          detectedShocks.length > 0
            ? 'bg-red-950/30 border-red-900/70'
            : warningAnomalies.length > 0
              ? 'bg-amber-950/25 border-amber-800/60'
              : 'bg-[#111827] border-slate-800'
        }`}
      >
        <div className="flex items-start gap-3.5 min-w-0">
          <div
            className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${
              detectedShocks.length > 0
                ? 'bg-red-500/15 text-red-400 ring-1 ring-red-500/30'
                : warningAnomalies.length > 0
                  ? 'bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/30'
                  : 'bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30'
            }`}
          >
            {detectedShocks.length > 0 ? (
              <ShieldAlert className="w-5 h-5" />
            ) : warningAnomalies.length > 0 ? (
              <AlertTriangle className="w-5 h-5" />
            ) : (
              <CheckCircle2 className="w-5 h-5" />
            )}
          </div>

          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-medium">
              <span
                className={`font-semibold uppercase tracking-wider ${
                  detectedShocks.length > 0
                    ? 'text-red-400'
                    : warningAnomalies.length > 0
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                }`}
              >
                {totalRiskCount > 0 ? 'Active Risk & Shock Detections' : 'All Segments Within Control Bounds'}
              </span>
              <span className="text-slate-600">·</span>
              <span className="font-mono tabular-nums text-slate-300">
                {detectedShocks.length} Critical Shock{detectedShocks.length === 1 ? '' : 's'} ·{' '}
                {warningAnomalies.length} Watch Alert{warningAnomalies.length === 1 ? '' : 's'}
              </span>
              {kpis.estimatedSavingsProtectedInr > 0 && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="font-mono tabular-nums font-semibold text-red-400">
                    {formatInrCompact(kpis.estimatedSavingsProtectedInr)} Capital at Risk
                  </span>
                </>
              )}
            </div>

            {leadShock ? (
              <p className="text-xs sm:text-sm text-slate-200 leading-relaxed">
                Latest YTD telemetry flagged{' '}
                <strong className="text-white">
                  {CHANNEL_LABELS[leadShock.channel]} · {TIER_LABELS[leadShock.productTier]}
                </strong>{' '}
                at{' '}
                <span className="font-mono tabular-nums font-semibold text-red-400">
                  {leadShock.cacZScore >= 0 ? '+' : ''}
                  {leadShock.cacZScore.toFixed(1)}σ
                </span>{' '}
                ({formatInrExact(leadShock.latestCac)} CAC vs {formatInrExact(leadShock.hardCacCeiling)}{' '}
                ceiling). Autonomous War Room mitigation can recover{' '}
                <span className="font-mono tabular-nums font-semibold text-teal-300">
                  {formatInrCompact(kpis.incrementalRevenueInr, true)}
                </span>{' '}
                in full-year revenue without increasing annual spend.
              </p>
            ) : (
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                Zero critical shocks detected through {optimization.cutoffDate}. You can still unlock{' '}
                <span className="font-mono tabular-nums font-semibold text-teal-300">
                  {formatInrCompact(kpis.incrementalRevenueInr, true)}
                </span>{' '}
                in efficiency lift in the War Room or stress-test hypothetical market shocks in Shock Lab.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() =>
              onOpenWarRoom(
                leadShock ? segmentKey(leadShock.channel, leadShock.productTier) : undefined
              )
            }
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-teal-600 hover:bg-teal-500 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
          >
            <span>
              {totalRiskCount > 0
                ? `Mitigate ${totalRiskCount} Risk${totalRiskCount === 1 ? '' : 's'} in War Room`
                : 'Open War Room'}
            </span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onOpenShockLab}
            className="px-3.5 py-2 rounded-md border border-slate-700 bg-[#0F172A] hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
          >
            Simulate Shock
          </button>
        </div>
      </section>

      {/* Plan vs YTD Breakdown Table (By Channel & Product Tier) */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Plan vs YTD Performance Breakdown
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Compare YTD Actuals vs Prorated Plan across channels and product lines · Click any row to inspect in War Room
            </p>
          </div>

          <div
            role="group"
            aria-label="Breakdown view granularity"
            className="inline-flex items-center bg-[#0B1120] border border-slate-800 p-1 rounded-lg text-[11px] font-medium"
          >
            {(
              [
                ['segment', 'Channel × Product (12)'],
                ['channel', 'By Channel (4)'],
                ['product', 'By Product (3)'],
                ['flagged', `At Risk (${totalRiskCount})`],
              ] as [TableScope, string][]
            ).map(([scope, label]) => (
              <button
                key={scope}
                type="button"
                onClick={() => setTableScope(scope)}
                className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  tableScope === scope
                    ? 'bg-slate-800 text-slate-50 ring-1 ring-slate-700'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#0F172A] border-b border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th scope="col" className="py-3 px-5">
                  Dimension
                </th>
                <th scope="col" className="py-3 px-3">
                  Risk Telemetry
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  YTD Plan Spend
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  YTD Actual Spend
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  YTD Plan Rev
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  YTD Actual Rev
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  Rev Variance
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  YTD CAC (Plan)
                </th>
                <th scope="col" className="py-3 px-5 text-right">
                  YTD ROAS (Plan)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {tableRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-400">
                    No rows match the active filter.
                  </td>
                </tr>
              ) : (
                tableRows.map((row) => {
                  const revPositive = row.revenueVariancePct >= 0;
                  const cacElevated = row.ytdActualCacInr > row.ytdPlanCacInr * 1.08;
                  return (
                    <tr
                      key={row.id}
                      onClick={() => {
                        if (row.channel && row.productTier) {
                          onOpenWarRoom(segmentKey(row.channel, row.productTier));
                        } else if (row.anomalySeverity !== 'nominal') {
                          onOpenWarRoom();
                        }
                      }}
                      className="hover:bg-slate-800/50 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-5 font-semibold text-slate-100 whitespace-nowrap">
                        {row.label}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium">
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              row.anomalySeverity === 'critical'
                                ? 'bg-red-400'
                                : row.anomalySeverity === 'warning'
                                  ? 'bg-amber-400'
                                  : 'bg-emerald-400'
                            }`}
                          />
                          <span
                            className={
                              row.anomalySeverity === 'critical'
                                ? 'text-red-400 font-semibold'
                                : row.anomalySeverity === 'warning'
                                  ? 'text-amber-400 font-semibold'
                                  : 'text-slate-400'
                            }
                          >
                            {row.anomalySeverity === 'critical'
                              ? `Shock (${formatInrCompact(row.estimatedInrAtRisk)} risk)`
                              : row.anomalySeverity === 'warning'
                                ? 'Watch Alert'
                                : 'On Track'}
                          </span>
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-400">
                        {formatInrCompact(row.ytdPlanSpendInr)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-100 font-medium">
                        {formatInrCompact(row.ytdActualSpendInr)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-400">
                        {formatInrCompact(row.ytdPlanRevenueInr)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-slate-100">
                        {formatInrCompact(row.ytdActualRevenueInr)}
                      </td>
                      <td
                        className={`py-3 px-3 text-right font-mono tabular-nums font-semibold ${
                          revPositive ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {formatPct(row.revenueVariancePct, true, 1)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        <span className={cacElevated ? 'text-red-400 font-semibold' : 'text-slate-200'}>
                          {formatInrExact(row.ytdActualCacInr)}
                        </span>
                        <span className="text-[10px] text-slate-500 ml-1">
                          ({formatInrExact(row.ytdPlanCacInr)})
                        </span>
                      </td>
                      <td className="py-3 px-5 text-right font-mono tabular-nums">
                        <span
                          className={`font-semibold ${
                            row.ytdActualRoas >= row.ytdPlanRoas
                              ? 'text-emerald-400'
                              : 'text-red-400'
                          }`}
                        >
                          {formatRoas(row.ytdActualRoas)}
                        </span>
                        <span className="text-[10px] text-slate-500 ml-1">
                          ({formatRoas(row.ytdPlanRoas)})
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
