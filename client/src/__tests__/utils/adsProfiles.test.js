/**
 * Loading the Ads profiles for the "choose your Ads profile" pages.
 * Pinned: a temporary Amazon failure (503/502/429/network, or the session cookie lagging after
 * the redirect) is retried with growing gaps and, if it never recovers, ends as 'unavailable' —
 * never as 'none'; 404 is a real "no profiles" and 409 a reconnect, both without retrying; the
 * mapping keeps matchesSeller.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import axiosInstance from '../../config/axios.config.js';
import { loadAdsProfiles, mapAdsProfile, ATTEMPTS, RETRY_GAPS_MS } from '../../utils/adsProfiles.js';

vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn() } }));

const fail = (status, message = '') => Object.assign(new Error(`HTTP ${status}`), { response: status ? { status, data: { message } } : undefined });
const ok = (data, extra = {}) => ({ status: 200, data: { data, ...extra } });
const scope = { profileId: 4, countryCode: 'US', currencyCode: 'USD', accountInfo: { name: 'Kulture' }, matchesSeller: true };

let sleeps;
const sleep = async (ms) => { sleeps.push(ms); };
beforeEach(() => { axiosInstance.get.mockReset(); sleeps = []; });

describe('loadAdsProfiles', () => {
  it('returns the mapped profiles and anything auto-selected', async () => {
    axiosInstance.get.mockResolvedValue(ok([scope], { autoSelected: { profileId: '4' } }));
    const out = await loadAdsProfiles({ sleep });
    expect(out.profiles).toEqual([mapAdsProfile(scope, 0)]);
    expect(out.autoSelected).toEqual({ profileId: '4' });
    expect(axiosInstance.get).toHaveBeenCalledWith('/app/profile/getProfileId');
  });

  it('retries while Amazon is slow, telling the page each attempt, then succeeds', async () => {
    const attempts = [];
    axiosInstance.get.mockRejectedValueOnce(fail(503)).mockRejectedValueOnce(fail(undefined)).mockResolvedValueOnce(ok([scope]));
    const out = await loadAdsProfiles({ sleep, onAttempt: (n) => attempts.push(n) });
    expect(out.profiles).toHaveLength(1);
    expect(attempts).toEqual([1, 2, 3]);
    expect(sleeps).toEqual(RETRY_GAPS_MS.slice(0, 2));
  });

  it('gives up after every attempt as "unavailable", never as "none"', async () => {
    axiosInstance.get.mockRejectedValue(fail(503, 'Amazon is slow to respond. Please try again.'));
    const out = await loadAdsProfiles({ sleep });
    expect(out).toEqual({ error: 'unavailable', message: 'Amazon is slow to respond. Please try again.' });
    expect(axiosInstance.get).toHaveBeenCalledTimes(ATTEMPTS);
  });

  it('a real "no profiles" (404) and a reconnect (409) stop at once', async () => {
    axiosInstance.get.mockRejectedValueOnce(fail(404));
    expect(await loadAdsProfiles({ sleep })).toMatchObject({ error: 'none' });
    axiosInstance.get.mockRejectedValueOnce(fail(409, 'Please reconnect Amazon Ads.'));
    expect(await loadAdsProfiles({ sleep })).toEqual({ error: 'reconnect', message: 'Please reconnect Amazon Ads.' });
    expect(axiosInstance.get).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([]);
  });

  it('an empty 200 is "none"', async () => {
    axiosInstance.get.mockResolvedValue(ok([]));
    expect(await loadAdsProfiles({ sleep })).toEqual({ error: 'none' });
  });

  it('stops when the page has gone away', async () => {
    axiosInstance.get.mockRejectedValue(fail(503));
    let gone = false;
    const out = await loadAdsProfiles({ sleep: async () => { gone = true; }, isCancelled: () => gone });
    expect(out).toEqual({ error: 'unavailable' });
    expect(axiosInstance.get).toHaveBeenCalledTimes(1);
  });
});

describe('mapAdsProfile', () => {
  it('keeps what the page shows, including matchesSeller', () => {
    expect(mapAdsProfile(scope, 2)).toEqual({ id: 'PF003', profileId: '4', name: 'Kulture', currency: 'USD', country: 'US', matchesSeller: true });
    expect(mapAdsProfile({ profileId: 1 }, 0).matchesSeller).toBe(false);
  });
});
