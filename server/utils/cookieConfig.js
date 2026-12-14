// Without this the auth cookies are session cookies, so closing the browser
// silently signs the user out. Matches the refresh token's 90-day TTL.
const AUTH_COOKIE_MAX_AGE = 90 * 24 * 60 * 60 * 1000;

// COOKIE_DOMAIN (e.g. `.estorefactory.com`): set every auth cookie on the shared parent domain, so a sign-in on
// app.estorefactory.com also signs the dashboard (dashboard.estorefactory.com) in. Unset = host-only cookies, as before.
const sharedDomain = () => (process.env.COOKIE_DOMAIN ? { domain: process.env.COOKIE_DOMAIN } : {});

/**
 * Determine if we're running in a secure (HTTPS) environment
 * Checks environment variables and defaults appropriately
 */
const isSecureEnvironment = () => {
  // Explicit HTTPS setting takes priority
  if (process.env.USE_HTTPS === 'true') return true;
  if (process.env.USE_HTTPS === 'false') return false;
  
  // Production defaults to secure, development to non-secure
  return process.env.NODE_ENV === 'production';
};

/**
 * Get cookie configuration based on environment and request protocol
 * @param {Object} req - Express request object (optional)
 * @returns {Object} Cookie options
 */
const getCookieOptions = (req = null) => {
  let isSecure = isSecureEnvironment();
  
  // If request is available, we can also check the protocol
  if (req) {
    const protocol = req.get('X-Forwarded-Proto') || req.protocol;
    isSecure = protocol === 'https';
  }
  
  return {
    httpOnly: true,
    secure: isSecure,
    sameSite: isSecure ? "None" : "Lax", // "None" requires secure=true, use "Lax" for HTTP
    ...sharedDomain()
  };
};

/**
 * Get cookie options specifically for HTTP environments
 * Use this for development or HTTP production environments
 */
const getHttpCookieOptions = () => ({
  httpOnly: true,
  secure: false,
  sameSite: "Lax",
  maxAge: AUTH_COOKIE_MAX_AGE,
  ...sharedDomain()
});

/**
 * Get cookie options specifically for HTTPS environments
 * Use this for HTTPS production environments
 * Now also checks environment - falls back to HTTP options in development
 */
const getHttpsCookieOptions = () => {
  const isSecure = isSecureEnvironment();

  return {
    httpOnly: true,
    secure: isSecure,
    sameSite: isSecure ? "None" : "Lax",
    maxAge: AUTH_COOKIE_MAX_AGE,
    ...sharedDomain()
  };
};

module.exports = {
  getCookieOptions,
  getHttpCookieOptions,
  getHttpsCookieOptions,
  isSecureEnvironment,
  AUTH_COOKIE_MAX_AGE
};