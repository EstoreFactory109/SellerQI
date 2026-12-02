/**
 * The Dashboard's Ads boxes for a picked date range: the summary for exactly that window is used as
 * it is (zeros included); the 30-day fallbacks and the default window's total sales are not.
 */
import { describe, it, expect } from 'vitest';
import { buildCampaignAuditKpis } from '../../Components/Dashboard/SamePageComponents/CampaignAuditKpis.jsx';
import { selectPpcKpiForRange, ppcRangeKey } from '../../utils/dashboardPpcWindow.js';

const W = { startDate: '2026-11-10', endDate: '2026-11-16' };
const key = ppcRangeKey(W.startDate, W.endDate);
const EMPTY = { spend: 0, sales: 0, unitsSold: 0, impressions: 0, clicks: 0, tacos: 0, totalSales: 0, dataAvailability: { ppcDaysWithData: 0 } };
const REAL = { spend: 120, sales: 480, unitsSold: 8, impressions: 9000, clicks: 90, tacos: 12, totalSales: 1000, orders: 8, dataAvailability: { ppcDaysWithData: 7 } };
const THIRTY_DAYS = { totalSpend: 900, totalSales: 3000, totalUnits: 50, totalImpressions: 60000, totalClicks: 600 };
const LEGACY = { totalCost: 800, totalSalesIn30Days: 2500 };
const INFO = { TotalWeeklySale: 5000 };
const range = (summary) => selectPpcKpiForRange({ kpiSummary: summary, kpiRangeKey: key, ...W, calendarMode: 'custom' });
const box = (k, label) => k.primary.find((b) => b.label === label)?.value;

describe('buildCampaignAuditKpis with the window on screen', () => {
  it('uses the summary for the picked window', () => {
    const k = buildCampaignAuditKpis({ ppcKPISummary: REAL, ppcSummary: THIRTY_DAYS, sponsoredAdsMetrics: LEGACY, info: INFO, currency: '$', range: range(REAL) });
    expect(k.spend).toBe(120);
    expect(k.ppcSales).toBe(480);
    expect(box(k, 'ACoS')).toBe('25.00%');
    expect(box(k, 'TACoS')).toBe('12.00%');
  });

  it('a window with no ads shows zeros — not the 30-day or legacy figures', () => {
    const k = buildCampaignAuditKpis({ ppcKPISummary: EMPTY, ppcSummary: THIRTY_DAYS, sponsoredAdsMetrics: LEGACY, info: INFO, currency: '$', range: range(EMPTY) });
    expect(k.spend).toBe(0);
    expect(k.ppcSales).toBe(0);
    expect(k.mini.find((m) => m.label === 'Impressions').value).toBe('0');
    expect(k.notes.salesVsSpend).toBe('No ad activity recorded for this period');
  });

  it('no sales in the window means TACoS is "—" and no share caption, not the default window\'s sales', () => {
    const k = buildCampaignAuditKpis({ ppcKPISummary: { ...REAL, totalSales: 0, tacos: 0 }, ppcSummary: THIRTY_DAYS, sponsoredAdsMetrics: LEGACY, info: INFO, currency: '$', range: range({ ...REAL, totalSales: 0, tacos: 0 }) });
    expect(box(k, 'TACoS')).toBe('—');
    expect(k.adsSharePct).toBeNull();
  });

  it('a summary for another window is not used as the window (falls back as before, e.g. after a failed fetch)', () => {
    const other = selectPpcKpiForRange({ kpiSummary: REAL, kpiRangeKey: '2026-10-01__2026-10-30', kpiError: 'boom', ...W, calendarMode: 'custom' });
    expect(other.matches).toBe(false);
    expect(other.waiting).toBe(false);
    const k = buildCampaignAuditKpis({ ppcKPISummary: EMPTY, ppcSummary: THIRTY_DAYS, sponsoredAdsMetrics: LEGACY, info: INFO, currency: '$', range: other });
    expect(k.spend).toBe(900);
  });

  it('without a range (Campaign Audit page) nothing changes: empty summary falls back to the rollup', () => {
    const k = buildCampaignAuditKpis({ ppcKPISummary: EMPTY, ppcSummary: THIRTY_DAYS, sponsoredAdsMetrics: LEGACY, info: INFO, currency: '$' });
    expect(k.spend).toBe(900);
    expect(k.ppcSales).toBe(3000);
  });
});

describe('selectPpcKpiForRange waiting', () => {
  it('waits while the new window loads or the stored summary is for another window', () => {
    expect(selectPpcKpiForRange({ kpiSummary: REAL, kpiRangeKey: key, kpiLoading: true, ...W }).waiting).toBe(true);
    expect(selectPpcKpiForRange({ kpiSummary: REAL, kpiRangeKey: 'x__y', ...W }).waiting).toBe(true);
    expect(selectPpcKpiForRange({ kpiSummary: null, kpiRangeKey: null, ...W }).waiting).toBe(true);
  });
  it('does not wait once it matches, when the request failed, or when no window is on screen', () => {
    expect(selectPpcKpiForRange({ kpiSummary: REAL, kpiRangeKey: key, ...W }).waiting).toBe(false);
    expect(selectPpcKpiForRange({ kpiSummary: null, kpiRangeKey: null, kpiError: 'x', ...W }).waiting).toBe(false);
    expect(selectPpcKpiForRange({ kpiSummary: null }).waiting).toBe(false);
  });
});
