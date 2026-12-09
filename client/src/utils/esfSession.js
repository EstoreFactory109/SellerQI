/**
 * The common login (eStore Factory). People sign in once on eStore Factory, which sets its session
 * cookie on the shared parent domain; SellerQI trades it for its own normal session
 * (POST /app/esf-session). Switched on by VITE_ESF_URL; unset = SellerQI's own sign-in only.
 *
 *   VITE_ESF_URL      the eStore Factory site (its /sign-in/ page)
 *   VITE_ESF_API_URL  the eStore Factory API (/auth/refresh); defaults to VITE_ESF_URL
 *
 * Accounts that signed up on SellerQI itself keep the email/password and Google sign-in, as before.
 */
const trim = (value) => String(value || '').trim().replace(/\/+$/, '');
export const ESF_URL = trim(import.meta.env.VITE_ESF_URL);
export const ESF_API_URL = trim(import.meta.env.VITE_ESF_API_URL) || ESF_URL;

export const isEsfLoginEnabled = () => Boolean(ESF_URL);

/** eStore Factory's sign-in; `?service=sellerqi` makes it send the person back here afterwards. */
export const esfSignInUrl = () => `${ESF_URL}/sign-in/?service=sellerqi`;

const postExchange = async (explicit) => {
  try {
    const res = await fetch(`${trim(import.meta.env.VITE_BASE_URI)}/app/esf-session`, {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(explicit ? { explicit: true } : {}),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true, status: res.status, user: body?.data || {} };
    return { ok: false, status: res.status, code: body?.data?.code || null, message: body?.message || null };
  } catch {
    return { ok: false, status: 0, code: null };
  }
};

/** eStore Factory's access cookie lives 15 minutes: renew it from its refresh cookie. */
const refreshEsf = async () => {
  if (!ESF_API_URL) return false;
  try {
    const res = await fetch(`${ESF_API_URL}/auth/refresh`, { method: 'POST', credentials: 'include' });
    return res.ok;
  } catch {
    return false;
  }
};

let inflight = null;

/**
 * Sign in with the eStore Factory session, renewing it once when it has just expired.
 * `explicit`: the person clicked "Continue with eStore Factory" (after signing out of SellerQI).
 * @returns {Promise<{ ok: boolean, status: number, user?: object, code?: string|null }>}
 *   code ESF_NO_SESSION (not signed in there), ESF_SIGNED_OUT, ESF_NOT_PROVISIONED (being set up)
 */
export const exchangeEsfSession = ({ explicit = false } = {}) => {
  if (!isEsfLoginEnabled()) return Promise.resolve({ ok: false, status: 0, code: 'ESF_DISABLED' });
  inflight = inflight || (async () => {
    let result = await postExchange(explicit);
    if (!result.ok && result.code === 'ESF_NO_SESSION' && (await refreshEsf())) result = await postExchange(explicit);
    return result;
  })().finally(() => { inflight = null; });
  return inflight;
};
