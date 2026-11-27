import { useState } from 'react';
import { CheckCircle2, ShieldAlert, Lock, Search } from 'lucide-react';
import {
  CHANNEL_LABELS,
  KpiSummary,
  SegmentAllocationRow,
  TIER_LABELS,
} from '../engine/types.ts';
import { formatInrCompact, formatInrExact, formatPct, formatRoas } from '../engine/dataLoader.ts';

interface ReallocationMatrixProps {
  allocations: SegmentAllocationRow[];
  kpis: KpiSummary;
  selectedSegmentKey: string;
  onSelectSegmentKey: (key: string) => void;
  isCommitted: boolean;
  isCommitting: boolean;
  onCommitPlan: (approverName: string, approvalNote: string) => void;
}

type MatrixFilter = 'all' | 'anomalies' | 'shifted';

export function ReallocationMatrix({
  allocations,
  kpis,
  selectedSegmentKey,
  onSelectSegmentKey,
  isCommitted,
  isCommitting,
  onCommitPlan,
}: ReallocationMatrixProps) {
  const [filter, setFilter] = useState<MatrixFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [approverName, setApproverName] = useState('Ananya Deshmukh');
  const [approvalNote, setApprovalNote] = useState(
    'Approved post deterministic guardrail check & RBI compliance review.'
  );

  const filtered = allocations.filter((row) => {
    if (filter === 'anomalies' && row.anomalySeverity === 'nominal') return false;
    if (filter === 'shifted' && Math.abs(row.deltaInr) < 10_000) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const hay = `${CHANNEL_LABELS[row.channel]} ${TIER_LABELS[row.productTier]} ${row.complianceLevel}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const totalBase = allocations.reduce((s, r) => s + r.remainingBaselineInr, 0);
  const totalOpt = allocations.reduce((s, r) => s + r.remainingOptimizedInr, 0);
  const totalDelta = totalOpt - totalBase;

  return (
    <section className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
      {/* Header + Filter Controls */}
      <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            Remaining-Year Channel &amp; Tier Reallocation Matrix
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Click any row to inspect its daily CAC control radar · Right-aligned INR figures in tabular mono
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter channel or tier..."
              aria-label="Filter reallocation matrix"
              className="pl-8 pr-3 py-1.5 text-xs bg-[#0B1120] border border-slate-700 rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-teal-500 w-44"
            />
          </div>

          <div
            role="group"
            aria-label="Filter matrix rows"
            className="inline-flex items-center bg-[#0B1120] border border-slate-800 p-0.5 rounded-md text-[11px] font-medium"
          >
            {(['all', 'anomalies', 'shifted'] as MatrixFilter[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-2.5 py-1 rounded transition-colors cursor-pointer ${
                  filter === key
                    ? 'bg-slate-800 text-slate-50 ring-1 ring-slate-700'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {key === 'all' ? 'All 12' : key === 'anomalies' ? 'Breaches' : 'Reallocated'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* High-Density Financial Data Grid */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-800 bg-[#0F172A] text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <th scope="col" className="py-3 px-5">
                Channel &amp; Product Tier
              </th>
              <th scope="col" className="py-3 px-3">
                Governance / Status
              </th>
              <th scope="col" className="py-3 px-3 text-right">
                Recent CAC
              </th>
              <th scope="col" className="py-3 px-3 text-right">
                Static Remaining
              </th>
              <th scope="col" className="py-3 px-3 text-right">
                Optimized Plan
              </th>
              <th scope="col" className="py-3 px-3 text-right">
                Net Shift (₹)
              </th>
              <th scope="col" className="py-3 px-3 text-right">
                Shift %
              </th>
              <th scope="col" className="py-3 px-5 text-right">
                Projected ROAS
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70 text-xs">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-slate-400">
                  No channel-tier segments match the active filter.
                </td>
              </tr>
            ) : (
              filtered.map((row) => {
                const isSelected = row.key === selectedSegmentKey;
                const isCut = row.deltaInr < -1000;
                const isBoost = row.deltaInr > 1000;
                return (
                  <tr
                    key={row.key}
                    onClick={() => onSelectSegmentKey(row.key)}
                    className={`transition-colors cursor-pointer ${
                      isSelected ? 'bg-teal-950/35' : 'hover:bg-slate-800/50'
                    }`}
                  >
                    <td className="py-3 px-5">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-100">
                          {CHANNEL_LABELS[row.channel]}
                        </span>
                        <span className="text-slate-600">·</span>
                        <span className="text-slate-300">{TIER_LABELS[row.productTier]}</span>
                        {row.isLocked && (
                          <Lock
                            className="w-3 h-3 text-amber-400 shrink-0"
                            aria-label="Contractually locked channel"
                          />
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {row.ecosystem.replace('_', ' ')} · {row.complianceLevel.replace(/_/g, ' ')}
                      </div>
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
                            ? 'Critical Breach'
                            : row.anomalySeverity === 'warning'
                              ? 'Watch Alert'
                              : 'Nominal'}
                        </span>
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">
                      <span
                        className={
                          row.recentCacInr > row.targetCacInr * 1.15
                            ? 'text-red-400 font-semibold'
                            : 'text-slate-200'
                        }
                      >
                        {formatInrExact(row.recentCacInr)}
                      </span>
                      <div className="text-[10px] text-slate-500">
                        Tgt {formatInrExact(row.targetCacInr)}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-400">
                      {formatInrCompact(row.remainingBaselineInr)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-slate-100">
                      {formatInrCompact(row.remainingOptimizedInr)}
                    </td>
                    <td
                      className={`py-3 px-3 text-right font-mono tabular-nums font-semibold ${
                        isCut ? 'text-red-400' : isBoost ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {Math.abs(row.deltaInr) < 1000 ? '₹0' : formatInrCompact(row.deltaInr, true)}
                    </td>
                    <td
                      className={`py-3 px-3 text-right font-mono tabular-nums ${
                        isCut ? 'text-red-400' : isBoost ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {Math.abs(row.deltaPct) < 0.001 ? '0.0%' : formatPct(row.deltaPct, true, 1)}
                    </td>
                    <td className="py-3 px-5 text-right font-mono tabular-nums">
                      <span className="font-semibold text-slate-100">
                        {formatRoas(row.optimizedProjectedRoas)}
                      </span>
                      <span className="text-[10px] text-slate-500 ml-1">
                        (was {formatRoas(row.baselineProjectedRoas)})
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
          <tfoot>
            <tr className="border-t border-slate-800 bg-[#0F172A] font-semibold text-xs">
              <td colSpan={3} className="py-3 px-5 text-slate-300">
                Total Remaining-Year Envelope (12 Segments)
              </td>
              <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-400">
                {formatInrCompact(totalBase)}
              </td>
              <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-50">
                {formatInrCompact(totalOpt)}
              </td>
              <td className="py-3 px-3 text-right font-mono tabular-nums text-teal-300">
                {Math.abs(totalDelta) <= 500 ? '₹0 (Conserved)' : formatInrCompact(totalDelta, true)}
              </td>
              <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-500">
                —
              </td>
              <td className="py-3 px-5 text-right font-mono tabular-nums text-emerald-400">
                {formatRoas(kpis.optimizedProjectedFyRoas)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Human-in-the-Loop Governance Approval Bar */}
      <div className="px-5 py-4 bg-[#0F172A]/80 border-t border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          {isCommitted ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : kpis.requiresHumanApproval ? (
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
          )}
          <div className="text-xs">
            {isCommitted ? (
              <p className="font-semibold text-emerald-400">
                Reallocation Plan Committed to FY26 Active Ledger · Audited &amp; Timestamped
              </p>
            ) : kpis.requiresHumanApproval ? (
              <p className="font-semibold text-slate-100">
                CFO / VP Marketing Co-Sign Required — Shift Volume ({formatInrCompact(kpis.capitalReallocatedInr)}) Exceeds ₹15.00 L Autonomous Gate
              </p>
            ) : (
              <p className="font-semibold text-slate-100">
                Ready for Executive Commit — All Deterministic Risk &amp; RBI Guardrails Verified
              </p>
            )}
            <p className="text-slate-400 mt-0.5">
              Zero automated media spend changes occur without explicit human checkpoint approval.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!isCommitted && (
            <>
              <input
                type="text"
                value={approverName}
                onChange={(e) => setApproverName(e.target.value)}
                aria-label="Approver name"
                placeholder="Approver Name"
                className="text-xs bg-[#0B1120] border border-slate-700 rounded-md px-2.5 py-1.5 text-slate-100 placeholder:text-slate-500 w-36 focus:outline-none focus:border-teal-500"
              />
              <input
                type="text"
                value={approvalNote}
                onChange={(e) => setApprovalNote(e.target.value)}
                aria-label="Approval rationale note"
                placeholder="Approval note..."
                className="text-xs bg-[#0B1120] border border-slate-700 rounded-md px-2.5 py-1.5 text-slate-100 placeholder:text-slate-500 w-64 hidden 2xl:block focus:outline-none focus:border-teal-500"
              />
            </>
          )}
          <button
            type="button"
            disabled={isCommitted || isCommitting}
            onClick={() => onCommitPlan(approverName, approvalNote)}
            className={`px-4 py-2 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isCommitted
                ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-800 cursor-default'
                : 'bg-teal-600 hover:bg-teal-500 text-slate-950 disabled:opacity-60'
            }`}
          >
            {isCommitted
              ? 'Committed to Active Plan'
              : isCommitting
                ? 'Committing...'
                : 'Approve & Commit Reallocation'}
          </button>
        </div>
      </div>
    </section>
  );
}
