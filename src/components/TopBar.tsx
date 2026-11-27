import { Calendar, Play, RefreshCw } from 'lucide-react';
import { TimelinePreset } from '../engine/types.ts';

export type WorkspaceTab = 'tracking' | 'warroom' | 'shocklab' | 'brainstorming';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  presets: TimelinePreset[];
  cutoffDate: string;
  onSelectCutoffDate: (date: string) => void;
  shockCount: number;
  isRunning: boolean;
  onRunOptimization: () => void;
}

const TABS: { id: WorkspaceTab; label: string }[] = [
  { id: 'tracking', label: 'Plan Tracking' },
  { id: 'warroom', label: 'War Room' },
  { id: 'shocklab', label: 'Shock Lab' },
  { id: 'brainstorming', label: 'Executive Brainstorming' },
];

function FinEdgeCrest() {
  return (
    <svg
      width="30"
      height="30"
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="1" y="1" width="30" height="30" rx="8" fill="#0F172A" stroke="#1E293B" strokeWidth="1.5" />
      <path d="M8 21.5L14.5 9.5L18.5 16.5L24 10.5" stroke="#2DD4BF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 23.5H24" stroke="#334155" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="24" cy="10.5" r="2.2" fill="#34D399" />
    </svg>
  );
}

export function TopBar({
  activeTab,
  onSelectTab,
  presets,
  cutoffDate,
  onSelectCutoffDate,
  shockCount,
  isRunning,
  onRunOptimization,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 h-15 bg-[#0F172A]/95 backdrop-blur border-b border-slate-800 px-5 flex items-center justify-between gap-4">
      {/* Zone 1: Custom Organization Crest & Brand */}
      <div className="flex items-center gap-3 min-w-0">
        <FinEdgeCrest />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-slate-50 tracking-tight whitespace-nowrap">
              FinEdge Digital India
            </span>
            <span className="text-[11px] font-mono text-slate-500 hidden xl:inline">
              FY 2026
            </span>
          </div>
          <p className="text-[11px] text-slate-400 truncate hidden sm:block">
            Marketing Capital Intelligence
          </p>
        </div>
      </div>

      {/* Zone 2: 4 Clean Purpose-Built Page Tabs */}
      <nav
        aria-label="Workspace pages"
        className="flex items-center gap-1 bg-[#0B1120] border border-slate-800 p-1 rounded-lg shrink-0"
      >
        {TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer ${
                isActive
                  ? 'bg-slate-800 text-slate-50 ring-1 ring-slate-700'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span>{tab.label}</span>
              {tab.id === 'warroom' && shockCount > 0 && (
                <span className="font-mono tabular-nums text-[11px] font-semibold text-red-400">
                  {shockCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: As-of Reporting Date + Primary Run CTA */}
      <div className="flex items-center gap-2.5 shrink-0">
        <div className="hidden md:flex items-center gap-1.5 bg-[#0B1120] border border-slate-800 rounded-md px-2.5 py-1.5">
          <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <label htmlFor="as-of-date-select" className="sr-only">
            Reporting cutoff date
          </label>
          <select
            id="as-of-date-select"
            value={cutoffDate}
            disabled={isRunning}
            onChange={(e) => onSelectCutoffDate(e.target.value)}
            className="bg-transparent text-xs font-mono text-slate-200 focus:outline-none cursor-pointer"
          >
            {presets.map((p) => (
              <option key={p.id} value={p.cutoffDate} className="bg-slate-900 text-slate-100">
                As of {p.label}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={onRunOptimization}
          disabled={isRunning}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-teal-600 hover:bg-teal-500 disabled:bg-teal-700/50 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {isRunning ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Play className="w-3.5 h-3.5 fill-current" />
          )}
          <span>{isRunning ? 'Optimizing...' : 'Run Optimization'}</span>
        </button>
      </div>
    </header>
  );
}
