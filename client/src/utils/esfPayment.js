/**
 * Fix it packages billed by eStore Factory (accounts it set up): the card saved there is charged
 * straight away, with no Stripe Checkout page. When the bank wants the buyer to approve the payment
 * (3-D Secure), Stripe.js shows its own window here, on the success page.
 *
 * The purchase answer's `action` (client secret + publishable key) is kept in this tab's
 * sessionStorage for the success page; a monthly package's is only available there.
 */
const STRIPE_JS = 'https://js.stripe.com/v3/';
const KEY = 'sqi.fixit.esfAction';

let loading = null;
export const loadStripeJs = () => {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.Stripe) return Promise.resolve(window.Stripe);
  loading = loading || new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = STRIPE_JS;
    script.async = true;
    script.onload = () => (window.Stripe ? resolve(window.Stripe) : reject(new Error('Stripe.js did not load')));
    script.onerror = () => { loading = null; reject(new Error('Stripe.js did not load')); };
    document.head.appendChild(script);
  });
  return loading;
};

/** The success page's reference ("p:<id>" or "s:<id>") from its url. */
export const refOfUrl = (url) => {
  try {
    return new URL(url, window.location.origin).searchParams.get('esf');
  } catch {
    return null;
  }
};

export const rememberAction = (ref, action) => {
  if (!ref || !action?.clientSecret || !action?.publishableKey) return;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ref, ...action }));
  } catch { /* storage off: the page then reports the payment as processing */ }
};

/** The action saved for this reference, removed so it is only tried once. */
export const takeAction = (ref) => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    sessionStorage.removeItem(KEY);
    return saved && saved.ref === ref ? { clientSecret: saved.clientSecret, publishableKey: saved.publishableKey } : null;
  } catch {
    return null;
  }
};

/**
 * Let the buyer approve the payment with their bank.
 * @returns {Promise<{ ok: boolean, message?: string }>}
 */
export const approvePayment = async ({ clientSecret, publishableKey }) => {
  try {
    const Stripe = await loadStripeJs();
    const { error } = await Stripe(publishableKey).confirmCardPayment(clientSecret);
    if (error) return { ok: false, message: error.message || 'The payment was not approved.' };
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err?.message || 'The payment window could not be opened.' };
  }
};
