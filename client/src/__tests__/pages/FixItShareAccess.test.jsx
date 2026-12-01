/**
 * The Seller Central access guide a Fix it buyer is sent to after paying.
 * Pinned: the same guide as esfaccess.netlify.app (authorization link, nine steps with their
 * screenshots, the video); "Completed" records it, updates the user and opens the Dashboard;
 * a failure says so and stays; "later" goes to the Dashboard without recording anything; a
 * buyer who already completed it is told so. Plus the reminder banner's rule.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import authReducer from '../../redux/slices/authSlice.js';
import FixItShareAccess, { AUTHORIZATION_URL, VIDEO_URL, STEPS } from '../../Pages/Payment/FixItShareAccess.jsx';
import EsfAccessReminder from '../../Components/Tasks/EsfAccessReminder.jsx';
import stripeService from '../../services/stripeService.js';

vi.mock('../../services/stripeService.js', () => ({ default: { markEsfAccessShared: vi.fn() } }));

const makeStore = (user) => configureStore({ reducer: { Auth: authReducer }, preloadedState: { Auth: { isAuthenticated: true, user } } });

const renderPage = (user = { fixItHistory: true, esfAccessSharedAt: null }, url = '/fix-it/share-access?from=purchase') => {
  const store = makeStore(user);
  render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/fix-it/share-access" element={<FixItShareAccess />} />
          <Route path="/seller-central-checker/dashboard" element={<p>Dashboard page</p>} />
        </Routes>
      </MemoryRouter>
    </Provider>
  );
  return store;
};

afterEach(() => { vi.clearAllMocks(); try { sessionStorage.clear(); } catch { /* none */ } });

describe('Seller Central access guide', () => {
  it('shows the authorization link and all nine steps with their screenshots', () => {
    renderPage();
    expect(screen.getByText(/Payment received — thank you!/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Share your Seller Central access with eStore Factory' })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Open the authorization page/ });
    expect(link).toHaveAttribute('href', AUTHORIZATION_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(AUTHORIZATION_URL).toContain('solution_id=amzn1.sp.solution.200995b2-dcaa-443c-83c5-00d37838ecfb');
    expect(STEPS).toHaveLength(9);
    for (const step of STEPS) {
      expect(screen.getByRole('heading', { name: step.title })).toBeInTheDocument();
      expect(screen.getByAltText(step.alt)).toBeInTheDocument();
    }
  });

  it('the video tab links to the YouTube video', () => {
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: 'Watch the video' }));
    expect(screen.getByRole('link', { name: 'Watch the video on YouTube' })).toHaveAttribute('href', VIDEO_URL);
    expect(screen.queryByRole('heading', { name: STEPS[0].title })).not.toBeInTheDocument();
  });

  it('steps can be ticked off as a personal checklist, and the count follows', () => {
    renderPage();
    expect(screen.getByText('0 of 9 done')).toBeInTheDocument();
    const first = screen.getByRole('button', { name: 'Mark step 1 as done' });
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('1 of 9 done')).toBeInTheDocument();
    fireEvent.click(first);
    expect(screen.getByText('0 of 9 done')).toBeInTheDocument();
    expect(stripeService.markEsfAccessShared).not.toHaveBeenCalled(); // never saved
  });

  it('a screenshot opens larger, and Escape closes it', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: `Enlarge screenshot: ${STEPS[0].alt}` }));
    expect(screen.getByRole('dialog', { name: STEPS[0].alt })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('the progress tracker moves on once access is shared', () => {
    renderPage({ fixItHistory: true, esfAccessSharedAt: '2026-11-01T00:00:00Z' }, '/fix-it/share-access');
    expect(screen.getByRole('list', { name: 'Progress' })).toBeInTheDocument();
    expect(screen.getByText('We start fixing')).toBeInTheDocument();
  });

  it('Completed records it, updates the user and opens the Dashboard', async () => {
    stripeService.markEsfAccessShared.mockResolvedValue({ esfAccessSharedAt: '2026-11-30T09:00:00.000Z' });
    const store = renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Completed' }));
    expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
    expect(stripeService.markEsfAccessShared).toHaveBeenCalledTimes(1);
    expect(store.getState().Auth.user.esfAccessSharedAt).toBe('2026-11-30T09:00:00.000Z');
  });

  it('a failure says so and stays on the guide', async () => {
    stripeService.markEsfAccessShared.mockRejectedValue({ response: { data: { message: 'Could not save that. Please try again.' } } });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Completed' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save that. Please try again.');
    expect(screen.getByRole('button', { name: 'Completed' })).toBeEnabled();
  });

  it('"later" goes to the Dashboard without recording anything', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /do this later/ }));
    expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
    expect(stripeService.markEsfAccessShared).not.toHaveBeenCalled();
  });

  it('a buyer who already completed it is told so, with a way to the Dashboard', () => {
    renderPage({ fixItHistory: true, esfAccessSharedAt: '2026-11-01T00:00:00Z' }, '/fix-it/share-access');
    expect(screen.getByText(/You marked this as completed on/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Completed' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to Dashboard' })).toBeInTheDocument();
    expect(screen.queryByText(/Payment received/)).not.toBeInTheDocument();
  });
});

describe('access reminder banner', () => {
  const renderBanner = (user) => render(
    <Provider store={makeStore(user)}>
      <MemoryRouter><EsfAccessReminder /></MemoryRouter>
    </Provider>
  );

  it('asks a buyer who has not shared access, linking to the guide', () => {
    renderBanner({ fixItHistory: true, esfAccessSharedAt: null });
    expect(screen.getByRole('link', { name: 'Show me how' })).toHaveAttribute('href', '/fix-it/share-access');
  });

  it('stays away from non-buyers and buyers who shared access, and can be hidden', () => {
    renderBanner({ fixItHistory: false, esfAccessSharedAt: null });
    renderBanner({ fixItHistory: true, esfAccessSharedAt: '2026-11-01T00:00:00Z' });
    expect(screen.queryByRole('region', { name: 'Share your Seller Central access' })).not.toBeInTheDocument();
    renderBanner({ fixItHistory: true, esfAccessSharedAt: null });
    fireEvent.click(screen.getByRole('button', { name: 'Hide this reminder' }));
    expect(screen.queryByRole('region', { name: 'Share your Seller Central access' })).not.toBeInTheDocument();
  });
});
