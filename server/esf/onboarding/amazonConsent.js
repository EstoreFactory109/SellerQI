// The Amazon consent pages the eStore Factory connect page sends a seller to. Amazon returns them to env.amazon.redirectUri
// with a code that SellerQI's onboarding exchanges (with that same address).
const { env } = require('../config/env.js');
const { HttpError } = require('../utils/httpError.js');
const { ADS_OAUTH_BASE_BY_REGION, getMarketplace, MARKETPLACES } = require('./marketplaces.js');

// The Seller Central site a seller recognises (their own marketplace's); the approval covers the whole region either way.
const REGION_DEFAULT_COUNTRY = { NA: 'US', EU: 'UK', FE: 'JP' };

const sellerCentralConsentUrl = ({ country, region, state }) => {
    if (!env.amazon.spApiApplicationId)
        throw new HttpError(500, 'Amazon SP-API application ID is not configured.');
    const site = getMarketplace(country)?.region === region ? getMarketplace(country) : getMarketplace(REGION_DEFAULT_COUNTRY[region]);
    if (!site || !MARKETPLACES.includes(site))
        throw new HttpError(400, 'Invalid marketplace.');
    const url = new URL(`${site.sellerCentralUrl}/apps/authorize/consent`);
    url.searchParams.set('application_id', env.amazon.spApiApplicationId);
    url.searchParams.set('redirect_uri', env.amazon.redirectUri);
    url.searchParams.set('state', state);
    if (env.amazon.spApiBeta)
        url.searchParams.set('version', 'beta');
    return url.toString();
};

const adsConsentUrl = ({ region, state }) => {
    if (!env.amazon.adsClientId)
        throw new HttpError(500, 'Amazon Ads client ID is not configured.');
    const url = new URL(`${ADS_OAUTH_BASE_BY_REGION[region]}/ap/oa`);
    url.searchParams.set('client_id', env.amazon.adsClientId);
    url.searchParams.set('redirect_uri', env.amazon.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'advertising::campaign_management');
    url.searchParams.set('state', state);
    return url.toString();
};

module.exports = { sellerCentralConsentUrl, adsConsentUrl };
