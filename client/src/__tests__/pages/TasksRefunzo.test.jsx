/**
 * Release 2: a reimbursement task found by Refunzo carries a button that takes the seller to Refunzo.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { configureStore } from '@reduxjs/toolkit';
import Tasks from '../../Pages/Tools/Tasks.jsx';
import tasksReducer from '../../redux/slices/TasksSlice.js';
import { seedTasksState } from '../helpers/seedTasksPage.js';

const link = vi.hoisted(() => ({ openRefunzo: vi.fn() }));
vi.mock('../../utils/refunzoLink.js', async (importOriginal) => ({ ...(await importOriginal()), openRefunzo: link.openRefunzo }));

vi.mock('../../services/stripeService.js', () => ({
  default: { startFixItCheckout: vi.fn(), getFixItSubscriptions: vi.fn(async () => []), getFixItAvailability: vi.fn(async () => ({ packages: {} })) },
}));

vi.mock('../../redux/slices/TasksSlice.js', async () => {
  const actual = await vi.importActual('../../redux/slices/TasksSlice.js');
  return {
    ...actual,
    fetchTaskOverview: () => ({ type: 'tasks/fetchTaskOverview/noop' }),
    fetchTaskRows: () => ({ type: 'tasks/fetchTaskRows/noop' }),
    updateTaskStatus: () => ({ type: 'tasks/updateTaskStatus/noop' }),
  };
});

const refunzoTask = (usesRefunzo) => ({
  taskId: 't-rz', productName: 'Shipment Discrepancy', asin: 'REFUNZO:shipment',
  errorCategory: 'inventory', errorType: 'refunzo_reimbursement',
  error: 'Reimbursement | Shipment Discrepancy: Refunzo found 2 claims Amazon may owe you for in the last 12 months.',
  solution: 'Refunzo prepares and tracks the claims for you.',
  status: 'pending', amount: 900, amountIsEstimated: true, effortMinutes: 5, impactWeight: 72, isQuickWin: false, priorityLevel: 'P1',
  renderData: { kind: 'shipment', claims: 2, top: [], usesRefunzo },
});

const renderTasks = (tasks) => render(
  <Provider store={configureStore({
    reducer: {
      tasks: tasksReducer,
      currency: () => ({ currency: '$' }),
      Auth: () => ({ user: { _id: 'u1' } }),
      Dashboard: () => ({ DashBoardInfo: { TotalProduct: [] } }),
      pageData: () => ({}),
    },
    preloadedState: { tasks: seedTasksState(tasks) },
  })}>
    <MemoryRouter><Tasks /></MemoryRouter>
  </Provider>
);

describe('Tasks page - reimbursements found by Refunzo', () => {
  it('offers "Recover it with Refunzo" with the pitch, and opens Refunzo from the tasks place', () => {
    renderTasks([refunzoTask(false)]);
    const button = screen.getByTestId('task-refunzo-cta');
    expect(button).toHaveTextContent('Recover it with Refunzo');
    expect(screen.getByText(/you pay only a commission on money recovered/)).toBeInTheDocument();
    fireEvent.click(button);
    expect(link.openRefunzo).toHaveBeenCalledWith('tasks', false);
  });

  it('sends a seller whose Amazon access was refused to reconnect Amazon', () => {
    renderTasks([{
      ...refunzoTask(false), taskId: 't-rc', asin: 'REFUNZO:reconnect', errorType: 'refunzo_reconnect', amount: 0, amountIsEstimated: false,
      productName: 'Reimbursements', error: 'Reimbursement | Reconnect Amazon: Amazon stopped giving us access.', priorityLevel: 'P2',
    }]);
    const reconnect = screen.getByTestId('task-refunzo-reconnect');
    expect(reconnect).toHaveTextContent('Reconnect Amazon');
    expect(reconnect.getAttribute('href')).toBe('/seller-central-checker/settings?tab=account-integration');
    expect(screen.queryByTestId('task-refunzo-cta')).not.toBeInTheDocument();
  });

  it('says "Open Refunzo" to a seller who already uses it', () => {
    link.openRefunzo.mockClear();
    renderTasks([refunzoTask(true)]);
    fireEvent.click(screen.getByTestId('task-refunzo-cta'));
    expect(screen.getByTestId('task-refunzo-cta')).toHaveTextContent('Open Refunzo');
    expect(link.openRefunzo).toHaveBeenCalledWith('tasks', true);
  });
});
