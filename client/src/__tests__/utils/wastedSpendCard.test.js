import { describe, it, expect } from 'vitest';
import { buildCampaignAuditKpis, wastedFootnote } from '../../Components/Dashboard/SamePageComponents/CampaignAuditKpis.jsx';
import { wastedTileNote } from '../../Components/Dashboard/MarketplaceSections.jsx';

// The card used to read "$0.00 · 100% working · No wasted spend found" for any recent range
// (Buoy Up, 1-6 Dec, $57.01 in campaigns with no purchases on the Amazon Ads console).
const kpis = (extra) => buildCampaignAuditKpis({
  ppcKPISummary: null, ppcSummary: { spend: 126.37, sales: 62 }, sponsoredAdsMetrics: null, info: {}, currency: '$', ...extra,
});

describe('Wasted Ad Spend card', () => {
  it('no ad data for the range: "—", no "% working" bar, and says why', () => {
    const k = kpis({ totalWastedSpend: 0, wastedNoData: true });
    expect(k.wastedSpendValue).toBe('—');
    expect(k.wastedPctOfSpend).toBeNull();
    expect(wastedFootnote(k)).toMatch(/No ad data for this range/);
  });

  it('wasted spend all from the last 7 days says purchases can still be credited', () => {
    const k = kpis({ totalWastedSpend: 57.01, wastedRecent: 57.01 });
    expect(k.wastedSpendValue).toMatch(/57\.01/);
    expect(wastedFootnote(k)).toMatch(/all of it from the last 7 days/);
  });

  it('part of it recent: names the recent amount', () => {
    const k = kpis({ totalWastedSpend: 494.99, wastedRecent: 10.66 });
    expect(wastedFootnote(k)).toMatch(/10\.66 of it from the last 7 days/);
  });

  it('ad data and nothing wasted: says every campaign that spent sold', () => {
    const k = kpis({ totalWastedSpend: 0 });
    expect(wastedFootnote(k)).toMatch(/Every campaign that spent got at least one purchase/);
  });
});

describe('all-marketplaces Wasted ad spend tile', () => {
  it('never says "none found" when there was no ad data', () => {
    expect(wastedTileNote({ wastedNoData: true, wastedSpend: 0 }, 'USD')).toMatch(/No ad data/);
    expect(wastedTileNote({ wastedSpend: 0 }, 'USD')).toMatch(/Every campaign that spent/);
    expect(wastedTileNote({ wastedSpend: 57.01, wastedRecentSpend: 57.01 }, 'USD')).toMatch(/last 7 days/);
  });
});
