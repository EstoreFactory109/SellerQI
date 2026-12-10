/**
 * Every date preset in the Calendar sends the range it names (counted back from the latest day that
 * has data), and no preset reaches before the account's first data (account creation minus a month).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-date-range', () => ({ DateRange: () => <div data-testid="date-range" /> }));
vi.mock('react-date-range/dist/styles.css', () => ({}));
vi.mock('react-date-range/dist/theme/default.css', () => ({}));
vi.mock('react-spinners/PulseLoader', () => ({ default: () => null }));
const mockAxiosGet = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a) => mockAxiosGet(...a), create: () => ({ get: vi.fn(), post: vi.fn(), interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } }) } }));

const state = {};
const dispatched = [];
vi.mock('react-redux', () => ({
  useSelector: (fn) => { try { return fn(state); } catch { return undefined; } },
  useDispatch: () => (action) => { dispatched.push(action); return action; },
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn(), useLocation: () => ({ pathname: '/dashboard' }) }));

import Calender from '../../Components/Calender/Calender.jsx';

// Latest data day: Monday 30 Nov 2026.
const setState = (createdAt) => {
  state.Dashboard = { DashBoardInfo: { calendarMode: 'default', startDate: '2026-11-01', endDate: '2026-11-30', createdAccountDate: createdAt ? { createdAt } : undefined } };
  state.pageData = { dashboardPhase1: { data: { startDate: '2026-11-01', endDate: '2026-11-30' } } };
};

const pick = async (label) => {
  mockAxiosGet.mockReset();
  mockAxiosGet.mockResolvedValue({ status: 200, data: { data: {} } });
  const setPeriod = vi.fn();
  render(<Calender setOpenCalender={() => {}} setSelectedPeriod={setPeriod} />);
  fireEvent.click(screen.getByText(label));
  await waitFor(() => expect(mockAxiosGet).toHaveBeenCalled());
  const url = String(mockAxiosGet.mock.calls[0][0]);
  return { start: /startDate=([\d-]+)/.exec(url)?.[1], end: /endDate=([\d-]+)/.exec(url)?.[1], url, setPeriod };
};

beforeEach(() => { dispatched.length = 0; });

describe('Calendar presets (account created long ago)', () => {
  beforeEach(() => setState('2025-01-15T10:00:00Z'));
  const cases = [
    ['Yesterday', '2026-11-30', '2026-11-30'],
    ['Last 7 days', '2026-11-24', '2026-11-30'],
    ['This week', '2026-11-29', '2026-11-30'],
    ['Last week', '2026-11-22', '2026-11-28'],
    ['This month', '2026-11-01', '2026-11-30'],
    ['Last month', '2026-10-01', '2026-10-31'],
    ['Year to date', '2026-01-01', '2026-11-30'],
    ['Life Time', '2024-12-15', '2026-11-30'],
  ];
  for (const [label, start, end] of cases) {
    it(`${label} → ${start} to ${end}`, async () => {
      const r = await pick(label);
      expect(r.start).toBe(start);
      expect(r.end).toBe(end);
      expect(r.url).toContain(label === 'Last 7 days' ? 'periodType=last7' : 'periodType=custom');
    });
  }
});

describe('Last 30 days', () => {
  it('goes back to the default window (the dashboard endpoint), not a date range call', async () => {
    setState('2025-01-15T10:00:00Z');
    const r = await pick('Last 30 days');
    expect(r.url).toContain('/api/pagewise/dashboard');
  });
});

describe('Calendar presets (young account)', () => {
  it('Year to date and Life Time start at account creation minus a month, never earlier', async () => {
    setState('2026-10-15T10:00:00Z');
    const ytd = await pick('Year to date');
    expect(ytd.start).toBe('2026-09-15');
    expect(ytd.end).toBe('2026-11-30');
  });
  it('Life Time starts at account creation minus a month', async () => {
    setState('2026-10-15T10:00:00Z');
    const life = await pick('Life Time');
    expect(life.start).toBe('2026-09-15');
    expect(life.end).toBe('2026-11-30');
  });
});
