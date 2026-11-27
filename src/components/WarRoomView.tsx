import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Lock,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Unlock,
  Zap,
} from 'lucide-react';
import {
  ALL_CHANNELS,
  CHANNEL_LABELS,
  Channel,
  CommittedPlanRecord,
  CustomShock,
  OptimizationResult,
  TIER_LABELS,
} from '../engine/types.ts';
import {
  formatInrCompact,
  formatInrExact,
  formatRoas,
  segmentKey,
} from '../engine/dataLoader.ts';
import { AnomalyRadarChart } from './AnomalyRadarChart.tsx';
import { BudgetTrajectoryChart } from './BudgetTrajectoryChart.tsx';
import { ReallocationMatrix } from './ReallocationMatrix.tsx';
import { AuditTraceView } from './AuditTraceView.tsx';

interface WarRoomViewProps {
  optimization: OptimizationResult;
  selectedSegmentKey: string;
  onSelectSegmentKey: (key: string) => void;
  isCommitted: boolean;
  isCommitting: boolean;
  onCommitPlan: (approverName: string, approvalNote: string) => void;
  auditLedger: CommittedPlanRecord[];
  onOpenBrainstorming: () => void;
  onOpenShockLab: () => void;
  // Inline War Room Guardrail Bounds
  maxShiftPct: number;
  onChangeMaxShiftPct: (val: number) => void;
  zScoreThreshold: number;
  onChangeZScoreThreshold: (val: number) => void;
  lockedChannels: Channel[];
  onToggleLockedChannel: (ch: Channel) => void;
  onResetGuardrails: () => void;
  activeShock: CustomShock | null;
  onClearActiveShock: () => void;
  isRunning: boolean;
}

