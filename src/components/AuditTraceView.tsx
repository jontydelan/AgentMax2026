import { useCallback, useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Cpu,
  Terminal,
  Download,
  FileSpreadsheet,
} from 'lucide-react';
import {
  CommittedPlanRecord,
  OptimizationResult,
} from '../engine/types.ts';
import { formatInrCompact, formatRoas } from '../engine/dataLoader.ts';

interface AuditTraceViewProps {
  optimization: OptimizationResult;
  auditLedger: CommittedPlanRecord[];
  onGoToCommand: () => void;
}

export function AuditTraceView({
  optimization,
  auditLedger,
  onGoToCommand,
}: AuditTraceViewProps) {
  const [expandedStep, setExpandedStep] = useState<number | null>(2);
  const [expandedMcpCallId, setExpandedMcpCallId] = useState<string | null>(
    optimization.mcpSession?.toolCalls[0]?.callId ?? null
  );
  const [llmLogCount, setLlmLogCount] = useState<number | null>(null);
  const [isDownloadingCsv, setIsDownloadingCsv] = useState<boolean>(false);
  const [csvDownloadError, setCsvDownloadError] = useState<string | null>(null);

  const mcpSession = optimization.mcpSession;

  const refreshLogSummary = useCallback(async () => {
    try {
      const res = await fetch('/api/logs/llm-calls/summary', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { rowCount?: number };
      if (typeof data.rowCount === 'number') {
        setLlmLogCount(data.rowCount);
      }
    } catch {
      // ignore transient summary fetch failure
    }
  }, []);

  useEffect(() => {
    refreshLogSummary();
  }, [optimization.runId, refreshLogSummary]);

  const handleDownloadLlmLogCsv = async () => {
    try {
      setIsDownloadingCsv(true);
      setCsvDownloadError(null);
      const res = await fetch('/api/logs/llm-calls.csv', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`CSV download failed (${res.status})`);
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'finedge_llm_api_calls.csv';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      refreshLogSummary();
    } catch (err) {
      setCsvDownloadError(
        err instanceof Error ? err.message : 'Unable to download LLM API call log.'
      );
    } finally {
      setIsDownloadingCsv(false);
    }
  };

  const narrativeLabel =
    optimization.narrativeSource === 'openai'
      ? `OpenAI ${mcpSession?.orchestratorModel ?? 'gpt-4o-mini'}`
      : optimization.narrativeSource === 'groq'
        ? `Groq ${mcpSession?.orchestratorModel ?? 'openai/gpt-oss-120b'}`
        : 'Deterministic Engine';

  return (
    <div className="space-y-5">
      {/* Audited Outbound LLM API Call Log Export Strip */}
      <section
        aria-label="LLM API Call Audit Log Export"
        className="bg-[#111827] border border-slate-800 rounded-lg px-4 py-3.5 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-md bg-teal-950/70 border border-teal-800/70 flex items-center justify-center shrink-0">
            <FileSpreadsheet className="w-4 h-4 text-teal-400" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100">
              LLM API Call Audit Log (CSV)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Every outbound OpenAI / Groq LLM request is automatically recorded with{' '}
              <span className="font-mono text-slate-300">
                date, time, api_type, model, input, output
              </span>
              {llmLogCount !== null && (
                <>
                  {' '}
                  ·{' '}
                  <span className="font-mono tabular-nums text-teal-300 font-semibold">
                    {llmLogCount} {llmLogCount === 1 ? 'call' : 'calls'} logged
                  </span>
                </>
              )}
            </p>
            {csvDownloadError && (
              <p className="text-xs text-red-400 mt-1">{csvDownloadError}</p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={handleDownloadLlmLogCsv}
          disabled={isDownloadingCsv}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-60 text-slate-950 text-xs font-semibold transition-colors cursor-pointer shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{isDownloadingCsv ? 'Exporting CSV...' : 'Download LLM Call Log (CSV)'}</span>
        </button>
      </section>

      {/* Section 0: Live Model Context Protocol (MCP) Agent & Tool Execution */}
      {mcpSession && (
        <section
          aria-label="MCP Agent Tool-Calling Session"
          className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden"
        >
          <div className="px-4 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Cpu className="w-4 h-4 text-teal-400 shrink-0" />
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Python + LangChain Agentic Computation Layer
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Service <span className="font-mono text-slate-200">{mcpSession.serverName}</span> ·{' '}
                  <span className="font-mono text-slate-300">{mcpSession.protocolVersion}</span> ·{' '}
                  Orchestrator:{' '}
                  <span className="font-mono text-teal-300">{mcpSession.orchestratorModel}</span>
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 font-mono tabular-nums text-xs">
              <span
                className={
                  mcpSession.orchestrationMode === 'llm_tool_calling'
                    ? 'text-teal-400 font-semibold'
                    : 'text-amber-400 font-semibold'
                }
              >
                {mcpSession.orchestrationMode === 'llm_tool_calling'
                  ? 'Live LLM Tool-Calling'
                  : 'LangChain Deterministic'}
              </span>
              <span className="text-slate-600">|</span>
              <span className="text-slate-300">{mcpSession.toolCallCount} calls</span>
              <span className="text-slate-500">{mcpSession.totalDurationMs}ms</span>
            </div>
          </div>

          {/* Registered Agent Tools Catalog */}
          <div className="px-4 py-2.5 bg-[#0F172A]/70 border-b border-slate-800 flex flex-wrap items-center gap-2 text-[11px]">
            <span className="font-semibold uppercase tracking-wider text-slate-500 mr-1">
              Agent Tools ({mcpSession.availableTools.length}):
            </span>
            {mcpSession.availableTools.map((t) => {
              const wasCalled = mcpSession.toolCalls.some((c) => c.toolName === t.name);
              return (
                <span
                  key={t.name}
                  title={t.description}
                  className={`font-mono px-2 py-0.5 rounded border ${
                    wasCalled
                      ? 'bg-teal-950/50 border-teal-800/80 text-teal-300'
                      : 'bg-[#0B1120] border-slate-800 text-slate-500'
                  }`}
                >
                  {t.name}
                </span>
              );
            })}
          </div>

          {/* Live MCP Tool Invocations */}
          <div className="divide-y divide-slate-800/70">
            {mcpSession.toolCalls.map((call) => {
              const isOpen = expandedMcpCallId === call.callId;
              return (
                <div key={call.callId}>
                  <button
                    type="button"
                    onClick={() => setExpandedMcpCallId(isOpen ? null : call.callId)}
                    className="w-full px-4 py-2.5 flex items-center justify-between gap-4 text-left hover:bg-slate-800/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {isOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                      <span className="font-mono text-xs text-slate-500 w-5">
                        #{call.step}
                      </span>
                      <Terminal className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-semibold text-slate-100 truncate">
                          {call.toolName}()
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {Object.entries(call.resultSummary)
                            .slice(0, 3)
                            .map(([k, v]) => `${k}: ${String(v)}`)
                            .join(' · ')}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums text-[11px]">
                      <span
                        className={
                          call.initiatedBy === 'llm_agent'
                            ? 'text-teal-300 font-medium'
                            : 'text-slate-400'
                        }
                      >
                        {call.initiatedBy === 'llm_agent' ? 'LangChain LLM' : 'LangChain Supervisor'}
                      </span>
                      <span className="text-slate-500">{call.durationMs}ms</span>
                      <span
                        className={
                          call.status === 'error'
                            ? 'text-red-400 font-semibold'
                            : call.status === 'warning'
                              ? 'text-amber-400 font-semibold'
                              : 'text-emerald-400 font-semibold'
                        }
                      >
                        {call.status.toUpperCase()}
                      </span>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="px-11 pb-4 pt-2 space-y-3 bg-[#0F172A]/60 border-t border-slate-800/80">
                      {call.agentReasoning && (
                        <div className="text-xs text-slate-300 bg-[#0B1120] border border-slate-800 rounded-md px-3 py-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-teal-400 mr-2">
                            Agent Reasoning:
                          </span>
                          {call.agentReasoning}
                        </div>
                      )}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                            Tool Input Payload
                          </div>
                          <pre className="bg-[#0B1120] border border-slate-800 rounded-md p-2.5 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-44">
                            {JSON.stringify(call.arguments, null, 2)}
                          </pre>
                        </div>
                        <div>
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                            Verified Python Tool Output
                          </div>
                          <dl className="bg-[#0B1120] border border-slate-800 rounded-md divide-y divide-slate-800/80 text-xs">
                            {Object.entries(call.resultSummary).map(([k, v]) => (
                              <div
                                key={k}
                                className="px-3 py-1.5 flex items-center justify-between gap-3"
                              >
                                <dt className="text-slate-400 font-mono text-[11px]">{k}</dt>
                                <dd className="font-mono tabular-nums text-slate-100 font-medium">
                                  {String(v)}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Section 1: Multi-Agent Execution Trace */}
      <section className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Neuro-Symbolic Multi-Agent Execution Trace
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Run ID <span className="font-mono text-slate-200">{optimization.runId}</span> · Cutoff{' '}
              <span className="font-mono text-slate-200">{optimization.cutoffDate}</span> · Zero LLM financial arithmetic
            </p>
          </div>
          <span className="text-xs font-mono text-slate-400">
            Narrative: {narrativeLabel}
          </span>
        </div>

        {/* Visual 5-Node Pipeline Flow */}
        <div className="px-4 py-3 bg-[#0F172A]/70 border-b border-slate-800 flex flex-wrap items-center gap-2 text-xs">
          {optimization.trace.map((step, idx) => (
            <div key={step.stepNumber} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setExpandedStep(expandedStep === step.stepNumber ? null : step.stepNumber)
                }
                className={`px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors cursor-pointer ${
                  expandedStep === step.stepNumber
                    ? 'bg-teal-600 text-slate-950 border-teal-500 font-semibold'
                    : 'bg-[#0B1120] text-slate-300 border-slate-800 hover:border-slate-700'
                }`}
              >
                <span className="font-mono opacity-75 mr-1.5">{step.stepNumber}.</span>
                {step.agent}
              </button>
              {idx < optimization.trace.length - 1 && (
                <span className="text-slate-600 font-mono">→</span>
              )}
            </div>
          ))}
        </div>

        {/* Expandable Step Details */}
        <div className="divide-y divide-slate-800/70">
          {optimization.trace.map((step) => {
            const isOpen = expandedStep === step.stepNumber;
            return (
              <div key={step.stepNumber}>
                <button
                  type="button"
                  onClick={() => setExpandedStep(isOpen ? null : step.stepNumber)}
                  className="w-full px-4 py-3 flex items-center justify-between gap-4 text-left hover:bg-slate-800/40 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {isOpen ? (
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <span className="font-mono text-xs text-slate-500 w-5">0{step.stepNumber}</span>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-100">
                        {step.agent} — {step.action}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate mt-0.5">
                        {step.note}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-4 shrink-0 font-mono tabular-nums text-[11px]">
                    <span className="text-slate-500 hidden sm:inline">{step.toolName}()</span>
                    <span className="text-slate-500">{step.durationMs}ms</span>
                    <span
                      className={
                        step.status === 'warning'
                          ? 'text-amber-400 font-semibold'
                          : 'text-emerald-400 font-semibold'
                      }
                    >
                      {step.status === 'warning' ? 'FLAGGED' : 'VERIFIED'}
                    </span>
                  </div>
                </button>

                {isOpen && (
                  <div className="px-11 pb-4 pt-2 grid grid-cols-1 md:grid-cols-2 gap-4 bg-[#0F172A]/60 border-t border-slate-800/80">
                    <div>
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                        Tool Inputs ({step.toolName})
                      </div>
                      <dl className="bg-[#0B1120] border border-slate-800 rounded-md divide-y divide-slate-800/80 text-xs">
                        {Object.entries(step.inputSummary).map(([k, v]) => (
                          <div key={k} className="px-3 py-1.5 flex items-center justify-between gap-3">
                            <dt className="text-slate-400 font-mono text-[11px]">{k}</dt>
                            <dd className="font-mono tabular-nums text-slate-100 font-medium">
                              {String(v)}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                    <div>
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                        Deterministic Tool Outputs
                      </div>
                      <dl className="bg-[#0B1120] border border-slate-800 rounded-md divide-y divide-slate-800/80 text-xs">
                        {Object.entries(step.outputSummary).map(([k, v]) => (
                          <div key={k} className="px-3 py-1.5 flex items-center justify-between gap-3">
                            <dt className="text-slate-400 font-mono text-[11px]">{k}</dt>
                            <dd className="font-mono tabular-nums text-slate-100 font-medium">
                              {String(v)}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 2: Deterministic Operational Guardrails Matrix */}
      <section className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-800">
          <h2 className="text-sm font-semibold text-slate-100">
            Operational Guardrails &amp; RBI Compliance Verification
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Enforced deterministically against operational_constraints_v2_1523488b.json before UI proposal
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#0F172A] border-b border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th scope="col" className="py-2.5 px-4">
                  Governance Rule
                </th>
                <th scope="col" className="py-2.5 px-3">
                  Domain
                </th>
                <th scope="col" className="py-2.5 px-3 text-right">
                  Policy Bound
                </th>
                <th scope="col" className="py-2.5 px-3 text-right">
                  Observed
                </th>
                <th scope="col" className="py-2.5 px-3">
                  Status
                </th>
                <th scope="col" className="py-2.5 px-4">
                  Verification Detail
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {optimization.guardrailChecks.map((check) => (
                <tr key={check.id} className="hover:bg-slate-800/40">
                  <td className="py-2.5 px-4 font-semibold text-slate-100 whitespace-nowrap">
                    {check.rule}
                  </td>
                  <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">{check.category}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                    {check.limitDisplay}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-100 whitespace-nowrap">
                    {check.observedDisplay}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      {check.status === 'pass' ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                          <span className="text-emerald-400">Pass</span>
                        </>
                      ) : check.status === 'warning' ? (
                        <>
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                          <span className="text-amber-400">Review Gate</span>
                        </>
                      ) : (
                        <>
                          <XCircle className="w-3.5 h-3.5 text-red-400" />
                          <span className="text-red-400">Violation</span>
                        </>
                      )}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-slate-300">{check.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 3: Committed Decision Audit Ledger */}
      <section className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Executive Decision &amp; Approval Ledger
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Immutable record of human-approved reallocations and promoted what-if scenarios
            </p>
          </div>
          <span className="font-mono tabular-nums text-xs text-slate-400">
            {auditLedger.length} committed
          </span>
        </div>

        {auditLedger.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-xs font-semibold text-slate-200">No Reallocations Committed Yet</p>
            <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
              Approve the proposed reallocation matrix in the War Room or promote a brainstormed scenario to log an executive sign-off.
            </p>
            <button
              type="button"
              onClick={onGoToCommand}
              className="mt-3 px-3.5 py-1.5 rounded-md bg-teal-600 hover:bg-teal-500 text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
            >
              Review Proposed Plan
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#0F172A] border-b border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <th scope="col" className="py-2.5 px-4">
                    Commit ID &amp; Timestamp
                  </th>
                  <th scope="col" className="py-2.5 px-3">
                    Source &amp; Cutoff
                  </th>
                  <th scope="col" className="py-2.5 px-3">
                    Approver
                  </th>
                  <th scope="col" className="py-2.5 px-3 text-right">
                    Capital Shifted
                  </th>
                  <th scope="col" className="py-2.5 px-3 text-right">
                    Projected ROAS
                  </th>
                  <th scope="col" className="py-2.5 px-4 text-right">
                    Incremental Rev
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {auditLedger.map((entry) => (
                  <tr key={entry.commitId} className="hover:bg-slate-800/40">
                    <td className="py-2.5 px-4">
                      <div className="font-mono font-semibold text-slate-100">{entry.commitId}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {new Date(entry.committedAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-200">
                        {entry.source === 'promoted_scenario'
                          ? `Scenario: ${entry.scenarioName ?? 'Custom'}`
                          : 'Autonomous Optimization Cycle'}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        As of {entry.cutoffDate}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-100">{entry.approverName}</div>
                      <div className="text-[11px] text-slate-400">{entry.approverRole}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-100">
                      {formatInrCompact(entry.capitalReallocatedInr)}
                      {entry.exceededCfoThreshold && (
                        <div className="text-[10px] text-amber-400 font-sans">CFO Co-Signed</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-teal-300">
                      {formatRoas(entry.projectedRoasAfter)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-emerald-400">
                      {formatInrCompact(entry.incrementalRevenueInr, true)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
