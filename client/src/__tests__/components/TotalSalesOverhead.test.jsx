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

import TotalSales, { itemisedBreakdown, popupPosition } from '../../Components/Dashboard/SamePageComponents/TotalSales.jsx';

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

  it('the popup never catches the pointer (no flicker) and is not clipped by the bar', async () => {
    setState({ country: 'US', adsDays: 30 });
    respondWith([{ category: 'FBA Fee 1', isRevenue: false, amount: -10 }]);
    await settle();
    const legendRow = screen.getByText('Overhead').closest('div.cursor-pointer');
    fireEvent.mouseEnter(legendRow);
    const popup = await screen.findByTestId('breakdown-overhead');
    // a read-out only: it must not become the element under the pointer
    expect(popup.className).toContain('pointer-events-none');
    // the segmented bar no longer clips its children (the popup is a child of a segment)
    const bar = document.querySelector('div.flex.h-\\[16\\.2px\\]');
    expect(bar).not.toBeNull();
    expect(bar.className).not.toContain('overflow-hidden');
  });

  it('leaving a row only clears its own popup, however the enter and leave events interleave', async () => {
    setState({ country: 'US', adsDays: 30 });
    respondWith([{ category: 'FBA Fee 1', isRevenue: false, amount: -10 }]);
    await settle();
    const rows = screen.getAllByText(/Overhead|PPC Spend/).map((n) => n.closest('div.cursor-pointer')).filter(Boolean);
    const [a, b] = [rows[0], rows[1]];
    fireEvent.mouseEnter(a);
    fireEvent.mouseEnter(b);   // pointer moved to the next row
    fireEvent.mouseLeave(a);   // the first row's leave arrives after: it must not close the second's popup
    expect(document.querySelectorAll('[role="tooltip"]').length).toBe(1);
  });
});

describe('Product costs (COGS) have their own slice', () => {
  const withProducts = (asinWise, totals = {}) => mockAxiosGet.mockImplementation((u) => {
    const url = String(u);
    if (url.includes('/date-range')) return Promise.resolve({ data: { data: { startDate: '2026-11-01', endDate: '2026-11-30' } } });
    if (url.includes('/api/finance-dashboard')) {
      return Promise.resolve({ data: { data: { totals: { productSales: 1000, units: 30, adsSpend: 0, otherExpenses: 0, otherExpensesBreakdown: [], ...totals }, asinWise, overhead: [], taxSettings: { reclaimsVat: null }, metadata: { hasFinanceData: true, totalDays: 30 } } } });
    }
    return Promise.resolve({ data: {} });
  });
  const ROWS = [
    { asin: 'B0AAA', productName: 'Alpha', units: 10, productSales: 500 },
    { asin: 'B0BBB', productName: 'Beta', units: 5, productSales: 300 },
    { asin: 'B0CCC', productName: 'Gamma (no cost)', units: 3, productSales: 200 },
  ];

  it('shows COGS as its own slice with a per-product breakdown, and takes it off "Additional Amazon Fees"', async () => {
    setState({ country: 'US', adsDays: 30 });
    state.cogs = { cogsValues: { B0AAA: 20, B0BBB: 10 } }; // 10x20 + 5x10 = 250
    withProducts(ROWS, { otherExpenses: 40, otherExpensesBreakdown: [{ category: 'Misc fee', amount: -40 }] });
    const gp = await settle();
    const cogs = gp.visibleSlices.find((s) => s.id === 'cogs');
    expect(cogs.label).toBe('Product Costs (COGS)');
    expect(cogs.displayAmount).toBeCloseTo(250, 2);
    expect(cogs.breakdown).toEqual([{ label: 'Alpha', amount: 200 }, { label: 'Beta', amount: 50 }]);
    const extra = gp.visibleSlices.find((s) => s.id === 'additionalAmazon');
    expect(extra.displayAmount).toBeCloseTo(40, 2);
    expect(extra.breakdown.map((b) => b.label)).not.toContain('COGS (Cost of Goods Sold)');
  });

  it('Gross Profit still subtracts it once', async () => {
    setState({ country: 'US', adsDays: 30 });
    state.cogs = { cogsValues: { B0AAA: 20, B0BBB: 10 } };
    withProducts(ROWS);
    const gp = await settle();
    expect(gp.grossProfitRaw).toBeCloseTo(1000 - 5377.87 - 250, 2);
  });

  it('no slice when no costs are entered', async () => {
    setState({ country: 'US', adsDays: 30 });
    state.cogs = { cogsValues: {} };
    withProducts(ROWS);
    const gp = await settle();
    expect(gp.visibleSlices.find((s) => s.id === 'cogs')).toBeUndefined();
  });
});

