import { useEffect } from 'react';
import { esfSignInUrl } from '../../utils/esfSession.js';

/**
 * Everyone signs in on the eStore Factory sign-in page (sellers, the admin, eStore Factory staff): the dashboard's own
 * login screens send people there once it is switched on (VITE_ESF_URL).
 */
export default function EsfSignInRedirect() {
  useEffect(() => { window.location.replace(esfSignInUrl()); }, []);
  return null;
}
