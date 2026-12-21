/**
 * The way from SellerQI to Refunzo, eStore Factory's reimbursement service.
 *
 * SellerQI is free and only summarises the money Amazon may owe; Refunzo shows every claim and files them. Every
 * "Recover with Refunzo" button uses this one link, so each click is counted the same way.
 *
 * With the shared eStore Factory login, the link opens eStore Factory's services page with `launch=refunzo`: it opens
 * Refunzo already signed in, or first asks for a card if the seller has none saved and then opens Refunzo. Without it
 * (local or old setups), Refunzo's own site.
 */
import { esfServicesUrl, isEsfLoginEnabled } from './esfSession.js';
import { trackEvent } from './analytics.js';

export const REFUNZO_SITE = 'https://www.refunzo.com/';

/** What the button says next to it: Refunzo's own offer, as eStore Factory's services page puts it. */
export const REFUNZO_PITCH = 'Refunzo prepares and tracks the claims for you. No monthly fee: you pay only a commission on money recovered.';

/** `place` says which button was clicked (reimbursement_page, dashboard_card, ...), for the visit counts. */
export function refunzoLaunchUrl(place, { esf = isEsfLoginEnabled() } = {}) {
  if (!esf) return REFUNZO_SITE;
  const q = new URLSearchParams({
    launch: 'refunzo',
    utm_source: 'sellerqi',
    utm_medium: 'app',
    utm_campaign: 'reimbursements',
    utm_content: String(place || 'unknown'),
  });
  return `${esfServicesUrl()}?${q.toString()}`;
}

/** Count the click, then go to Refunzo in the same tab (eStore Factory's launch page takes over from there). */
export function openRefunzo(place, usesRefunzo = false, { go = (url) => window.location.assign(url) } = {}) {
  trackEvent('refunzo_cta_click', { place: String(place || 'unknown'), uses_refunzo: Boolean(usesRefunzo) });
  go(refunzoLaunchUrl(place));
}
