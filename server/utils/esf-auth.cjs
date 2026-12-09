'use strict';
/*
 * eStore Factory platform auth: one copy-paste file for the BidBison, SellerQI and Refunzo backends.
 * Needs only `jsonwebtoken` and Node 18+ (global fetch). It covers both directions of the internal API:
 *
 *   const { createEsfAuth } = require('./esf-auth.cjs');
 *   const esf = createEsfAuth({
 *     baseUrl: process.env.ESF_BASE_URL,      // the eStore Factory API, e.g. https://app.example.com
 *     audience: 'bidbison'                    // this app's name, exactly as eStore Factory signs it
 *   });
 *
 *   // 1. eStore Factory calls this app (POST /internal/v1/...): accept only its signed, short-lived token with the right scope.
 *   router.post('/internal/v1/accounts', esf.requireService('accounts:write'), handler);   // req.esfService = verified claims
 *
 *   // 2. This app calls eStore Factory: get (and automatically refresh) an access token with the app's client credentials.
 *   const tokens = esf.tokenClient({ clientId: process.env.ESF_CLIENT_ID, clientSecret: process.env.ESF_CLIENT_SECRET });
 *   await fetch(`${process.env.ESF_BASE_URL}/internal/v1/...`, { headers: { authorization: `Bearer ${await tokens.getAccessToken()}` } });
 *
 *   // 3. (Common login, later phase) the person's eStore Factory session: cookie esf_at on the shared parent domain.
 *   const user = await esf.verifyUserToken(req.cookies.esf_at);   // user.sub = eStore Factory user id
 *
 * What it enforces: RS256 only, keys from eStore Factory's JWKS (cached, refreshed when a new key id shows up), issuer,
 * audience, expiry (+5 s tolerance), token_use, a maximum lifetime, and the scope. Errors carry a `code`:
 * CONFIG, TOKEN (bad/expired/forged), SCOPE (valid token, not allowed), JWKS (could not load keys), AUTH (token endpoint refused).
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

class EsfAuthError extends Error {
  constructor(code, message) { super(message); this.name = 'EsfAuthError'; this.code = code; }
}

const MAX_SERVICE_LIFETIME_SEC = 15 * 60;
const MAX_USER_LIFETIME_SEC = 60 * 60;
const USER_AUDIENCE = 'estorefactory-apps';
const ESF_SUBJECT = 'estorefactory';

function createEsfAuth({ baseUrl, audience, issuer = 'estorefactory', jwksUrl, fetchImpl = globalThis.fetch, jwksCacheMs = 10 * 60 * 1000 } = {}) {
  if (!baseUrl && !jwksUrl) throw new EsfAuthError('CONFIG', 'baseUrl (the eStore Factory API URL) is required');
  if (!audience) throw new EsfAuthError('CONFIG', 'audience (this app\'s name) is required');
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const keysUrl = jwksUrl || `${base}/.well-known/jwks.json`;

  // ---- JWKS cache -------------------------------------------------------------------------------------------------------
  let keys = new Map();
  let loadedAt = 0;
  let lastForcedLoad = 0;
  let loading = null;

  const loadKeys = () => {
    loading = loading || (async () => {
      try {
        const res = await fetchImpl(keysUrl, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) throw new EsfAuthError('JWKS', `JWKS answered HTTP ${res.status}`);
        const body = await res.json();
        const next = new Map();
        for (const jwk of (body && body.keys) || []) {
          if (jwk.kty !== 'RSA' || !jwk.kid || (jwk.alg && jwk.alg !== 'RS256')) continue;
          next.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
        }
        keys = next;
        loadedAt = Date.now();
      } catch (error) {
        throw error instanceof EsfAuthError ? error : new EsfAuthError('JWKS', `Could not load eStore Factory keys: ${error.message}`);
      } finally {
        loading = null;
      }
    })();
    return loading;
  };

  const keyFor = async (kid) => {
    if (!kid) throw new EsfAuthError('TOKEN', 'token has no key id');
    if (!loadedAt || Date.now() - loadedAt > jwksCacheMs) await loadKeys();
    if (!keys.has(kid) && Date.now() - lastForcedLoad > 30 * 1000) {
      // A key we have not seen: eStore Factory may have rotated. Reload, but at most every 30 s so junk tokens cannot hammer it.
      lastForcedLoad = Date.now();
      await loadKeys();
    }
    const key = keys.get(kid);
    if (!key) throw new EsfAuthError('TOKEN', 'token signed with an unknown key');
    return key;
  };

  const verify = async (token, { aud, tokenUse, maxLifetime }) => {
    if (typeof token !== 'string' || !token || token.length > 4096) throw new EsfAuthError('TOKEN', 'missing or malformed token');
    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || typeof decoded !== 'object' || decoded.header.alg !== 'RS256') throw new EsfAuthError('TOKEN', 'malformed token');
    const key = await keyFor(decoded.header.kid);
    let claims;
    try {
      claims = jwt.verify(token, key, { algorithms: ['RS256'], issuer, audience: aud, clockTolerance: 5 });
    } catch (error) {
      throw new EsfAuthError('TOKEN', error.message);
    }
    if (claims.token_use !== tokenUse) throw new EsfAuthError('TOKEN', 'wrong kind of token');
    if (!claims.sub || !claims.jti || !claims.iat || !claims.exp) throw new EsfAuthError('TOKEN', 'token is missing required claims');
    if (claims.exp - claims.iat > maxLifetime) throw new EsfAuthError('TOKEN', 'token lifetime is too long');
    return claims;
  };

  // A call from eStore Factory to this app. `scope` (optional) must be one of the token's scopes.
  const verifyServiceToken = async (token, { scope } = {}) => {
    const claims = await verify(token, { aud: audience, tokenUse: 'service', maxLifetime: MAX_SERVICE_LIFETIME_SEC });
    if (claims.sub !== ESF_SUBJECT) throw new EsfAuthError('TOKEN', 'token was not issued for eStore Factory calls');
    const scopes = String(claims.scope || '').split(/\s+/).filter(Boolean);
    if (scope && !scopes.includes(scope)) throw new EsfAuthError('SCOPE', `token does not allow ${scope}`);
    return { ...claims, scopes };
  };

  // The person's eStore Factory login (common login on the shared parent domain).
  const verifyUserToken = (token) => verify(token, { aud: USER_AUDIENCE, tokenUse: 'user', maxLifetime: MAX_USER_LIFETIME_SEC });

  // Express middleware. Answers 401 (bad token), 403 (missing scope) or 503 (keys could not be loaded). Never logs the token.
  const requireService = (scope) => async (req, res, next) => {
    const header = req.get ? req.get('authorization') : (req.headers && req.headers.authorization);
    const token = header && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    try {
      req.esfService = await verifyServiceToken(token, { scope });
      next();
    } catch (error) {
      const status = error.code === 'SCOPE' ? 403 : error.code === 'JWKS' ? 503 : 401;
      res.status(status).json({ error: status === 403 ? 'insufficient_scope' : status === 503 ? 'temporarily_unavailable' : 'invalid_token' });
    }
  };

  // ---- client side: this app's own access token for calling eStore Factory -----------------------------------------------
  const tokenClient = ({ clientId, clientSecret, scope, refreshEarlySec = 60 } = {}) => {
    if (!clientId || !clientSecret) throw new EsfAuthError('CONFIG', 'clientId and clientSecret are required');
    if (!base) throw new EsfAuthError('CONFIG', 'baseUrl is required for the token client');
    let accessToken = null;
    let accessExpiresAt = 0;
    let refreshToken = null;
    let refreshExpiresAt = 0;
    let pending = null;

    const request = async (params) => {
      const res = await fetchImpl(`${base}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(10000)
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new EsfAuthError('AUTH', `token endpoint refused: ${body.error || res.status}`);
      const now = Date.now();
      accessToken = body.access_token;
      accessExpiresAt = now + body.expires_in * 1000;
      refreshToken = body.refresh_token;
      refreshExpiresAt = now + (body.refresh_token_expires_in || 0) * 1000;
    };

    const login = () => request({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret, ...(scope ? { scope } : {}) });

    const renew = async () => {
      if (refreshToken && Date.now() < refreshExpiresAt - 60 * 1000) {
        try {
          await request({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken });
          return;
        } catch (error) {
          refreshToken = null; // refused (revoked, expired, server restarted): fall back to the client credentials
        }
      }
      await login();
    };

    return {
      async getAccessToken() {
        if (accessToken && Date.now() < accessExpiresAt - refreshEarlySec * 1000) return accessToken;
        // One renewal at a time, however many requests are waiting for a token.
        pending = pending || renew().finally(() => { pending = null; });
        await pending;
        return accessToken;
      },
      // Forget the token, e.g. after eStore Factory answered 401 to a call.
      reset() { accessToken = null; accessExpiresAt = 0; }
    };
  };

  return { verifyServiceToken, verifyUserToken, requireService, tokenClient };
}

module.exports = { createEsfAuth, EsfAuthError };
