// Settings for the eStore Factory tests. Required first by each test file: the esf config is read on first use.
process.env.ESF_PORTAL_ORIGIN = 'http://localhost:5500';
process.env.ESF_CORS_ORIGINS = 'https://app.example.com';
process.env.ESF_DASHBOARD_URL = 'https://dashboard.example.com';
process.env.ESF_JWT_REFRESH_SECRET = 'b'.repeat(40);
process.env.LOG_LEVEL = 'silent'; // keep test output clean
require('../../esf/config/env.js').resetEnv();
