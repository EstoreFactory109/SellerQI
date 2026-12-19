/**
 * Service tokens between eStore Factory and the other products' backends, signed with the platform's RS256 key
 * (Services/Platform/signingKeys.js):
 *   - BidBison and Refunzo log in with their client id and secret (OAuth 2 client_credentials, POST
 *     /app/platform/oauth/token) and call eStore Factory's internal API with the 10-minute token they get;
 *   - eStore Factory puts a 5-minute token on its own calls to them (mintAppToken).
 * Errors use OAuth codes (invalid_client, invalid_grant, invalid_scope) and never say which part of a credential was wrong.
 */
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('crypto');
const ServiceClient = require('../../models/platform/ServiceClientModel.js');
const ServiceRefreshToken = require('../../models/platform/ServiceRefreshTokenModel.js');
const { signingKeys } = require('./signingKeys.js');
const logger = require('../../utils/Logger.js');

const SERVICE_APPS = ['bidbison', 'refunzo'];
// Audience of tokens the apps present to eStore Factory's internal API.
const INTERNAL_AUDIENCE = 'estorefactory-internal';
// Subject of tokens eStore Factory signs when it calls an app.
const ESF_SUBJECT = 'estorefactory';
const ACCESS_TOKEN_TTL_SEC = 10 * 60;
const REFRESH_TOKEN_TTL_SEC = 30 * 24 * 60 * 60;
const APP_CALL_TOKEN_TTL_SEC = 5 * 60;
// What each app's backend may ask eStore Factory to do. A client never gets a scope outside its app's list.
const SCOPES_BY_APP = {
    bidbison: ['billing:read'],
    refunzo: ['billing:read', 'usage:write', 'data:write'],
};

/** An OAuth-style refusal: `code` is the OAuth error, `statusCode` the HTTP status. */
class ServiceTokenError extends Error {
    constructor(statusCode, message, code) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
    }
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const sameHash = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const newSecret = () => randomBytes(32).toString('base64url');
const splitScopes = (value) => (value || '').split(/\s+/).filter(Boolean);

/** The client and refresh-token records (models/platform). Tests give an in-memory one. */
const mongoStore = {
    findClient: (clientId) => ServiceClient.findOne({ clientId }).lean(),
    createClient: (input) => ServiceClient.create({ ...input, status: 'active' }),
    createRefreshToken: ({ id, ...input }) => ServiceRefreshToken.create({ _id: id, ...input }),
    findRefreshToken: async (tokenHash) => {
        const row = await ServiceRefreshToken.findOne({ tokenHash }).lean();
        return row ? { ...row, id: row._id } : null;
    },
    // Marks the old token used, only if it was still active. false = someone else used it first (reuse or a race).
    rotateRefreshToken: async (oldId, newId) => (await ServiceRefreshToken.updateOne({ _id: oldId, revokedAt: null }, { $set: { revokedAt: new Date(), replacedBy: newId } })).matchedCount === 1,
    revokeFamily: (familyId) => ServiceRefreshToken.updateMany({ familyId, revokedAt: null }, { $set: { revokedAt: new Date() } }),
};

class ServiceTokenService {
    constructor(store = mongoStore, keys = signingKeys()) {
        this.store = store;
        this.keys = keys;
    }

    ensureConfigured() {
        if (!this.keys.configured) throw new ServiceTokenError(503, 'Service tokens are not configured on this server.', 'temporarily_unavailable');
    }

    /** grant_type=client_credentials */
    async clientCredentials(clientId, clientSecret, requestedScope) {
        this.ensureConfigured();
        const client = clientId ? await this.store.findClient(clientId) : undefined;
        // Hash even when the client is unknown so timing does not reveal which client ids exist.
        const presented = sha256(clientSecret || '');
        if (!client || client.status !== 'active' || !sameHash(presented, client.secretHash)) {
            logger.warn(`[Platform] service token refused: bad client credentials (${String(clientId || '').slice(0, 64)})`);
            throw new ServiceTokenError(401, 'Client authentication failed.', 'invalid_client');
        }
        const scopes = this.grantedScopes(client.app, client.scopes, requestedScope);
        return this.issue(client.clientId, client.app, scopes, randomUUID());
    }

