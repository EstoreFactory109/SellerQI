/**
 * The common login and eStore Factory-billed Fix it purchases, in the browser.
 * Pinned: the session the eStore Factory sign-in set is found through the server; an expired one is
 * renewed once, then asked again; the bank's
 * approval action is kept for its own success page only, and used once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
// The session check (/app/session) answers "no admin or staff session" unless a test says otherwise; the other calls
// are answered in order.
const server = (...answers) => vi.fn((url) => Promise.resolve(
  String(url).endsWith('/app/session') ? json(200, { data: null }) : answers.shift()
));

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
    const fetch = server(json(200, { data: { firstName: 'Ada', accessType: 'user' } }));
    vi.stubGlobal('fetch', fetch);
    const { checkSharedSession, esfSignInUrl, esfSignUpUrl } = await import('../../utils/esfSession.js');
    expect(await checkSharedSession()).toEqual({ ok: true, user: { firstName: 'Ada', accessType: 'user' } });
    expect(fetch).toHaveBeenCalledWith('https://api.sqi.example.com/app/profile', expect.objectContaining({ credentials: 'include' }));
    expect(esfSignInUrl()).toBe('https://app.example.com/sign-in/');
    expect(esfSignUpUrl()).toBe('https://app.example.com/sign-up/');
  });

  it('renews an expired session once, then asks again', async () => {
    const fetch = server(json(401, {}), json(200, {}), json(200, { data: { firstName: 'Ada' } }));
    vi.stubGlobal('fetch', fetch);
    const { checkSharedSession } = await import('../../utils/esfSession.js');
    expect((await checkSharedSession()).ok).toBe(true);
    const refresh = fetch.mock.calls.find(([url]) => url.endsWith('/app/refresh-token'));
    expect(refresh[1]).toEqual(expect.objectContaining({ method: 'POST', credentials: 'include' }));
  });

  it('reports nobody signed in when the session cannot be renewed, or the server cannot be reached', async () => {
    vi.stubGlobal('fetch', server(json(401, {}), json(401, {})));
    let mod = await import('../../utils/esfSession.js');
    expect(await mod.checkSharedSession()).toEqual({ ok: false });
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    mod = await import('../../utils/esfSession.js');
    expect(await mod.checkSharedSession()).toEqual({ ok: false });
  });

  it('the admin and eStore Factory staff, signed in on the same page, are found by their session kind', async () => {
    for (const kind of ['admin', 'esf']) {
      vi.resetModules();
      const user = { firstName: 'Boss', email: 'boss@example.com', accessType: kind === 'admin' ? 'superAdmin' : 'esfUser' };
      const fetch = vi.fn().mockResolvedValue(json(200, { data: { kind, user } }));
      vi.stubGlobal('fetch', fetch);
      const { checkSharedSession } = await import('../../utils/esfSession.js');
      expect(await checkSharedSession()).toEqual({ ok: true, kind, user });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][0]).toBe('https://api.sqi.example.com/app/session');
    }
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
