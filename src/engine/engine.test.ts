import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseAnnualPlanCsv,
  parseDailyMetricsCsv,
  parseOperationalConstraintsJson,
} from './dataLoader.ts';
import {
  parseScenarioPromptDeterministic,
  runOptimizationWorkflow,
  runScenarioSandbox,
  runShockImpactAnalysis,
} from './agentWorkflow.ts';

const assetsDir = path.resolve(process.cwd(), 'public/assets/aistudio');
const annualPlan = parseAnnualPlanCsv(
  fs.readFileSync(path.join(assetsDir, 'annual_budget_plan_v2_1f56e582.csv'), 'utf-8')
);
const dailyMetrics = parseDailyMetricsCsv(
  fs.readFileSync(path.join(assetsDir, 'daily_marketing_metrics_v2_6fc3321b.csv'), 'utf-8')
);
const constraints = parseOperationalConstraintsJson(
  fs.readFileSync(path.join(assetsDir, 'operational_constraints_v2_1523488b.json'), 'utf-8')
);

test('loads real FinEdge Digital India FY26 datasets with exact totals', () => {
  assert.equal(annualPlan.length, 144, 'Expected 12 months x 4 channels x 3 tiers = 144 rows');
  assert.equal(dailyMetrics.length, 4380, 'Expected 365 days x 12 segments = 4,380 daily rows');
  assert.equal(constraints.metadata.organization, 'FinEdge Digital India Pvt. Ltd.');

  const totalPlanned = annualPlan.reduce((s, r) => s + r.planned_budget_inr, 0);
  assert.ok(
    Math.abs(totalPlanned - constraints.metadata.total_annual_budget_inr) < 1,
    `Annual CSV total (${totalPlanned}) should match constraints JSON (${constraints.metadata.total_annual_budget_inr})`
  );
});

test('detects embedded June 30 Paid Search Premium Loans CAC shock deterministically', () => {
  const result = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
    cutoffDate: '2026-06-30',
  });

  const paidSearchLoans = result.anomalies.find(
    (a) => a.channel === 'Paid_Search' && a.productTier === 'Premium_Loans'
  );
  assert.ok(paidSearchLoans, 'Expected Paid Search Premium Loans anomaly record');
  assert.equal(paidSearchLoans.severity, 'critical', 'Paid Search Premium Loans should be critical on 2026-06-30');
  assert.ok(paidSearchLoans.hardCacBreached, '7-day CAC should breach ₹7,200 hard ceiling');
  assert.ok(paidSearchLoans.cacZScore > 2.5, `Expected CAC z-score > 2.5, got ${paidSearchLoans.cacZScore}`);
  assert.ok(result.kpis.optimizedProjectedFyRoas > result.kpis.baselineProjectedFyRoas, 'Optimizer should lift FY26 ROAS');
  assert.ok(result.allGuardrailsPassed, 'All hard mathematical guardrails must pass');
  assert.equal(result.trace.length, 5, 'Should record all 5 multi-agent steps');
});

test('detects embedded Sept 20 Programmatic Display Credit Cards fatigue', () => {
  const result = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
    cutoffDate: '2026-09-20',
  });

  const displayCards = result.anomalies.find(
    (a) => a.channel === 'Programmatic_Display' && a.productTier === 'Credit_Cards'
  );
  assert.ok(displayCards, 'Expected Programmatic Display Credit Cards finding');
  assert.ok(
    displayCards.severity === 'critical' || displayCards.severity === 'warning',
    `Expected breach severity on 2026-09-20, got ${displayCards.severity}`
  );
  assert.ok(displayCards.hardCacBreached || displayCards.hardRoasBreached, 'Should breach hard CAC or ROAS threshold');
});

test('enforces strict budget conservation, shift velocity cap, and locked channel constraints', () => {
  const result = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
    cutoffDate: '2026-06-30',
    guardrailOverrides: {
      maxBudgetShiftPct: 0.15,
      lockedChannels: ['Programmatic_Display'],
    },
  });

  const totalBase = result.allocations.reduce((s, r) => s + r.remainingBaselineInr, 0);
  const totalOpt = result.allocations.reduce((s, r) => s + r.remainingOptimizedInr, 0);
  assert.ok(Math.abs(totalOpt - totalBase) <= 500, `Budget must be strictly conserved (diff=${totalOpt - totalBase})`);

  for (const row of result.allocations) {
    if (row.channel === 'Programmatic_Display') {
      assert.ok(Math.abs(row.deltaInr) <= 10, `Locked channel Programmatic_Display must not shift (delta=${row.deltaInr})`);
    } else {
      assert.ok(
        Math.abs(row.deltaPct) <= 0.155,
        `Segment ${row.key} shift ${row.deltaPct} exceeded 15% cap`
      );
    }
  }
  assert.ok(result.allGuardrailsPassed, 'Guardrail suite must pass');
});

test('supports live custom market shock injection without mutating source metrics', () => {
  const baselineMay = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
    cutoffDate: '2026-05-31',
  });
  const shockedMay = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
    cutoffDate: '2026-05-31',
    customShock: {
      enabled: true,
      channel: 'Paid_Search',
      productTier: 'Premium_Loans',
      cacIncreasePct: 0.55,
      durationDays: 10,
    },
  });

  const baseSeg = baselineMay.anomalies.find(
    (a) => a.channel === 'Paid_Search' && a.productTier === 'Premium_Loans'
  )!;
  const shockSeg = shockedMay.anomalies.find(
    (a) => a.channel === 'Paid_Search' && a.productTier === 'Premium_Loans'
  )!;

  assert.equal(baseSeg.severity, 'nominal', 'May 31 baseline should be nominal');
  assert.equal(shockSeg.severity, 'critical', 'Injected +55% CAC shock should trigger critical alert');
  assert.ok(shockSeg.latestCac > baseSeg.latestCac * 1.4, 'Injected shock should visibly elevate CAC');
});

