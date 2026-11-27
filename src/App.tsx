import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2 } from 'lucide-react';
import {
  Channel,
  CommittedPlanRecord,
  CustomShock,
  OptimizationResult,
  ScenarioResult,
  ShockImpactResult,
  TimelinePreset,
} from './engine/types.ts';
import { segmentKey } from './engine/dataLoader.ts';
import { TopBar, WorkspaceTab } from './components/TopBar.tsx';
import { PlanTrackingView } from './components/PlanTrackingView.tsx';
import { WarRoomView } from './components/WarRoomView.tsx';
import { ShockLabView } from './components/ShockLabView.tsx';
import { ChatTurn, ScenarioCopilot } from './components/ScenarioCopilot.tsx';

interface DatasetResponse {
  presets: TimelinePreset[];
  openaiConfigured?: boolean;
  groqConfigured: boolean;
  defaultLlmProvider?: 'openai' | 'groq' | 'deterministic';
  initialOptimization: OptimizationResult;
  auditLedger: CommittedPlanRecord[];
}

const DEFAULT_SHOCK_CONFIG: CustomShock = {
  enabled: false,
  channel: 'Paid_Search',
  productTier: 'Premium_Loans',
  cacIncreasePct: 0.45,
  durationDays: 14,
  label: 'Competitor Search Bid War',
};

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('tracking');
  const [presets, setPresets] = useState<TimelinePreset[]>([]);
  const [optimization, setOptimization] = useState<OptimizationResult | null>(null);
  const [auditLedger, setAuditLedger] = useState<CommittedPlanRecord[]>([]);

  // Global cutoff date & War Room guardrail bounds
  const [cutoffDate, setCutoffDate] = useState<string>('2026-06-30');
  const [maxShiftPct, setMaxShiftPct] = useState<number>(0.2);
  const [zScoreThreshold, setZScoreThreshold] = useState<number>(2.5);
  const [lockedChannels, setLockedChannels] = useState<Channel[]>([]);
  const [activeWarRoomShock, setActiveWarRoomShock] = useState<CustomShock>(DEFAULT_SHOCK_CONFIG);
  const [selectedSegmentKey, setSelectedSegmentKey] = useState<string>(
    segmentKey('Paid_Search', 'Premium_Loans')
  );

  // Dedicated Shock Lab state
  const [labShockConfig, setLabShockConfig] = useState<CustomShock>(DEFAULT_SHOCK_CONFIG);
  const [shockImpact, setShockImpact] = useState<ShockImpactResult | null>(null);
  const [isSimulatingShock, setIsSimulatingShock] = useState<boolean>(false);

  // Executive Brainstorming & commit state
  const [scenarios, setScenarios] = useState<ScenarioResult[]>([]);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(null);
  const [chatHistory, setChatHistory] = useState<ChatTurn[]>([]);
  const chatSessionIdRef = useRef<string>(`SES_${Date.now().toString(36).toUpperCase()}`);
  const [committedRunIds, setCommittedRunIds] = useState<Set<string>>(new Set());
  const [promotedScenarioId, setPromotedScenarioId] = useState<string | null>(null);

  // Async flags & notices
  const [isLoadingInitial, setIsLoadingInitial] = useState<boolean>(true);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isSimulating, setIsSimulating] = useState<boolean>(false);
  const [isCommitting, setIsCommitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toastNotice, setToastNotice] = useState<string | null>(null);

  const showNotice = useCallback((msg: string) => {
    setToastNotice(msg);
    window.setTimeout(() => {
      setToastNotice((cur) => (cur === msg ? null : cur));
    }, 4500);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        setIsLoadingInitial(true);
        const res = await fetch('/api/dataset');
        if (!res.ok) throw new Error(`Dataset request failed (${res.status})`);
        const data = (await res.json()) as DatasetResponse;
        if (cancelled) return;
        setPresets(data.presets);
        setOptimization(data.initialOptimization);
        setAuditLedger(data.auditLedger ?? []);
        const topAnom = data.initialOptimization.anomalies[0];
        if (topAnom) {
          setSelectedSegmentKey(segmentKey(topAnom.channel, topAnom.productTier));
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to load FinEdge FY26 marketing dataset.'
          );
        }
      } finally {
        if (!cancelled) setIsLoadingInitial(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  const executeOptimization = useCallback(
    async (params: {
      cutoffDate: string;
      maxShiftPct: number;
      zScoreThreshold: number;
      lockedChannels: Channel[];
      customShock: CustomShock;
    }) => {
      try {
        setIsRunning(true);
        setErrorMessage(null);
        const res = await fetch('/api/agent/optimize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cutoffDate: params.cutoffDate,
            guardrailOverrides: {
              maxBudgetShiftPct: params.maxShiftPct,
              zScoreCriticalThreshold: params.zScoreThreshold,
              lockedChannels: params.lockedChannels,
            },
            customShock: params.customShock.enabled ? params.customShock : null,
          }),
        });
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error || 'Optimization cycle failed.');
        }
        const nextResult = (await res.json()) as OptimizationResult;
        setOptimization(nextResult);
        setPromotedScenarioId(null);

        if (params.customShock.enabled) {
          setSelectedSegmentKey(
            segmentKey(params.customShock.channel, params.customShock.productTier)
          );
        } else if (nextResult.anomalies[0]) {
          setSelectedSegmentKey(
            segmentKey(nextResult.anomalies[0].channel, nextResult.anomalies[0].productTier)
          );
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Optimization failed.');
      } finally {
        setIsRunning(false);
      }
    },
    []
  );

  const handleSelectTab = (tab: WorkspaceTab) => {
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  const handleOpenWarRoom = (focusSegmentKey?: string) => {
    if (focusSegmentKey) {
      setSelectedSegmentKey(focusSegmentKey);
    }
    handleSelectTab('warroom');
  };

  const handleSelectCutoffDate = (nextDate: string) => {
    setCutoffDate(nextDate);
    setShockImpact(null);
    executeOptimization({
      cutoffDate: nextDate,
      maxShiftPct,
      zScoreThreshold,
      lockedChannels,
      customShock: activeWarRoomShock,
    });
  };

  const handleChangeMaxShiftPct = (nextVal: number) => {
    setMaxShiftPct(nextVal);
    executeOptimization({
      cutoffDate,
      maxShiftPct: nextVal,
      zScoreThreshold,
      lockedChannels,
      customShock: activeWarRoomShock,
    });
  };

  const handleChangeZScoreThreshold = (nextVal: number) => {
    setZScoreThreshold(nextVal);
    executeOptimization({
      cutoffDate,
      maxShiftPct,
      zScoreThreshold: nextVal,
      lockedChannels,
      customShock: activeWarRoomShock,
    });
  };

  const handleToggleLockedChannel = (ch: Channel) => {
    const nextLocked = lockedChannels.includes(ch)
      ? lockedChannels.filter((c) => c !== ch)
      : [...lockedChannels, ch];
    setLockedChannels(nextLocked);
    executeOptimization({
      cutoffDate,
      maxShiftPct,
      zScoreThreshold,
      lockedChannels: nextLocked,
      customShock: activeWarRoomShock,
    });
  };

  const handleResetGuardrails = () => {
    setMaxShiftPct(0.2);
    setZScoreThreshold(2.5);
    setLockedChannels([]);
    executeOptimization({
      cutoffDate,
      maxShiftPct: 0.2,
      zScoreThreshold: 2.5,
      lockedChannels: [],
      customShock: activeWarRoomShock,
    });
    showNotice('War Room guardrails reset to FinEdge FY26 policy defaults (±20% cap, 2.5σ trigger).');
  };

  const handleRunOptimizationClick = () => {
    executeOptimization({
      cutoffDate,
      maxShiftPct,
      zScoreThreshold,
      lockedChannels,
      customShock: activeWarRoomShock,
    });
    showNotice('Multi-agent optimization cycle refreshed with live LLM executive synthesis.');
  };

  const handleRunShockTest = async (shock: CustomShock) => {
    try {
      setIsSimulatingShock(true);
      setErrorMessage(null);
      const res = await fetch('/api/agent/shock-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cutoffDate,
          guardrailOverrides: {
            maxBudgetShiftPct: maxShiftPct,
            zScoreCriticalThreshold: zScoreThreshold,
            lockedChannels,
          },
          customShock: { ...shock, enabled: true },
        }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'Shock impact simulation failed.');
      }
      const result = (await res.json()) as ShockImpactResult;
      setShockImpact(result);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to simulate market shock.');
    } finally {
      setIsSimulatingShock(false);
    }
  };

  const handleApplyShockToWarRoom = (shock: CustomShock) => {
    const escalated: CustomShock = { ...shock, enabled: true };
    setActiveWarRoomShock(escalated);
    setSelectedSegmentKey(segmentKey(escalated.channel, escalated.productTier));
    executeOptimization({
      cutoffDate,
      maxShiftPct,
      zScoreThreshold,
      lockedChannels,
      customShock: escalated,
    });
    handleSelectTab('warroom');
    showNotice('Shock escalated into live War Room mitigation plan.');
  };

  const handleClearActiveShock = () => {
    setActiveWarRoomShock(DEFAULT_SHOCK_CONFIG);
    executeOptimization({
      cutoffDate,
      maxShiftPct,
      zScoreThreshold,
      lockedChannels,
      customShock: DEFAULT_SHOCK_CONFIG,
    });
    showNotice('Escalated shock cleared. Restored live FY26 telemetry.');
  };

  const handleRunSimulation = async (prompt: string) => {
    const userTurn: ChatTurn = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: prompt,
    };
    setChatHistory((prev) => [...prev, userTurn]);
    setIsSimulating(true);
    setErrorMessage(null);

    try {
      const recentHistory = chatHistory.slice(-6).map((t) => ({
        role: t.role,
        text: t.text,
      }));
      const res = await fetch('/api/agent/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          cutoffDate,
          guardrailOverrides: {
            maxBudgetShiftPct: maxShiftPct,
            zScoreCriticalThreshold: zScoreThreshold,
            lockedChannels,
          },
          customShock: activeWarRoomShock.enabled ? activeWarRoomShock : null,
          sessionId: chatSessionIdRef.current,
          history: recentHistory,
        }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'Simulation failed.');
      }
      const data = (await res.json()) as ScenarioResult;
      setScenarios((prev) => [data, ...prev].slice(0, 6));
      setSelectedScenarioId(data.scenarioId);
      setChatHistory((prev) => [
        ...prev,
        {
          id: data.scenarioId,
          role: 'assistant',
          text: data.assistantReply,
          meta: `${data.params.scenarioName} · ${
            data.mcpSession?.orchestrationMode === 'llm_tool_calling'
              ? `LangChain + ${
                  data.mcpSession.orchestratorProvider === 'openai' || data.replySource === 'openai'
                    ? 'OpenAI'
                    : 'Groq'
                } (${data.mcpSession.orchestratorModel})`
              : data.mcpSession?.orchestratorModel || 'Python LangChain'
          } · ${data.mcpSession?.toolCallCount ?? 1} Tool${
            (data.mcpSession?.toolCallCount ?? 1) === 1 ? '' : 's'
          } Verified`,
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to run scenario simulation.';
      setChatHistory((prev) => [
        ...prev,
        {
          id: `err_${Date.now()}`,
          role: 'assistant',
          text: msg,
        },
      ]);
    } finally {
      setIsSimulating(false);
    }
  };

  const handleCommitPlan = async (
    approverName: string,
    approvalNote: string,
    targetOpt?: OptimizationResult,
    source: 'autonomous_cycle' | 'promoted_scenario' = 'autonomous_cycle',
    scenarioName?: string
  ) => {
    const optToCommit = targetOpt ?? optimization;
    if (!optToCommit) return;

    setIsCommitting(true);
    try {
      const res = await fetch('/api/plan/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runId: optToCommit.runId,
          cutoffDate: optToCommit.cutoffDate,
          approverName: approverName || 'Ananya Deshmukh',
          approverRole: optToCommit.kpis.requiresHumanApproval
            ? 'CFO & VP Marketing Co-Sign'
            : 'VP Marketing',
          approvalNote,
          capitalReallocatedInr: optToCommit.kpis.capitalReallocatedInr,
          projectedRoasAfter: optToCommit.kpis.optimizedProjectedFyRoas,
          incrementalRevenueInr: optToCommit.kpis.incrementalRevenueInr,
          source,
          scenarioName,
        }),
      });
      if (!res.ok) throw new Error('Failed to commit reallocation plan.');
      const data = (await res.json()) as {
        record: CommittedPlanRecord;
        auditLedger: CommittedPlanRecord[];
      };
      setAuditLedger(data.auditLedger);
      setCommittedRunIds((prev) => new Set(prev).add(optToCommit.runId));
      showNotice(`Plan ${data.record.commitId} committed to FY26 Executive Audit Ledger.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Commit failed.');
    } finally {
      setIsCommitting(false);
    }
  };

  const handlePromoteScenario = async (scenario: ScenarioResult) => {
    setOptimization(scenario.simulatedOptimization);
    setPromotedScenarioId(scenario.scenarioId);
    await handleCommitPlan(
      'Ananya Deshmukh',
      `Promoted brainstormed scenario: ${scenario.params.scenarioName}`,
      scenario.simulatedOptimization,
      'promoted_scenario',
      scenario.params.scenarioName
    );
  };

  const isCurrentRunCommitted = optimization
    ? committedRunIds.has(optimization.runId)
    : false;
  const totalShocksCount = optimization
    ? optimization.kpis.activeCriticalAnomalies + optimization.kpis.activeWarningAnomalies
    : 0;

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex flex-col">
      <TopBar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        presets={presets}
        cutoffDate={cutoffDate}
        onSelectCutoffDate={handleSelectCutoffDate}
        shockCount={totalShocksCount}
        isRunning={isRunning}
        onRunOptimization={handleRunOptimizationClick}
      />

      <main className="flex-1 w-full px-5 py-6">
        <div className="max-w-[1400px] mx-auto space-y-6">
          {errorMessage && (
            <div
              role="alert"
              className="bg-red-950/50 border border-red-800/80 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs text-red-200"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorMessage(null)}
                className="font-semibold text-red-300 hover:underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {toastNotice && (
            <div
              role="status"
              className="bg-teal-950/50 border border-teal-800/70 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs text-teal-100"
            >
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-teal-400" />
                <span className="font-medium">{toastNotice}</span>
              </div>
              {activeTab !== 'warroom' && (
                <button
                  type="button"
                  onClick={() => handleSelectTab('warroom')}
                  className="inline-flex items-center gap-1 font-semibold text-teal-300 hover:underline cursor-pointer shrink-0"
                >
                  <span>Open War Room</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {isLoadingInitial || !optimization ? (
            <div className="space-y-5 animate-pulse">
              <div className="h-20 bg-[#111827] border border-slate-800 rounded-xl" />
              <div className="h-[420px] bg-[#111827] border border-slate-800 rounded-xl" />
              <div className="h-24 bg-[#111827] border border-slate-800 rounded-xl" />
            </div>
          ) : (
            <>
              {activeTab === 'tracking' && (
                <PlanTrackingView
                  optimization={optimization}
                  onOpenWarRoom={handleOpenWarRoom}
                  onOpenShockLab={() => handleSelectTab('shocklab')}
                />
              )}

              {activeTab === 'warroom' && (
                <WarRoomView
                  optimization={optimization}
                  selectedSegmentKey={selectedSegmentKey}
                  onSelectSegmentKey={setSelectedSegmentKey}
                  isCommitted={isCurrentRunCommitted}
                  isCommitting={isCommitting}
                  onCommitPlan={(approver, note) => handleCommitPlan(approver, note)}
                  auditLedger={auditLedger}
                  onOpenBrainstorming={() => handleSelectTab('brainstorming')}
                  onOpenShockLab={() => handleSelectTab('shocklab')}
                  maxShiftPct={maxShiftPct}
                  onChangeMaxShiftPct={handleChangeMaxShiftPct}
                  zScoreThreshold={zScoreThreshold}
                  onChangeZScoreThreshold={handleChangeZScoreThreshold}
                  lockedChannels={lockedChannels}
                  onToggleLockedChannel={handleToggleLockedChannel}
                  onResetGuardrails={handleResetGuardrails}
                  activeShock={activeWarRoomShock}
                  onClearActiveShock={handleClearActiveShock}
                  isRunning={isRunning}
                />
              )}

              {activeTab === 'shocklab' && (
                <ShockLabView
                  cutoffDate={cutoffDate}
                  zScoreThreshold={zScoreThreshold}
                  shockConfig={labShockConfig}
                  onChangeShockConfig={setLabShockConfig}
                  shockImpact={shockImpact}
                  isSimulatingShock={isSimulatingShock}
                  onRunShockTest={handleRunShockTest}
                  onApplyShockToWarRoom={handleApplyShockToWarRoom}
                  onClearActiveShock={handleClearActiveShock}
                  activeWarRoomShock={activeWarRoomShock}
                />
              )}

              {activeTab === 'brainstorming' && (
                <ScenarioCopilot
                  activeOptimization={optimization}
                  scenarios={scenarios}
                  selectedScenarioId={selectedScenarioId}
                  onSelectScenarioId={setSelectedScenarioId}
                  chatHistory={chatHistory}
                  isSimulating={isSimulating}
                  onRunSimulation={handleRunSimulation}
                  onPromoteScenario={handlePromoteScenario}
                  promotedScenarioId={promotedScenarioId}
                />
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
