import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { MonthlyTrajectoryPoint } from '../engine/types.ts';
import { formatInrCompact } from '../engine/dataLoader.ts';

interface BudgetTrajectoryChartProps {
  trajectory: MonthlyTrajectoryPoint[];
  cutoffDate: string;
}

export function BudgetTrajectoryChart({ trajectory, cutoffDate }: BudgetTrajectoryChartProps) {
  const [metricView, setMetricView] = useState<'revenue' | 'spend'>('revenue');

  const chartData = trajectory.map((pt) => {
    const isActual = pt.phase === 'actual';
    if (metricView === 'revenue') {
      return {
        label: pt.label,
        month: pt.month,
        phase: pt.phase,
        actual: isActual ? pt.actualRevenueInr : 0,
        baseline: !isActual ? pt.baselineRevenueInr : 0,
        optimized: !isActual ? pt.optimizedRevenueInr : 0,
      };
    }
    return {
      label: pt.label,
      month: pt.month,
      phase: pt.phase,
      actual: isActual ? pt.actualSpendInr : 0,
      baseline: !isActual ? pt.baselineSpendInr : 0,
      optimized: !isActual ? pt.optimizedSpendInr : 0,
    };
  });

  return (
    <section className="bg-[#0F172A]/60 border border-slate-800 rounded-lg flex flex-col overflow-hidden">
      <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-100">
            12-Month FY26 Mitigation Trajectory
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Actuals through {cutoffDate.slice(0, 7)} · Remaining Static Plan vs Autonomous War Room Optimization
          </p>
        </div>

        <div
          role="group"
          aria-label="Trajectory metric view"
          className="inline-flex items-center bg-[#0B1120] border border-slate-800 p-0.5 rounded-md text-[11px] font-medium shrink-0"
        >
          <button
            type="button"
            onClick={() => setMetricView('revenue')}
            className={`px-2.5 py-1 rounded transition-colors cursor-pointer whitespace-nowrap ${
              metricView === 'revenue'
                ? 'bg-slate-800 text-teal-300 ring-1 ring-slate-700'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Revenue
          </button>
          <button
            type="button"
            onClick={() => setMetricView('spend')}
            className={`px-2.5 py-1 rounded transition-colors cursor-pointer whitespace-nowrap ${
              metricView === 'spend'
                ? 'bg-slate-800 text-teal-300 ring-1 ring-slate-700'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Spend
          </button>
        </div>
      </div>

      <div className="p-4 h-[310px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={chartData} margin={{ top: 10, right: 12, left: 4, bottom: 4 }} barGap={2}>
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
              tickFormatter={(v: number) => `₹${(v / 1e7).toFixed(1)}Cr`}
              width={60}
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
                const num = Number(value ?? 0);
                const key = String(name ?? '');
                if (num <= 0) return ['—', key];
                const labelMap: Record<string, string> = {
                  actual: metricView === 'revenue' ? 'YTD Actual Revenue' : 'YTD Actual Spend',
                  baseline: metricView === 'revenue' ? 'Static Plan Revenue' : 'Static Plan Spend',
                  optimized: metricView === 'revenue' ? 'War Room Optimized Revenue' : 'War Room Optimized Spend',
                };
                return [formatInrCompact(num), labelMap[key] ?? key];
              }}
            />
            <Bar dataKey="actual" fill="#475569" radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} />
            <Bar dataKey="baseline" fill="#334155" radius={[3, 3, 0, 0]} maxBarSize={14} isAnimationActive={false} />
            <Bar dataKey="optimized" fill="#2DD4BF" radius={[3, 3, 0, 0]} maxBarSize={14} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>

      <div className="px-4 py-2.5 border-t border-slate-800 flex flex-wrap items-center gap-5 text-[11px] text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-slate-600 inline-block" /> Historical Actuals
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-slate-700 border border-slate-600 inline-block" /> Original Static Plan
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-teal-400 inline-block" /> War Room Optimized Forecast
        </span>
      </div>
    </section>
  );
}
