/* Where the pieces of eStore Factory live. This is the only file to edit per environment
   (local, staging, production). Loaded before auth.js / onboarding.js on every page. */
(function () {
  var config = window.ESF_CONFIG = Object.assign({
    // These pages and their API are served by the same backend (SellerQI's server, on the eStore Factory host), so ''.
    apiBase: '',
    // The public marketing site. Home, Privacy Policy and Terms links point here (those pages are not part of this app).
    marketingSite: 'https://estorefactory.com',
    // Where "Continue" lands once onboarding is finished: the dashboard (SellerQI).
    analyseAccountUrl: 'https://dashboard.estorefactory.com/analyse-account',
    // The three products on the app launcher. `url` = where "Open app" goes, `adminUrl` = its admin panel (admins only).
    // The server decides where launching goes; an app must be on the common login (server APP_<NAME>_SHARED_LOGIN) to open.
    apps: {
      sellerqi: { url: 'https://dashboard.estorefactory.com/', adminUrl: 'https://dashboard.estorefactory.com/manage-accounts' },
      bidbison: { url: 'https://bidbison.estorefactory.com/', adminUrl: 'https://bidbison.estorefactory.com/manage-user' },
      refunzo:  { url: 'https://refunzo.estorefactory.com/app/', adminUrl: 'https://refunzo.estorefactory.com/admin/' }
    }
  }, window.ESF_CONFIG || {});

  var trim = function (url) { return String(url || '').replace(/\/+$/, ''); };
  config.apiBase = trim(config.apiBase);
  config.marketingSite = trim(config.marketingSite);

  // Full URL for an API path, e.g. config.apiUrl('/auth/login').
  config.apiUrl = function (path) { return config.apiBase + path; };

  // These pages are not hosted with this client, so absolute-path links to them would 404 here.
  var external = {
    '/': config.marketingSite + '/',
    '/privacy-policy/': config.marketingSite + '/privacy-policy/',
    '/terms-of-use/': config.marketingSite + '/terms-of-use/',
    '/analyse-account/': config.analyseAccountUrl
  };
  document.querySelectorAll('a[href]').forEach(function (a) {
    var target = external[a.getAttribute('href')];
    if (target) a.setAttribute('href', target);
  });
})();
