/**
 * The common login and eStore Factory-billed Fix it purchases, in the browser.
 * Pinned: a live eStore Factory session signs in; an expired one is renewed once on eStore
 * Factory, then tried again; "being set up" and "signed out" come back as codes; the bank's
 * approval action is kept for its own success page only, and used once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

describe('common login', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_ESF_URL', 'https://app.example.com/');
    vi.stubEnv('VITE_ESF_API_URL', '');
    vi.stubEnv('VITE_BASE_URI', 'https://api.sqi.example.com');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('signs in with a live eStore Factory session', async () => {
    const fetch = vi.fn().mockResolvedValue(json(200, { data: { firstName: 'Ada', loginSource: 'esf' } }));
    vi.stubGlobal('fetch', fetch);
    const { exchangeEsfSession, esfSignInUrl } = await import('../../utils/esfSession.js');
    expect(await exchangeEsfSession()).toEqual({ ok: true, status: 200, user: { firstName: 'Ada', loginSource: 'esf' } });
    expect(fetch).toHaveBeenCalledWith('https://api.sqi.example.com/app/esf-session', expect.objectContaining({ method: 'POST', credentials: 'include', body: '{}' }));
    expect(esfSignInUrl()).toBe('https://app.example.com/sign-in/?service=sellerqi');
  });

  it('renews an expired eStore Factory session once, then tries again', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json(401, { data: { code: 'ESF_NO_SESSION' } }))
      .mockResolvedValueOnce(json(200, {}))
      .mockResolvedValueOnce(json(200, { data: { firstName: 'Ada' } }));
    vi.stubGlobal('fetch', fetch);
    const { exchangeEsfSession } = await import('../../utils/esfSession.js');
    expect((await exchangeEsfSession()).ok).toBe(true);
    expect(fetch.mock.calls[1][0]).toBe('https://app.example.com/auth/refresh');
  });

  it('reports why it could not: being set up, signed out of SellerQI, not signed in there', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(404, { data: { code: 'ESF_NOT_PROVISIONED' } })));
    let mod = await import('../../utils/esfSession.js');
    expect((await mod.exchangeEsfSession()).code).toBe('ESF_NOT_PROVISIONED');

    vi.resetModules();
    const fetch = vi.fn().mockResolvedValue(json(401, { data: { code: 'ESF_SIGNED_OUT' } }));
    vi.stubGlobal('fetch', fetch);
    mod = await import('../../utils/esfSession.js');
    expect((await mod.exchangeEsfSession()).code).toBe('ESF_SIGNED_OUT');
    expect(fetch).toHaveBeenCalledTimes(1); // signed out: no renewal attempt

    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(json(401, { data: { code: 'ESF_NO_SESSION' } }))
      .mockResolvedValueOnce(json(401, {})));
    mod = await import('../../utils/esfSession.js');
    expect((await mod.exchangeEsfSession({ explicit: true })).code).toBe('ESF_NO_SESSION');
  });

  it('is off without VITE_ESF_URL', async () => {
    vi.stubEnv('VITE_ESF_URL', '');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { exchangeEsfSession, isEsfLoginEnabled } = await import('../../utils/esfSession.js');
    expect(isEsfLoginEnabled()).toBe(false);
    expect((await exchangeEsfSession()).code).toBe('ESF_DISABLED');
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
