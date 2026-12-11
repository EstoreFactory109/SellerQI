// Usage: npm run esf:create-client -- <bidbison|sellerqi|refunzo> [scope ...]
// Creates the credentials an app's backend uses to get tokens from POST /oauth/token. The secret is printed ONCE; only its
// sha256 is stored. Scopes default to everything the app is allowed (see SCOPES_BY_APP).
require('dotenv').config();
const { randomBytes } = require('crypto');
const mongoose = require('mongoose');
const dbConnect = require('../../config/dbConn.js');
const { ServiceClientRepository } = require('../repositories/serviceClientRepository.js');
const { newSecret, SCOPES_BY_APP, SERVICE_APPS, sha256 } = require('../services/serviceTokenService.js');
const [app, ...requested] = process.argv.slice(2);
if (!SERVICE_APPS.includes(app)) {
    console.error(`Usage: npm run esf:create-client -- <${SERVICE_APPS.join('|')}> [scope ...]`);
    process.exit(1);
}
const allowed = SCOPES_BY_APP[app];
const scopes = requested.length ? requested : allowed;
const notAllowed = scopes.filter((scope) => !allowed.includes(scope));
if (notAllowed.length) {
    console.error(`${app} may not have: ${notAllowed.join(', ')}. Allowed: ${allowed.join(', ')}`);
    process.exit(1);
}
const clientId = `${app}-${randomBytes(6).toString('hex')}`;
const clientSecret = newSecret();
const main = async () => {
    await dbConnect();
    try {
        await new ServiceClientRepository().createClient({ app, clientId, secretHash: sha256(clientSecret), scopes: scopes.join(' ') });
    }
    finally {
        await mongoose.disconnect();
    }
    console.log(`Created a service client for ${app} with scopes: ${scopes.join(' ')}`);
    console.log('Put these in that app\'s backend env. The secret is not stored and cannot be shown again.');
    console.log(`ESF_CLIENT_ID=${clientId}`);
    console.log(`ESF_CLIENT_SECRET=${clientSecret}`);
};
main().catch((error) => { console.error(error); process.exit(1); });