export function WarRoomView({
  optimization,
  selectedSegmentKey,
  onSelectSegmentKey,
  isCommitted,
  isCommitting,
  onCommitPlan,
  auditLedger,
  onOpenBrainstorming,
  onOpenShockLab,
  maxShiftPct,
  onChangeMaxShiftPct,
  zScoreThreshold,
  onChangeZScoreThreshold,
  lockedChannels,
  onToggleLockedChannel,
  onResetGuardrails,
  activeShock,
  onClearActiveShock,
  isRunning,
}: WarRoomViewProps) {
  const [showGovernanceDrawer, setShowGovernanceDrawer] = useState(false);
  const [showGuardrails, setShowGuardrails] = useState(false);

  const { anomalies, kpis } = optimization;
  const activeDetections = anomalies.filter((a) => a.severity !== 'nominal');
  const watchlistSegments = anomalies
    .filter((a) => a.severity === 'nominal')
    .slice(0, Math.max(0, 4 - activeDetections.length));

  const topCuts = [...optimization.allocations]
    .filter((a) => a.deltaInr < -10_000)
    .sort((a, b) => a.deltaInr - b.deltaInr)
    .slice(0, 2);
  const topBoosts = [...optimization.allocations]
    .filter((a) => a.deltaInr > 10_000)
    .sort((a, b) => b.deltaInr - a.deltaInr)
    .slice(0, 2);

  return (
    <div className="space-y-6">
      {/* Purpose-Built Hero Header & Selling Point */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-widest text-teal-400">
            Autonomous Risk Mitigation
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-50 tracking-tight mt-1">
            Budget War Room &amp; Capital Rebalancing
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-2xl">
            Isolate recent CAC shocks, verify deterministic RBI &amp; contractual guardrails, and deploy CFO-governed reallocations to protect FY 2026 ROAS.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowGuardrails((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              showGuardrails
                ? 'border-teal-600 bg-teal-950/40 text-teal-300'
                : 'border-slate-700 bg-[#111827] hover:bg-slate-800 text-slate-200'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>
              Guardrail Bounds ({Math.round(maxShiftPct * 100)}% Cap · {zScoreThreshold.toFixed(1)}σ)
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenShockLab}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-slate-700 bg-[#111827] hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
          >
            <Zap className="w-3.5 h-3.5 text-amber-400" />
            <span>Shock Lab</span>
          </button>
        </div>
      </div>

      {/* Active Escalated Shock Banner (only when user escalated a shock from Shock Lab) */}
      {activeShock?.enabled && (
        <div className="bg-red-950/35 border border-red-800/70 rounded-xl px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 text-red-200">
            <Zap className="w-4 h-4 text-red-400 shrink-0" />
            <span>
              <strong className="text-red-300">Escalated Shock Lab Disruption Active:</strong>{' '}
              {CHANNEL_LABELS[activeShock.channel]} · {TIER_LABELS[activeShock.productTier]} (+
              {Math.round(activeShock.cacIncreasePct * 100)}% CAC over {activeShock.durationDays}d)
            </span>
          </div>
          <button
            type="button"
            onClick={onClearActiveShock}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-red-900/50 hover:bg-red-900 text-red-100 font-medium transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Clear Shock</span>
          </button>
        </div>
      )}

      {/* Collapsible Inline War Room Guardrail Bounds Bar */}
      {showGuardrails && (
        <section
          aria-label="War Room Guardrail Controls"
          className="bg-[#111827] border border-slate-800 rounded-xl p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-end"
        >
          <div className="lg:col-span-3">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <label htmlFor="wr-max-shift" className="font-medium text-slate-300">
                Max Reallocation Cap
              </label>
              <span className="font-mono tabular-nums font-semibold text-teal-400">
                ±{Math.round(maxShiftPct * 100)}%
              </span>
            </div>
            <input
              id="wr-max-shift"
              type="range"
              min={10}
              max={35}
              step={5}
              value={Math.round(maxShiftPct * 100)}
              disabled={isRunning}
              onChange={(e) => onChangeMaxShiftPct(Number(e.target.value) / 100)}
              className="w-full accent-teal-500 cursor-pointer"
            />
            <div className="flex justify-between text-[10px] font-mono text-slate-500 mt-1">
              <span>10%</span>
              <span>20% Policy</span>
              <span>35%</span>
            </div>
          </div>

          <div className="lg:col-span-3">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <label htmlFor="wr-zscore" className="font-medium text-slate-300">
                Z-Score Critical Trigger
              </label>
              <span className="font-mono tabular-nums font-semibold text-amber-400">
                {zScoreThreshold.toFixed(1)}σ
              </span>
            </div>
            <input
              id="wr-zscore"
              type="range"
              min={15}
              max={35}
              step={5}
              value={Math.round(zScoreThreshold * 10)}
              disabled={isRunning}
              onChange={(e) => onChangeZScoreThreshold(Number(e.target.value) / 10)}
              className="w-full accent-amber-500 cursor-pointer"
            />
            <div className="flex justify-between text-[10px] font-mono text-slate-500 mt-1">
              <span>1.5σ Strict</span>
              <span>2.5σ Std</span>
              <span>3.5σ Loose</span>
            </div>
          </div>

          <div className="lg:col-span-4">
            <div className="text-xs font-medium text-slate-300 mb-1.5">
              Contractually Locked Channels (0% Shift)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ALL_CHANNELS.map((ch) => {
                const locked = lockedChannels.includes(ch);
                return (
                  <button
                    key={ch}
                    type="button"
                    disabled={isRunning}
                    onClick={() => onToggleLockedChannel(ch)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
                      locked
                        ? 'bg-amber-950/40 border-amber-700/70 text-amber-300'
                        : 'bg-[#0B1120] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                    }`}
                  >
                    {locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3 opacity-60" />}
                    <span>{CHANNEL_LABELS[ch]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-2 flex justify-end">
            <button
              type="button"
              disabled={isRunning}
              onClick={onResetGuardrails}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-slate-300 text-xs font-medium transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Policy</span>
            </button>
          </div>
        </section>
      )}

      {/* Row 1: Recent Detections Feed (5 cols) + Statistical Anomaly Radar (7 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* Recent Detections Panel */}
        <section className="xl:col-span-5 bg-[#111827] border border-slate-800 rounded-xl flex flex-col h-full overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Recent Shock &amp; Risk Detections
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Rolling 14-day Z-score &amp; RBI ceiling audit through {optimization.cutoffDate}
              </p>
            </div>
            <span
              className={`font-mono tabular-nums text-xs font-semibold shrink-0 ${
                activeDetections.length > 0 ? 'text-red-400' : 'text-emerald-400'
              }`}
            >
              {activeDetections.length > 0
                ? `${activeDetections.length} active`
                : '0 breaches'}
            </span>
          </div>

          <div className="divide-y divide-slate-800/70 flex-1 overflow-y-auto max-h-[420px]">
            {activeDetections.map((item) => {
              const key = segmentKey(item.channel, item.productTier);
              const isSelected = key === selectedSegmentKey;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectSegmentKey(key)}
                  className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                    isSelected ? 'bg-teal-950/40' : 'hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          item.severity === 'critical' ? 'bg-red-400' : 'bg-amber-400'
                        }`}
                      />
                      <span className="text-xs font-semibold text-slate-100 truncate">
                        {CHANNEL_LABELS[item.channel]} · {TIER_LABELS[item.productTier]}
                      </span>
                    </div>
                    <span
                      className={`font-mono tabular-nums text-[11px] font-semibold shrink-0 ${
                        item.severity === 'critical' ? 'text-red-400' : 'text-amber-400'
                      }`}
                    >
                      {item.cacZScore >= 0 ? '+' : ''}
                      {item.cacZScore.toFixed(1)}σ
                    </span>
                  </div>

                  <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                    {item.rootCauseSummary}
                  </p>

                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums text-[11px] text-slate-400">
                    <span>
                      7d CAC:{' '}
                      <strong className={item.hardCacBreached ? 'text-red-400' : 'text-slate-100'}>
                        {formatInrExact(item.latestCac)}
                      </strong>
                    </span>
                    <span>
                      ROAS:{' '}
                      <strong className={item.hardRoasBreached ? 'text-red-400' : 'text-slate-100'}>
                        {formatRoas(item.latestRoas)}
                      </strong>
                    </span>
                    {item.estimatedInrAtRisk > 0 && (
                      <span className="text-red-400 font-semibold">
                        Risk: {formatInrCompact(item.estimatedInrAtRisk)}
                      </span>
                    )}
                    <span className="ml-auto text-slate-500">
                      {item.consecutiveBreachDays}d streak
                    </span>
                  </div>
                </button>
              );
            })}

            {watchlistSegments.length > 0 && (
              <div className="px-4 py-1.5 bg-[#0F172A] text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Monitored Watchlist (Nominal)
              </div>
            )}

            {watchlistSegments.map((item) => {
              const key = segmentKey(item.channel, item.productTier);
              const isSelected = key === selectedSegmentKey;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectSegmentKey(key)}
                  className={`w-full text-left px-4 py-2.5 transition-colors cursor-pointer ${
                    isSelected ? 'bg-teal-950/40' : 'hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                      <span className="text-xs font-medium text-slate-200 truncate">
                        {CHANNEL_LABELS[item.channel]} · {TIER_LABELS[item.productTier]}
                      </span>
                    </div>
                    <span className="font-mono tabular-nums text-[11px] text-emerald-400 shrink-0">
                      {item.cacZScore >= 0 ? '+' : ''}
                      {item.cacZScore.toFixed(1)}σ
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between font-mono tabular-nums text-[11px] text-slate-500">
                    <span>
                      7d CAC {formatInrExact(item.latestCac)} (Cap {formatInrExact(item.hardCacCeiling)})
                    </span>
                    <span>ROAS {formatRoas(item.latestRoas)}</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="px-4 py-2.5 border-t border-slate-800 bg-[#0F172A]/50 text-[11px] text-slate-400">
            Select any segment above to inspect its daily CAC control trajectory on the radar.
          </div>
        </section>

        {/* Anomaly Radar */}
        <div className="xl:col-span-7">
          <AnomalyRadarChart
            anomalies={optimization.anomalies}
            radarSeriesBySegment={optimization.radarSeriesBySegment}
            selectedSegmentKey={selectedSegmentKey}
            onSelectSegmentKey={onSelectSegmentKey}
            zScoreThreshold={optimization.appliedOverrides.zScoreCriticalThreshold}
          />
        </div>
      </div>

      {/* Row 2: Recommended Plan of Action & Quantified Impact */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-slate-400">
              <span className="font-semibold uppercase tracking-wider text-teal-400">
                Recommended Plan of Action &amp; Impact
              </span>
              <span className="text-slate-600">·</span>
              <span>
                {optimization.mcpSession?.orchestrationMode === 'llm_tool_calling'
                  ? `Python LangChain (${optimization.mcpSession.orchestratorModel}) · ${optimization.mcpSession.toolCallCount} Tool Calls`
                  : optimization.mcpSession
                    ? `${optimization.mcpSession.orchestratorModel} (${optimization.mcpSession.toolCallCount} Tool Calls)`
                    : 'Deterministic Neuro-Symbolic Engine'}
              </span>
              <span className="text-slate-600">·</span>
              <span className="text-emerald-400 font-semibold">
                {optimization.guardrailChecks.filter((g) => g.status === 'pass').length}/
                {optimization.guardrailChecks.length} Guardrails Nominal
              </span>
            </div>
            <p className="text-xs sm:text-[13px] text-slate-200 leading-relaxed mt-1.5 max-w-4xl">
              {optimization.executiveNarrative}
            </p>
          </div>

          <button
            type="button"
            onClick={onOpenBrainstorming}
            className="px-3.5 py-2 rounded-md border border-slate-700 bg-[#0F172A] hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Brainstorm Custom Scenarios
          </button>
        </div>

        {/* 4-Column Projected Impact Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-800 border-b border-slate-800 bg-[#0F172A]/40">
          <div className="p-4">
            <div className="text-xs font-medium text-slate-400">Capital Reallocated</div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-50">
              {formatInrCompact(kpis.capitalReallocatedInr)}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              Budget conserved across {optimization.remainingMonths.length} remaining months
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs font-medium text-slate-400">Projected FY26 ROAS Lift</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-xl font-bold font-mono tabular-nums text-slate-50">
                {formatRoas(kpis.optimizedProjectedFyRoas)}
              </span>
              <span className="text-xs font-mono tabular-nums font-semibold text-emerald-400">
                {kpis.roasLiftDelta >= 0 ? '+' : ''}
                {kpis.roasLiftDelta.toFixed(2)}x vs static ({formatRoas(kpis.baselineProjectedFyRoas)})
              </span>
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              Diminishing-returns KKT optimum
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs font-medium text-slate-400">Incremental FY26 Revenue</div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-400">
              {formatInrCompact(kpis.incrementalRevenueInr, true)}
            </div>
            <div className="mt-1 text-[11px] text-slate-400 font-mono tabular-nums">
              FY26 Total: {formatInrCompact(kpis.optimizedProjectedFyRevenueInr)}
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs font-medium text-slate-400">Top Rebalancing Moves</div>
            <div className="mt-1.5 space-y-1 text-[11px]">
              {topCuts[0] && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-300 truncate">
                    {CHANNEL_LABELS[topCuts[0].channel]} · {TIER_LABELS[topCuts[0].productTier]}
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-red-400 shrink-0">
                    {formatInrCompact(topCuts[0].deltaInr)}
                  </span>
                </div>
              )}
              {topBoosts[0] && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-300 truncate">
                    {CHANNEL_LABELS[topBoosts[0].channel]} · {TIER_LABELS[topBoosts[0].productTier]}
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-emerald-400 shrink-0">
                    {formatInrCompact(topBoosts[0].deltaInr, true)}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 12-Month Impact Trajectory embedded cleanly */}
        <div className="p-4">
          <BudgetTrajectoryChart
            trajectory={optimization.monthlyTrajectory}
            cutoffDate={optimization.cutoffDate}
          />
        </div>
      </section>

      {/* Row 3: Recommended Plan of Action Diff Matrix & Human-in-the-Loop Commit */}
      <ReallocationMatrix
        allocations={optimization.allocations}
        kpis={optimization.kpis}
        selectedSegmentKey={selectedSegmentKey}
        onSelectSegmentKey={onSelectSegmentKey}
        isCommitted={isCommitted}
        isCommitting={isCommitting}
        onCommitPlan={onCommitPlan}
      />

      {/* Row 4: Expandable Multi-Agent Reasoning, Guardrails & Audit Ledger */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowGovernanceDrawer((v) => !v)}
          className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2.5">
            {showGovernanceDrawer ? (
              <ChevronDown className="w-4 h-4 text-slate-400" />
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-400" />
            )}
            <ShieldCheck className="w-4 h-4 text-teal-400" />
            <div>
              <span className="text-xs font-semibold text-slate-100">
                Python LangChain Agent Trace, Risk Guardrails &amp; Executive Decision Ledger
              </span>
              <span className="text-xs text-slate-400 ml-2 hidden sm:inline">
                · {optimization.mcpSession?.toolCallCount ?? 0} tool calls ·{' '}
                {optimization.guardrailChecks.length} rules ·{' '}
                {auditLedger.length} committed approval{auditLedger.length === 1 ? '' : 's'}
              </span>
            </div>
          </div>
          <span className="text-xs font-medium text-teal-400 shrink-0">
            {showGovernanceDrawer ? 'Hide Audit Proof' : 'Inspect Audit Proof'}
          </span>
        </button>

        {showGovernanceDrawer && (
          <div className="p-5 border-t border-slate-800 bg-[#0B1120]/60">
            <AuditTraceView
              optimization={optimization}
              auditLedger={auditLedger}
              onGoToCommand={() => setShowGovernanceDrawer(false)}
            />
          </div>
        )}
      </section>
    </div>
  );
}
