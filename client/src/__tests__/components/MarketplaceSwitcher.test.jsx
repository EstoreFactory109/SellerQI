/**
 * The marketplace picker. Pinned: with 2+ marketplaces it always shows; with ONE it is hidden on
 * pages that cannot show "All marketplaces" (nothing to choose) but shown on the Dashboard
 * (allowAll), offering "All marketplaces" and that one marketplace; none, nothing.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import marketplaceReducer from '../../redux/slices/marketplaceSlice.js';
import MarketplaceSwitcher from '../../Components/Marketplace/MarketplaceSwitcher.jsx';

vi.mock('../../config/axios.config.js', () => ({ default: { put: vi.fn(() => Promise.resolve({})) } }));

const US = { country: 'US', region: 'NA', isConnected: true };
const UK = { country: 'UK', region: 'EU', isConnected: true };

const renderSwitcher = (accounts, props = {}, url = '/') => {
  const store = configureStore({
    reducer: { marketplace: marketplaceReducer, AllAccounts: (s = { AllAccounts: accounts }) => s },
    preloadedState: { marketplace: { selected: accounts[0] ? { country: accounts[0].country, region: accounts[0].region } : null, mode: 'single', initialized: true }, AllAccounts: { AllAccounts: accounts } },
  });
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[url]}><MarketplaceSwitcher {...props} /></MemoryRouter>
    </Provider>
  );
};

describe('MarketplaceSwitcher', () => {
  it('two marketplaces: the picker shows, with All marketplaces on the Dashboard', () => {
    renderSwitcher([US, UK], { allowAll: true });
    fireEvent.click(screen.getByRole('button', { name: 'Choose marketplace' }));
    expect(screen.getByText('All marketplaces')).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(3); // All + US + UK
  });

  it('one marketplace on the Dashboard: the picker shows, offering All marketplaces and the one marketplace', () => {
    renderSwitcher([US], { allowAll: true });
    fireEvent.click(screen.getByRole('button', { name: 'Choose marketplace' }));
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent('All marketplaces');
    expect(options[1]).toHaveTextContent(/USD/);
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
  });

  it('choosing All marketplaces with one marketplace switches the view to all', () => {
    renderSwitcher([US], { allowAll: true });
    fireEvent.click(screen.getByRole('button', { name: 'Choose marketplace' }));
    fireEvent.click(screen.getAllByRole('option')[0]);
    expect(screen.getByRole('button', { name: 'Choose marketplace' })).toHaveTextContent('All marketplaces');
  });

  it('one marketplace on a page that cannot show All: nothing to choose, so no picker', () => {
    renderSwitcher([US], { allowAll: false });
    expect(screen.queryByRole('button', { name: 'Choose marketplace' })).not.toBeInTheDocument();
  });

  it('no marketplaces: no picker, even on the Dashboard', () => {
    renderSwitcher([], { allowAll: true });
    expect(screen.queryByRole('button', { name: 'Choose marketplace' })).not.toBeInTheDocument();
  });
});