test('parses Indian Rupee What-If prompts and runs isolated sandbox simulation', () => {
  const prompt = 'Add ₹50L to Q3 for Premium Loans and freeze Programmatic Display';
  const parsed = parseScenarioPromptDeterministic(prompt);

  assert.equal(parsed.intentType, 'simulation');
  assert.equal(parsed.budgetDeltaInr, 5_000_000);
  assert.deepEqual(parsed.targetMonths, ['2026-07', '2026-08', '2026-09']);
  assert.deepEqual(parsed.frozenChannels, ['Programmatic_Display']);
  assert.deepEqual(parsed.priorityTiers, ['Premium_Loans']);

  const baseRun = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
    cutoffDate: '2026-06-30',
  });
  const scenario = runScenarioSandbox(dailyMetrics, annualPlan, constraints, baseRun, prompt, parsed);

  assert.equal(
    scenario.simulatedOptimization.kpis.activeAnnualEnvelopeInr,
    baseRun.kpis.totalAnnualBudgetInr + 5_000_000,
    'Simulated envelope should reflect exact +₹50L injection'
  );
  assert.ok(
    scenario.simulatedOptimization.kpis.optimizedProjectedFyRevenueInr >
      baseRun.kpis.optimizedProjectedFyRevenueInr,
    'Injecting +₹50L into high-ROAS Premium Loans should increase projected FY26 revenue'
  );
  const frozenRows = scenario.simulatedOptimization.allocations.filter(
    (r) => r.channel === 'Programmatic_Display'
  );
  for (const r of frozenRows) {
    assert.ok(Math.abs(r.deltaInr) <= 10, 'Frozen Programmatic Display must remain flat in sandbox');
  }
});

test('computes consistent Plan vs YTD performance breakdowns by channel, product, and segment', () => {
  const result = runOptimizationWorkflow(dailyMetrics, annualPlan, constraints, {
    cutoffDate: '2026-06-30',
  });

  const { ytdPerformance } = result;
  assert.equal(ytdPerformance.byChannel.length, 4, 'Expected 4 channels in YTD breakdown');
  assert.equal(ytdPerformance.byProduct.length, 3, 'Expected 3 product tiers in YTD breakdown');
  assert.equal(ytdPerformance.bySegment.length, 12, 'Expected 12 channel-product segments in YTD breakdown');

  const channelSpendSum = ytdPerformance.byChannel.reduce((s, c) => s + c.ytdActualSpendInr, 0);
  const productSpendSum = ytdPerformance.byProduct.reduce((s, p) => s + p.ytdActualSpendInr, 0);
  assert.ok(
    Math.abs(channelSpendSum - ytdPerformance.totals.ytdActualSpendInr) <= 12,
    'Channel YTD spend must sum to total YTD spend'
  );
  assert.ok(
    Math.abs(productSpendSum - ytdPerformance.totals.ytdActualSpendInr) <= 12,
    'Product YTD spend must sum to total YTD spend'
  );
  const paidSearch = ytdPerformance.byChannel.find((c) => c.channel === 'Paid_Search')!;
  assert.equal(paidSearch.anomalySeverity, 'critical', 'Paid Search channel should reflect June critical shock');
  assert.equal(ytdPerformance.monthlyBySegment.length, 144, 'Expected 12 months x 12 segments = 144 monthly cells');
  const ytdMonthlyCells = ytdPerformance.monthlyBySegment.filter((m) => m.isYtd);
  const futureMonthlyCells = ytdPerformance.monthlyBySegment.filter((m) => !m.isYtd);
  assert.equal(ytdMonthlyCells.length, 72, 'Jan-Jun = 6 months x 12 segments');
  assert.equal(futureMonthlyCells.length, 72, 'Jul-Dec = 6 months x 12 segments');
  assert.ok(futureMonthlyCells.every((m) => m.actualRevenueInr === null), 'Future months must have null actuals');
});

test('quantifies resultant impact of injected shocks in Shock Lab deterministically', () => {
  const impact = runShockImpactAnalysis(dailyMetrics, annualPlan, constraints, {
    cutoffDate: '2026-06-30',
    customShock: {
      enabled: true,
      channel: 'Programmatic_Display',
      productTier: 'Credit_Cards',
      cacIncreasePct: 0.55,
      durationDays: 14,
      label: 'Display Creative Fatigue',
    },
  });

  assert.ok(impact.shockedCacInr > impact.preShockCacInr * 1.4, 'Injected +55% shock must elevate CAC');
  assert.ok(impact.shockedZScore > 2.5, `Shocked Z-score should breach critical threshold (got ${impact.shockedZScore})`);
  assert.ok(impact.revenueRecoveredInr > 0, 'War Room mitigation must recover positive revenue');
  assert.ok(impact.mitigatedFyRoas > impact.unmitigatedFyRoas, 'Mitigated FY ROAS must exceed unmitigated FY ROAS');
  assert.equal(impact.channelShifts.length, 4, 'Expected 4 channel net-shift rows');
});



