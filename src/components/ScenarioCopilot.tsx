import { FormEvent, useState } from 'react';
import { Send, ArrowUpRight, CheckCircle2 } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CHANNEL_LABELS,
  OptimizationResult,
  ScenarioResult,
  TIER_LABELS,
} from '../engine/types.ts';
import { formatInrCompact, formatRoas } from '../engine/dataLoader.ts';

export interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  meta?: string;
}

interface ScenarioCopilotProps {
  activeOptimization: OptimizationResult;
  scenarios: ScenarioResult[];
  selectedScenarioId: string | null;
  onSelectScenarioId: (id: string) => void;
  chatHistory: ChatTurn[];
  isSimulating: boolean;
  onRunSimulation: (prompt: string) => void;
  onPromoteScenario: (scenario: ScenarioResult) => void;
  promotedScenarioId: string | null;
}

const EXECUTIVE_QUICK_PROMPTS = [
  'Affiliate Partners is underperforming — cut Affiliate by 20% and shift capital to Paid Social',
  'Add ₹50L to Q3 for Premium Loans and freeze Programmatic Display',
  'Cap Paid Search at 28% of spend and shift surplus to Paid Social',
  'Why did you cap Paid Search reduction at 20% instead of 40%?',
];

export function ScenarioCopilot({
  activeOptimization,
  scenarios,
  selectedScenarioId,
  onSelectScenarioId,
  chatHistory,
  isSimulating,
  onRunSimulation,
  onPromoteScenario,
  promotedScenarioId,
}: ScenarioCopilotProps) {
  const [inputValue, setInputValue] = useState('');

  const latestScenario =
    scenarios.find((s) => s.scenarioId === selectedScenarioId) ??
    scenarios[0] ??
    null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed || isSimulating) return;
    setInputValue('');
    onRunSimulation(trimmed);
  };

  const isPromoted =
    latestScenario !== null && promotedScenarioId === latestScenario.scenarioId;

  const simKpis = latestScenario?.simulatedOptimization.kpis;
  const baseKpis = activeOptimization.kpis;

  return (
    <div className="space-y-6">
      {/* Purpose-Built Hero Header & Selling Point */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-widest text-teal-400">
            Executive Strategy Sandbox
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-50 tracking-tight mt-1">
            Executive Brainstorming &amp; Natural-Language Rebalancing
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-2xl">
            Ask any budget reallocation hypothesis in plain English — orchestrated by our OpenAI / Groq LangChain agent, solved deterministically against FinEdge&apos;s {activeOptimization.cutoffDate} envelope, and scored for instant ROAS &amp; revenue impact without touching live spend.
          </p>
        </div>
      </div>

      {/* Saved Brainstorming Scenarios Switcher (visible once >= 1 scenario has been run) */}
      {scenarios.length > 0 && (
        <div className="bg-[#111827] border border-slate-800 rounded-xl px-4 py-2.5 flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
            Brainstormed Scenarios
          </span>
          {scenarios.map((scn) => {
            const active = latestScenario?.scenarioId === scn.scenarioId;
            return (
              <button
                key={scn.scenarioId}
                type="button"
                onClick={() => onSelectScenarioId(scn.scenarioId)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-teal-600 text-slate-950 font-semibold'
                    : 'bg-[#0B1120] border border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                {scn.params.scenarioName}
              </button>
            );
          })}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Column: Free-Form Executive Brainstorming Chat (5 cols) */}
        <section className="lg:col-span-5 bg-[#111827] border border-slate-800 rounded-xl flex flex-col h-[660px] overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-800">
            <h2 className="text-sm font-semibold text-slate-100">
              Executive Brainstorming Chat
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Multi-turn strategy copilot · Python + LangChain Agent &amp; Computation Tools
            </p>
          </div>

          {/* Quick Scenario Starters */}
          <div className="px-4 py-3 border-b border-slate-800 bg-[#0F172A]/60">
            <div className="text-[11px] font-medium text-slate-400 mb-2">
              Boardroom Scenario Starters
            </div>
            <div className="flex flex-wrap gap-1.5">
              {EXECUTIVE_QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={isSimulating}
                  onClick={() => onRunSimulation(q)}
                  className="text-left text-[11px] leading-snug px-2.5 py-1.5 rounded-md bg-[#0B1120] border border-slate-800 text-slate-300 hover:border-teal-600 hover:text-teal-300 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          {/* Chat Thread */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {chatHistory.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4">
                <p className="text-xs font-semibold text-slate-200">
                  Test Boardroom Scenarios Without Touching Live Spend
                </p>
                <p className="text-xs text-slate-400 mt-1.5 max-w-xs leading-relaxed">
                  Type any executive hypothesis — add or cut capital in Q3/Q4, freeze a contractual channel, cap channel concentration, or prioritize high-margin tiers — and inspect immediate ROAS and revenue performance on the right.
                </p>
              </div>
            ) : (
              chatHistory.map((turn) => (
                <div
                  key={turn.id}
                  className={`flex flex-col ${
                    turn.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div
                    className={`max-w-[92%] rounded-lg px-3.5 py-2.5 text-xs leading-relaxed ${
                      turn.role === 'user'
                        ? 'bg-teal-600 text-slate-950 font-medium'
                        : 'bg-[#0F172A] border border-slate-800 text-slate-200'
                    }`}
                  >
                    {turn.text}
                  </div>
                  {turn.meta && (
                    <span className="text-[10px] font-mono text-slate-500 mt-1 px-1">
                      {turn.meta}
                    </span>
                  )}
                </div>
              ))
            )}
            {isSimulating && (
              <div className="bg-[#0F172A] border border-slate-800 rounded-lg px-3.5 py-2.5 text-xs text-slate-400">
                Orchestrating LangChain tools and solving deterministic performance sandbox...
              </div>
            )}
          </div>

          {/* Chat Input */}
          <form
            onSubmit={handleSubmit}
            className="p-3 border-t border-slate-800 bg-[#0F172A]/40 flex items-center gap-2"
          >
            <input
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              disabled={isSimulating}
              placeholder="e.g. Add ₹75L to Q3 for Credit Cards and freeze Display..."
              aria-label="Enter rebalancing scenario in free chat"
              className="flex-1 text-xs bg-[#0B1120] border border-slate-700 rounded-md px-3 py-2 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-teal-500"
            />
            <button
              type="submit"
              disabled={isSimulating || !inputValue.trim()}
              aria-label="Simulate scenario"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-teal-600 hover:bg-teal-500 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 text-xs font-semibold transition-colors cursor-pointer shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Simulate</span>
            </button>
          </form>
        </section>

        {/* Right Column: Live Performance Response Sandbox (7 cols) */}
        <section className="lg:col-span-7 bg-[#111827] border border-slate-800 rounded-xl flex flex-col overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-100 truncate">
                {latestScenario
                  ? `Performance Response: ${latestScenario.params.scenarioName}`
                  : 'Scenario Performance Response'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5 truncate">
                Static Plan vs War Room Recommendation vs Brainstormed Scenario
              </p>
            </div>

            {latestScenario && latestScenario.params.intentType === 'simulation' && (
              <button
                type="button"
                disabled={isPromoted}
                onClick={() => onPromoteScenario(latestScenario)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isPromoted
                    ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-800 cursor-default'
                    : 'bg-teal-600 hover:bg-teal-500 text-slate-950'
                }`}
              >
                {isPromoted ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Promoted to War Room Plan</span>
                  </>
                ) : (
                  <>
                    <span>Promote to War Room Plan</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            )}
          </div>

          {!latestScenario || !simKpis ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-100">
                Ready for Executive Scenario Brainstorming
              </p>
              <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                Ask any rebalancing question in the chat panel or launch a starter prompt. The sandbox clones FinEdge&apos;s {activeOptimization.cutoffDate} state, solves the constrained optimum, and displays full channel allocation and ROAS performance here.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => onRunSimulation(EXECUTIVE_QUICK_PROMPTS[0])}
                  className="px-4 py-2 rounded-md bg-teal-600 hover:bg-teal-500 text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
                >
                  Try Sample: Cut Affiliate 20% → Paid Social
                </button>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-slate-800">
              {/* 4-Cell Scenario Performance Impact Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-slate-800 bg-[#0F172A]/60">
                <div className="p-3.5">
                  <div className="text-[11px] text-slate-400">Scenario FY26 ROAS</div>
                  <div className="mt-0.5 font-mono tabular-nums text-base font-bold text-slate-50">
                    {formatRoas(simKpis.optimizedProjectedFyRoas)}
                  </div>
                  <div className="text-[10px] font-mono tabular-nums text-emerald-400">
                    {simKpis.roasLiftDelta >= 0 ? '+' : ''}
                    {simKpis.roasLiftDelta.toFixed(2)}x vs baseline
                  </div>
                </div>
                <div className="p-3.5">
                  <div className="text-[11px] text-slate-400">Scenario FY26 Revenue</div>
                  <div className="mt-0.5 font-mono tabular-nums text-base font-bold text-slate-50">
                    {formatInrCompact(simKpis.optimizedProjectedFyRevenueInr)}
                  </div>
                  <div className="text-[10px] font-mono tabular-nums text-emerald-400">
                    {formatInrCompact(
                      simKpis.optimizedProjectedFyRevenueInr - baseKpis.optimizedProjectedFyRevenueInr,
                      true
                    )}{' '}
                    vs War Room
                  </div>
                </div>
                <div className="p-3.5">
                  <div className="text-[11px] text-slate-400">Envelope Adjustment</div>
                  <div className="mt-0.5 font-mono tabular-nums text-base font-bold text-slate-50">
                    {latestScenario.params.budgetDeltaInr === 0
                      ? '₹0'
                      : formatInrCompact(latestScenario.params.budgetDeltaInr, true)}
                  </div>
                  <div className="text-[10px] font-mono tabular-nums text-slate-400">
                    Total {formatInrCompact(simKpis.activeAnnualEnvelopeInr)}
                  </div>
                </div>
                <div className="p-3.5">
                  <div className="text-[11px] text-slate-400">Governance Check</div>
                  <div className="mt-0.5 font-mono tabular-nums text-base font-bold text-emerald-400">
                    {latestScenario.simulatedOptimization.guardrailChecks.filter((g) => g.status === 'pass').length}/
                    {latestScenario.simulatedOptimization.guardrailChecks.length} Pass
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {simKpis.requiresHumanApproval ? 'CFO sign-off gate' : 'Auto-eligible'}
                  </div>
                </div>
              </div>

              {/* Parsed Structured Constraints Strip */}
              <div className="px-4 py-2.5 bg-[#111827] flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-slate-400">
                <span>
                  Target Horizon:{' '}
                  <strong className="font-mono text-slate-100">
                    {latestScenario.params.targetMonths.length > 0
                      ? latestScenario.params.targetMonths.join(', ')
                      : 'All Remaining Months'}
                  </strong>
                </span>
                <span>
                  Frozen:{' '}
                  <strong className="text-slate-100">
                    {latestScenario.params.frozenChannels.length > 0
                      ? latestScenario.params.frozenChannels.map((c) => CHANNEL_LABELS[c]).join(', ')
                      : 'None'}
                  </strong>
                </span>
                <span>
                  Priority Tiers:{' '}
                  <strong className="text-slate-100">
                    {latestScenario.params.priorityTiers.length > 0
                      ? latestScenario.params.priorityTiers.map((t) => TIER_LABELS[t]).join(', ')
                      : 'Balanced'}
                  </strong>
                </span>
                <span className="ml-auto font-mono text-slate-500">
                  {latestScenario.mcpSession?.orchestrationMode === 'llm_tool_calling'
                    ? `Python LangChain + ${
                        latestScenario.mcpSession.orchestratorProvider === 'openai' ||
                        latestScenario.replySource === 'openai'
                          ? 'OpenAI'
                          : 'Groq'
                      } · ${latestScenario.mcpSession.toolCallCount} ${
                        latestScenario.mcpSession.toolCallCount === 1 ? 'Tool' : 'Tools'
                      }`
                    : latestScenario.mcpSession
                      ? `${latestScenario.mcpSession.orchestratorModel} · ${
                          latestScenario.mcpSession.toolCallCount
                        } ${latestScenario.mcpSession.toolCallCount === 1 ? 'Tool' : 'Tools'}`
                      : `Parser: ${
                          latestScenario.params.parsedBy === 'openai'
                            ? 'OpenAI + Validator'
                            : latestScenario.params.parsedBy === 'groq'
                              ? 'Groq + Validator'
                              : 'Deterministic'
                        }`}
                </span>
              </div>

              {/* Channel Allocation Comparison Chart */}
              <div className="p-4 h-[250px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={latestScenario.channelComparison}
                    margin={{ top: 8, right: 12, left: 6, bottom: 4 }}
                    barGap={4}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                    <XAxis
                      dataKey="channelLabel"
                      tick={{ fontSize: 11, fill: '#94A3B8' }}
                      tickLine={false}
                      axisLine={{ stroke: '#334155' }}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: '#94A3B8', fontFamily: 'IBM Plex Mono' }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v: number) => `₹${(v / 1e7).toFixed(1)}Cr`}
                      width={58}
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
                        const labels: Record<string, string> = {
                          baselineInr: 'Static Baseline',
                          recommendedInr: 'War Room Recommended',
                          simulatedInr: 'Brainstormed Scenario',
                        };
                        return [formatInrCompact(Number(value ?? 0)), labels[key] ?? key];
                      }}
                    />
                    <Bar dataKey="baselineInr" fill="#334155" radius={[3, 3, 0, 0]} maxBarSize={22} isAnimationActive={false} />
                    <Bar dataKey="recommendedInr" fill="#2DD4BF" radius={[3, 3, 0, 0]} maxBarSize={22} isAnimationActive={false} />
                    <Bar dataKey="simulatedInr" fill="#F59E0B" radius={[3, 3, 0, 0]} maxBarSize={22} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>

              {/* Legend */}
              <div className="px-4 py-2.5 bg-[#0F172A]/40 flex flex-wrap items-center gap-5 text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-slate-700 border border-slate-600 inline-block" /> Static Baseline
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-teal-400 inline-block" /> War Room Recommended
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 inline-block" /> Brainstormed Scenario
                </span>
              </div>

              {/* KPI Comparison Table */}
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#0F172A] border-b border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      <th scope="col" className="py-2.5 px-4">
                        Performance Metric
                      </th>
                      <th scope="col" className="py-2.5 px-3 text-right">
                        Static Plan
                      </th>
                      <th scope="col" className="py-2.5 px-3 text-right">
                        War Room Rec.
                      </th>
                      <th scope="col" className="py-2.5 px-3 text-right">
                        Brainstormed
                      </th>
                      <th scope="col" className="py-2.5 px-4 text-right">
                        Delta vs War Room
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {latestScenario.comparison.map((row) => (
                      <tr key={row.metric} className="hover:bg-slate-800/40">
                        <td className="py-2.5 px-4 font-medium text-slate-200">{row.metric}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">
                          {row.baselineValue}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-teal-300 font-medium">
                          {row.recommendedValue}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-100">
                          {row.simulatedValue}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-amber-300">
                          {row.deltaVsRecommended}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
