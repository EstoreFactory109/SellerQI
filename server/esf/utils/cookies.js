const { env, isProduction } = require('../config/env.js');
const { ACCESS_TOKEN_COOKIE, ACCESS_TOKEN_MAX_AGE_MS, LEGACY_ACCESS_TOKEN_COOKIE, LEGACY_REFRESH_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE, REFRESH_TOKEN_MAX_AGE_MS } = require('../services/tokenService.js');
const secure = () => isProduction() || env.cookieSameSite === 'none';
// The shared parent domain (COOKIE_DOMAIN, e.g. `.estorefactory.com`), so app subdomains get the access token. Production only:
// in development every app runs on localhost, which shares cookies anyway.
const sharedDomain = () => (isProduction() && env.cookieDomain ? { domain: env.cookieDomain } : {});
// The access token every app reads (the common login).
const accessCookieOptions = () => ({
    httpOnly: true, secure: secure(), sameSite: env.cookieSameSite, ...sharedDomain(), maxAge: ACCESS_TOKEN_MAX_AGE_MS, path: '/'
});
// The refresh token never leaves this host: no Domain attribute, so app subdomains never receive it.
// Path '/' (not '/auth') so browser-navigation routes such as the Amazon OAuth callback can silently renew an expired access token.
const refreshCookieOptions = () => ({
    // This backend only (no Domain), and only its eStore Factory routes: SellerQI's own requests never carry it.
    httpOnly: true, secure: secure(), sameSite: env.cookieSameSite, maxAge: REFRESH_TOKEN_MAX_AGE_MS, path: env.apiPath
});
// The cookies as they were set before the common login (both on COOKIE_DOMAIN), so they can be read once and removed.
const legacyOptions = (path = '/') => ({ httpOnly: true, secure: secure(), sameSite: env.cookieSameSite, ...sharedDomain(), path });
const readAccessToken = (req) => req.cookies?.[ACCESS_TOKEN_COOKIE] || req.cookies?.[LEGACY_ACCESS_TOKEN_COOKIE];
const readRefreshToken = (req) => req.cookies?.[REFRESH_TOKEN_COOKIE] || req.cookies?.[LEGACY_REFRESH_TOKEN_COOKIE];
const clearLegacy = (res, req) => {
    if (req && !req.cookies?.[LEGACY_ACCESS_TOKEN_COOKIE] && !req.cookies?.[LEGACY_REFRESH_TOKEN_COOKIE])
        return;
    res.clearCookie(LEGACY_ACCESS_TOKEN_COOKIE, legacyOptions());
    res.clearCookie(LEGACY_REFRESH_TOKEN_COOKIE, legacyOptions());
    res.clearCookie(LEGACY_REFRESH_TOKEN_COOKIE, legacyOptions('/auth'));
};
// Sets both cookies after a sign-in or a refresh (and drops the old-named ones). `refreshToken` is absent when a parallel tab
// already rotated it: the browser keeps the refresh cookie it has.
const setSessionCookies = (res, tokens, req) => {
    res.cookie(ACCESS_TOKEN_COOKIE, tokens.accessToken, accessCookieOptions());
    if (tokens.refreshToken)
        res.cookie(REFRESH_TOKEN_COOKIE, tokens.refreshToken, refreshCookieOptions());
    clearLegacy(res, req);
};
const clearSessionCookies = (res) => {
    res.clearCookie(ACCESS_TOKEN_COOKIE, { ...accessCookieOptions(), maxAge: undefined });
    res.clearCookie(REFRESH_TOKEN_COOKIE, { ...refreshCookieOptions(), maxAge: undefined });
    clearLegacy(res);
};
const googleCookieOptions = () => ({
    httpOnly: true,
    secure: isProduction(),
    sameSite: 'lax',
    maxAge: 10 * 60 * 1000,
    path: `${env.apiPath}/auth/google`,
    ...(isProduction() && env.cookieDomain ? { domain: env.cookieDomain } : {})
});
const setGoogleOAuthCookies = (res, state, phone) => {
    const options = googleCookieOptions();
    res.cookie('googleOAuthState', state, options);
    res.cookie('googleSignupPhone', phone, options);
};
const clearGoogleOAuthCookies = (res) => {
    const options = { ...googleCookieOptions(), maxAge: undefined };
    res.clearCookie('googleOAuthState', options);
    res.clearCookie('googleSignupPhone', options);
};

module.exports = { readAccessToken, readRefreshToken, setSessionCookies, clearSessionCookies, setGoogleOAuthCookies, clearGoogleOAuthCookies };
