/**
 * The Reimbursement page in Refunzo mode: a short summary (the estimate for the dates on screen, the last 12 months,
 * six boxes, the three biggest claims) and a button to Refunzo. No claim tables, no CSV, no "file it in Seller Central".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const get = vi.fn();
vi.mock('../../config/axios.config.js', () => ({ default: { get: (...a) => get(...a) } }));
const navigate = vi.fn();
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useNavigate: () => navigate }));

const today = new Date();
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (n) => ymd(new Date(today.getTime() - n * 86400000));

const block = (days = {}, open = [0, 0, 0]) => ({ data: [], days, open });
const SUMMARY = {
  source: 'refunzo',
  refunzo: { status: 'ok', usesRefunzo: false },
  feeProtector: { backendShipmentItems: block({ [daysAgo(5)]: [100, 2, 100], [daysAgo(200)]: [400, 1, 400] }) },
  backendLostInventory: block({}, [30, 3, 30]),
  backendDamagedInventory: block({ [daysAgo(10)]: [20, 1, 20] }),
  backendDisposedInventory: block(),
  backendMissingInventory: block({ [daysAgo(3)]: [7.5, 1, 7.5] }),
  backendUnderpaid: block({ [daysAgo(400)]: [99, 1, 99] }),
};

const load = async () => (await import('../../Components/Reimbursement/RefunzoReimbursementSummary.jsx')).default;
const show = async (summary = SUMMARY) => {
  const Summary = await load();
  return render(
    <MemoryRouter>
      <Summary summary={summary} startDate={daysAgo(30)} endDate={ymd(today)} windowLabel="Last 30 Days" currency="$" />
    </MemoryRouter>
  );
};

describe('RefunzoReimbursementSummary', () => {
  let assign;
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_ESF_URL', 'https://access.example.com');
    get.mockReset();
    navigate.mockReset();
    get.mockResolvedValue({ data: { data: { status: 'ok', claims: [
      { kind: 'shipment', title: 'Shipment FBA19DR12P84', detail: '2,446 units short', amount: 20315.38, date: daysAgo(5) },
      { kind: 'lost', title: 'Lost: B0X', detail: '3 units lost and not reimbursed', amount: 30, date: null },
      { kind: 'missing', title: 'Missing: X00F', detail: '1 unit missing', amount: 7.5, date: daysAgo(3) },
    ] } } });
    assign = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign } });
    window.gtag = vi.fn();
  });
  afterEach(() => { cleanup(); vi.unstubAllEnvs(); delete window.gtag; });

  it('the estimate for the dates on screen, the last 12 months, and six boxes', async () => {
    await show();
    // 100 shipments + 30 lost (open) + 20 damaged + 7.5 missing; the 200-day shipment and 400-day underpaid are outside.
    expect(screen.getByTestId('refunzo-total').textContent).toBe('$157.50');
    // 12 months adds the 200-day shipment, not the 400-day underpaid claim.
    expect(screen.getByTestId('refunzo-12m').textContent).toContain('$557.50');
    expect(screen.getByTestId('refunzo-box-shipment').textContent).toContain('$100.00');
    expect(screen.getByTestId('refunzo-box-shipment').textContent).toContain('2 claims');
    expect(screen.getByTestId('refunzo-box-lost').textContent).toContain('3 claims');
    expect(screen.getByTestId('refunzo-box-missing').textContent).toContain('1 claim');
    expect(screen.getByTestId('refunzo-box-underpaid').textContent).toContain('$0.00');
    for (const k of ['shipment', 'lost', 'damaged', 'disposed', 'missing', 'underpaid']) expect(screen.getByTestId(`refunzo-box-${k}`)).toBeTruthy();
  });

  it('the three biggest claims for the window, asked of the server', async () => {
    await show();
    await waitFor(() => expect(screen.getByTestId('refunzo-top-claims')).toBeTruthy());
    expect(get).toHaveBeenCalledWith('/app/reimbursements/top', { params: { startDate: daysAgo(30), endDate: ymd(today) } });
    const items = screen.getByTestId('refunzo-top-claims').querySelectorAll('li');
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain('Shipment FBA19DR12P84');
    expect(items[0].textContent).toContain('~$20,315.38');
    expect(items[1].textContent).toContain('running balance');
  });

  it('the button opens Refunzo through eStore Factory, counted, with where it came from', async () => {
    await show();
    fireEvent.click(screen.getByTestId('refunzo-cta'));
    expect(screen.getByTestId('refunzo-cta').textContent).toContain('Recover it with Refunzo');
    const url = new URL(assign.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://access.example.com/service-selection/');
    expect(Object.fromEntries(url.searchParams)).toEqual({ launch: 'refunzo', utm_source: 'sellerqi', utm_medium: 'app', utm_campaign: 'reimbursements', utm_content: 'reimbursement_page' });
    expect(window.gtag).toHaveBeenCalledWith('event', 'refunzo_cta_click', { place: 'reimbursement_page', uses_refunzo: false });
    expect(screen.getByText(/commission on money recovered/)).toBeTruthy();
  });

  it('"Open Refunzo" for a seller who already uses it', async () => {
    await show({ ...SUMMARY, refunzo: { status: 'ok', usesRefunzo: true } });
    expect(screen.getByTestId('refunzo-cta').textContent).toContain('Open Refunzo');
  });

  it('no tables, no CSV, no "file it in Seller Central"', async () => {
    const { container } = await show();
    await waitFor(() => expect(screen.getByTestId('refunzo-top-claims')).toBeTruthy());
    expect(container.querySelector('table')).toBeNull();
    expect(container.textContent).not.toMatch(/Export CSV|Seller Central|how to file/i);
  });

  it.each([
    ['not_connected', 'Connect your Amazon account', true],
    ['reconnect', 'Reconnect your Amazon account', true],
    ['loading', 'still going through your Amazon reports', false],
    ['unavailable', 'could not be loaded right now', false],
  ])('nothing to show (%s): why, and no numbers', async (status, text, action) => {
    await show({ ...SUMMARY, refunzo: { status } });
    expect(screen.getByTestId('refunzo-prompt').textContent).toContain(text);
    expect(screen.queryByTestId('refunzo-total')).toBeNull();
    expect(get).not.toHaveBeenCalled();
    const btn = screen.queryByRole('button');
    if (action) { fireEvent.click(btn); expect(navigate).toHaveBeenCalledWith('/seller-central-checker/settings?tab=account-integration'); } else expect(btn).toBeNull();
  });

  it('no claims in the window: says so', async () => {
    get.mockResolvedValue({ data: { data: { status: 'ok', claims: [] } } });
    await show();
    await waitFor(() => expect(screen.getByTestId('refunzo-no-claims').textContent).toContain('Last 30 Days'));
  });
});

describe('refunzoLaunchUrl', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllEnvs());

  it('with the eStore Factory sign-in: the services page launching Refunzo', async () => {
    vi.stubEnv('VITE_ESF_URL', 'https://access.example.com/');
    const { refunzoLaunchUrl } = await import('../../utils/refunzoLink.js');
    expect(refunzoLaunchUrl('dashboard_card')).toBe('https://access.example.com/service-selection/?launch=refunzo&utm_source=sellerqi&utm_medium=app&utm_campaign=reimbursements&utm_content=dashboard_card');
  });

  it('without it: Refunzo\'s own site', async () => {
    vi.stubEnv('VITE_ESF_URL', '');
    const { refunzoLaunchUrl } = await import('../../utils/refunzoLink.js');
    expect(refunzoLaunchUrl('dashboard_card')).toBe('https://www.refunzo.com/');
  });
});
