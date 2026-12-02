/**
 * The Dashboard's cost popup opens by itself once per app open while any ACTIVE product has no
 * cost (not on every trip back to the Dashboard), stays closed once everything is costed, and is
 * not forced on staff / member sessions.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

const mockGet = vi.fn();
vi.mock('axios', () => ({
  default: { get: (...a) => mockGet(...a), post: vi.fn(), create: () => ({ get: vi.fn(), post: vi.fn(), interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } }) },
}));
vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

import productCostsReducer from '../../redux/slices/productCostsSlice.js';
import cogsReducer from '../../redux/slices/cogsSlice.js';
import ProductCostsControl, { resetCostsPromptForTests } from '../../Components/Costs/ProductCostsControl.jsx';
import { openCostsModal } from '../../utils/costsModal.js';

const p = (asin, cogs = null, active = true) => ({ asin, skus: ['S'], title: `Product ${asin}`, image: null, status: active ? 'Active' : 'Inactive', active, cogs });
const US = (products) => ({ country: 'US', region: 'NA', currency: 'USD', products });
const UK = (products) => ({ country: 'UK', region: 'EU', currency: 'GBP', products });

const mount = (marketplaces, { isAll = false, user = {}, props = {} } = {}) => {
  mockGet.mockResolvedValue({ data: { data: { marketplaces } } });
  const store = configureStore({
    reducer: {
      productCosts: productCostsReducer,
      cogs: cogsReducer,
      marketplace: (s = { selected: { country: 'US', region: 'NA' } }) => s,
      Auth: (s = { user }) => s,
    },
  });
  const view = render(<Provider store={store}><ProductCostsControl isAll={isAll} {...props} /></Provider>);
  return { store, ...view };
};

beforeEach(() => { mockGet.mockReset(); resetCostsPromptForTests(); });

describe('ProductCostsControl', () => {
  it('opens by itself when an active product has no cost', async () => {
    mount([US([p('B1'), p('B2', 3)])]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('costs-badge')).toHaveTextContent('1 missing');
  });

  it('closing it keeps it closed when the seller comes back to the Dashboard in the same app open', async () => {
    const first = mount([US([p('B1')])]);
    fireEvent.click(await screen.findByLabelText('Close'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    first.unmount();
    mount([US([p('B1')])]); // navigated away and back
    await waitFor(() => expect(screen.getByTestId('costs-badge')).toHaveTextContent('1 missing'));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Product costs/ }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument(); // the button still works
  });

  it('opens again the next time the app is opened (a fresh page load)', async () => {
    const first = mount([US([p('B1')])]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    first.unmount();
    resetCostsPromptForTests(); // what a page load does
    mount([US([p('B1')])]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('a page that only offers the button does not use up the app-open prompt', async () => {
    const profitability = mount([US([p('B1')])], { props: { autoOpen: false } });
    await waitFor(() => expect(screen.getByTestId('costs-badge')).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).toBeNull();
    profitability.unmount();
    mount([US([p('B1')])]); // the Dashboard, later in the same app open
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('stays closed when every active product has a cost (inactive ones do not count)', async () => {
    mount([US([p('B1', 2), p('B2', null, false)])]);
    await waitFor(() => expect(screen.getByTestId('costs-badge')).toHaveTextContent('Complete'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('single view lists only the page\'s marketplace, no tabs', async () => {
    mount([US([p('B1')]), UK([p('B9', 5)])]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.getByText('Product B1')).toBeInTheDocument();
    expect(screen.queryByText('Product B9')).toBeNull();
  });

  it('All view: a tab per marketplace, opening on the first one that is missing costs', async () => {
    mount([US([p('B1', 2)]), UK([p('B9')])], { isAll: true });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.getByText('Product B9')).toBeInTheDocument();
  });

  it('is not forced on staff or member sessions, but the button still opens it', async () => {
    mount([US([p('B1')])], { user: { isMemberSession: true } });
    await waitFor(() => expect(screen.getByTestId('costs-badge')).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Product costs/ }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('a page that only offers the button never opens it by itself', async () => {
    mount([US([p('B1')])], { props: { autoOpen: false } });
    await waitFor(() => expect(screen.getByTestId('costs-badge')).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('anything on the page can ask it to open', async () => {
    mount([US([p('B1', 2)])]);
    await waitFor(() => expect(screen.getByTestId('costs-badge')).toBeInTheDocument());
    act(() => openCostsModal());
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});
