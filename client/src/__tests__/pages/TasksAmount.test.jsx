/**
 * Tests for the recoverable-$ wiring on the Tasks page.
 *
 * Renders the real Tasks component against a mock store so the amount display,
 * per-severity aggregate, highest-first ordering, and CSV column are all
 * verified as the user actually sees them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { configureStore } from '@reduxjs/toolkit';
import Tasks from '../../Pages/Tools/Tasks.jsx';
import tasksReducer from '../../redux/slices/TasksSlice.js';
import { seedTasksState } from '../helpers/seedTasksPage.js';

// The store is seeded with what GET /tasks/overview and the first page of /tasks/list return
// for these tasks (helpers/seedTasksPage.js), so the page renders without a request.
// The Fix it packages are on by default (VITE_FIX_IT_PACKAGES=false hides them); the
// "switched off" block below flips it.
const flags = vi.hoisted(() => ({ FIX_IT_PACKAGES: true }));
vi.mock('../../utils/featureFlags.js', async (importOriginal) => ({
  ...(await importOriginal()),
  get FIX_IT_PACKAGES() { return flags.FIX_IT_PACKAGES; },
}));

const stripe = vi.hoisted(() => ({
  startFixItCheckout: vi.fn(),
  getFixItSubscriptions: vi.fn(async () => []),
  getFixItAvailability: vi.fn(async () => ({ country: 'US', region: 'NA', packages: {} })),
}));
vi.mock('../../services/stripeService.js', () => ({ default: stripe }));

vi.mock('../../redux/slices/TasksSlice.js', async () => {
  const actual = await vi.importActual('../../redux/slices/TasksSlice.js');
  return {
    ...actual,
    fetchTaskOverview: () => ({ type: 'tasks/fetchTaskOverview/noop' }),
    fetchTaskRows: () => ({ type: 'tasks/fetchTaskRows/noop' }),
    updateTaskStatus: () => ({ type: 'tasks/updateTaskStatus/noop' }),
  };
});

const makeTask = (over = {}) => ({
  taskId: over.taskId,
  productName: over.productName || 'Product',
  asin: over.asin || 'B000',
  errorCategory: over.errorCategory || 'profitability',
  errorType: over.errorType || 'negative_profit',
  error: over.error || 'Some error text',
  solution: over.solution || 'Some solution text',
  status: 'pending',
  amount: over.amount ?? 0,
  amountIsEstimated: over.amountIsEstimated ?? false,
  // Server-provided (TaskPrioritizationService); values below match its real tables.
  effortMinutes: over.effortMinutes ?? 15,
  impactWeight: over.impactWeight ?? 85,
  isQuickWin: over.isQuickWin ?? false,
});

const negProfit = (over) => makeTask({ errorCategory: 'profitability', errorType: 'negative_profit', effortMinutes: 15, impactWeight: 85, ...over });
const adsQuick = (over) => makeTask({ errorCategory: 'sponsoredAds', effortMinutes: 2, impactWeight: 65, isQuickWin: true, ...over });

// Ordered by money desc, diversity cap 2 per errorType:
//   High impact (6, full) : Big 572.57, Buy box 214.55, Wasted 187.41,
//                           Small 10.50, Term 9, Term 8   => A$1,002.03
//   Quick wins (spillover): Acos 3, Acos 2                => A$5.00
//   Everything else        : Zero 0
const TASKS = [
  negProfit({ taskId: 't-small', asin: 'B001', error: 'Small loss', amount: 10.5 }),
  negProfit({ taskId: 't-big', asin: 'B002', error: 'Big loss', amount: 572.57 }),
  adsQuick({ taskId: 't-mid', asin: 'B003', errorType: 'wasted_spend_keyword', error: 'Wasted spend', amount: 187.41 }),
  negProfit({ taskId: 't-zero', asin: 'B004', error: 'No amount task', amount: 0 }),
  makeTask({ taskId: 't-est', asin: 'B005', errorCategory: 'conversion', errorType: 'no_buybox', error: 'Buy box lost', amount: 214.55, amountIsEstimated: true, effortMinutes: 15, impactWeight: 80 }),
  adsQuick({ taskId: 't-q1', asin: 'B006', errorType: 'search_term_zero_sales', error: 'Term one', amount: 9 }),
  adsQuick({ taskId: 't-q2', asin: 'B007', errorType: 'search_term_zero_sales', error: 'Term two', amount: 8 }),
  adsQuick({ taskId: 't-q3', asin: 'B008', errorType: 'high_acos', error: 'Acos one', amount: 3, effortMinutes: 5, impactWeight: 58 }),
  adsQuick({ taskId: 't-q4', asin: 'B009', errorType: 'high_acos', error: 'Acos two', amount: 2, effortMinutes: 5, impactWeight: 58 }),
];

const makeStore = (tasks, groups = [], currency = 'A$', route = '/') => configureStore({
  reducer: {
    tasks: tasksReducer,
    currency: () => ({ currency }),
    Auth: () => ({ user: { _id: 'u1' } }),
    Dashboard: () => ({ DashBoardInfo: { TotalProduct: [] } }),
    pageData: () => ({}),
  },
  preloadedState: {
    tasks: seedTasksState(tasks, {
      route,
      extras: { groups, taskRenewalDate: renewal.taskRenewalDate, lastReconciledAt: renewal.lastReconciledAt, accountHealth: renewal.accountHealth },
    }),
  },
});

// The page reads ?category=&type= for Dashboard deep-links, so it needs a Router.
// Renewal fields the store seeds; tests reset them below.
const renewal = { taskRenewalDate: null, lastReconciledAt: null, accountHealth: null };
afterEach(() => { renewal.taskRenewalDate = null; renewal.lastReconciledAt = null; renewal.accountHealth = null; });

const renderTasks = (tasks = TASKS, { groups = [], route = '/', currency = 'A$' } = {}) =>
  render(
    <Provider store={makeStore(tasks, groups, currency, route)}>
      <MemoryRouter initialEntries={[route]}><Tasks /></MemoryRouter>
    </Provider>
  );

describe('Tasks page - recoverable amount', () => {
  it('shows each task\'s amount in the account currency, not a hardcoded $', () => {
    renderTasks();
    expect(screen.getByText('A$572.57')).toBeInTheDocument();
    expect(screen.getByText('A$187.41')).toBeInTheDocument();
    expect(screen.getByText('A$10.50')).toBeInTheDocument();
  });

  it('marks an estimated amount with an asterisk', () => {
    renderTasks();
    expect(screen.getByText('A$214.55*')).toBeInTheDocument();
  });

  it('omits the amount entirely for a task with no recoverable value (no "A$0.00" noise)', () => {
    renderTasks();
    fireEvent.click(screen.getByText('Everything else').closest('button'));
    expect(screen.getByText(/No amount task/)).toBeInTheDocument();
    expect(screen.queryByText('A$0.00')).not.toBeInTheDocument();
  });

  it('sums individual task impact per bucket', () => {
    renderTasks();
    expect(screen.getByText(/A\$1,002\.03 task impact/)).toBeInTheDocument();
    expect(screen.getByText(/A\$5\.00 task impact/)).toBeInTheDocument();
  });

  it('does not show a group aggregate when the group has no recoverable amount', () => {
    renderTasks([makeTask({ taskId: 't-none', asin: 'B0NONE', error: 'Nothing to reclaim here', amount: 0 })]);
    expect(screen.queryByText(/recoverable/)).not.toBeInTheDocument();
  });
});

describe('Tasks page - the three buckets', () => {
  it('renders the three buckets with their guidance subtitles', () => {
    renderTasks();
    expect(screen.getByText('High impact')).toBeInTheDocument();
    expect(screen.getByText('Do these first')).toBeInTheDocument();
    expect(screen.getByText('Quick wins')).toBeInTheDocument();
    expect(screen.getByText('Under 5 minutes each')).toBeInTheDocument();
    expect(screen.getByText('Everything else')).toBeInTheDocument();
  });

  it('no longer shows the old severity grouping', () => {
    renderTasks();
    expect(screen.queryByText('High priority')).not.toBeInTheDocument();
    expect(screen.queryByText('Medium priority')).not.toBeInTheDocument();
  });

  it('fills High impact by money first and orders it descending', () => {
    const { container } = renderTasks();
    const text = container.textContent;
    const idx = (label) => text.indexOf(label);

    expect(idx('Big loss')).toBeLessThan(idx('Buy box lost'));
    expect(idx('Buy box lost')).toBeLessThan(idx('Wasted spend'));
    expect(idx('Wasted spend')).toBeLessThan(idx('Small loss'));
  });

  it('caps High impact at 6 and spills the remaining quick tasks into Quick wins', () => {
    renderTasks();
    // 6 in High impact => the two cheapest quick tasks land in Quick wins instead.
    const highImpactHeader = screen.getByText('High impact').closest('button');
    expect(within(highImpactHeader).getByText('6')).toBeInTheDocument();

    const quickHeader = screen.getByText('Quick wins').closest('button');
    expect(within(quickHeader).getByText('2')).toBeInTheDocument();
    expect(screen.getByText(/Acos one/)).toBeInTheDocument();
    expect(screen.getByText(/Acos two/)).toBeInTheDocument();
  });

  it('honours the per-errorType diversity cap so one problem cannot fill High impact', () => {
    // 10 wasted-keyword tasks, nothing else: only 2 may be highlighted.
    const many = Array.from({ length: 10 }, (_, i) =>
      adsQuick({ taskId: `k${i}`, asin: `B10${i}`, errorType: 'wasted_spend_keyword', error: `Keyword ${i}`, amount: 500 - i })
    );
    renderTasks(many);

    const highImpactHeader = screen.getByText('High impact').closest('button');
    expect(within(highImpactHeader).getByText('2')).toBeInTheDocument();
  });

  it('shows a human-readable effort hint per task', () => {
    renderTasks();
    expect(screen.getAllByText('~2 min').length).toBeGreaterThan(0);
    expect(screen.getAllByText('~15 min').length).toBeGreaterThan(0);
  });
});

// Mirrors what the server sends: issue-type aggregates identical to the figures
// the Dashboard's "Top things to fix" reports.
const GROUPS = [
  { id: 'sponsoredAds:wasted_spend_keyword', category: 'sponsoredAds', issueType: 'wasted_spend_keyword', title: 'Keywords spending money with zero sales', count: 93, totalAmount: 187.41 },
  { id: 'profitability:negative_profit', category: 'profitability', issueType: 'negative_profit', title: 'Products losing money on every sale', count: 9, totalAmount: 572.57 },
];

describe('Tasks page - staying consistent with the Dashboard', () => {
  it('shows a highlighted row its standing inside the dashboard figure', () => {
    renderTasks(TASKS, { groups: GROUPS });
    // A A$187.41 keyword task row must read as a slice of the dashboard's A$187.41,
    // not as a contradiction of it.
    expect(screen.getByText(/1 of 93 · Keywords spending money with zero sales · A\$187\.41 task-group impact/)).toBeInTheDocument();
  });

  it('omits the standing line when the group holds only one task', () => {
    const groups = [{ id: 'profitability:negative_profit', category: 'profitability', issueType: 'negative_profit', title: 'Solo', count: 1, totalAmount: 10 }];
    renderTasks([negProfit({ taskId: 'solo', asin: 'B1', error: 'Only one', amount: 10 })], { groups });
    expect(screen.queryByText(/1 of 1/)).not.toBeInTheDocument();
  });

  it('narrows to one issue type when arriving from a Dashboard opportunity', () => {
    renderTasks(TASKS, { groups: GROUPS, route: '/?category=profitability&type=negative_profit' });

    expect(screen.getByText(/the tasks behind that dashboard figure/)).toBeInTheDocument();
    // Profitability rows survive; ads rows are filtered out.
    expect(screen.getByText(/Big loss/)).toBeInTheDocument();
    expect(screen.queryByText(/Wasted spend/)).not.toBeInTheDocument();
  });

  it('narrows to one product when arriving from a "products to fix" row', () => {
    renderTasks(TASKS, { groups: GROUPS, route: '/?asin=B002' });

    expect(screen.getByText(/every open issue on that product/)).toBeInTheDocument();
    expect(screen.getByText(/Big loss/)).toBeInTheDocument();      // B002
    expect(screen.queryByText(/Small loss/)).not.toBeInTheDocument(); // B001
  });

  it('degrades to the unfiltered list when the linked ASIN matches nothing', () => {
    renderTasks(TASKS, { groups: GROUPS, route: '/?asin=B0NOTHERE' });

    expect(screen.queryByText(/every open issue on that product/)).not.toBeInTheDocument();
    expect(screen.getByText(/Big loss/)).toBeInTheDocument();
    expect(screen.getByText(/Small loss/)).toBeInTheDocument();
  });

  it('degrades to the unfiltered list when the linked type matches nothing (stale link)', () => {
    renderTasks(TASKS, { groups: GROUPS, route: '/?category=profitability&type=some_retired_name' });

    // No misleading banner, and the seller is not stranded on an empty page.
    expect(screen.queryByText(/the tasks behind that dashboard figure/)).not.toBeInTheDocument();
    expect(screen.getByText(/Big loss/)).toBeInTheDocument();
  });
});

describe('Tasks page - CSV export', () => {
  let capturedCsv;
  let originalBlob;
  let originalCreate;

  beforeEach(() => {
    capturedCsv = null;
    originalBlob = global.Blob;
    // Capture the CSV string handed to the Blob constructor - jsdom's Blob has no
    // reliable async text() here, and the string is what we actually want to assert.
    global.Blob = class {
      constructor(parts) { capturedCsv = parts.join(''); }
    };
    global.URL.createObjectURL = vi.fn(() => 'blob:mock');
    global.URL.revokeObjectURL = vi.fn();
    originalCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      const el = originalCreate(tag);
      if (tag === 'a') el.click = vi.fn();
      return el;
    });
  });

  afterEach(() => {
    global.Blob = originalBlob;
    vi.restoreAllMocks();
  });

  it('"Export selected" includes Task Impact and Estimated columns, blank for zero-amount rows, and keeps the comma-safe quoting', () => {
    renderTasks();
    fireEvent.click(screen.getByText('Everything else').closest('button'));
    for (const header of ['High impact', 'Quick wins', 'Everything else']) {
      const row = screen.getByText(header).closest('div');
      fireEvent.click(within(row).getByRole('button', { name: 'Select group' }));
    }
    screen.getByRole('button', { name: 'Export selected' }).click();

    expect(capturedCsv).toBeTruthy();
    const lines = capturedCsv.split('\n');

    expect(lines[0]).toBe('Product,ASIN,Error Category,Error,How To Solve,Task Impact,Impact Type,Estimated,Status');

    // measured amount -> quoted figure, Estimated cell blank
    const bigRow = lines.find(l => l.includes('Big loss'));
    expect(bigRow).toContain('"A$572.57"');
    expect(bigRow).toMatch(/"A\$572\.57",task impact,,Pending$/);

    // estimated amount -> Estimated cell says Yes, so the caveat survives export
    const estRow = lines.find(l => l.includes('Buy box lost'));
    // ...and says the Buy Box figure is lost sales, not profit
    expect(estRow).toMatch(/"A\$214\.55",lost sales,Yes,Pending$/);

    // zero-amount row leaves both cells empty rather than printing A$0.00
    const zeroRow = lines.find(l => l.includes('No amount task'));
    expect(zeroRow).not.toContain('A$0.00');
    expect(zeroRow).toMatch(/,,,,Pending$/);
  });

  it('"Export CSV" downloads every matching task from the server, with the page\'s filters', async () => {
    const axiosInstance = (await import('../../config/axios.config.js')).default;
    const get = vi.spyOn(axiosInstance, 'get').mockResolvedValue({ data: new global.Blob(['csv']) });
    renderTasks(TASKS, { route: '/?category=profitability&type=negative_profit' });
    fireEvent.click(screen.getByRole('button', { name: /export csv/i }));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/pagewise/tasks/export.csv', expect.objectContaining({
      params: { category: 'profitability', type: 'negative_profit', status: 'pending' },
      responseType: 'blob',
    })));
  });
});

// Opening the packages re-checks what this marketplace can still buy; nothing is pickable until then.
const packagesLoaded = () => waitFor(() => expect(screen.queryByText('Checking which packages are available…')).not.toBeInTheDocument());

describe('Tasks page - Fix it', () => {
  it('no longer shows the completion progress line', () => {
    renderTasks();
    expect(screen.queryByText(/You've completed/)).not.toBeInTheDocument();
    expect(screen.queryByText(/keep going/)).not.toBeInTheDocument();
    expect(screen.queryByText(/still pending/)).not.toBeInTheDocument();
  });

  it('shows a Fix it button that opens the three packages', () => {
    renderTasks();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Fix it/ }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('$25')).toBeInTheDocument();
    expect(within(dialog).getByText('$299')).toBeInTheDocument();
    expect(within(dialog).getByText('$499')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Purchase' })).toBeDisabled();
  });

  it('shows the number of open tasks, the same count as the sidebar badge', () => {
    renderTasks();
    const open = TASKS.filter((t) => t.status !== 'completed' && t.status !== 'resolved').length;
    expect(screen.getByTestId('total-tasks')).toHaveTextContent(String(open));
    expect(screen.getByText(/^open tasks$/)).toBeInTheDocument();
    expect(screen.queryByText(/in total/)).not.toBeInTheDocument();
  });

  it('uses the singular for one task, and explains an empty list', () => {
    renderTasks([makeTask({ taskId: 'only', asin: 'B1' })]);
    expect(screen.getByText(/^open task$/)).toBeInTheDocument();
    expect(screen.queryByText(/^open tasks$/)).not.toBeInTheDocument();
  });

  it('does not count finished or auto-resolved tasks', () => {
    renderTasks([
      makeTask({ taskId: 'a', asin: 'B1' }),
      { ...makeTask({ taskId: 'b', asin: 'B2' }), status: 'completed' },
      { ...makeTask({ taskId: 'c', asin: 'B3' }), status: 'resolved' },
    ]);
    expect(screen.getByTestId('total-tasks')).toHaveTextContent('1');
  });

  // Nothing to fix means nothing to sell: no button, just the explanation.
  it('shows the total but no Fix it button when there are no tasks', () => {
    renderTasks([]);
    expect(screen.queryByRole('button', { name: /Fix it/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('total-tasks')).toHaveTextContent('0');
    expect(screen.getByText(/No tasks yet/)).toBeInTheDocument();
  });

  it('closes the packages again', () => {
    renderTasks();
    fireEvent.click(screen.getByRole('button', { name: /Fix it/ }));
    fireEvent.click(screen.getByLabelText('Close'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Purchase goes to Stripe checkout with the package and what the seller is looking at', async () => {
    stripe.startFixItCheckout.mockReturnValue(new Promise(() => {})); // the page is left for Stripe
    renderTasks();
    fireEvent.click(screen.getByRole('button', { name: /Fix it/ }));
    await packagesLoaded();
    fireEvent.click(screen.getByRole('radio', { name: /Standard/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Subscribe for $299/month' }));
    expect(stripe.startFixItCheckout).toHaveBeenCalledWith({
      packageId: 'standard', openTasks: 9, monthlyRecoverable: 792.48, atStakeCurrency: 'A$',
    });
    expect(await screen.findByRole('button', { name: 'Redirecting to secure checkout…' })).toBeDisabled();
  });

  it('says so when checkout cannot start, and lets the seller try again', async () => {
    stripe.startFixItCheckout.mockRejectedValue({ response: { data: { message: 'Fix it packages cannot be bought right now. Please contact support.' } } });
    renderTasks();
    fireEvent.click(screen.getByRole('button', { name: /Fix it/ }));
    await packagesLoaded();
    fireEvent.click(screen.getByRole('radio', { name: /Trial/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Purchase for $25' }));
    expect(await screen.findByText(/cannot be bought right now/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Purchase for $25' })).toBeEnabled();
  });

  it('a Trial already bought for this marketplace cannot be bought again here', async () => {
    stripe.getFixItAvailability.mockResolvedValue({ country: 'US', region: 'NA', packages: { trial: { available: false, reason: 'purchased' } } });
    renderTasks();
    fireEvent.click(screen.getByRole('button', { name: /Fix it/ }));
    expect(await screen.findByText('Purchased · US (NA)')).toBeInTheDocument();
    expect(screen.getByText(/Pick a package for your US \(NA\) marketplace/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Trial/ }));
    expect(screen.queryByRole('button', { name: 'Purchase for $25' })).not.toBeInTheDocument();
    stripe.getFixItAvailability.mockResolvedValue({ country: 'US', region: 'NA', packages: {} });
  });

  it('back from Stripe without paying: says nothing was charged', () => {
    renderTasks(TASKS, { route: '/?fixit=cancelled' });
    expect(screen.getByText(/Payment cancelled — nothing was charged/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/Payment cancelled/)).not.toBeInTheDocument();
  });
});

describe('Tasks page - urgency card', () => {
  // TASKS: A$1,007.03 of individual task impact over 9 tasks.
  //   profitability:negative_profit 583.07, conversion:no_buybox 214.55 (est.),
  //   sponsoredAds:wasted_spend_keyword 187.41, search_term_zero_sales 17, high_acos 5
  // The Buy Box figure is lost REVENUE, so the profit headline is A$792.48 and the
  // A$214.55 is shown beside it as sales at risk.
  afterEach(() => { vi.useRealTimers(); });

  it('leads with potential profit impact in large type', () => {
    renderTasks(TASKS, { groups: GROUPS });
    const headline = screen.getByTestId('urgency-headline');
    expect(headline).toHaveTextContent('A$792estimate');
    expect(headline).not.toHaveTextContent('(est.)');
    expect(screen.getByText(/across/)).toHaveTextContent('across 7 of your 9 open tasks (the others carry no recurring profit amount)');
    expect(screen.getByText('Potential Profit Impact')).toBeInTheDocument();
  });

  it('has no row of three stat boxes under the headline', () => {
    renderTasks();
    expect(screen.queryByText('Headline impact')).not.toBeInTheDocument();
    expect(screen.queryByText('All task amounts added')).not.toBeInTheDocument();
  });

  it('does not show real-time loss language', () => {
    renderTasks();
    expect(screen.queryByTestId('live-loss')).not.toBeInTheDocument();
    expect(screen.queryByText(/lost since you opened this page/)).not.toBeInTheDocument();
    expect(screen.queryByText(/every month/)).not.toBeInTheDocument();
  });

  it('lists individual task impact with amounts, biggest first', () => {
    renderTasks(TASKS, { groups: GROUPS });
    const leaking = screen.getByText(/Individual task impact/).parentElement;
    const text = leaking.textContent;
    expect(text).toContain('Products losing money on every sale');
    expect(text).toContain('A$583');
    expect(text).toContain('Keywords spending money with zero sales');
    expect(text.indexOf('Products losing')).toBeLessThan(text.indexOf('Keywords spending'));
  });

  it('marks the headline (est.) when most of the money is estimated', () => {
    renderTasks([makeTask({ taskId: 'e', asin: 'B1', amount: 100, amountIsEstimated: true })]);
    expect(screen.getByTestId('urgency-headline')).toHaveTextContent('(est.)');
  });

  it('says the figures are estimates from the last 30 days, not guarantees', () => {
    renderTasks();
    expect(screen.getByText(/last 30 days.*recurring profit only.*may not add up to the headline/)).toBeInTheDocument();
  });

  it('shows lost sales beside the profit headline, never inside it', () => {
    renderTasks();
    const separate = screen.getByTestId('urgency-separate-figures');
    expect(separate).toHaveTextContent('Not included above');
    expect(separate).toHaveTextContent('A$215 of sales at risk');
    expect(separate).toHaveTextContent('revenue, not profit');
  });

  it('shows one-time claims beside the profit headline, never inside it', () => {
    renderTasks([
      makeTask({ taskId: 'p', asin: 'B1', amount: 100 }),
      makeTask({ taskId: 's', asin: 'SHIPMENT:FBA1', errorCategory: 'inventory', errorType: 'inbound_shortage', amount: 499.5, amountIsEstimated: true }),
    ]);
    expect(screen.getByTestId('urgency-headline')).toHaveTextContent('A$100estimate');
    expect(screen.getByTestId('urgency-separate-figures')).toHaveTextContent('A$500 in one-time claims');
  });

  it('shows capital stuck in stock separately, never inside the monthly figure', () => {
    renderTasks([
      makeTask({ taskId: 'm', asin: 'B1', amount: 300 }),
      { ...makeTask({ taskId: 'c', asin: 'B2', errorCategory: 'inventory', errorType: 'stranded_inventory' }), capitalAmount: 5000 },
    ]);
    expect(screen.getByTestId('urgency-headline')).toHaveTextContent('A$300estimate');
    expect(screen.getByText(/of capital stuck in unsellable stock/)).toHaveTextContent('A$5,000');
  });

  it('falls back to a task count when no open task carries money', () => {
    renderTasks([makeTask({ taskId: 'r', asin: 'B1', errorCategory: 'ranking', errorType: 'titleresult_char_limit', amount: 0 })]);
    expect(screen.getByTestId('urgency-headline')).toHaveTextContent('1 open task needs your attention');
    expect(screen.queryByText(/every month/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Fix it/ })).toBeInTheDocument();
  });

  it('has no separate risk banner: account risk lives inside the one card', () => {
    renderTasks([
      ...TASKS,
      makeTask({ taskId: 'acct', asin: 'ACCOUNT', errorCategory: 'account', errorType: 'PolicyViolations', impactWeight: 90 }),
    ]);
    const card = screen.getByRole('region', { name: 'Potential profit impact from open tasks' });
    const risk = within(card).getByRole('alert');
    expect(risk).toHaveTextContent('1 issue puts your selling account at risk');
    expect(risk).toHaveTextContent('Policy Violations');
    expect(within(card).getByText(/account at risk/i, { selector: 'span' })).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  // Kulture Games: a product safety issue on an account Amazon rates Healthy (336).
  it('does not say "account at risk" when Amazon rates the account Healthy', () => {
    renewal.accountHealth = { status: 'Healthy', ahrScore: 336, accountStatus: 'NORMAL' };
    renderTasks([
      ...TASKS,
      makeTask({ taskId: 'acct', asin: 'ACCOUNT', errorCategory: 'account', errorType: 'PolicyViolations', impactWeight: 90 }),
    ]);
    const card = screen.getByRole('region', { name: 'Potential profit impact from open tasks' });
    const risk = within(card).getByRole('alert');
    expect(risk).toHaveTextContent('1 account issue needs attention');
    expect(risk).toHaveTextContent('Policy Violations');
    expect(risk).toHaveTextContent('Amazon rates your account Healthy (rating 336). Fix these before they affect it.');
    // ("sales at risk" elsewhere on the card is about revenue, not the account.)
    expect(card).not.toHaveTextContent(/account at risk/i);
    expect(within(card).queryByText(/Action needed — account at risk/)).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent(/suspended/);
  });

  // Basecamp, 8 Dec: the Tasks banner said 1 account issue while Account Issues said 2.
  it('says how many account issues are open in all when some are below the risk line', () => {
    renewal.accountHealth = { status: 'Healthy', ahrScore: 336, accountStatus: 'NORMAL' };
    renderTasks([
      ...TASKS,
      makeTask({ taskId: 'acct', asin: 'ACCOUNT', errorCategory: 'account', errorType: 'PolicyViolations', impactWeight: 90 }),
      makeTask({ taskId: 'acct2', asin: 'ACCOUNT', errorCategory: 'account', errorType: 'negativeFeedbacks', impactWeight: 20 }),
    ]);
    const risk = within(screen.getByRole('region', { name: 'Potential profit impact from open tasks' })).getByRole('alert');
    expect(risk).toHaveTextContent('1 account issue needs attention');
    expect(within(risk).getByTestId('account-open-total')).toHaveTextContent('2 open on Account Issues in all; the other one is smaller.');
  });

  it('says "account at risk" when Amazon does', () => {
    renewal.accountHealth = { status: 'At Risk', ahrScore: 150, accountStatus: 'AT_RISK' };
    renderTasks([
      ...TASKS,
      makeTask({ taskId: 'acct', asin: 'ACCOUNT', errorCategory: 'account', errorType: 'PolicyViolations', impactWeight: 90 }),
    ]);
    const card = screen.getByRole('region', { name: 'Potential profit impact from open tasks' });
    expect(within(card).getByRole('alert')).toHaveTextContent('1 issue puts your selling account at risk');
    expect(within(card).getByText(/account at risk/i, { selector: 'span' })).toBeInTheDocument();
  });

  it('shows no account risk when no account issue is open', () => {
    renderTasks();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // Prices are USD; the anchor describes individual task impact.
  it('anchors the trial price against the top tasks individual impact (USD only)', () => {
    renderTasks([makeTask({ taskId: 'u1', asin: 'B1', amount: 900 }), makeTask({ taskId: 'u2', asin: 'B2', amount: 600 })], { currency: '$' });
    const anchor = screen.getByTestId('price-anchor');
    // Names which two tasks it means, by their amounts, so the seller can find them (Basecamp, 8 Dec).
    expect(anchor).toHaveTextContent('Your 2 tasks with the biggest monthly profit amounts ($900.00 and $600.00) show ~$1,500 in individual task impact. Our team will fix them for $25.');
  });

  it('uses a plain price line for non-USD marketplaces', () => {
    renderTasks();
    expect(screen.getByTestId('price-anchor')).toHaveTextContent('Plans start at $25 for 2 tasks.');
  });

  it('offers "Have us fix these" on the High impact bucket', () => {
    renderTasks();
    const header = screen.getByText('High impact').closest('div');
    fireEvent.click(within(header).getByRole('button', { name: 'Have us fix these' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('passes the open tasks to the packages, so each shows its value', () => {
    renderTasks();
    fireEvent.click(screen.getByRole('button', { name: /Fix it now/ }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Recommended for your 9 tasks')).toBeInTheDocument();
    expect(within(dialog).getByText('$25').closest('button')).toHaveTextContent('Covers your top 2 tasks, showing ~A$787 in individual task impact');
  });

  it('records where the packages were opened from', () => {
    window.gtag = vi.fn();
    renderTasks();
    fireEvent.click(screen.getByRole('button', { name: /Fix it now/ }));
    expect(window.gtag).toHaveBeenCalledWith('event', 'fixit_open', {
      source: 'hero', open_tasks: 9, monthly_recoverable: 792.48,
    });
    delete window.gtag;
  });
});

describe('Tasks page - Fix it switched off (VITE_FIX_IT_PACKAGES=false)', () => {
  beforeEach(() => { flags.FIX_IT_PACKAGES = false; });
  afterEach(() => { flags.FIX_IT_PACKAGES = true; });

  it('shows no Fix it buttons and no price line, but keeps what the tasks cost', () => {
    renderTasks();
    expect(screen.queryByRole('button', { name: /Fix it now/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Have us fix these' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('price-anchor')).not.toBeInTheDocument();
    expect(screen.getByTestId('urgency-headline')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('Tasks page - Fix it subtasks in Zoho', () => {
  it('marks the tasks the ESF team has, and the ones it finished', () => {
    renderTasks([
      { ...negProfit({ taskId: 'mine', asin: 'B1', error: 'Team has this', amount: 500 }), fixIt: { state: 'with_team' } },
      { ...negProfit({ taskId: 'done', asin: 'B2', error: 'Team did this', amount: 400 }), status: 'completed', fixIt: { state: 'done_by_team' } },
      negProfit({ taskId: 'plain', asin: 'B3', error: 'Nobody has this', amount: 300 }),
    ]);
    expect(screen.getByText('ESF team is on it')).toBeInTheDocument();
    expect(screen.getAllByText('ESF team is on it')).toHaveLength(1);
  });
});

describe('Tasks page - renewal note', () => {
  it('an account on the old weekly system still shows its renewal date', () => {
    renewal.taskRenewalDate = '2026-12-14T10:00:00.000Z';
    renderTasks();
    expect(screen.getByText('Tasks renewal')).toBeInTheDocument();
    expect(screen.getByText(/Tasks renew on/)).toHaveTextContent('December');
  });

  // Daily-reconcile accounts have no weekly renewal: their stored date froze (Kulture
  // Games showed 28 October on 7 December) and must not be printed.
  it('an account on the daily system shows when tasks were last checked, never the frozen date', () => {
    renewal.taskRenewalDate = '2026-10-28T10:00:00.000Z';
    renewal.lastReconciledAt = '2026-12-06T08:00:00.000Z';
    renderTasks();
    expect(screen.getByText('Task updates')).toBeInTheDocument();
    expect(screen.queryByText(/Tasks renew on/)).not.toBeInTheDocument();
    expect(screen.queryByText(/October/)).not.toBeInTheDocument();
    // The page formats the date in the browser's own locale, so the expected text is built the same way
    // (a fixed 'December 6, 2026' failed on any machine whose locale is not en-US).
    const checkedOn = new Date('2026-12-06T08:00:00.000Z').toLocaleDateString(undefined, { dateStyle: 'long' });
    expect(screen.getByText(/checked against your latest data every day/)).toHaveTextContent(`Last checked ${checkedOn}`);
  });
});
