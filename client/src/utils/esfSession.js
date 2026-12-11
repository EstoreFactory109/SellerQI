/**
 * The common login (eStore Factory). People sign up and sign in on eStore Factory's pages (a separate
 * site, www.estorefactory.com), which call this same backend under /esf-api. Signing in there also sets
 * SellerQI's own session cookies on the shared parent domain, so the dashboard only has to ask the server
 * who is signed in.
 * Switched on by VITE_ESF_URL; unset = SellerQI's own sign-in and sign-up pages, as before.
 *
 *   VITE_ESF_URL       the eStore Factory pages (its /sign-in/ and /sign-up/)
 *   VITE_ESF_API_URL   only if the eStore Factory routes are not at VITE_BASE_URI + /esf-api
 */
const trim = (value) => String(value || '').trim().replace(/\/+$/, '');
export const ESF_URL = trim(import.meta.env.VITE_ESF_URL);
const ESF_API_URL = () => trim(import.meta.env.VITE_ESF_API_URL) || `${trim(import.meta.env.VITE_BASE_URI)}/esf-api`;

export const isEsfLoginEnabled = () => Boolean(ESF_URL);

export const esfSignInUrl = () => `${ESF_URL}/sign-in/`;
export const esfSignUpUrl = () => `${ESF_URL}/sign-up/`;
/** Back in with the eStore Factory session: it starts a new SellerQI session, or asks the person to sign in. */
export const esfHandOffUrl = () => `${ESF_API_URL()}/auth/dashboard`;
/** Ends the eStore Factory session too, then its sign-in page. */
export const esfSignOutUrl = () => `${ESF_API_URL()}/auth/sign-out`;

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

const SIGNED_OUT_MARKER = 'sqi_signed_out';
const HAND_OFF_KEY = 'esf_hand_off_at';
const HAND_OFF_WINDOW_MS = 60 * 1000;

/**
 * Nobody is signed in to SellerQI: where to send the browser.
 *  - just signed out here (the server's marker) → end the eStore Factory session too
 *  - otherwise, once a minute at most → the hand-off, which signs them back in from the eStore Factory session
 *    (if it cannot, a second visit here within the minute goes to sign-in instead of round in circles)
 */
export const signedOutDestination = ({ cookie = document.cookie, storage = sessionStorage, now = Date.now() } = {}) => {
  if (cookie.split(';').some((part) => part.trim().startsWith(`${SIGNED_OUT_MARKER}=`))) return esfSignOutUrl();
  let last = 0;
  try { last = Number(storage.getItem(HAND_OFF_KEY)) || 0; } catch { /* storage blocked */ }
  if (last && now - last < HAND_OFF_WINDOW_MS) return esfSignInUrl();
  try { storage.setItem(HAND_OFF_KEY, String(now)); } catch { /* storage blocked */ }
  return esfHandOffUrl();
};
