const { OAuth2Client } = require('google-auth-library');
const { env } = require('../config/env.js');
const { HttpError } = require('../utils/httpError.js');
const scopes = ['openid', 'email', 'profile'];
class GoogleOAuthService {
    constructor() {
        this.client = new OAuth2Client(env.googleClientId, env.googleClientSecret, env.googleRedirectUri);
    }
    getAuthorizationUrl(state) {
        if (!env.googleClientId || !env.googleClientSecret)
            throw new HttpError(500, 'Google OAuth is not configured.');
        return this.client.generateAuthUrl({
            access_type: 'online',
            prompt: 'select_account',
            scope: scopes,
            state
        });
    }
    async getProfileFromCode(code) {
        if (!env.googleClientId || !env.googleClientSecret)
            throw new HttpError(500, 'Google OAuth is not configured.');
        const { tokens } = await this.client.getToken(code);
        if (!tokens.id_token)
            throw new HttpError(400, 'Google did not return an ID token.');
        const ticket = await this.client.verifyIdToken({ idToken: tokens.id_token, audience: env.googleClientId });
        const payload = ticket.getPayload();
        if (!payload?.sub || !payload.email)
            throw new HttpError(400, 'Google profile is missing required fields.');
        const emailVerified = payload.email_verified;
        if (emailVerified !== true)
            throw new HttpError(400, 'Your Google email address is not verified.');
        const nameParts = (payload.name || '').trim().split(/\s+/).filter(Boolean);
        const firstName = payload.given_name || nameParts[0] || 'User';
        const derivedLastName = payload.family_name || nameParts.slice(1).join(' ');
        return {
            sub: payload.sub,
            email: payload.email.toLowerCase(),
            emailVerified: true,
            firstName,
            lastName: derivedLastName && derivedLastName.length >= 2 ? derivedLastName : '--',
            picture: payload.picture
        };
    }
}

module.exports = { GoogleOAuthService };
