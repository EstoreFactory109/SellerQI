/**
 * The common login (eStore Factory). People sign up and sign in on eStore Factory's pages, which are
 * served by this same backend on the shared parent domain. Signing in there also sets SellerQI's own
 * session cookies on that domain, so the dashboard only has to ask the server who is signed in.
 * Switched on by VITE_ESF_URL; unset = SellerQI's own sign-in and sign-up pages, as before.
 *
 *   VITE_ESF_URL   the eStore Factory pages (its /sign-in/ and /sign-up/)
 */
const trim = (value) => String(value || '').trim().replace(/\/+$/, '');
export const ESF_URL = trim(import.meta.env.VITE_ESF_URL);

export const isEsfLoginEnabled = () => Boolean(ESF_URL);

export const esfSignInUrl = () => `${ESF_URL}/sign-in/`;
export const esfSignUpUrl = () => `${ESF_URL}/sign-up/`;

const api = (path) => `${trim(import.meta.env.VITE_BASE_URI)}${path}`;

const profile = async () => {
  const res = await fetch(api('/app/profile'), { credentials: 'include', headers: { Accept: 'application/json' } });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, user: res.ok ? body?.data || null : null };
};

let inflight = null;

/**
 * Who is signed in, from the session cookies the eStore Factory sign-in set. An expired access cookie
 * is renewed once from the refresh cookie. Plain fetch, not axios: its interceptor would treat a
 * signed-out visitor as an expired session.
 * @returns {Promise<{ ok: boolean, user?: object }>}
 */
export const checkSharedSession = () => {
  if (!isEsfLoginEnabled()) return Promise.resolve({ ok: false });
  inflight = inflight || (async () => {
    try {
      let result = await profile();
      if (result.status === 401) {
        const renewed = await fetch(api('/app/refresh-token'), { method: 'POST', credentials: 'include' });
        if (renewed.ok) result = await profile();
      }
      return result.user ? { ok: true, user: result.user } : { ok: false };
    } catch {
      return { ok: false };
    }
  })().finally(() => { inflight = null; });
  return inflight;
};
