/**
 * The common login (eStore Factory). People sign up and sign in on eStore Factory's pages (a separate
 * site, access.estorefactory.com), which call SellerQI's own sign-in endpoints on this backend. That sets
 * SellerQI's session cookies on the shared parent domain, so the dashboard only has to ask the server
 * who is signed in: there is one session, and signing out here ends it everywhere.
 * Switched on by VITE_ESF_URL; unset = SellerQI's own sign-in and sign-up pages, as before.
 *
 *   VITE_ESF_URL       the eStore Factory pages (its /sign-in/ and /sign-up/)
 */
const trim = (value) => String(value || '').trim().replace(/\/+$/, '');
export const ESF_URL = trim(import.meta.env.VITE_ESF_URL);

export const isEsfLoginEnabled = () => Boolean(ESF_URL);

export const esfSignInUrl = () => `${ESF_URL}/sign-in/`;
export const esfSignUpUrl = () => `${ESF_URL}/sign-up/`;
/** eStore Factory's services page: it shows the first analysis and unlocks "Open my dashboard" when it is done. */
export const esfServicesUrl = () => `${ESF_URL}/service-selection/`;
/** eStore Factory's account page, on one of its tabs: account (profile), amazon, subscription, support. */
export const esfAccountUrl = (tab) => `${ESF_URL}/account/${tab ? `#${tab}` : ''}`;
export const esfForgotPasswordUrl = () => `${ESF_URL}/forgot-password/`;
/** The emailed reset link's page on eStore Factory: /reset-password/<code>. */
export const esfResetPasswordUrl = (code) => `${ESF_URL}/reset-password/${encodeURIComponent(code || '')}`;

const api = (path) => `${trim(import.meta.env.VITE_BASE_URI)}${path}`;

const profile = async () => {
  const res = await fetch(api('/app/profile'), { credentials: 'include', headers: { Accept: 'application/json' } });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, user: res.ok ? body?.data || null : null };
};

/** The active session from /app/session (always 200): { kind: 'admin'|'esf'|'agency'|'user', user, ... } or null. */
const activeSession = async () => {
  const res = await fetch(api('/app/session'), { credentials: 'include', headers: { Accept: 'application/json' } });
  const body = await res.json().catch(() => ({}));
  return res.ok ? body?.data || null : null;
};

let inflight = null;

/**
 * Who is signed in, from the session cookies the eStore Factory sign-in set. An expired access cookie
 * is renewed once from the refresh cookie. Plain fetch, not axios: its interceptor would treat a
 * signed-out visitor as an expired session.
 * @returns {Promise<{ ok: boolean, kind?: 'admin'|'esf', user?: object }>}
 */
export const checkSharedSession = () => {
  if (!isEsfLoginEnabled()) return Promise.resolve({ ok: false });
  inflight = inflight || (async () => {
    try {
      // The admin and eStore Factory staff have no seller session (no /app/profile): their kind says where they belong.
      const session = await activeSession().catch(() => null);
      if (session && (session.kind === 'admin' || session.kind === 'esf')) return { ok: true, kind: session.kind, user: session.user };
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

/** Nobody is signed in: the eStore Factory sign-in page (it is the same session, so there is nothing to hand off). */
export const signedOutDestination = () => esfSignInUrl();
