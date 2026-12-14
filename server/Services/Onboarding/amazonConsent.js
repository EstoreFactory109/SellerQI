/**
 * Amazon consent links, built on the server for every screen that connects Amazon (the React dashboard and the eStore
 * Factory pages). Amazon always returns the seller to the address registered with it, SellerQI's `/auth/callback`
 * (SPAPI_REDIRECT_URI / AMAZON_REDIRECT_URI), which the backend answers itself: it saves the grant, then redirects to
 * the next screen. The same address is used when the code is exchanged (Services/Sp_API/GenerateTokens.js).
 */
const { ApiError } = require('../../utils/ApiError.js');
const { regionOf } = require('./marketplaces.js');
const spApiCredentials = require('../Sp_API/config.js');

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

const DEFAULT_REDIRECT_URI = 'https://members.sellerqi.com/auth/callback';

/** The return address registered with Amazon for each kind of approval. */
const registeredRedirectUri = (kind) => (kind === 'spapi'
    ? process.env.SPAPI_REDIRECT_URI || DEFAULT_REDIRECT_URI
    : process.env.AMAZON_REDIRECT_URI || DEFAULT_REDIRECT_URI);

/**
 * @param {{kind: 'spapi'|'ads', region: string, country?: string, state: string, marketplace?: boolean}} trip
 *   country: which Seller Central site opens; marketplace: also tell the Ads sign-in the seller's marketplace (outside the US)
 */
const consentUrl = ({ kind, region, country, state, marketplace = false }) => {
    const redirectUri = registeredRedirectUri(kind);
    if (kind === 'spapi') {
        // Every new connection and reconnect uses the set for new connections; the callback swaps the code with it.
        const { applicationId, beta } = spApiCredentials.credentialSet(spApiCredentials.setForNewConnections());
        if (!applicationId) throw new ApiError(503, 'Amazon Seller Central connection is not set up yet');
        const code = String(country || '').toUpperCase();
        const site = SELLER_CENTRAL[regionOf(code) === region ? code : REGION_DEFAULT_COUNTRY[region]];
        const url = new URL(`${site}/apps/authorize/consent`);
        url.searchParams.set('application_id', applicationId);
        url.searchParams.set('redirect_uri', redirectUri);
        url.searchParams.set('state', state);
        if (beta) url.searchParams.set('version', 'beta');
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
    const code = String(country || '').toUpperCase();
    if (marketplace && code && code !== 'US') url.searchParams.set('marketplace', code);
    return url.toString();
};

module.exports = { consentUrl, registeredRedirectUri };
