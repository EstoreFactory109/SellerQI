import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import DashboardLoadingStatus, { describeDashboardLoading, SLOW_LOAD_MS } from '../../Components/Dashboard/DashboardLoadingStatus.jsx';
import StatCard from '../../Components/Shared/StatCard.jsx';

const sections = (states) => states.map((s, i) => ({ key: `s${i}`, label: `Section ${i}`, ...s }));

describe('describeDashboardLoading', () => {
  it('counts the sections that are ready on first load', () => {
    const out = describeDashboardLoading({ sections: sections([{ ready: true }, { ready: false }, { ready: true }]) });
    expect(out).toEqual(expect.objectContaining({ visible: true, busy: true, text: 'Loading your data… 2 of 3 sections ready', hint: null }));
  });

  it('names the dates being loaded after a date change', () => {
    const out = describeDashboardLoading({ sections: sections([{ ready: false }, { ready: true }]), isUpdate: true, rangeLabel: 'Nov 1, 2026 - Nov 30, 2026' });
    expect(out.text).toBe('Updating figures for Nov 1, 2026 - Nov 30, 2026…');
  });

  it('adds the large-account hint once loading has taken 15 seconds', () => {
    const s = sections([{ ready: false }]);
    expect(describeDashboardLoading({ sections: s, elapsedMs: SLOW_LOAD_MS - 1 }).hint).toBeNull();
    expect(describeDashboardLoading({ sections: s, elapsedMs: SLOW_LOAD_MS }).hint).toBe('Large accounts can take up to a minute.');
  });

  it('is hidden once everything has loaded', () => {
    expect(describeDashboardLoading({ sections: sections([{ ready: true }, { ready: true }]) }).visible).toBe(false);
  });

  it('a failed section ends the loading and says the figures could not load', () => {
    const out = describeDashboardLoading({ sections: sections([{ ready: true }, { ready: false, failed: true }]) });
    expect(out).toEqual(expect.objectContaining({ visible: true, busy: false, text: 'Some figures could not load. Refresh the page to try again.' }));
  });

  it('a single section says only "Loading your data…"', () => {
    expect(describeDashboardLoading({ sections: sections([{ ready: false }]) }).text).toBe('Loading your data…');
  });
});

describe('<DashboardLoadingStatus />', () => {
  afterEach(() => vi.useRealTimers());

  it('is a polite status line while loading and disappears when done', () => {
    const { rerender, container } = render(<DashboardLoadingStatus sections={sections([{ ready: false }, { ready: true }])} />);
    const line = screen.getByRole('status');
    expect(line).toHaveAttribute('aria-live', 'polite');
    expect(line).toHaveTextContent('Loading your data… 1 of 2 sections ready');

    rerender(<DashboardLoadingStatus sections={sections([{ ready: true }, { ready: true }])} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the hint after 15 seconds', () => {
    vi.useFakeTimers();
    render(<DashboardLoadingStatus sections={sections([{ ready: false }])} />);
    expect(screen.queryByText('Large accounts can take up to a minute.')).toBeNull();
    act(() => { vi.advanceTimersByTime(SLOW_LOAD_MS + 1000); });
    expect(screen.getByText('Large accounts can take up to a minute.')).toBeInTheDocument();
  });
});

describe('<StatCard loading />', () => {
  it('names the card and says it is loading, so the box does not read as missing data', () => {
    render(<StatCard label='Money Amazon owes you' value='$0.00' loading />);
    expect(screen.getByText('Money Amazon owes you')).toBeInTheDocument();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
  });
});
