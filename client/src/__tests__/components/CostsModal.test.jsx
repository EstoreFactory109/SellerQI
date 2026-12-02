/**
 * The product-costs popup: one tab per marketplace (only when there are several), a cost saved for
 * the marketplace of the tab it was typed in, filters, and the bulk-upload result.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

const mockGet = vi.fn();
const mockPost = vi.fn();
vi.mock('axios', () => ({
  default: { get: (...a) => mockGet(...a), post: (...a) => mockPost(...a), create: () => ({ get: vi.fn(), post: vi.fn(), interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } }) },
}));
vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

import productCostsReducer from '../../redux/slices/productCostsSlice.js';
import cogsReducer from '../../redux/slices/cogsSlice.js';
import CostsModal from '../../Components/Costs/CostsModal.jsx';

const product = (asin, over = {}) => ({ asin, skus: [`SKU-${asin}`], title: `Product ${asin}`, image: null, status: 'Active', active: true, cogs: null, ...over });
const MARKETS = [
  { country: 'US', region: 'NA', currency: 'USD', products: [product('B001', { cogs: 4 }), product('B002'), product('B003', { active: false, status: 'Inactive' })] },
  { country: 'UK', region: 'EU', currency: 'GBP', products: [product('B009')] },
];

const makeStore = (marketplaces = MARKETS) => configureStore({
  reducer: { productCosts: productCostsReducer, cogs: cogsReducer, marketplace: (s = { selected: { country: 'US', region: 'NA' } }) => s },
  preloadedState: { productCosts: { marketplaces, status: 'ready', error: null, lastFetched: 1, saving: {} } },
});

const renderModal = (props = {}, store = makeStore()) => {
  render(
    <Provider store={store}>
      <CostsModal open onClose={() => {}} marketplaces={store.getState().productCosts.marketplaces} {...props} />
    </Provider>,
  );
  return store;
};

beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); mockGet.mockResolvedValue({ data: { data: { marketplaces: MARKETS } } }); });

describe('CostsModal', () => {
  it('several marketplaces: one tab each, showing that marketplace\'s products only', () => {
    renderModal();
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    expect(screen.getByText('Product B002')).toBeInTheDocument();
    expect(screen.queryByText('Product B009')).toBeNull();
    fireEvent.click(tabs[1]);
    expect(screen.getByText('Product B009')).toBeInTheDocument();
    expect(screen.queryByText('Product B002')).toBeNull();
  });

  it('the tab row can never be squeezed away by a long list: it does not shrink, and wraps instead of scrolling out of sight', () => {
    renderModal();
    const tablist = screen.getByRole('tablist');
    expect(tablist.className).toMatch(/\bshrink-0\b/);
    expect(tablist.className).toMatch(/\bflex-wrap\b/);
    expect(tablist.className).not.toMatch(/overflow-x-auto/);
    expect(screen.getByTestId('costs-list').className).toMatch(/min-h-0/);
  });

  it('phones show the country code on the tab, wider screens the store name', () => {
    renderModal();
    const tab = screen.getAllByRole('tab')[0];
    expect(tab.querySelector('.sm\\:hidden')).toHaveTextContent('US');
    expect(tab.querySelector('.hidden.sm\\:inline')).toHaveTextContent(/Amazon\.com/);
  });

  it('one marketplace: no tabs', () => {
    renderModal({ marketplaces: [MARKETS[0]] });
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.getByText('Product B001')).toBeInTheDocument();
  });

  it('shows image slot, name, ASIN and SKU for every product', () => {
    renderModal();
    const row = screen.getByTestId('cost-row-US-B002');
    expect(within(row).getByText('Product B002')).toBeInTheDocument();
    expect(within(row).getByText('B002')).toBeInTheDocument();
    expect(within(row).getByText('SKU-B002')).toBeInTheDocument();
  });

  it('progress counts active products only; inactive ones are optional', () => {
    renderModal();
    expect(screen.getByTestId('costs-progress')).toHaveTextContent('1 of 3 active products have costs');
    expect(screen.getByText(/Inactive · optional/)).toBeInTheDocument();
  });

  it('saves a typed cost for the marketplace of the tab it was typed in', async () => {
    mockPost.mockResolvedValue({ data: { success: true } });
    const store = renderModal();
    fireEvent.click(screen.getAllByRole('tab')[1]);
    const input = screen.getByLabelText('Cost per unit for B009 in UK');
    fireEvent.change(input, { target: { value: '3.5' } });
    fireEvent.blur(input);
    await waitFor(() => expect(mockPost).toHaveBeenCalled());
    const [url, body, config] = mockPost.mock.calls[0];
    expect(url).toMatch(/\/api\/cogs$/);
    expect(body).toEqual({ asin: 'B009', sku: 'SKU-B009', cogs: 3.5 });
    expect(config.headers['X-Marketplace']).toBe('UK:EU');
    await waitFor(() => expect(store.getState().productCosts.marketplaces[1].products[0].cogs).toBe(3.5));
  });

  it('refuses a negative cost without saving', async () => {
    renderModal({ marketplaces: [MARKETS[0]] });
    const input = screen.getByLabelText('Cost per unit for B002 in US');
    fireEvent.change(input, { target: { value: '-2' } });
    fireEvent.blur(input);
    expect(await screen.findByText(/Enter a number, 0 or more/)).toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('"only products missing a cost" hides the costed and the optional ones', () => {
    renderModal({ marketplaces: [MARKETS[0]] });
    fireEvent.click(screen.getByLabelText(/Only products missing a cost/));
    expect(screen.queryByText('Product B001')).toBeNull();
    expect(screen.queryByText('Product B003')).toBeNull();
    expect(screen.getByText('Product B002')).toBeInTheDocument();
  });

  it('search matches name, ASIN or SKU', () => {
    renderModal({ marketplaces: [MARKETS[0]] });
    fireEvent.change(screen.getByLabelText('Search products'), { target: { value: 'sku-b003' } });
    expect(screen.getByText('Product B003')).toBeInTheDocument();
    expect(screen.queryByText('Product B002')).toBeNull();
  });

  it('upload: reads the file in the browser, sends only the rows, and reports what happened', async () => {
    mockPost.mockResolvedValue({ data: { data: { updated: 1, unchanged: 0, skipped: [{ row: 3, reason: 'Cost cannot be negative' }] } } });
    renderModal();
    const csv = 'Marketplace,Country,ASIN,SKU,Product name,Currency,Status,Cost per unit\nUS:NA,US,B002,S,x,USD,Active,2.5\nUS:NA,US,B003,S,x,USD,Inactive,-1\n';
    const file = new File([csv], 'costs.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByTestId('costs-file-input'), { target: { files: [file] } });
    await waitFor(() => expect(mockPost).toHaveBeenCalled());
    const [url, body] = mockPost.mock.calls[0];
    expect(url).toMatch(/\/api\/cogs\/bulk-upload$/);
    expect(body.rows).toEqual([
      { row: 2, marketplace: 'US:NA', asin: 'B002', cost: '2.5' },
      { row: 3, marketplace: 'US:NA', asin: 'B003', cost: '-1' },
    ]);
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('1 cost updated');
    expect(status).toHaveTextContent('Row 3: Cost cannot be negative');
  });

  it('upload: a file that is not the template is explained and nothing is sent', async () => {
    renderModal();
    const file = new File(['Name,Price\nx,1\n'], 'other.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByTestId('costs-file-input'), { target: { files: [file] } });
    expect(await screen.findByRole('status')).toHaveTextContent(/template/i);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('renders nothing when closed', () => {
    const store = makeStore();
    const { container } = render(<Provider store={store}><CostsModal open={false} onClose={() => {}} marketplaces={MARKETS} /></Provider>);
    expect(container).toBeEmptyDOMElement();
  });
});
