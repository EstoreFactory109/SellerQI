import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

// The shared Highcharts chart is replaced by a stub that records what it was given.
const trendProps = vi.hoisted(() => ({ last: null }));
vi.mock('../../Components/Shared/TrendChart.jsx', () => ({
  default: (props) => { trendProps.last = props; return <div data-testid="trend-chart-stub" />; },
  TREND_COLORS: ['#8992d4', '#ca8787', '#98cabb', '#d8b349'],
}));

import GlobalDailyChart from '../../Components/Dashboard/GlobalDailyChart.jsx';

const DAILY = [
  { date: '2026-11-08', totalSales: 1000, ppcSales: 400, grossProfit: 300, adSpend: 100 },
  { date: '2026-11-09', totalSales: 1200.5, ppcSales: 500, grossProfit: -20.6, adSpend: 150 },
];

describe('GlobalDailyChart card (Profitability-page chart style)', () => {
  it('draws the shared TrendChart: two columns and two lines on one axis, dates like the Profitability page', () => {
    render(<GlobalDailyChart daily={DAILY} ratesAsOf="2026-12-09" />);
    const p = trendProps.last;
    expect(screen.getByTestId('trend-chart-stub')).toBeInTheDocument();
    expect(p.categories).toEqual(['Nov 8, 2026', 'Nov 9, 2026']);
    expect(p.series.map((s) => s.name)).toEqual(['Total sales', 'PPC sales', 'Gross profit', 'Ad spend']);
    expect(p.series.map((s) => s.type || 'column')).toEqual(['column', 'column', 'line', 'line']);
    // No `kind` on any series: TrendChart then uses a single USD axis.
    expect(p.series.every((s) => s.kind === undefined)).toBe(true);
    expect(p.series[2].data).toEqual([300, -20.6]);
    expect(p.formatValue(-20.6)).toBe('-$20.60');
    expect(p.formatAxis(1200)).toBe('$1.2k');
  });

  it('keeps the card heading and the exchange-rate note', () => {
    render(<GlobalDailyChart daily={DAILY} ratesAsOf="2026-12-09" windowsDiffer />);
    expect(screen.getByText('Daily sales, profit and ad spend')).toBeInTheDocument();
    expect(screen.getByText(/ECB reference rate of 2026-12-09/)).toBeInTheDocument();
    expect(screen.getByText(/uses its own data window/)).toBeInTheDocument();
  });

  it('says so, and draws no chart, when there is no daily data', () => {
    trendProps.last = null;
    render(<GlobalDailyChart daily={[{ date: '2026-11-08', totalSales: 0, ppcSales: 0, grossProfit: 0, adSpend: 0 }]} />);
    expect(screen.getByText(/No daily data available/)).toBeInTheDocument();
    expect(screen.queryByTestId('trend-chart-stub')).not.toBeInTheDocument();
  });
});
