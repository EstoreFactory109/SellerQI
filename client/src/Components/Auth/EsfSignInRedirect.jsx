import { useEffect } from 'react';
import { esfSignInUrl } from '../../utils/esfSession.js';

/**
 * Sends the visitor to a page on eStore Factory (by default its sign-in), showing a short note meanwhile instead of
 * the dashboard's own form. Everyone signs in, signs up and resets their password there once VITE_ESF_URL is set.
 */
export default function EsfSignInRedirect({ to }) {
  const target = to || esfSignInUrl();
  useEffect(() => { window.location.replace(target); }, [target]);
  return (
    <div className="min-h-screen flex items-center justify-center bg-[#0d1117] text-sm text-gray-400" role="status">
      Taking you to eStore Factory…
    </div>
  );
}
