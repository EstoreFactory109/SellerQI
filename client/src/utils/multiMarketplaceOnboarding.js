/**
 * Client side of multi-marketplace onboarding (server: /app/onboarding).
 *
 * The server builds each Amazon link and remembers the trip (who, which region, which kind of
 * connection). Amazon returns the seller to the backend's /auth/callback, which saves the approval
 * and redirects to the checklist with ?connected=<kind>&region=<region>, or ?error=<message>.
 * The browser never handles Amazon's code.
 */
import axiosInstance from '../config/axios.config.js';

export const CHECKLIST_PATH = '/connect-marketplaces';

const data = (response) => response?.data?.data;

/** { enabled: false } or { enabled: true, primary, regions, marketplaces }. */
export const fetchChecklist = async () => data(await axiosInstance.get('/app/onboarding/marketplaces'));

export const isMultiMarketplaceOnboardingOn = async () => {
  try {
    return Boolean((await fetchChecklist())?.enabled);
  } catch {
    return false;
  }
};

/**
 * Send the seller to Amazon to approve a region.
 * @param {{kind: 'spapi'|'ads', region: string, country?: string, primaryCountry?: string, plannedCountries?: string[]}} options
 *   country: which Seller Central site opens; primaryCountry: the main marketplace, first trip only;
 *   plannedCountries: every marketplace the seller ticked up front, first trip only
 */
export const goToAmazon = async ({ kind, region, country, primaryCountry, plannedCountries }) => {
  const response = await axiosInstance.post('/app/onboarding/oauth-state', {
    kind,
    region,
    ...(country ? { country } : {}),
    ...(primaryCountry ? { primaryCountry } : {}),
    ...(primaryCountry && plannedCountries?.length ? { plannedCountries } : {}),
  });
  const consentUrl = data(response)?.consentUrl;
  if (!consentUrl) throw new Error('Could not start the Amazon connection');
  window.location.href = consentUrl;
};

export const confirmMarketplaces = async (region, countries) =>
  data(await axiosInstance.post('/app/onboarding/marketplaces', { region, countries }));

export const saveAdsProfiles = async (region, mapping) =>
  data(await axiosInstance.post('/app/onboarding/ads/profiles', { region, mapping }));

export const startFetches = async (scope) =>
  data(await axiosInstance.post('/app/onboarding/start', { scope }));

/** The server's message for a failed request, for showing to the seller. */
export const errorMessage = (error, fallback) => error?.response?.data?.message || fallback;
