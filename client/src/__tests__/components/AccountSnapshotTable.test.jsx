/**
 * Account Snapshot History: the counting change is explained, the column says it is Amazon's
 * rating, and a row opens to show what the snapshot was made of.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { describe, it, expect } from 'vitest';
import AccountSnapshotTable from '../../Components/Account/Table.jsx';

const HISTORY = [
  { Date: '2026-12-01T12:00:00Z', HealthScore: '80', ProductsWithIssues: 30, TotalNumberOfIssues: 99 },
  { Date: '2026-12-07T12:00:00Z', HealthScore: '80', ProductsWithIssues: 32, TotalNumberOfIssues: 196 },
  {
    Date: '2026-12-14T12:00:00Z', HealthScore: '80', ahrScore: 336, ProductsWithIssues: 31, TotalNumberOfIssues: 190, countVersion: 2,
    byCategory: { ranking: 50, conversion: 25, inventory: 34, profitability: 4, sponsoredAds: 75, account: 2 },
    topTypes: [{ category: 'sponsoredAds', errorType: 'wasted_spend_keyword', label: 'Keywords spending money with zero sales', count: 49 }],
  },
];

const renderTable = (history = HISTORY) => {
  const store = configureStore({
    reducer: {
      pageData: (s = { accountHistory: { data: { accountHistory: history } } }) => s,
      History: (s = { HistoryInfo: [] }) => s,
    },
  });
  return render(<Provider store={store}><AccountSnapshotTable /></Provider>);
};

describe('AccountSnapshotTable', () => {
  it('explains the counting change and marks that snapshot', () => {
    renderTable();
    expect(screen.getByText(/From 7th December 2026 the issue total counts every open task on the Tasks page/)).toBeInTheDocument();
    expect(screen.getByText('New way of counting')).toBeInTheDocument();
    // No "+97 from previous week" across the change.
    expect(screen.queryByText(/\+97/)).not.toBeInTheDocument();
    expect(screen.getByText(/−6 from previous week/)).toBeInTheDocument();
  });

  it('labels the column as Amazon\'s rating and shows the rating when saved', () => {
    renderTable();
    expect(screen.getByText('Amazon health rating')).toBeInTheDocument();
    expect(screen.getByText('80% · rating 336')).toBeInTheDocument();
  });

  it('explains the rating in a tooltip on the column heading', () => {
    renderTable();
    expect(screen.getByRole('tooltip')).toHaveTextContent(/Amazon’s own Account Health Rating/);
  });

  // Basecamp, 10 Dec: with the top-bar range starting on the change, nothing was marked.
  it('marks the counting change when it is the first snapshot in the chosen range', () => {
    const store = configureStore({
      reducer: {
        pageData: (s = { accountHistory: { data: { accountHistory: HISTORY } } }) => s,
        History: (s = { HistoryInfo: [] }) => s,
        Dashboard: (s = { DashBoardInfo: { startDate: '2026-12-05', endDate: '2026-12-20' } }) => s,
      },
    });
    render(<Provider store={store}><AccountSnapshotTable /></Provider>);
    expect(screen.queryByText('99 Issues')).not.toBeInTheDocument();
    expect(screen.getByText('New way of counting')).toBeInTheDocument();
  });

  it('opens a snapshot to show its breakdown', () => {
    renderTable();
    fireEvent.click(screen.getByText('190 Issues'));
    expect(screen.getByText('Open tasks by category')).toBeInTheDocument();
    expect(screen.getByText('Keywords spending money with zero sales')).toBeInTheDocument();
    expect(screen.getByText(/did not save a breakdown/)).toBeInTheDocument();
  });

  it('an older snapshot says only its totals were saved', () => {
    renderTable();
    fireEvent.click(screen.getByText('99 Issues'));
    expect(screen.getByText(/only saved its totals/)).toBeInTheDocument();
  });
});