    /** grant_type=refresh_token. Rotates the token; one that was already used revokes its whole family. */
    async refresh(clientId, refreshToken, requestedScope) {
        this.ensureConfigured();
        const row = refreshToken ? await this.store.findRefreshToken(sha256(refreshToken)) : undefined;
        if (!row || row.clientId !== clientId) throw new ServiceTokenError(400, 'Refresh token is not valid.', 'invalid_grant');
        if (row.revokedAt) {
            if (row.replacedBy) {
                await this.store.revokeFamily(row.familyId);
                logger.warn(`[Platform] service refresh token reused: family ${row.familyId} of ${clientId} revoked`);
            }
            throw new ServiceTokenError(400, 'Refresh token is not valid.', 'invalid_grant');
        }
        if (new Date(row.expiresAt).getTime() <= Date.now()) throw new ServiceTokenError(400, 'Refresh token has expired.', 'invalid_grant');
        const client = await this.store.findClient(row.clientId);
        if (!client || client.status !== 'active') {
            await this.store.revokeFamily(row.familyId);
            throw new ServiceTokenError(401, 'Client is disabled.', 'invalid_client');
        }
        // A refresh may narrow the scopes, never widen them beyond what the original login was given.
        const scopes = this.grantedScopes(client.app, row.scopes, requestedScope);
        const newId = randomUUID();
        if (!(await this.store.rotateRefreshToken(row.id, newId))) {
            await this.store.revokeFamily(row.familyId);
            logger.warn(`[Platform] service refresh token used twice at once: family ${row.familyId} of ${clientId} revoked`);
            throw new ServiceTokenError(400, 'Refresh token is not valid.', 'invalid_grant');
        }
        return this.issue(client.clientId, client.app, scopes, row.familyId, newId);
    }

    /** Checks a token an app sent to the internal API. Throws 401 (bad token) or 403 (missing scope). */
    verifyCaller(token, requiredScope) {
        let claims;
        try {
            claims = this.keys.verify(token, INTERNAL_AUDIENCE);
        } catch {
            throw new ServiceTokenError(401, 'Invalid service token.', 'invalid_token');
        }
        if (claims.token_use !== 'service' || typeof claims.sub !== 'string' || typeof claims.jti !== 'string') {
            throw new ServiceTokenError(401, 'Invalid service token.', 'invalid_token');
        }
        const scopes = splitScopes(String(claims.scope || ''));
        if (requiredScope && !scopes.includes(requiredScope)) throw new ServiceTokenError(403, 'This token does not allow that.', 'insufficient_scope');
        return { app: claims.sub, clientId: String(claims.client_id || ''), scopes, jti: claims.jti };
    }

    /** A 5-minute token eStore Factory puts on its own calls to an app (aud = the app). */
    mintAppToken(app, scopes) {
        this.ensureConfigured();
        return this.keys.sign({ token_use: 'service', scope: scopes.join(' ') }, { audience: app, subject: ESF_SUBJECT, expiresInSec: APP_CALL_TOKEN_TTL_SEC }).token;
    }

    grantedScopes(app, allowed, requested) {
        const allowedForApp = new Set(SCOPES_BY_APP[app] || []);
        const base = splitScopes(allowed).filter((scope) => allowedForApp.has(scope));
        if (!requested) return base;
        const wanted = splitScopes(requested);
        if (wanted.some((scope) => !base.includes(scope))) throw new ServiceTokenError(400, 'Requested scope is not allowed for this client.', 'invalid_scope');
        return wanted;
    }

    async issue(clientId, app, scopes, familyId, refreshId = randomUUID()) {
        const scope = scopes.join(' ');
        const access = this.keys.sign({ token_use: 'service', scope, client_id: clientId }, { audience: INTERNAL_AUDIENCE, subject: app, expiresInSec: ACCESS_TOKEN_TTL_SEC });
        const refreshToken = newSecret();
        await this.store.createRefreshToken({
            id: refreshId, clientId, tokenHash: sha256(refreshToken), familyId, scopes: scope,
            expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_SEC * 1000),
        });
        return {
            access_token: access.token,
            token_type: 'Bearer',
            expires_in: ACCESS_TOKEN_TTL_SEC,
            refresh_token: refreshToken,
            refresh_token_expires_in: REFRESH_TOKEN_TTL_SEC,
            scope,
        };
    }
}

let shared;
/** The service used by the routes and the worker. */
const serviceTokens = () => (shared ??= new ServiceTokenService());

module.exports = {
    SERVICE_APPS, INTERNAL_AUDIENCE, ESF_SUBJECT, ACCESS_TOKEN_TTL_SEC, REFRESH_TOKEN_TTL_SEC, APP_CALL_TOKEN_TTL_SEC, SCOPES_BY_APP,
    ServiceTokenError, ServiceTokenService, serviceTokens, sha256, newSecret, mongoStore,
};
