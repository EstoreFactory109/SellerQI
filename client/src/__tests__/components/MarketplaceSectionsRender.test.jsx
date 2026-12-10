import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

vi.mock('../../Components/Shared/TrendChart.jsx', () => ({
  default: () => <div data-testid="trend-chart-stub" />,
  TREND_COLORS: [],
}));
vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn() } }));

import axiosInstance from '../../config/axios.config.js';
import MarketplaceSections from '../../Components/Dashboard/MarketplaceSections.jsx';

const US = {
  country: 'US', region: 'NA', currencyCode: 'USD', hint: null, window: { startDate: '2026-11-08', endDate: '2026-12-07' }, failedSources: [],
  metrics: {
    totalSales: 1000, grossProfit: 300, marginPct: 30, moneyOwed: 25, healthPct: 100, healthStatus: 'Healthy', totalIssues: 4, productsWithIssues: 3,
    productsTotal: 20, listingsTotal: 20, productsSold: 10, productsCosted: 10, adSalesSharePct: 40, ppcSales: 400, adSpend: 100, acos: 25, tacos: 10, roas: 4,
    wastedSpend: 20, wastedRecentSpend: 0, wastedNoData: false, unitsFromAds: 55, ctr: 0.4, cpc: 0.8, topFix: { title: 'Fix the Buy Box', amount: 50 }, profitInPlay: 120,
  },
};
const UK = { ...US, country: 'UK', region: 'EU', currencyCode: 'GBP', hint: { rate: 1.3, asOf: '2026-12-09' }, metrics: { ...US.metrics, topFix: null, profitInPlay: 0 } };
const PAYLOAD = {
  marketplaces: [US, UK],
  totals: { totalSales: 1900, grossProfit: 570, marginPct: 30, ppcSales: 800, adSpend: 200, acos: 25, ratesAsOf: '2026-12-09', included: [], ads: [], excluded: [], adsExcluded: [], dailyExcluded: [], costsIncompleteFor: [], anyStaleRate: false, daily: [{ date: '2026-11-08', totalSales: 100, ppcSales: 40, grossProfit: 30, adSpend: 10 }] },
  ratesAsOf: '2026-12-09', windowsDiffer: false, failedMarketplaces: [],
};

const renderIt = (props = {}) => render(
  <Provider store={configureStore({ reducer: { Dashboard: () => ({ DashBoardInfo: {} }) } })}>
    <MarketplaceSections {...props} />
  </Provider>
);

describe('MarketplaceSections look (single-Dashboard cards)', () => {
  beforeEach(() => { axiosInstance.get.mockReset(); axiosInstance.get.mockResolvedValue({ data: { data: PAYLOAD } }); });

  it('shows the Global performance heading, the daily chart and four headline boxes', async () => {
    renderIt();
    expect(await screen.findByText('Global performance')).toBeInTheDocument();
    expect(screen.getByTestId('trend-chart-stub')).toBeInTheDocument();
    for (const label of ['Total sales', 'Gross profit', 'PPC sales', 'Ad spend']) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    expect(screen.getByText('25.0% ACoS')).toBeInTheDocument();
    expect(screen.getByText('30.0% margin')).toBeInTheDocument();
  });

  it('draws one SectionBox per marketplace, in the dashboard card shape (10px corners, no 16px card)', async () => {
    const { container } = renderIt();
    await screen.findByText('Amazon.com');
    const boxes = [...container.querySelectorAll('section[id^="marketplace-"]')];
    expect(boxes.map((b) => b.id)).toEqual(['marketplace-US', 'marketplace-UK']);
    boxes.forEach((b) => { expect(b.className).toContain('rounded-[10px]'); expect(b.className).not.toContain('rounded-2xl'); });
    expect(container.querySelector('.rounded-2xl')).toBeNull();
  });

  it('shows the Performance and Ads figures as dashed StatCards in the marketplace\'s own currency', async () => {
    renderIt();
    const us = await screen.findByText('Amazon.com').then((el) => el.closest('section'));
    for (const label of ['Total Sales', 'Gross Profit', 'Money Amazon owes you', 'Open issues', 'PPC Sales', 'Ad Spend', 'ACoS', 'ROAS', 'Wasted ad spend']) {
      expect(within(us).getByText(label)).toBeInTheDocument();
    }
    expect(within(us).getByText('$1,000.00')).toBeInTheDocument();
    expect(within(us).getByText('30.0% kept · 70.0% costs')).toBeInTheDocument();
    expect(within(us).getByText('Above the 4x healthy mark')).toBeInTheDocument();
    // The slim strip of small figures.
    for (const label of ['Units from ads', 'TACoS', 'CTR', 'CPC']) expect(within(us).getByText(label)).toBeInTheDocument();
    const uk = screen.getByText('Amazon.co.uk').closest('section');
    expect(within(uk).getByText('£1,000.00')).toBeInTheDocument();
  });

  it('keeps the biggest-fix banner, and the open-marketplace and export wiring', async () => {
    const onOpen = vi.fn();
    const onData = vi.fn();
    renderIt({ onOpenMarketplace: onOpen, onData });
    const us = await screen.findByText('Amazon.com').then((el) => el.closest('section'));
    expect(within(us).getByText('Fix the Buy Box')).toBeInTheDocument();
    const uk = screen.getByText('Amazon.co.uk').closest('section');
    expect(within(uk).getByText('Nothing high-impact is outstanding here right now.')).toBeInTheDocument();
    fireEvent.click(within(us).getByRole('button', { name: /Open full dashboard/ }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ country: 'US' }));
    await waitFor(() => expect(onData).toHaveBeenCalledWith(PAYLOAD));
  });

  it('shows StatCard skeletons while loading and the error text on failure', async () => {
    axiosInstance.get.mockReturnValue(new Promise(() => {}));
    const { container, unmount } = renderIt();
    expect(container.querySelectorAll('[aria-busy="true"]').length).toBeGreaterThan(0);
    unmount();
    axiosInstance.get.mockReset();
    axiosInstance.get.mockRejectedValue({ response: { data: { message: 'Boom' } } });
    renderIt();
    expect(await screen.findByText('Boom')).toBeInTheDocument();
  });
});
