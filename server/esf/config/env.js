// Settings of the eStore Factory part of this backend (server/esf). Read once, on first use, and never at require time, so
// requiring any esf module (tests do) can't stop SellerQI from starting. A setting that SellerQI also has under the same name
// but with another meaning (Stripe webhook secret, refresh-token secret, CORS) has its own ESF_ name here.
const originOf = (value) => {
    try {
        return new URL(String(value).trim()).origin;
    }
    catch {
        throw new Error(`Not a valid URL: "${value}". Use a full origin such as https://app.estorefactory.com.`);
    }
};
const trimSlash = (value) => String(value || '').replace(/\/+$/, '');
// A PEM may be given as-is (with real or \n-escaped newlines) or base64-encoded, which is easier to keep in one env line.
const pem = (value) => {
    const text = String(value || '').trim();
    if (!text)
        return '';
    return text.startsWith('-----') ? text.replace(/\\n/g, '\n') : Buffer.from(text, 'base64').toString('utf8');
};
// The two other products. SellerQI is this backend itself: its dashboard is the React app on ESF_DASHBOARD_URL.
const APP_DEFAULTS = {
    bidbison: { url: 'https://bidbison.estorefactory.com', adminUrl: 'https://bidbison.estorefactory.com/manage-user' },
    refunzo: { url: 'https://refunzo.estorefactory.com/app', adminUrl: 'https://refunzo.estorefactory.com/admin/' }
};
const appConfig = (id) => {
    const key = id.toUpperCase();
    const defaults = APP_DEFAULTS[id];
    const customUrl = trimSlash(process.env[`APP_${key}_URL`]);
    const url = customUrl || defaults.url;
    return {
        id,
        url,
        adminUrl: process.env[`APP_${key}_ADMIN_URL`] || (customUrl ? `${customUrl}/admin` : defaults.adminUrl),
        // The app reads the common login cookie (esf_at on COOKIE_DOMAIN). Until then it can't be launched.
        sharedLogin: process.env[`APP_${key}_SHARED_LOGIN`] === 'true',
        // Base URL of the app's internal API that the outbox pushes to. Unset = its rows wait.
        internalUrl: trimSlash(process.env[`APP_${key}_INTERNAL_URL`])
    };
};
const BIDBISON_TIERS = ['starter', 'growth', 'scale', 'unlimited'];
// The eStore Factory routes are mounted on SellerQI's own address under this path (dashboard.estorefactory.com/esf-api/...).
const ESF_API_PATH = '/esf-api';
const load = () => {
    const nodeEnv = process.env.NODE_ENV || 'development';
    // Where the eStore Factory pages are: the primary site, a separate static site on Netlify (www.estorefactory.com; repo
    // estorefactory-site). Every redirect to a page (sign-in, onboarding, plans, card page) goes here.
    // Setting it is also what switches the eStore Factory part on.
    const pagesOrigin = originOf(process.env.ESF_PAGES_ORIGIN || 'http://localhost:5500');
    // SellerQI's React app, served with this backend: where "Open my dashboard" and every sign-in lead.
    const dashboardUrl = trimSlash(process.env.ESF_DASHBOARD_URL || process.env.CLIENT_BASE_URL || 'http://localhost:5173');
    // The public address of the eStore Factory routes: this backend, on SellerQI's own address, under /esf-api. Amazon and
    // Google send people back here. ESF_API_URL only when the browser reaches this backend elsewhere (a laptop: the React dev
    // server is on another port than the backend).
    const apiUrl = trimSlash(process.env.ESF_API_URL || `${originOf(dashboardUrl)}${ESF_API_PATH}`);
    const apps = { bidbison: appConfig('bidbison'), refunzo: appConfig('refunzo') };
    const sharedLoginOrigins = Object.values(apps).filter((app) => app.sharedLogin).map((app) => originOf(app.url));
    const extraOrigins = (process.env.ESF_CORS_ORIGINS || '').split(',').map((v) => v.trim()).filter(Boolean).map(originOf);
    const marketingSiteUrl = trimSlash(process.env.MARKETING_SITE_URL || 'https://estorefactory.com');
    const sameSite = (process.env.COOKIE_SAMESITE || 'lax').toLowerCase();
    return {
        nodeEnv,
        // On when the pages' address is set. Off = nothing of eStore Factory is mounted and SellerQI runs exactly as before.
        enabled: Boolean((process.env.ESF_PAGES_ORIGIN || '').trim()),
        pagesOrigin,
        apiUrl,
        apiPath: ESF_API_PATH,
        dashboardUrl,
        // Where a super admin's "Open my dashboard" goes.
        dashboardAdminUrl: trimSlash(process.env.ESF_DASHBOARD_ADMIN_URL || `${dashboardUrl}/manage-accounts`),
        signInUrl: `${pagesOrigin}/sign-in/`,
        signInRedirect: process.env.ESF_SIGN_IN_REDIRECT || `${pagesOrigin}/sign-in/?session=expired`,
        marketingSiteUrl,
        // Connecting Amazon from the eStore Factory pages. Amazon sends the seller back to redirectUri, which must be listed
        // in the SP-API app and the Login with Amazon (Ads) security profile. The code exchange uses SellerQI's credentials.
        amazon: {
            spApiApplicationId: process.env.AMAZON_SP_API_APPLICATION_ID || '',
            spApiBeta: process.env.AMAZON_SP_API_BETA === 'true',
            adsClientId: process.env.AMAZON_ADS_CLIENT_ID || '',
            redirectUri: process.env.ESF_AMAZON_REDIRECT_URI || `${apiUrl}/onboarding/oauth/callback`
        },
        onboardingSuccessRedirect: `${pagesOrigin}/connect-accounts/`,
        onboardingFailureRedirect: `${pagesOrigin}/connect-accounts/?error=oauth`,
        // Old dashboard hosts (e.g. members.sellerqi.com): page visits there move to the dashboard, same path.
        legacyDashboardHosts: (process.env.ESF_LEGACY_DASHBOARD_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
        // The pages call the API from their own origin, with the cookies (credentials), so that origin must be allowed.
        corsOrigins: [...new Set([pagesOrigin, originOf(dashboardUrl), ...sharedLoginOrigins, ...extraOrigins])],
        // The shared parent domain (.estorefactory.com) every product's cookie is set on. Production only.
        cookieDomain: process.env.COOKIE_DOMAIN || '',
        cookieSameSite: (sameSite === 'none' || sameSite === 'strict' ? sameSite : 'lax'),
        // Google sign-in on the eStore Factory pages (server-side flow: needs the client secret, and this redirect URI registered
        // in the Google Cloud console). Defaults to SellerQI's Google client.
        googleClientId: process.env.ESF_GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '',
        googleClientSecret: process.env.ESF_GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '',
        googleRedirectUri: process.env.ESF_GOOGLE_REDIRECT_URI || `${apiUrl}/auth/google/callback`,
        googleAuthFailureRedirect: `${pagesOrigin}/sign-up/?google=failed`,
        mail: {
            smtpHost: process.env.SES_SMTP_HOST || 'email-smtp.us-west-2.amazonaws.com',
            smtpUser: process.env.ADMIN_USERNAME || '',
            smtpPassword: process.env.APP_PASSWORD || '',
            from: process.env.ESF_FROM_EMAIL || 'eStore Factory <no-reply@estorefactory.com>',
            replyTo: process.env.ESF_REPLY_TO || 'support@estorefactory.com'
        },
        // RS256 keys that sign the common login and every service token. Create with: npm run esf:keys
        signing: {
            privateKey: pem(process.env.JWT_SIGNING_KEY),
            kid: process.env.JWT_SIGNING_KID || '',
            previousPublicKeys: (process.env.JWT_PREVIOUS_PUBLIC_KEYS || '').split(',').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
                const at = entry.indexOf('=');
                return { kid: entry.slice(0, at), publicKey: pem(entry.slice(at + 1)) };
            }),
            issuer: process.env.JWT_ISSUER || 'estorefactory'
        },
        // Signs the eStore Factory refresh token (esf_rt). Its own secret: SellerQI's JWT_REFRESH_SECRET signs SellerQI's.
        get jwtRefreshSecret() {
            const value = process.env.ESF_JWT_REFRESH_SECRET || '';
            if (value.length < 32 || /replace-with|change-?me|your-/i.test(value)) {
                throw new Error('ESF_JWT_REFRESH_SECRET must be a random string of at least 32 characters (try: openssl rand -hex 32).');
            }
            return value;
        },
        billing: {
            // The same Stripe account as SellerQI by default; ESF_STRIPE_SECRET_KEY only if eStore Factory bills from another one.
            stripeSecretKey: process.env.ESF_STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY || '',
            // The secret of eStore Factory's own webhook endpoint (https://<portal host>/billing/webhook), not SellerQI's.
            stripeWebhookSecret: process.env.ESF_STRIPE_WEBHOOK_SECRET || '',
            stripePublishableKey: process.env.ESF_STRIPE_PUBLISHABLE_KEY || process.env.STRIPE_PUBLISHABLE_KEY || '',
            bidbison: {
                prices: Object.fromEntries(BIDBISON_TIERS.map((tier) => {
                    const key = tier.toUpperCase();
                    return [tier, { month: process.env[`BIDBISON_STRIPE_${key}_PRICE_ID`] || '', year: process.env[`BIDBISON_STRIPE_${key}_YEARLY_PRICE_ID`] || '' }];
                })),
                collectCard: process.env.BIDBISON_COLLECT_CARD !== 'false'
            },
            refunzo: {
                commissionRate: Number(process.env.REFUNZO_COMMISSION_RATE || '0.15'),
                noticeDays: Number(process.env.REFUNZO_COMMISSION_NOTICE_DAYS || '5')
            }
        },
        apps,
        // BullMQ: the same Redis and key prefix as SellerQI's own queues; eStore Factory's queue names start with esf-.
        queuePrefix: 'bullmq'
    };
};
let cached;
// `env.x` reads the settings on first use. resetEnv() is for tests that change process.env.
const env = new Proxy({}, {
    get: (_target, key) => (cached ??= load())[key],
    has: (_target, key) => key in (cached ??= load())
});
const resetEnv = () => { cached = undefined; };
const isProduction = () => env.nodeEnv === 'production';

module.exports = { env, isProduction, resetEnv, ESF_API_PATH };
