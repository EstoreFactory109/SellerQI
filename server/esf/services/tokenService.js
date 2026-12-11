const { createHash, randomUUID } = require('crypto');
const jwt = require('jsonwebtoken');
const { signingKeys } = require('../auth/signingKeys.js');
const { env } = require('../config/env.js');
const { HttpError } = require('../utils/httpError.js');
// The common login. The access token is the one session every app reads: an RS256 JWT (eStore Factory's signing key, public
// keys at /.well-known/jwks.json) in the cookie `esf_at`, set on the shared parent domain (COOKIE_DOMAIN, e.g.
// `.estorefactory.com`) so app subdomains receive it. It lives 15 minutes; the refresh token (`esf_rt`) stays on this host only
// and is what renews it, so a logout here ends every app's session within 15 minutes at most.
const USER_TOKEN_AUDIENCE = 'estorefactory-apps';
const ACCESS_TOKEN_TTL_SEC = 15 * 60;
const REFRESH_TOKEN_TTL = '15d';
const ACCESS_TOKEN_COOKIE = 'esf_at';
const REFRESH_TOKEN_COOKIE = 'esf_rt';
// Cookie names before the common login. Read (so nobody is signed out by the switch) and cleared, never written.
const LEGACY_ACCESS_TOKEN_COOKIE = 'accessToken';
const LEGACY_REFRESH_TOKEN_COOKIE = 'refreshToken';
const REFRESH_TOKEN_MAX_AGE_MS = 15 * 24 * 60 * 60 * 1000;
const ACCESS_TOKEN_MAX_AGE_MS = ACCESS_TOKEN_TTL_SEC * 1000;
class TokenService {
    constructor(keys = signingKeys) {
        this.keys = keys;
    }
    // RS256, signed with eStore Factory's key (JWT_SIGNING_KEY): every app checks it against /.well-known/jwks.json.
    createAccessToken(user) {
        const keys = this.keys();
        if (!keys.configured)
            throw new HttpError(503, 'Sign-in is not set up yet (JWT_SIGNING_KEY is missing).', 'SIGNING_NOT_CONFIGURED');
        return keys.sign({ token_use: 'user', email: user.email, role: user.role || 'user' }, { audience: USER_TOKEN_AUDIENCE, subject: user.id, expiresInSec: ACCESS_TOKEN_TTL_SEC }).token;
    }
    createRefreshToken(userId) {
        // jwtid makes every token unique, so two logins in the same second can't collide on the token_hash unique index.
        return jwt.sign({ sub: userId, type: 'refresh' }, env.jwtRefreshSecret, { expiresIn: REFRESH_TOKEN_TTL, jwtid: randomUUID() });
    }
    hashToken(token) {
        return createHash('sha256').update(token).digest('hex');
    }
    refreshExpiresAt() {
        return new Date(Date.now() + REFRESH_TOKEN_MAX_AGE_MS);
    }
    verifyAccessToken(token) {
        const payload = this.keys().verify(token, USER_TOKEN_AUDIENCE);
        if (payload.token_use !== 'user' || !payload.sub)
            throw new HttpError(401, 'Invalid access token');
        return payload;
    }
    verifyRefreshToken(token) {
        const payload = jwt.verify(token, env.jwtRefreshSecret, { algorithms: ['HS256'] });
        if (payload.type !== 'refresh' || !payload.sub)
            throw new HttpError(401, 'Invalid refresh token');
        return payload;
    }
}

module.exports = { USER_TOKEN_AUDIENCE, ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE, LEGACY_ACCESS_TOKEN_COOKIE, LEGACY_REFRESH_TOKEN_COOKIE, REFRESH_TOKEN_MAX_AGE_MS, ACCESS_TOKEN_MAX_AGE_MS, TokenService };
