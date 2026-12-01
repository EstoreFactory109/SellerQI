/**
 * Loading Amazon Ads profiles. Pinned: rate limits, Amazon errors, timeouts and network errors are
 * retried (Retry-After respected); a rejected token is not; after the attempts it reports a
 * retryable failure instead of "no profiles"; a good, non-empty list is cached by the refresh
 * token so repeated loads reuse it; an empty list is not cached; the old getProfileById shape stays.
 */
jest.mock('axios', () => ({ get: jest.fn() }));
const axios = require('axios');
const { fetchAdsProfiles, getProfileById, _clearProfilesCache } = require('../../../Services/AmazonAds/GenerateProfileId.js');

const PROFILES = [{ profileId: 1, countryCode: 'US' }];
const httpError = (status, headers = {}) => Object.assign(new Error(`HTTP ${status}`), { response: { status, headers, data: {} } });
const timeout = () => Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });

beforeEach(() => {
  jest.useFakeTimers();
  axios.get.mockReset();
  _clearProfilesCache();
});
afterEach(() => jest.useRealTimers());

// Runs the call while advancing fake time through its back-off sleeps.
const run = async (promise) => {
  for (let i = 0; i < 10; i += 1) await jest.advanceTimersByTimeAsync(5000);
  return promise;
};

it('a rate limit is retried, then the profiles come back', async () => {
  axios.get.mockRejectedValueOnce(httpError(429)).mockResolvedValueOnce({ data: PROFILES });
  const out = await run(fetchAdsProfiles('t', 'NA', { cacheFor: 'refresh' }));
  expect(out).toEqual({ ok: true, profiles: PROFILES });
  expect(axios.get).toHaveBeenCalledTimes(2);
  expect(axios.get.mock.calls[0][1].timeout).toBe(30000);
});

it('waits as long as Amazon asks (Retry-After)', async () => {
  axios.get.mockRejectedValueOnce(httpError(429, { 'retry-after': '4' })).mockResolvedValueOnce({ data: PROFILES });
  const promise = fetchAdsProfiles('t', 'NA');
  await jest.advanceTimersByTimeAsync(3500);
  expect(axios.get).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1000);
  expect(axios.get).toHaveBeenCalledTimes(2);
  await expect(promise).resolves.toMatchObject({ ok: true });
});

it('still failing after every attempt (5xx, timeout): a retryable failure, not "no profiles"', async () => {
  axios.get.mockRejectedValueOnce(httpError(503)).mockRejectedValueOnce(timeout()).mockRejectedValueOnce(httpError(500));
  const out = await run(fetchAdsProfiles('t', 'NA'));
  expect(out).toEqual({ ok: false, status: 500, retryable: true });
  expect(axios.get).toHaveBeenCalledTimes(3);
});

it('a rejected token is not retried', async () => {
  axios.get.mockRejectedValueOnce(httpError(401));
  const out = await run(fetchAdsProfiles('t', 'NA'));
  expect(out).toEqual({ ok: false, status: 401, retryable: false });
  expect(axios.get).toHaveBeenCalledTimes(1);
});

it('caches a good list by the refresh token: another load (new access token) does not ask Amazon', async () => {
  axios.get.mockResolvedValue({ data: PROFILES });
  await run(fetchAdsProfiles('t1', 'NA', { cacheFor: 'refresh' }));
  const again = await run(fetchAdsProfiles('t2', 'NA', { cacheFor: 'refresh' }));
  expect(again).toMatchObject({ ok: true, profiles: PROFILES, cached: true });
  expect(axios.get).toHaveBeenCalledTimes(1);
  await run(fetchAdsProfiles('t3', 'EU', { cacheFor: 'refresh' })); // another region is its own entry
  expect(axios.get).toHaveBeenCalledTimes(2);
});

it('an empty list is a real "none", and is not cached', async () => {
  axios.get.mockResolvedValue({ data: [] });
  expect(await run(fetchAdsProfiles('t', 'NA', { cacheFor: 'refresh' }))).toEqual({ ok: true, profiles: [] });
  await run(fetchAdsProfiles('t', 'NA', { cacheFor: 'refresh' }));
  expect(axios.get).toHaveBeenCalledTimes(2);
});

it('getProfileById keeps its old shape: the profiles, or false', async () => {
  axios.get.mockResolvedValueOnce({ data: PROFILES });
  expect(await run(getProfileById('t', 'NA', 'US', 'u1'))).toEqual(PROFILES);
  axios.get.mockRejectedValueOnce(httpError(403));
  expect(await run(getProfileById('t2', 'NA', 'US', 'u1'))).toBe(false);
});
