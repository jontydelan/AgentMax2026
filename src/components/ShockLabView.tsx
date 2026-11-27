import { useState } from 'react';
import { ArrowRight, RefreshCw, RotateCcw, Zap } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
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
  CustomShock,
  ProductTier,
  ShockImpactResult,
  TIER_LABELS,
} from '../engine/types.ts';
import { formatInrCompact, formatInrExact, formatRoas, segmentKey } from '../engine/dataLoader.ts';
import { AnomalyRadarChart } from './AnomalyRadarChart.tsx';

interface ShockLabViewProps {
  cutoffDate: string;
  zScoreThreshold: number;
  shockConfig: CustomShock;
  onChangeShockConfig: (next: CustomShock) => void;
  shockImpact: ShockImpactResult | null;
  isSimulatingShock: boolean;
  onRunShockTest: (shock: CustomShock) => void;
  onApplyShockToWarRoom: (shock: CustomShock) => void;
  onClearActiveShock: () => void;
  activeWarRoomShock: CustomShock | null;
}

const SHOCK_TEMPLATES: {
  id: string;
  title: string;
  subtitle: string;
  shock: CustomShock;
}[] = [
  {
    id: 'search-bid-war',
    title: 'Competitor Search Bid War',
    subtitle: 'Paid Search · Premium Loans · +45% CAC (14d)',
    shock: {
      enabled: true,
      channel: 'Paid_Search',
      productTier: 'Premium_Loans',
      cacIncreasePct: 0.45,
      durationDays: 14,
      label: 'Competitor Search Bid War',
    },
  },
  {
    id: 'display-fatigue',
    title: 'Display Creative Fatigue',
    subtitle: 'Programmatic Display · Credit Cards · +55% CAC (14d)',
    shock: {
      enabled: true,
      channel: 'Programmatic_Display',
      productTier: 'Credit_Cards',
      cacIncreasePct: 0.55,
      durationDays: 14,
      label: 'Display Creative Fatigue',
    },
  },
  {
    id: 'social-cpm-surge',
    title: 'Paid Social CPM Surge',
    subtitle: 'Paid Social · Basic Savings · +50% CAC (10d)',
    shock: {
      enabled: true,
      channel: 'Paid_Social',
      productTier: 'Basic_Savings',
      cacIncreasePct: 0.5,
      durationDays: 10,
      label: 'Paid Social CPM Surge',
    },
  },
  {
    id: 'affiliate-drop',
    title: 'Affiliate Conversion Drop',
    subtitle: 'Affiliate Partners · Premium Loans · +60% CAC (14d)',
    shock: {
      enabled: true,
      channel: 'Affiliate_Partners',
      productTier: 'Premium_Loans',
      cacIncreasePct: 0.6,
      durationDays: 14,
      label: 'Affiliate Conversion Drop',
    },
  },
];

