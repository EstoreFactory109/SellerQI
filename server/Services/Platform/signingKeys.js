const { createPrivateKey, createPublicKey, randomUUID } = require('crypto');
const jwt = require('jsonwebtoken');
// A key may be given as a PEM (line breaks written as \n) or as one base64 line.
const pem = (value) => {
    const text = String(value || '').trim();
    if (!text)
        return '';
    return text.startsWith('-----') ? text.replace(/\\n/g, '\n') : Buffer.from(text, 'base64').toString('utf8');
};
// JWT_SIGNING_KEY / JWT_SIGNING_KID: create with `npm run platform:keys`. JWT_PREVIOUS_PUBLIC_KEYS: kid=<base64 PEM>,... during a rotation.
const configFromEnv = () => ({
    privateKey: pem(process.env.JWT_SIGNING_KEY),
    kid: process.env.JWT_SIGNING_KID || '',
    previousPublicKeys: (process.env.JWT_PREVIOUS_PUBLIC_KEYS || '').split(',').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
        const at = entry.indexOf('=');
        return { kid: entry.slice(0, at), publicKey: pem(entry.slice(at + 1)) };
    }),
    issuer: process.env.JWT_ISSUER || 'estorefactory'
});
class SigningKeysError extends Error {
    constructor() {
        super(...arguments);
        this.code = 'SIGNING_KEYS_NOT_CONFIGURED';
    }
}
// The RS256 keys eStore Factory signs with. Only the current key signs; the current and previous public keys verify, and all of
// them are published at /.well-known/jwks.json so a key can be rotated without breaking tokens that are still valid.
class SigningKeys {
    constructor(config) {
        this.publicKeys = new Map();
        this.issuer = config.issuer;
        this.kid = config.kid;
        if (config.privateKey) {
            if (!config.kid)
                throw new Error('JWT_SIGNING_KID must be set together with JWT_SIGNING_KEY.');
            const key = createPrivateKey(config.privateKey);
            if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
                throw new Error('JWT_SIGNING_KEY must be an RSA private key of at least 2048 bits (npm run platform:keys makes one).');
            }
            this.privateKey = key;
            this.publicKeys.set(config.kid, createPublicKey(key));
        }
        for (const previous of config.previousPublicKeys) {
            if (!previous.kid || !previous.publicKey)
                throw new Error('JWT_PREVIOUS_PUBLIC_KEYS entries must look like kid=<base64 PEM>.');
            if (!this.publicKeys.has(previous.kid))
                this.publicKeys.set(previous.kid, createPublicKey(previous.publicKey));
        }
    }
    get configured() {
        return Boolean(this.privateKey);
    }
    jwks() {
        return {
            keys: [...this.publicKeys].map(([kid, key]) => {
                const { kty, n, e } = key.export({ format: 'jwk' });
                return { kty, n, e, kid, alg: 'RS256', use: 'sig' };
            })
        };
    }
    // Signs claims; `audience`, `subject` and `expiresInSec` are required so no token is ever issued without them.
    sign(claims, opts) {
        if (!this.privateKey)
            throw new SigningKeysError('JWT signing keys are not configured (set JWT_SIGNING_KEY and JWT_SIGNING_KID).');
        const jti = randomUUID();
        const token = jwt.sign(claims, this.privateKey, {
            algorithm: 'RS256',
            keyid: this.kid,
            issuer: this.issuer,
            audience: opts.audience,
            subject: opts.subject,
            expiresIn: opts.expiresInSec,
            jwtid: jti
        });
        return { token, jti, expiresAt: new Date(Date.now() + opts.expiresInSec * 1000) };
    }
    // RS256 only, known kid only, issuer + audience enforced. Throws jsonwebtoken errors (or SigningKeysError) when not valid.
    verify(token, audience) {
        const decoded = jwt.decode(token, { complete: true });
        const kid = decoded && typeof decoded === 'object' ? decoded.header.kid : undefined;
        const key = kid ? this.publicKeys.get(kid) : undefined;
        if (!key)
            throw new jwt.JsonWebTokenError('unknown signing key');
        const payload = jwt.verify(token, key, { algorithms: ['RS256'], issuer: this.issuer, audience, clockTolerance: 5 });
        if (typeof payload === 'string')
            throw new jwt.JsonWebTokenError('unexpected token payload');
        return payload;
    }
}
let current;
const signingKeys = () => (current ??= new SigningKeys(configFromEnv()));
// Tests change the environment between cases.
const resetSigningKeys = () => { current = undefined; };

module.exports = { SigningKeysError, SigningKeys, signingKeys, resetSigningKeys, pem };
