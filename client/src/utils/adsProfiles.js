import axiosInstance from '../config/axios.config.js';

/**
 * The Amazon Ads profiles the "choose your Ads profile" pages list (GET /app/profile/getProfileId).
 *
 * The server answers 404 only when Amazon really has no profiles for this login, 409 when the Ads
 * connection must be redone (an expired SellerQI login is a 401, which axiosInstance handles),
 * and 503 (or 502 / 429 / a network error) when Amazon failed for now — large logins, with
 * hundreds of profiles, are the ones that hit rate limits and timeouts. So a temporary failure
 * is retried here with growing gaps, and never shown as "no profiles".
 */

export const ATTEMPTS = 4;
export const RETRY_GAPS_MS = [2000, 4000, 8000];

/** One profile as the pages show it. `matchesSeller`: the server says it is this seller's own here. */
export const mapAdsProfile = (scope, index) => ({
  id: `PF${String(index + 1).padStart(3, '0')}`,
  profileId: String(scope.profileId || scope.profile_id || 'Unknown'),
  name: String(scope.accountInfo?.name || scope.name || 'Unknown'),
  currency: String(scope.currencyCode || 'Unknown'),
  country: String(scope.countryCode || scope.country_code || scope.country || 'Unknown'),
  matchesSeller: scope.matchesSeller === true,
});

// 400/401 too: right after the Amazon redirect the session cookie can lag a moment.
const TEMPORARY = (status) => !status || status === 400 || status === 401 || status === 429 || status >= 500;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{ onAttempt?: (attempt: number, of: number) => void, sleep?: (ms: number) => Promise<void>, isCancelled?: () => boolean }} [opts]
 * @returns {Promise<{ profiles: object[], autoSelected: object|null } | { error: 'none'|'reconnect'|'unavailable', message?: string }>}
 */
export const loadAdsProfiles = async ({ onAttempt, sleep = defaultSleep, isCancelled = () => false } = {}) => {
  let message = '';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    if (isCancelled()) return { error: 'unavailable' };
    onAttempt?.(attempt, ATTEMPTS);
    try {
      const response = await axiosInstance.get('/app/profile/getProfileId');
      const list = response?.data?.data;
      if (Array.isArray(list) && list.length > 0) {
        return { profiles: list.map(mapAdsProfile), autoSelected: response.data.autoSelected || null };
      }
      return { error: 'none' };
    } catch (error) {
      const status = error?.response?.status;
      message = error?.response?.data?.message || '';
      if (status === 404) return { error: 'none', message };
      if (status === 409) return { error: 'reconnect', message };
      if (!TEMPORARY(status) || attempt === ATTEMPTS) break;
      await sleep(RETRY_GAPS_MS[attempt - 1] ?? RETRY_GAPS_MS[RETRY_GAPS_MS.length - 1]);
    }
  }
  return { error: 'unavailable', message };
};
