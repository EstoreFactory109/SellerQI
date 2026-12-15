/**
 * The date picker's two calendars must stay still while a range is being picked: clicking a day
 * must not move the months, otherwise the second click lands on a different day.
 * This uses the real react-date-range (other Calendar tests replace it with a stub, so they
 * cannot see the calendars move). All dates are invented.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-date-range/dist/styles.css', () => ({}));
vi.mock('react-date-range/dist/theme/default.css', () => ({}));
vi.mock('react-spinners/PulseLoader', () => ({ default: () => null }));
vi.mock('axios', () => ({ default: { get: vi.fn(), create: () => ({ get: vi.fn(), post: vi.fn(), interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } }) } }));

const state = {};
vi.mock('react-redux', () => ({
  useSelector: (fn) => { try { return fn(state); } catch { return undefined; } },
  useDispatch: () => (action) => action,
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn(), useLocation: () => ({ pathname: '/dashboard' }) }));

import Calender from '../../Components/Calender/Calender.jsx';

// Two calendars show: October 2026 (first) and November 2026 (second).
const setState = () => {
  state.Dashboard = { DashBoardInfo: { calendarMode: 'custom', startDate: '2026-10-15', endDate: '2026-11-10' } };
  state.pageData = { dashboardPhase1: { data: { startDate: '2026-10-15', endDate: '2026-11-30' } } };
};

const monthNames = (container) =>
  Array.from(container.querySelectorAll('.rdrMonthName')).map((n) => n.textContent.trim());

// A day button inside the n-th shown month (0 = first), found by its number.
const dayButton = (container, monthIndex, dayNumber) => {
  const month = container.querySelectorAll('.rdrMonth')[monthIndex];
  const buttons = Array.from(month.querySelectorAll('button.rdrDay:not(.rdrDayPassive):not(.rdrDayDisabled)'));
  return buttons.find((b) => b.querySelector('.rdrDayNumber span')?.textContent.trim() === String(dayNumber));
};

// The library's day cells react to mouse down + mouse up (not "click").
const pick = (button) => {
  fireEvent.mouseEnter(button);
  fireEvent.mouseDown(button);
  fireEvent.mouseUp(button);
};

beforeEach(() => setState());

describe('Calendar months while picking a range', () => {
  it('keeps both months in place after the first click in the second month', async () => {
    const { container } = render(<Calender setOpenCalender={() => {}} setSelectedPeriod={() => {}} />);
    await waitFor(() => expect(container.querySelectorAll('.rdrMonth').length).toBe(2));
    const before = monthNames(container);
    expect(before.length).toBe(2);

    pick(dayButton(container, 1, 5));

    await waitFor(() => expect(screen.getByText('To').nextSibling.textContent).toBe('Nov 5, 2026'));
    expect(monthNames(container)).toEqual(before);
  });

  it('keeps both months in place after the first click in the first month', async () => {
    const { container } = render(<Calender setOpenCalender={() => {}} setSelectedPeriod={() => {}} />);
    await waitFor(() => expect(container.querySelectorAll('.rdrMonth').length).toBe(2));
    const before = monthNames(container);

    pick(dayButton(container, 0, 20));

    await waitFor(() => expect(screen.getByText('From').nextSibling.textContent).toBe('Oct 20, 2026'));
    expect(monthNames(container)).toEqual(before);
  });

  it('gives the range the two days clicked (start in the first month, end in the second)', async () => {
    const { container } = render(<Calender setOpenCalender={() => {}} setSelectedPeriod={() => {}} />);
    await waitFor(() => expect(container.querySelectorAll('.rdrMonth').length).toBe(2));

    pick(dayButton(container, 0, 20));
    pick(dayButton(container, 1, 5));

    const from = screen.getByText('From').nextSibling.textContent;
    const to = screen.getByText('To').nextSibling.textContent;
    expect(from).toBe('Oct 20, 2026');
    expect(to).toBe('Nov 5, 2026');
  });
});
