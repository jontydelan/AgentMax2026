import {
  ALL_CHANNELS,
  ALL_TIERS,
  AnnualPlanRow,
  Channel,
  DailyMetricRow,
  OperationalConstraints,
  ProductTier,
  TimelinePreset,
} from './types.ts';

export const TIMELINE_PRESETS: TimelinePreset[] = [
  {
    id: 'baseline-may',
    label: 'May 31, 2026',
    cutoffDate: '2026-05-31',
    tag: 'Calm Baseline',
    description: 'Months 1–5 tracking cleanly on FY26 plan before mid-year volatility.',
  },
  {
    id: 'shock-june',
    label: 'Jun 30, 2026',
    cutoffDate: '2026-06-30',
    tag: 'Search CAC Shock',
    description: 'Paid Search Premium Loans CAC surges past ₹7,200 ceiling while Social & Affiliate outperform.',
  },
  {
    id: 'fatigue-sept',
    label: 'Sep 20, 2026',
    cutoffDate: '2026-09-20',
    tag: 'Display Fatigue',
    description: 'Programmatic Display Credit Cards CTR collapses and CAC breaches ₹3,400 threshold.',
  },
  {
    id: 'festive-nov',
    label: 'Nov 10, 2026',
    cutoffDate: '2026-11-10',
    tag: 'Festive Demand Boom',
    description: 'Diwali lending & card surge lifts Affiliate and Paid Search ROAS above 4.5x–6.5x.',
  },
];

const CHANNEL_SET = new Set<string>(ALL_CHANNELS);
const TIER_SET = new Set<string>(ALL_TIERS);

function parseCsvLines(csvContent: string): string[][] {
  return csvContent
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => line.split(',').map((cell) => cell.trim()));
}

export function parseAnnualPlanCsv(csvContent: string): AnnualPlanRow[] {
  const rows = parseCsvLines(csvContent);
  if (rows.length < 2) {
    throw new Error('Annual budget plan CSV is empty or missing header row.');
  }

  const header = rows[0];
  const idx = (name: string): number => {
    const position = header.indexOf(name);
    if (position === -1) {
      throw new Error(`Missing required column "${name}" in annual budget plan CSV.`);
    }
    return position;
  };

  const monthIdx = idx('month');
  const channelIdx = idx('channel');
  const tierIdx = idx('product_tier');
  const budgetIdx = idx('planned_budget_inr');
  const targetCacIdx = idx('target_cac_inr');
  const maxCacIdx = idx('max_cac_threshold_inr');
  const targetRoasIdx = idx('target_roas');
  const convIdx = idx('expected_conversions');
  const revIdx = idx('expected_revenue_inr');
  const priorityIdx = idx('priority_tier');

  const parsed: AnnualPlanRow[] = [];
  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    if (cols.length < header.length) continue;
    const channel = cols[channelIdx];
    const tier = cols[tierIdx];
    if (!CHANNEL_SET.has(channel) || !TIER_SET.has(tier)) {
      throw new Error(`Invalid channel/tier on annual plan row ${i + 1}: ${channel} / ${tier}`);
    }
    parsed.push({
      month: cols[monthIdx],
      channel: channel as Channel,
      product_tier: tier as ProductTier,
      planned_budget_inr: Number(cols[budgetIdx]),
      target_cac_inr: Number(cols[targetCacIdx]),
      max_cac_threshold_inr: Number(cols[maxCacIdx]),
      target_roas: Number(cols[targetRoasIdx]),
      expected_conversions: Number(cols[convIdx]),
      expected_revenue_inr: Number(cols[revIdx]),
      priority_tier: cols[priorityIdx],
    });
  }

  return parsed;
}

export function parseDailyMetricsCsv(csvContent: string): DailyMetricRow[] {
  const rows = parseCsvLines(csvContent);
  if (rows.length < 2) {
    throw new Error('Daily marketing metrics CSV is empty or missing header row.');
  }

  const header = rows[0];
  const idx = (name: string): number => {
    const position = header.indexOf(name);
    if (position === -1) {
      throw new Error(`Missing required column "${name}" in daily metrics CSV.`);
    }
    return position;
  };

  const dateIdx = idx('date');
  const monthIdx = idx('month');
  const channelIdx = idx('channel');
  const tierIdx = idx('product_tier');
  const campaignIdx = idx('campaign_id');
  const regionIdx = idx('region');
  const spendIdx = idx('spend_inr');
  const imprIdx = idx('impressions');
  const clicksIdx = idx('clicks');
  const convIdx = idx('conversions');
  const revIdx = idx('revenue_inr');
  const cpcIdx = idx('cpc_inr');
  const ctrIdx = idx('ctr_pct');
  const cvrIdx = idx('cvr_pct');
  const cacIdx = idx('cac_inr');
  const roasIdx = idx('roas');

  const parsed: DailyMetricRow[] = [];
  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    if (cols.length < header.length) continue;
    const channel = cols[channelIdx];
    const tier = cols[tierIdx];
    if (!CHANNEL_SET.has(channel) || !TIER_SET.has(tier)) {
      throw new Error(`Invalid channel/tier on daily metrics row ${i + 1}: ${channel} / ${tier}`);
    }
    parsed.push({
      date: cols[dateIdx],
      month: cols[monthIdx],
      channel: channel as Channel,
      product_tier: tier as ProductTier,
      campaign_id: cols[campaignIdx],
      region: cols[regionIdx],
      spend_inr: Number(cols[spendIdx]),
      impressions: Number(cols[imprIdx]),
      clicks: Number(cols[clicksIdx]),
      conversions: Number(cols[convIdx]),
      revenue_inr: Number(cols[revIdx]),
      cpc_inr: Number(cols[cpcIdx]),
      ctr_pct: Number(cols[ctrIdx]),
      cvr_pct: Number(cols[cvrIdx]),
      cac_inr: Number(cols[cacIdx]),
      roas: Number(cols[roasIdx]),
    });
  }

  return parsed;
}

export function parseOperationalConstraintsJson(jsonContent: string): OperationalConstraints {
  const parsed = JSON.parse(jsonContent) as OperationalConstraints;
  if (!parsed?.metadata?.organization || !parsed?.risk_guardrails || !parsed?.anomaly_detection) {
    throw new Error('Operational constraints JSON is missing required top-level blocks.');
  }
  return parsed;
}

export function segmentKey(channel: Channel, productTier: ProductTier): string {
  return `${channel}__${productTier}`;
}

export function monthLabel(yyyyMm: string): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const part = Number(yyyyMm.split('-')[1]);
  return months[part - 1] ?? yyyyMm;
}

export function formatInrCompact(amount: number, showSign = false): string {
  const sign = amount < 0 ? '-' : showSign && amount > 0 ? '+' : '';
  const abs = Math.abs(amount);
  if (abs >= 1e7) {
    return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`;
  }
  if (abs >= 1e5) {
    return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
  }
  if (abs >= 1e3) {
    return `${sign}₹${(abs / 1e3).toFixed(1)}K`;
  }
  return `${sign}₹${Math.round(abs).toLocaleString('en-IN')}`;
}

export function formatInrExact(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  return `${sign}₹${Math.round(Math.abs(amount)).toLocaleString('en-IN')}`;
}

export function formatPct(ratio: number, showSign = false, decimals = 1): string {
  const pct = ratio * 100;
  const sign = showSign && pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(decimals)}%`;
}

export function formatRoas(roas: number): string {
  return `${roas.toFixed(2)}x`;
}