describe('the slices add up to Gross Profit', () => {
  it('sales - every cost slice + reimbursements = Gross Profit, and the credit is shown', async () => {
    setState({ country: 'US', adsDays: 30 });
    state.cogs = { cogsValues: { B0AAA: 20 } };
    mockAxiosGet.mockImplementation((u) => {
      const url = String(u);
      if (url.includes('/date-range')) return Promise.resolve({ data: { data: { startDate: '2026-11-01', endDate: '2026-11-30' } } });
      if (url.includes('/api/finance-dashboard')) {
        return Promise.resolve({ data: { data: {
          totals: { productSales: 35540, units: 30, fbaFulfillmentFee: -900, referralCommission: -500, refundedAmount: -1473.55, refundCommission: -44.28, refundedReferralFee: 221.13, restockingFee: 4, promotionsDiscount: -22.4, shippingDiscount: -403.35, otherExpenses: -12, otherExpensesBreakdown: [{ category: 'Misc', amount: -5 }], fbaInventoryReimbursement: 137, adsSpend: 0 },
          asinWise: [{ asin: 'B0AAA', units: 10, productSales: 500 }], overhead: [{ category: 'FBA Storage Fee', isRevenue: false, amount: -50 }],
          taxSettings: { reclaimsVat: null }, metadata: { hasFinanceData: true, totalDays: 30 },
        } } });
      }
      return Promise.resolve({ data: {} });
    });
    const gp = await settle();
    const costs = gp.visibleSlices.filter((s) => s.id !== 'grossProfit').reduce((sum, s) => sum + s.displayAmount, 0);
    expect(Math.round((35540 - costs + 137) * 100) / 100).toBe(Math.round(gp.grossProfitRaw * 100) / 100);
    expect(gp.visibleSlices.find((s) => s.id === 'refundsPromos').displayAmount).toBeCloseTo(1718.45, 2);
    expect(await screen.findByTestId('reimbursements-credit')).toHaveTextContent('137.00 reimbursements');
  });
});

describe('hover does not flicker when the mouse crosses the gaps between parts', () => {
  const tooltips = () => document.querySelectorAll('[role="tooltip"]');
  const setup = async () => {
    setState({ country: 'US', adsDays: 30 });
    state.cogs = { cogsValues: {} };
    respondWith([{ category: 'FBA Storage Fee', isRevenue: false, amount: -50 }]);
    await settle();
    // two legend rows that both have a popup
    return ['Overhead', 'PPC Spend'].map((label) => screen.getByText(label).closest('div.cursor-pointer'));
  };

  it('leaving one part and entering the next straight away never leaves a frame with no popup', async () => {
    const [a, b] = await setup();
    fireEvent.mouseEnter(a);
    expect(tooltips().length).toBe(1);
    fireEvent.mouseLeave(a);          // crossing the gap
    expect(tooltips().length).toBe(1); // still shown during the grace period
    fireEvent.mouseEnter(b);           // landed on the next part
    expect(tooltips().length).toBe(1); // switched, not closed and reopened
    await new Promise((r) => setTimeout(r, 250));
    expect(tooltips().length).toBe(1); // the earlier leave did not close the new popup
  });

  it('leaving the breakdown altogether closes the popup after the short grace period', async () => {
    const [a] = await setup();
    fireEvent.mouseEnter(a);
    fireEvent.mouseLeave(a);
    expect(tooltips().length).toBe(1);
    await waitFor(() => expect(tooltips().length).toBe(0));
  });

  it('a late leave from the previous part never closes the part under the mouse', async () => {
    const [a, b] = await setup();
    fireEvent.mouseEnter(a);
    fireEvent.mouseEnter(b);
    fireEvent.mouseLeave(a);
    await new Promise((r) => setTimeout(r, 250));
    expect(tooltips().length).toBe(1);
  });
});

describe('the popup floats over the page and never changes its height', () => {
  const VIEW = { width: 1200, height: 800 };
  const SIZE = { width: 256, height: 300 };

  it('popupPosition: under the anchor when there is room', () => {
    expect(popupPosition({ left: 100, right: 300, top: 400, bottom: 430 }, SIZE, VIEW)).toEqual({ left: 100, top: 434 });
  });
  it('popupPosition: flips above the anchor when the bottom of the screen is too close', () => {
    const p = popupPosition({ left: 100, right: 300, top: 650, bottom: 680 }, SIZE, VIEW);
    expect(p.top).toBe(650 - 4 - 300);
  });
  it('popupPosition: stays inside the viewport on both sides, and right-aligns when asked', () => {
    expect(popupPosition({ left: 1150, right: 1190, top: 100, bottom: 130 }, SIZE, VIEW).left).toBe(1200 - 256 - 8);
    expect(popupPosition({ left: 2, right: 40, top: 100, bottom: 130 }, SIZE, VIEW).left).toBe(8);
    expect(popupPosition({ left: 600, right: 900, top: 100, bottom: 130 }, SIZE, VIEW, 'right').left).toBe(900 - 256);
  });

  it('is drawn in a fixed layer in document.body, outside the card (so the page cannot grow)', async () => {
    setState({ country: 'US', adsDays: 30 });
    state.cogs = { cogsValues: {} };
    respondWith([{ category: 'FBA Storage Fee', isRevenue: false, amount: -50 }]);
    await settle();
    const row = screen.getByText('Overhead').closest('div.cursor-pointer');
    fireEvent.mouseEnter(row);
    const popup = await screen.findByTestId('breakdown-overhead');
    expect(popup.className).toContain('fixed');
    expect(popup.parentElement).toBe(document.body);
    expect(row.contains(popup)).toBe(false);
  });

  it('closes when the page scrolls, so a popup is never left floating where the row was', async () => {
    setState({ country: 'US', adsDays: 30 });
    state.cogs = { cogsValues: {} };
    respondWith([{ category: 'FBA Storage Fee', isRevenue: false, amount: -50 }]);
    await settle();
    fireEvent.mouseEnter(screen.getByText('Overhead').closest('div.cursor-pointer'));
    await screen.findByTestId('breakdown-overhead');
    fireEvent.scroll(window);
    await waitFor(() => expect(screen.queryByTestId('breakdown-overhead')).toBeNull());
  });
});
