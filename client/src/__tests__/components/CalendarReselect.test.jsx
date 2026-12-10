/**
 * Once a range is applied, the Calendar must still let you pick another one: the latest selectable
 * day is the last day with data, not the end of the range applied now; "Last 7 days" counts back
 * from the data's end too.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const rangeProps = [];
vi.mock('react-date-range', () => ({ DateRange: (props) => { rangeProps.push(props); return <div data-testid="date-range" />; } }));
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

const setState = (info) => {
  state.Dashboard = { DashBoardInfo: info };
  state.pageData = { dashboardPhase1: { data: { startDate: '2026-11-01', endDate: '2026-11-30' } } };
};
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

beforeEach(() => { rangeProps.length = 0; dispatched.length = 0; mockAxiosGet.mockReset(); });

describe('Calendar after a range is applied', () => {
  it('shows the presets and the calendar together, and picking dates selects Custom range', async () => {
    setState({ calendarMode: 'last7', startDate: '2026-11-24', endDate: '2026-11-30' });
    render(<Calender setOpenCalender={() => {}} setSelectedPeriod={() => {}} />);
    expect(screen.getByText('Last 30 days')).toBeTruthy();
    await waitFor(() => expect(rangeProps.length).toBeGreaterThan(0));
    expect(screen.getByText('Last 7 days').closest('button').getAttribute('aria-selected')).toBe('true');
    act(() => rangeProps.at(-1).onChange({ selection: { startDate: new Date(2026, 10, 15), endDate: new Date(2026, 10, 25), key: 'selection' } }));
    await waitFor(() => expect(screen.getByText('Custom range').closest('button').getAttribute('aria-selected')).toBe('true'));
  });


  it('still lets you pick days after the applied range\'s end', async () => {
    setState({ calendarMode: 'custom', startDate: '2026-11-01', endDate: '2026-11-10' });
    render(<Calender setOpenCalender={() => {}} setSelectedPeriod={() => {}} />);
    await waitFor(() => expect(rangeProps.length).toBeGreaterThan(0));
    expect(ymd(rangeProps.at(-1).maxDate)).toBe('2026-11-30');
  });

  it('accepts a new selection straight away (the calendar sits beside the presets)', async () => {
    setState({ calendarMode: 'custom', startDate: '2026-11-01', endDate: '2026-11-10' });
    render(<Calender setOpenCalender={() => {}} setSelectedPeriod={() => {}} />);
    await waitFor(() => expect(rangeProps.length).toBeGreaterThan(0));
    const sel = { startDate: new Date(2026, 10, 15), endDate: new Date(2026, 10, 25), key: 'selection' };
    act(() => rangeProps.at(-1).onChange({ selection: sel }));
    await waitFor(() => expect(ymd(rangeProps.at(-1).ranges[0].endDate)).toBe('2026-11-25'));
  });

  it('"Last 7 days" counts back from the latest data day, not the applied end', async () => {
    setState({ calendarMode: 'custom', startDate: '2026-11-01', endDate: '2026-11-10' });
    mockAxiosGet.mockResolvedValue({ status: 200, data: { data: {} } });
    render(<Calender setOpenCalender={() => {}} setSelectedPeriod={() => {}} />);
    fireEvent.click(screen.getByText('Last 7 days'));
    await waitFor(() => expect(mockAxiosGet).toHaveBeenCalled());
    const url = String(mockAxiosGet.mock.calls[0][0]);
    expect(url).toContain('startDate=2026-11-24');
    expect(url).toContain('endDate=2026-11-30');
  });
});
