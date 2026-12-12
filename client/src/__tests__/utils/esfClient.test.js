/**
 * The common login and eStore Factory-billed Fix it purchases, in the browser.
 * Pinned: the session the eStore Factory sign-in set is found through the server; an expired one is
 * renewed once, then asked again; the bank's
 * approval action is kept for its own success page only, and used once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

describe('common login', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_ESF_URL', 'https://app.example.com/');
    vi.stubEnv('VITE_BASE_URI', 'https://api.sqi.example.com');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('finds the person the eStore Factory sign-in signed in, from the session cookies', async () => {
    const fetch = vi.fn().mockResolvedValue(json(200, { data: { firstName: 'Ada', accessType: 'user' } }));
    vi.stubGlobal('fetch', fetch);
    const { checkSharedSession, esfSignInUrl, esfSignUpUrl } = await import('../../utils/esfSession.js');
    expect(await checkSharedSession()).toEqual({ ok: true, user: { firstName: 'Ada', accessType: 'user' } });
    expect(fetch).toHaveBeenCalledWith('https://api.sqi.example.com/app/profile', expect.objectContaining({ credentials: 'include' }));
    expect(esfSignInUrl()).toBe('https://app.example.com/sign-in/');
    expect(esfSignUpUrl()).toBe('https://app.example.com/sign-up/');
  });

  it('renews an expired session once, then asks again', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json(401, {}))
      .mockResolvedValueOnce(json(200, {}))
      .mockResolvedValueOnce(json(200, { data: { firstName: 'Ada' } }));
    vi.stubGlobal('fetch', fetch);
    const { checkSharedSession } = await import('../../utils/esfSession.js');
    expect((await checkSharedSession()).ok).toBe(true);
    expect(fetch.mock.calls[1][0]).toBe('https://api.sqi.example.com/app/refresh-token');
    expect(fetch.mock.calls[1][1]).toEqual(expect.objectContaining({ method: 'POST', credentials: 'include' }));
  });

  it('reports nobody signed in when the session cannot be renewed, or the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json(401, {})).mockResolvedValueOnce(json(401, {})));
    let mod = await import('../../utils/esfSession.js');
    expect(await mod.checkSharedSession()).toEqual({ ok: false });
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    mod = await import('../../utils/esfSession.js');
    expect(await mod.checkSharedSession()).toEqual({ ok: false });
  });

  it('nobody signed in: the eStore Factory sign-in page (one session, nothing to hand off)', async () => {
    const { signedOutDestination } = await import('../../utils/esfSession.js');
    expect(signedOutDestination()).toBe('https://app.example.com/sign-in/');
  });

  it('is off without VITE_ESF_URL', async () => {
    vi.stubEnv('VITE_ESF_URL', '');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { checkSharedSession, isEsfLoginEnabled } = await import('../../utils/esfSession.js');
    expect(isEsfLoginEnabled()).toBe(false);
    expect(await checkSharedSession()).toEqual({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('the bank\'s approval for an eStore Factory purchase', () => {
  // The global setup stubs sessionStorage; this needs one that keeps what is written.
  beforeEach(() => {
    const store = new Map();
    sessionStorage.getItem.mockImplementation((key) => (store.has(key) ? store.get(key) : null));
    sessionStorage.setItem.mockImplementation((key, value) => { store.set(key, String(value)); });
    sessionStorage.removeItem.mockImplementation((key) => { store.delete(key); });
  });

  it('is kept for its own success page only, and used once', async () => {
    const { rememberAction, takeAction, refOfUrl } = await import('../../utils/esfPayment.js');
    const ref = refOfUrl('https://sqi.example.com/fix-it/success?esf=s%3A33333333-3333-4333-8333-333333333333');
    expect(ref).toBe('s:33333333-3333-4333-8333-333333333333');
    rememberAction(ref, { clientSecret: 'pi_1_secret_x', publishableKey: 'pk_test' });
    expect(takeAction('p:other')).toBeNull();
    rememberAction(ref, { clientSecret: 'pi_1_secret_x', publishableKey: 'pk_test' });
    expect(takeAction(ref)).toEqual({ clientSecret: 'pi_1_secret_x', publishableKey: 'pk_test' });
    expect(takeAction(ref)).toBeNull();
  });

  it('asks Stripe.js to confirm, and reports a refusal in the bank\'s words', async () => {
    const confirmCardPayment = vi.fn()
      .mockResolvedValueOnce({ paymentIntent: { status: 'succeeded' } })
      .mockResolvedValueOnce({ error: { message: 'Authentication failed.' } });
    window.Stripe = vi.fn(() => ({ confirmCardPayment }));
    const { approvePayment } = await import('../../utils/esfPayment.js');
    expect(await approvePayment({ clientSecret: 'cs', publishableKey: 'pk' })).toEqual({ ok: true });
    expect(window.Stripe).toHaveBeenCalledWith('pk');
    expect(await approvePayment({ clientSecret: 'cs', publishableKey: 'pk' })).toEqual({ ok: false, message: 'Authentication failed.' });
    delete window.Stripe;
  });
});
