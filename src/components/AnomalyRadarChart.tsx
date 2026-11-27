import {
  Area,
  ComposedChart,
  CartesianGrid,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AnomalyFinding,
  CHANNEL_LABELS,
  SegmentTimeSeriesPoint,
  TIER_LABELS,
} from '../engine/types.ts';
import { formatInrCompact, formatInrExact, segmentKey } from '../engine/dataLoader.ts';

interface AnomalyRadarChartProps {
  anomalies: AnomalyFinding[];
  radarSeriesBySegment: Record<string, SegmentTimeSeriesPoint[]>;
  selectedSegmentKey: string;
  onSelectSegmentKey: (key: string) => void;
  zScoreThreshold: number;
}

interface ChartPoint extends SegmentTimeSeriesPoint {
  shortDate: string;
  bandRange: [number, number];
}

export function AnomalyRadarChart({
  anomalies,
  radarSeriesBySegment,
  selectedSegmentKey,
  onSelectSegmentKey,
  zScoreThreshold,
}: AnomalyRadarChartProps) {
  const activeFinding =
    anomalies.find((a) => segmentKey(a.channel, a.productTier) === selectedSegmentKey) ??
    anomalies[0];

  const activeKey = activeFinding
    ? segmentKey(activeFinding.channel, activeFinding.productTier)
    : selectedSegmentKey;
  const rawSeries = radarSeriesBySegment[activeKey] ?? [];

  const chartData: ChartPoint[] = rawSeries.map((pt) => ({
    ...pt,
    shortDate: pt.date.slice(5),
    bandRange: [pt.lowerBandCac, pt.upperBandCac],
  }));

  const maxDataVal = Math.max(
    activeFinding?.hardCacCeiling ?? 0,
    ...chartData.map((d) => Math.max(d.cac, d.upperBandCac))
  );

  return (
    <section className="bg-[#111827] border border-slate-800 rounded-xl flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-100">
            Statistical Anomaly Radar (CAC Control Band)
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            14-day rolling baseline with ±{zScoreThreshold.toFixed(1)}σ control corridor &amp; RBI tier ceiling
          </p>
        </div>

        <div className="shrink-0">
          <label htmlFor="radar-segment-select" className="sr-only">
            Select channel and product tier segment
          </label>
          <select
            id="radar-segment-select"
            value={activeKey}
            onChange={(e) => onSelectSegmentKey(e.target.value)}
            className="text-xs font-medium bg-[#0B1120] border border-slate-700 rounded-md px-2.5 py-1.5 text-slate-200 focus:outline-none focus:border-teal-500 cursor-pointer max-w-[270px]"
          >
            {anomalies.map((a) => {
              const k = segmentKey(a.channel, a.productTier);
              const prefix =
                a.severity === 'critical'
                  ? '[CRITICAL] '
                  : a.severity === 'warning'
                    ? '[WARN] '
                    : '';
              return (
                <option key={k} value={k} className="bg-slate-900 text-slate-100">
                  {prefix}
                  {CHANNEL_LABELS[a.channel]} · {TIER_LABELS[a.productTier]} ({a.cacZScore >= 0 ? '+' : ''}
                  {a.cacZScore.toFixed(1)}σ)
                </option>
              );
            })}
          </select>
        </div>
      </div>

      {/* Active Segment Diagnostic Summary Strip */}
      {activeFinding && (
        <div className="px-4 py-2.5 bg-[#0F172A]/70 border-b border-slate-800 space-y-1 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  activeFinding.severity === 'critical'
                    ? 'bg-red-400'
                    : activeFinding.severity === 'warning'
                      ? 'bg-amber-400'
                      : 'bg-emerald-400'
                }`}
              />
              <span className="font-semibold text-slate-100">
                {CHANNEL_LABELS[activeFinding.channel]} · {TIER_LABELS[activeFinding.productTier]}
              </span>
            </div>
            <div className="flex items-center gap-4 font-mono tabular-nums text-[11px] shrink-0">
              <span className="text-slate-400">
                7d CAC:{' '}
                <strong
                  className={
                    activeFinding.hardCacBreached ? 'text-red-400' : 'text-slate-100'
                  }
                >
                  {formatInrExact(activeFinding.latestCac)}
                </strong>
              </span>
              <span className="text-slate-400">
                Ceiling:{' '}
                <strong className="text-slate-100">
                  {formatInrExact(activeFinding.hardCacCeiling)}
                </strong>
              </span>
              {activeFinding.estimatedInrAtRisk > 0 && (
                <span className="text-red-400 font-semibold">
                  At Risk: {formatInrCompact(activeFinding.estimatedInrAtRisk)}
                </span>
              )}
            </div>
          </div>
          <p className="text-[11px] text-slate-400 leading-snug">
            {activeFinding.rootCauseSummary}
          </p>
        </div>
      )}

      {/* Chart with explicit concrete height so ResponsiveContainer never collapses */}
      <div className="p-4 h-[300px] w-full">
        {chartData.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-slate-400">
            No telemetry available for the selected segment.
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chartData} margin={{ top: 10, right: 16, left: 6, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
              <XAxis
                dataKey="shortDate"
                tick={{ fontSize: 11, fill: '#94A3B8', fontFamily: 'IBM Plex Mono' }}
                tickLine={false}
                axisLine={{ stroke: '#334155' }}
                minTickGap={24}
              />
              <YAxis
                domain={[0, Math.ceil((maxDataVal * 1.15) / 500) * 500]}
                tick={{ fontSize: 11, fill: '#94A3B8', fontFamily: 'IBM Plex Mono' }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v: number) => `₹${v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v}`}
                width={56}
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
                labelStyle={{ color: '#94A3B8' }}
                formatter={(value, name) => {
                  const key = String(name ?? '');
                  if (key === 'bandRange' && Array.isArray(value)) {
                    return [
                      `${formatInrExact(Number(value[0]))} – ${formatInrExact(Number(value[1]))}`,
                      `±${zScoreThreshold.toFixed(1)}σ Band`,
                    ];
                  }
                  if (key === 'cac') return [formatInrExact(Number(value)), 'Actual Daily CAC'];
                  if (key === 'rollingMeanCac') return [formatInrExact(Number(value)), 'Rolling Baseline'];
                  return [String(value ?? ''), key];
                }}
                labelFormatter={(label) => `Date: 2026-${label}`}
              />
              <Area
                type="monotone"
                dataKey="bandRange"
                fill="#2DD4BF"
                fillOpacity={0.14}
                stroke="none"
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="rollingMeanCac"
                stroke="#64748B"
                strokeWidth={1.5}
                strokeDasharray="4 4"
                dot={false}
                isAnimationActive={false}
              />
              {activeFinding && (
                <ReferenceLine
                  y={activeFinding.hardCacCeiling}
                  stroke="#F87171"
                  strokeDasharray="6 3"
                  strokeWidth={1.5}
                  label={{
                    value: `Max CAC Ceiling ${formatInrExact(activeFinding.hardCacCeiling)}`,
                    position: 'insideTopRight',
                    fill: '#F87171',
                    fontSize: 10,
                    fontFamily: 'IBM Plex Mono',
                  }}
                />
              )}
              <Line
                type="monotone"
                dataKey="cac"
                stroke="#E2E8F0"
                strokeWidth={2}
                isAnimationActive={false}
                dot={(props: { cx?: number; cy?: number; payload?: ChartPoint }) => {
                  if (!props.payload?.isBreach || props.cx == null || props.cy == null) {
                    return <g key={`empty-${props.payload?.date}`} />;
                  }
                  return (
                    <circle
                      key={`breach-${props.payload.date}`}
                      cx={props.cx}
                      cy={props.cy}
                      r={3.5}
                      fill="#F87171"
                      stroke="#0B1120"
                      strokeWidth={1.2}
                    />
                  );
                }}
                activeDot={{ r: 4.5, fill: '#2DD4BF', stroke: '#0B1120', strokeWidth: 1.5 }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>

      {/* Clean inline legend */}
      <div className="mt-auto px-4 py-2.5 border-t border-slate-800 bg-[#0F172A]/40 flex flex-wrap items-center gap-5 text-[11px] text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-slate-200 inline-block" /> Actual Daily CAC
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 border-t border-dashed border-slate-500 inline-block" /> Rolling Baseline
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-2.5 bg-teal-400/20 border border-teal-400/40 inline-block rounded-xs" /> ±{zScoreThreshold.toFixed(1)}σ Normal Band
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-red-400 inline-block" /> Threshold Breach Day
        </span>
      </div>
    </section>
  );
}
