/**
 * The two "choose your Ads profile" pages (seller onboarding, and the agency / ESF client one).
 * Pinned: when Amazon fails for now they say they couldn't load and offer "Try again" — never
 * "No ads profiles"; "Try again" loads again; a real "none" keeps the old empty state; a single
 * own profile is pre-chosen.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadAdsProfiles } from '../../utils/adsProfiles.js';
import ProfileIDSelection from '../../Pages/Onboarding/ProfileIDSeclection.jsx';
import AgencyProfileIDSelectionPage from '../../Pages/Agency/Client/AgencyProfileIDSelectionPage.jsx';

vi.mock('../../utils/adsProfiles.js', async (importOriginal) => ({ ...(await importOriginal()), loadAdsProfiles: vi.fn() }));
vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../Components/Onboarding/OnboardingShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }));

const store = configureStore({ reducer: { Auth: (s = { user: { packageType: 'PRO' } }) => s } });
const renderPage = (Page) => render(
  <Provider store={store}><MemoryRouter initialEntries={['/profile-selection?region=NA']}><Page /></MemoryRouter></Provider>
);

beforeEach(() => { loadAdsProfiles.mockReset(); });

describe.each([
  ['seller onboarding', ProfileIDSelection, /Couldn.t load your profiles from Amazon/],
  ['agency / ESF client', AgencyProfileIDSelectionPage, /Couldn.t load the profiles from Amazon/],
])('%s page', (_name, Page, couldNotLoad) => {
  it('Amazon failing for now: "couldn\'t load" with Try again, not "no profiles"; Try again loads again', async () => {
    loadAdsProfiles
      .mockResolvedValueOnce({ error: 'unavailable', message: 'Amazon is slow to respond.' })
      .mockResolvedValueOnce({ profiles: [{ id: 'PF001', profileId: '4', name: 'Kulture', currency: 'USD', country: 'US', matchesSeller: true }], autoSelected: null });
    renderPage(Page);
    expect(await screen.findByText(couldNotLoad)).toBeInTheDocument();
    expect(screen.queryByText(/No ads profiles on this account|No Profiles Found/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // Listed, and — being the seller's only own profile here — already chosen in the summary.
    expect((await screen.findAllByText('Kulture')).length).toBeGreaterThanOrEqual(2);
    expect(loadAdsProfiles).toHaveBeenCalledTimes(2);
  });

  it('a real "no profiles" keeps the empty state', async () => {
    loadAdsProfiles.mockResolvedValue({ error: 'none' });
    renderPage(Page);
    expect(await screen.findByText(/No ads profiles on this account|No Profiles Found/)).toBeInTheDocument();
  });

  it('reports each attempt while Amazon is slow', async () => {
    let finish;
    loadAdsProfiles.mockImplementation(({ onAttempt }) => { onAttempt(2, 4); return new Promise((r) => { finish = r; }); });
    renderPage(Page);
    expect(await screen.findByText(/still loading \(attempt 2 of 4\)/)).toBeInTheDocument();
    finish({ error: 'none' });
    await waitFor(() => expect(screen.queryByText(/still loading/)).not.toBeInTheDocument());
  });
});