export function ShockLabView({
  cutoffDate,
  zScoreThreshold,
  shockConfig,
  onChangeShockConfig,
  shockImpact,
  isSimulatingShock,
  onRunShockTest,
  onApplyShockToWarRoom,
  onClearActiveShock,
  activeWarRoomShock,
}: ShockLabViewProps) {
  const [selectedRadarKey, setSelectedRadarKey] = useState<string>(
    segmentKey(shockConfig.channel, shockConfig.productTier)
  );

  const handleSelectTemplate = (tplShock: CustomShock) => {
    onChangeShockConfig(tplShock);
    setSelectedRadarKey(segmentKey(tplShock.channel, tplShock.productTier));
    onRunShockTest(tplShock);
  };

  const handleRunCustom = () => {
    const active: CustomShock = { ...shockConfig, enabled: true };
    setSelectedRadarKey(segmentKey(active.channel, active.productTier));
    onRunShockTest(active);
  };

  const radarKey = selectedRadarKey;

  return (
    <div className="space-y-6">
      {/* Purpose-Built Hero Header & Selling Point */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-widest text-amber-400">
            Resilience Stress-Testing
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-50 tracking-tight mt-1">
            Market Shock Injection &amp; Resultant Impact Lab
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-2xl">
            Inject sudden auction spikes or channel fatigue on top of live FY26 telemetry ({cutoffDate}) to quantify unmitigated financial exposure and verify how fast the War Room protects full-year ROAS.
          </p>
        </div>

        {activeWarRoomShock?.enabled && (
          <button
            type="button"
            onClick={onClearActiveShock}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-slate-700 bg-[#111827] hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Clear Live War Room Shock</span>
          </button>
        )}
      </div>

      {/* Shock Configuration Panel */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800">
          <h2 className="text-sm font-semibold text-slate-100">
            Configure Market Shock Scenario
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Launch a realistic one-click market disruption or customize channel, product tier, CAC severity, and duration
          </p>
        </div>

        {/* One-Click Market Disruption Templates */}
        <div className="p-5 border-b border-slate-800 bg-[#0F172A]/50">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-3">
            One-Click Stress-Test Presets
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {SHOCK_TEMPLATES.map((tpl) => {
              const isSelected =
                shockConfig.channel === tpl.shock.channel &&
                shockConfig.productTier === tpl.shock.productTier &&
                Math.abs(shockConfig.cacIncreasePct - tpl.shock.cacIncreasePct) < 0.01;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  disabled={isSimulatingShock}
                  onClick={() => handleSelectTemplate(tpl.shock)}
                  className={`text-left p-3.5 rounded-lg border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-red-950/35 border-red-700/80 text-slate-50'
                      : 'bg-[#111827] border-slate-800 hover:border-slate-700 text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold">{tpl.title}</span>
                    <Zap className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 font-mono">{tpl.subtitle}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Custom Shock Controls */}
        <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-4 items-end">
          <div className="lg:col-span-3">
            <label htmlFor="lab-channel" className="block text-xs font-medium text-slate-300 mb-1.5">
              Target Marketing Channel
            </label>
            <select
              id="lab-channel"
              value={shockConfig.channel}
              onChange={(e) =>
                onChangeShockConfig({ ...shockConfig, channel: e.target.value as Channel })
              }
              className="w-full text-xs bg-[#0B1120] border border-slate-700 rounded-md px-3 py-2 text-slate-100 focus:outline-none focus:border-teal-500"
            >
              {ALL_CHANNELS.map((ch) => (
                <option key={ch} value={ch}>
                  {CHANNEL_LABELS[ch]}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-3">
            <label htmlFor="lab-tier" className="block text-xs font-medium text-slate-300 mb-1.5">
              Target Product Tier
            </label>
            <select
              id="lab-tier"
              value={shockConfig.productTier}
              onChange={(e) =>
                onChangeShockConfig({ ...shockConfig, productTier: e.target.value as ProductTier })
              }
              className="w-full text-xs bg-[#0B1120] border border-slate-700 rounded-md px-3 py-2 text-slate-100 focus:outline-none focus:border-teal-500"
            >
              {ALL_TIERS.map((tier) => (
                <option key={tier} value={tier}>
                  {TIER_LABELS[tier]}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <label htmlFor="lab-severity" className="font-medium text-slate-300">
                CAC Spike
              </label>
              <span className="font-mono tabular-nums font-semibold text-red-400">
                +{Math.round(shockConfig.cacIncreasePct * 100)}%
              </span>
            </div>
            <input
              id="lab-severity"
              type="range"
              min={20}
              max={100}
              step={5}
              value={Math.round(shockConfig.cacIncreasePct * 100)}
              onChange={(e) =>
                onChangeShockConfig({
                  ...shockConfig,
                  cacIncreasePct: Number(e.target.value) / 100,
                })
              }
              className="w-full accent-red-500 cursor-pointer"
            />
          </div>

          <div className="lg:col-span-2">
            <label htmlFor="lab-duration" className="block text-xs font-medium text-slate-300 mb-1.5">
              Shock Duration
            </label>
            <select
              id="lab-duration"
              value={shockConfig.durationDays}
              onChange={(e) =>
                onChangeShockConfig({ ...shockConfig, durationDays: Number(e.target.value) })
              }
              className="w-full text-xs bg-[#0B1120] border border-slate-700 rounded-md px-3 py-2 text-slate-100 focus:outline-none focus:border-teal-500"
            >
              <option value={7}>7 Days (Acute Spike)</option>
              <option value={14}>14 Days (Sustained Shock)</option>
              <option value={21}>21 Days (Extended Fatigue)</option>
            </select>
          </div>

          <div className="lg:col-span-2">
            <button
              type="button"
              disabled={isSimulatingShock}
              onClick={handleRunCustom}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-red-600 hover:bg-red-500 disabled:bg-red-700/60 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {isSimulatingShock ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Zap className="w-3.5 h-3.5" />
              )}
              <span>{isSimulatingShock ? 'Simulating...' : 'Inject & Measure'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Resultant Impact Analysis */}
      {!shockImpact ? (
        <section className="bg-[#111827] border border-slate-800 rounded-xl p-10 text-center space-y-3">
          <p className="text-sm font-semibold text-slate-100">
            Select a Market Shock Preset or Click &ldquo;Inject &amp; Measure&rdquo;
          </p>
          <p className="text-xs text-slate-400 max-w-lg mx-auto leading-relaxed">
            The Shock Lab injects the synthetic CAC disruption over the trailing days ending {cutoffDate}, calculates exact statistical Z-score breaches, and measures how much revenue the autonomous War Room recovers.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => handleSelectTemplate(SHOCK_TEMPLATES[0].shock)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-teal-600 hover:bg-teal-500 text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>Run Sample: Competitor Search Bid War (+45% CAC)</span>
            </button>
          </div>
        </section>
      ) : (
        <div className="space-y-6">
          {/* 4-Column Resultant Impact Strip */}
          <section
            aria-label="Shock Resultant Impact KPIs"
            className="bg-[#111827] border border-slate-800 rounded-xl grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-800"
          >
            <div className="p-4">
              <div className="text-xs font-medium text-slate-400">Shocked Segment CAC &amp; Z-Score</div>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-red-400">
                  {formatInrExact(shockImpact.shockedCacInr)}
                </span>
                <span className="text-xs font-mono tabular-nums font-semibold text-red-400">
                  {shockImpact.shockedZScore >= 0 ? '+' : ''}
                  {shockImpact.shockedZScore.toFixed(1)}σ
                </span>
              </div>
              <div className="mt-1 text-[11px] text-slate-400 font-mono tabular-nums">
                Pre-Shock: {formatInrExact(shockImpact.preShockCacInr)} · Ceiling:{' '}
                {formatInrExact(shockImpact.hardCacCeilingInr)}
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs font-medium text-slate-400">Unmitigated Capital Exposure</div>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-amber-400">
                  {formatInrCompact(shockImpact.estimatedExposureInr)}
                </span>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  ROAS {formatRoas(shockImpact.shockedRoas)}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                Segment trim triggered:{' '}
                <span className="font-mono text-red-400 font-semibold">
                  {formatInrCompact(shockImpact.shockedSegmentTrimInr)}
                </span>
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs font-medium text-slate-400">War Room Capital Redeployed</div>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-slate-50">
                  {formatInrCompact(shockImpact.capitalRedeployedInr)}
                </span>
                <span className="text-xs font-mono tabular-nums text-teal-400">
                  Budget Conserved
                </span>
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                Rebalanced strictly within risk &amp; RBI guardrails
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs font-medium text-slate-400">Net Revenue Protected &amp; ROAS Lift</div>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-emerald-400">
                  {formatInrCompact(shockImpact.revenueRecoveredInr, true)}
                </span>
                <span className="text-xs font-mono tabular-nums font-semibold text-emerald-400">
                  {formatRoas(shockImpact.mitigatedFyRoas)}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-slate-400 font-mono tabular-nums">
                Unmitigated FY ROAS: {formatRoas(shockImpact.unmitigatedFyRoas)}
              </div>
            </div>
          </section>

          {/* 2-Column Resultant Impact Visuals */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
            {/* Left: Shocked Segment Anomaly Radar (7 cols) */}
            <div className="xl:col-span-7">
              <AnomalyRadarChart
                anomalies={shockImpact.shockedRun.anomalies}
                radarSeriesBySegment={shockImpact.shockedRun.radarSeriesBySegment}
                selectedSegmentKey={radarKey}
                onSelectSegmentKey={setSelectedRadarKey}
                zScoreThreshold={zScoreThreshold}
              />
            </div>

            {/* Right: Resultant Channel Rebalancing Shift Chart & Action Banner (5 cols) */}
            <section className="xl:col-span-5 bg-[#111827] border border-slate-800 rounded-xl flex flex-col h-full">
              <div className="px-4 py-3.5 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100">
                  Resultant Channel Rebalancing Impact
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Net capital pulled from shocked inventory &amp; redeployed to outperformers
                </p>
              </div>

              <div className="p-4 h-[250px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={shockImpact.channelShifts}
                    margin={{ top: 10, right: 12, left: 6, bottom: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                    <XAxis
                      dataKey="channelLabel"
                      tick={{ fontSize: 10, fill: '#94A3B8' }}
                      tickLine={false}
                      axisLine={{ stroke: '#334155' }}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: '#94A3B8', fontFamily: 'IBM Plex Mono' }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v: number) => `${v >= 0 ? '+' : ''}₹${(v / 1e5).toFixed(0)}L`}
                      width={60}
                    />
                    <ReferenceLine y={0} stroke="#475569" />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0F172A',
                        borderColor: '#334155',
                        borderRadius: '8px',
                        fontSize: '12px',
                        fontFamily: 'IBM Plex Mono',
                        color: '#F8FAFC',
                      }}
                      formatter={(value) => [formatInrCompact(Number(value ?? 0), true), 'Net Channel Shift']}
                    />
                    <Bar dataKey="netShiftInr" radius={[4, 4, 4, 4]} maxBarSize={36} isAnimationActive={false}>
                      {shockImpact.channelShifts.map((entry) => (
                        <Cell
                          key={entry.channel}
                          fill={entry.netShiftInr >= 0 ? '#2DD4BF' : '#F87171'}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              {/* Executive Synthesis + MCP Tool Chain Attribution + Escalate CTA */}
              <div className="mt-auto p-4 border-t border-slate-800 bg-[#0F172A]/60 space-y-3">
                {shockImpact.shockedRun.mcpSession && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                    <span className="text-teal-400 font-semibold">
                      {shockImpact.shockedRun.mcpSession.orchestrationMode === 'llm_tool_calling'
                        ? `LLM Agent (${shockImpact.shockedRun.mcpSession.orchestratorModel})`
                        : 'MCP Deterministic Supervisor'}
                    </span>
                    <span>
                      {shockImpact.shockedRun.mcpSession.toolCallCount} MCP calls ·{' '}
                      {shockImpact.shockedRun.mcpSession.totalDurationMs}ms
                    </span>
                  </div>
                )}
                <p className="text-xs text-slate-300 leading-relaxed">
                  {shockImpact.shockedRun.executiveNarrative}
                </p>
                <button
                  type="button"
                  onClick={() => onApplyShockToWarRoom(shockImpact.shock)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-teal-600 hover:bg-teal-500 text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
                >
                  <span>Escalate This Shock to War Room Plan</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
