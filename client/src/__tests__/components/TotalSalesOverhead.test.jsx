/**
 * "Where your money goes": Overhead is real account costs only. An Amazon Ads invoice is advertising
 * (the PPC Spend slice counts it): its charge is left out when the Ads API has data, its tax counts
 * in the US only. The card also says what Overhead means.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

const mockAxiosGet = vi.fn();
vi.mock('axios', () => ({
  default: { get: (...a) => mockAxiosGet(...a), create: () => ({ get: vi.fn(), post: vi.fn() }) },
}));
vi.mock('../../config/axios.config', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

const state = {};
vi.mock('react-redux', () => ({
  useSelector: (fn) => { try { return fn(state); } catch { return undefined; } },
  useDispatch: () => vi.fn(),
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));

import TotalSales, { itemisedBreakdown } from '../../Components/Dashboard/SamePageComponents/TotalSales.jsx';

const setState = ({ country, adsDays }) => Object.assign(state, {
  Dashboard: { DashBoardInfo: { calendarMode: 'default', startDate: '2026-11-01', endDate: '2026-11-30' } },
  marketplace: { selected: { country, region: country === 'UK' ? 'EU' : 'NA' } },
  currency: { currency: '$' },
  cogs: { cogsValues: {} },
  ppcCampaignAnalysis: {
    summary: {
      data: { spend: adsDays ? 5377.87 : 0, sales: 9000, dataAvailability: { ppcDaysWithData: adsDays } },
      loading: false, error: null, lastRangeKey: '2026-11-01__2026-11-30',
    },
  },
});

const OVERHEAD = [
  { category: 'Advertising / PPC', isRevenue: false, amount: -6190.94 },
  { category: 'Advertising Tax', isRevenue: false, amount: -581.51 },
  { category: 'FBA Storage Fee', isRevenue: false, amount: -290.97 },
  { category: 'BaseTax', isRevenue: false, amount: 3.91 },
];
const respondWith = (overhead, taxSettings = { reclaimsVat: null }) => mockAxiosGet.mockImplementation((u) => {
  const url = String(u);
  if (url.includes('/date-range')) return Promise.resolve({ data: { data: { startDate: '2026-11-01', endDate: '2026-11-30' } } });
  if (url.includes('/api/finance-dashboard')) {
    return Promise.resolve({ data: { data: { totals: { productSales: 30000, units: 100, adsSpend: 0, otherExpenses: 0, otherExpensesBreakdown: [] }, asinWise: [], overhead, taxSettings, metadata: { hasFinanceData: true, totalDays: 30 } } } });
  }
  return Promise.resolve({ data: {} });
});
const settle = async () => {
  const cb = vi.fn();
  render(<TotalSales onGrossProfitChange={cb} />);
  await waitFor(() => { expect(cb.mock.calls.at(-1)?.[0]?.loading).toBe(false); expect(cb.mock.calls.at(-1)?.[0]?.hasFinanceData).toBe(true); });
  return cb.mock.calls.at(-1)[0];
};
const overheadSlice = (gp) => gp.visibleSlices.find((s) => s.id === 'overhead');

beforeEach(() => mockAxiosGet.mockReset());

describe('Overhead on the Dashboard', () => {
  it('US with Ads data: the invoice charge is not overhead (ads counted once); the tax and storage are, readably named', async () => {
    setState({ country: 'US', adsDays: 30 });
    respondWith(OVERHEAD);
    const gp = await settle();
    const oh = overheadSlice(gp);
    expect(oh.displayAmount).toBeCloseTo(581.51 + 290.97 + 3.91, 2);
    expect(oh.breakdown.map((b) => b.label)).toEqual(['Tax on advertising', 'FBA Storage Fee', 'Other Amazon charge (BaseTax)']);
    expect(gp.grossProfitRaw).toBeCloseTo(30000 - (581.51 + 290.97 + 3.91) - 5377.87, 2);
  });

  it('UK: the VAT on the invoice is not a cost', async () => {
    setState({ country: 'UK', adsDays: 30 });
    respondWith(OVERHEAD);
    const gp = await settle();
    expect(overheadSlice(gp).breakdown.map((b) => b.label)).not.toContain('Tax on advertising');
    expect(overheadSlice(gp).displayAmount).toBeCloseTo(290.97 + 3.91, 2);
  });

  it('no Ads data at all: the billed ad charge is the only ad cost, so it stays', async () => {
    setState({ country: 'US', adsDays: 0 });
    respondWith(OVERHEAD);
    const gp = await settle();
    expect(overheadSlice(gp).breakdown.map((b) => b.label)).toContain('Amazon Ads billing');
    expect(overheadSlice(gp).displayAmount).toBeCloseTo(6190.94 + 581.51 + 290.97 + 3.91, 2);
  });

  it("UK seller who is not VAT registered: the tax counts after all (their own setting)", async () => {
    setState({ country: 'UK', adsDays: 30 });
    respondWith(OVERHEAD, { reclaimsVat: false });
    const gp = await settle();
    expect(overheadSlice(gp).breakdown.map((b) => b.label)).toContain('Tax on advertising');
  });

  it('says what Overhead means', async () => {
    setState({ country: 'US', adsDays: 30 });
    respondWith(OVERHEAD);
    await settle();
    expect(await screen.findByTestId('overhead-explanation')).toHaveTextContent(/not tied to one product/i);
  });
});


describe('hover: every subpart is visible, and adds up to the slice', () => {
  it('itemisedBreakdown adds a line for what is not itemised, so the list matches the total', () => {
    const ppc = { id: 'ppc', displayAmount: 1000, breakdown: [{ label: 'Total Ad Spend', amount: 1000 }, { label: 'Sponsored Products (SP)', amount: 600 }, { label: 'Sponsored Display (SD)', amount: 150 }] };
    const lines = itemisedBreakdown(ppc);
    expect(lines.map((l) => l.label)).toEqual(['Sponsored Products (SP)', 'Sponsored Display (SD)', 'Sponsored Brands / TV (not itemised per product)']);
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBeCloseTo(1000, 2);
    // nothing itemised at all (spend from the Ads API only): one honest line, not an implication of SB/TV
    expect(itemisedBreakdown({ id: 'ppc', displayAmount: 500, breakdown: [{ label: 'Total Ad Spend', amount: 500 }] }).map((l) => l.label)).toEqual(['Ad spend, all ad types']);
    // already complete: nothing added; the Gross Profit running total is left as is
    expect(itemisedBreakdown({ id: 'amazonFees', displayAmount: 100, breakdown: [{ label: 'A', amount: 60 }, { label: 'B', amount: 40 }] })).toHaveLength(2);
    const gp = { id: 'grossProfit', displayAmount: 5, breakdown: [{ label: 'Total Sales', amount: 100 }, { label: 'Fees', amount: -95 }] };
    expect(itemisedBreakdown(gp)).toEqual(gp.breakdown);
  });

  it('hovering a legend row lists every line, with no inner scroll box', async () => {
    setState({ country: 'US', adsDays: 30 });
    const many = Array.from({ length: 14 }, (_, i) => ({ category: `FBA Fee ${i + 1}`, isRevenue: false, amount: -(10 + i) }));
    respondWith(many);
    await settle();
    const legendRow = screen.getByText('Overhead').closest('div.cursor-pointer');
    fireEvent.mouseEnter(legendRow);
    const popup = await screen.findByTestId('breakdown-overhead');
    for (let i = 1; i <= 14; i += 1) expect(popup).toHaveTextContent(`FBA Fee ${i}`);
    expect(popup.querySelector('.overflow-y-auto')).toBeNull();
    fireEvent.mouseLeave(legendRow);
    await waitFor(() => expect(screen.queryByTestId('breakdown-overhead')).toBeNull());
  });
});
