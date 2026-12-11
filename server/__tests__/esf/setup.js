// Settings for the eStore Factory tests. Required first by each test file: the esf config is read on first use.
// The pages are a separate site (Netlify in production): a different origin from this backend, so every page redirect is
// checked. Setting it also switches the eStore Factory part on.
process.env.ESF_PAGES_ORIGIN = 'http://localhost:5500';
process.env.ESF_CORS_ORIGINS = 'https://app.example.com';
process.env.ESF_DASHBOARD_URL = 'https://dashboard.example.com';
process.env.ESF_JWT_REFRESH_SECRET = 'b'.repeat(40);
process.env.LOG_LEVEL = 'silent'; // keep test output clean
// One signing key for the whole run (the common login cannot be issued without one).
if (!process.env.JWT_SIGNING_KEY) {
    const { generateKeyPairSync } = require('crypto');
    process.env.JWT_SIGNING_KEY = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    process.env.JWT_SIGNING_KID = 'test-kid';
}
require('../../esf/config/env.js').resetEnv();
