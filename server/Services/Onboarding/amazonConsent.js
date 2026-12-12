/**
 * Amazon consent links for the eStore Factory pages (www). The React dashboard builds its own links in the browser
 * (client/src/utils/amazonMarketplaces.js); the static pages have no build step, so the server builds theirs and
 * hands it back with the OAuth state. Amazon returns the seller to the www page `/amazon-callback/`, and the code is
 * exchanged with that same address (see redirectUriFor).
 */
const { ApiError } = require('../../utils/ApiError.js');
const { regionOf } = require('./marketplaces.js');
const { estorefactory } = require('../../config/estorefactory.js');

// The Seller Central site a seller recognises (their own marketplace's); the approval covers the whole region.
const SELLER_CENTRAL = {
    US: 'https://sellercentral.amazon.com', CA: 'https://sellercentral.amazon.ca', MX: 'https://sellercentral.amazon.com.mx',
    BR: 'https://sellercentral.amazon.com.br',
    UK: 'https://sellercentral-europe.amazon.com', GB: 'https://sellercentral-europe.amazon.com', DE: 'https://sellercentral-europe.amazon.com',
    FR: 'https://sellercentral-europe.amazon.com', IT: 'https://sellercentral-europe.amazon.com', ES: 'https://sellercentral-europe.amazon.com',
    IE: 'https://sellercentral-europe.amazon.com', BE: 'https://sellercentral.amazon.com.be', NL: 'https://sellercentral.amazon.nl',
    SE: 'https://sellercentral.amazon.se', PL: 'https://sellercentral.amazon.pl', TR: 'https://sellercentral.amazon.com.tr',
    EG: 'https://sellercentral.amazon.eg', SA: 'https://sellercentral.amazon.sa', AE: 'https://sellercentral.amazon.ae',
    IN: 'https://sellercentral.amazon.in', ZA: 'https://sellercentral.amazon.co.za',
    JP: 'https://sellercentral.amazon.co.jp', AU: 'https://sellercentral.amazon.com.au', SG: 'https://sellercentral.amazon.sg',
};
const REGION_DEFAULT_COUNTRY = { NA: 'US', EU: 'UK', FE: 'JP' };
const ADS_OAUTH_BASE_BY_REGION = { NA: 'https://www.amazon.com', EU: 'https://eu.account.amazon.com', FE: 'https://apac.account.amazon.com' };

/** Where the www pages get the seller back from Amazon. */
const pagesCallbackUrl = () => {
    const { enabled, pagesOrigin } = estorefactory();
    return enabled ? `${pagesOrigin}/amazon-callback/` : null;
};

/** The redirect URI to exchange a code with: the www page for a trip started there, else SellerQI's own (env default). */
const redirectUriFor = (payload) => (payload?.returnTo === 'pages' ? pagesCallbackUrl() || undefined : undefined);

const consentUrl = ({ kind, region, country, state }) => {
    const redirectUri = pagesCallbackUrl();
    if (!redirectUri) throw new ApiError(404, 'Not found');
    if (kind === 'spapi') {
        const applicationId = process.env.AMAZON_SP_API_APPLICATION_ID;
        if (!applicationId) throw new ApiError(503, 'Amazon Seller Central connection is not set up yet');
        const code = String(country || '').toUpperCase();
        const site = SELLER_CENTRAL[regionOf(code) === region ? code : REGION_DEFAULT_COUNTRY[region]];
        const url = new URL(`${site}/apps/authorize/consent`);
        url.searchParams.set('application_id', applicationId);
        url.searchParams.set('redirect_uri', redirectUri);
        url.searchParams.set('state', state);
        if (process.env.AMAZON_SP_API_BETA === 'true') url.searchParams.set('version', 'beta');
        return url.toString();
    }
    const clientId = process.env.AMAZON_ADS_CLIENT_ID;
    if (!clientId) throw new ApiError(503, 'Amazon Ads connection is not set up yet');
    const url = new URL(`${ADS_OAUTH_BASE_BY_REGION[region] || ADS_OAUTH_BASE_BY_REGION.NA}/ap/oa`);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'advertising::campaign_management');
    url.searchParams.set('state', state);
    return url.toString();
};

module.exports = { consentUrl, redirectUriFor, pagesCallbackUrl };
