// Settings for the eStore Factory (platform) tests. Required first by each test file that needs them.
// The pages are a separate site (Netlify in production), so their origin differs from this backend. Setting it also
// switches the eStore Factory part on.
process.env.ESF_PAGES_ORIGIN = 'http://localhost:5500';
process.env.ESF_CORS_ORIGINS = 'https://app.example.com';
process.env.ESF_DASHBOARD_URL = 'https://dashboard.example.com';
process.env.LOG_LEVEL = 'silent'; // keep test output clean
// One signing key for the whole run (the shared sign-in and the service tokens cannot be signed without one).
if (!process.env.JWT_SIGNING_KEY) {
    process.env.JWT_SIGNING_KEY = require('./platformKeys.js').makeKeyPem();
    process.env.JWT_SIGNING_KID = 'test-kid';
}
require('../../Services/Platform/signingKeys.js').resetSigningKeys();
