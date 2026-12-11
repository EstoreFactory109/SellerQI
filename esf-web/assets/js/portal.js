/* Shared bits for the signed-in portal pages (app launcher + account): session check, top bar, demo data.
   UI-first build: subscriptions / invoices / Amazon accounts below are DEMO data. The backend step replaces
   ESF.demo with API calls; the page code does not need to change shape. Preview without an API:
   open the page with ?preview=admin or ?preview=user (localhost only). */
(function () {
  var cfg = window.ESF_CONFIG;
  var ESF = window.ESF = {};

  ESF.esc = function (v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; });
  };
  ESF.money = function (n) { return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  ESF.initials = function (u) { return ((u.firstName || '?')[0] + ((u.lastName || '')[0] || '')).toUpperCase(); };

  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var previewParam = new URLSearchParams(location.search).get('preview');
  ESF.preview = local && (previewParam === 'admin' || previewParam === 'user') ? previewParam : '';

  // ---- demo data -------------------------------------------------------------------------------------------------
  ESF.apps = [
    // launcher: false = no card on the "Your apps" page (service-selection). The app is still known to the account and billing pages.
    { id: 'sellerqi', name: 'SellerQI', logo: '/assets/logo/sellerqi-logo.png', accent: '#2A68E8', launcher: false,
      desc: 'Find listing, inventory, fee and account issues that are costing you profit.', cta: 'Open SellerQI' },
    { id: 'bidbison', name: 'BidBison', logo: '/assets/logo/bidbison-logo.png', accent: '#F59E0B',
      desc: 'Optimise Amazon Ads bids, wasted spend, campaigns and PPC performance.', cta: 'Open BidBison' },
    { id: 'refunzo', name: 'Refunzo', logo: '/assets/logo/refunzo-logo.png', accent: '#10B981',
      desc: 'Track reimbursements, claims, refunds and Amazon recovery opportunities.', cta: 'Open Refunzo' }
  ];
  ESF.demo = {
    subscriptions: [
      { app: 'sellerqi', plan: 'Growth', price: 79, interval: 'month', status: 'active', renews: '2027-01-05', since: '2026-03-05',
        features: ['Up to 3 marketplaces', 'Daily account health scan', 'Profitability dashboard', 'Email alerts'] },
      { app: 'bidbison', plan: 'Pro', price: 149, interval: 'month', status: 'active', renews: '2027-01-18', since: '2026-06-18',
        features: ['Up to $50k monthly ad spend', 'Rule-based bid automation', 'AI strategies', 'Weekly performance reports'] },
      { app: 'refunzo', plan: null, price: 0, interval: 'month', status: 'none', renews: null, since: null, features: [] }
    ],
    paymentMethod: { brand: 'VISA', last4: '4242', expires: '08/28', name: 'Primary card' },
    invoices: [
      { id: 'ESF-2026-1208', date: '2026-12-05', app: 'sellerqi', desc: 'SellerQI Growth, monthly', amount: 79, status: 'paid' },
      { id: 'ESF-2026-1118', date: '2026-11-18', app: 'bidbison', desc: 'BidBison Pro, monthly', amount: 149, status: 'paid' },
      { id: 'ESF-2026-1105', date: '2026-11-05', app: 'sellerqi', desc: 'SellerQI Growth, monthly', amount: 79, status: 'paid' },
      { id: 'ESF-2026-1018', date: '2026-10-18', app: 'bidbison', desc: 'BidBison Pro, monthly', amount: 149, status: 'paid' },
      { id: 'ESF-2026-1005', date: '2026-10-05', app: 'sellerqi', desc: 'SellerQI Growth, monthly', amount: 79, status: 'paid' },
      { id: 'ESF-2026-0918', date: '2026-09-18', app: 'bidbison', desc: 'BidBison Pro, monthly', amount: 149, status: 'paid' }
    ],
    amazonAccounts: [
      { country: 'US', name: 'United States', sellerId: 'A2EXAMPLE1US', sp: true, ads: true, primary: true },
      { country: 'CA', name: 'Canada', sellerId: 'A2EXAMPLE1CA', sp: true, ads: false, primary: false },
      { country: 'UK', name: 'United Kingdom', sellerId: '', sp: false, ads: false, primary: false }
    ]
  };
  // SellerQI's first analysis on the services page. Preview: ?preview=user&analysis=ready|analysing|provisioning
  ESF.demo.analysis = {
    state: 'analysing',
    marketplaces: [
      { country: 'US', region: 'NA', primary: true, status: 'preparing', phase: 'orders', description: 'Pulling orders' },
      { country: 'CA', region: 'NA', primary: false, status: 'queued', phase: null, description: null },
      { country: 'MX', region: 'NA', primary: false, status: 'not_started', phase: null, description: null }
    ]
  };
  ESF.app = function (id) { return ESF.apps.filter(function (a) { return a.id === id; })[0]; };

  // ---- session ---------------------------------------------------------------------------------------------------
  function apiUrl(p) { return cfg.apiUrl(p); }
  function me() { return fetch(apiUrl('/auth/me'), { credentials: 'include' }); }
  function toSignIn() { location.href = '/sign-in/?session=expired'; }
  function mockUser() {
    return { firstName: 'Alex', lastName: 'Morgan', email: 'alex@example.com', phone: '+1 555 010 2030', role: ESF.preview === 'admin' ? 'admin' : 'user', mock: true };
  }

  // Resolves with the signed-in user ({firstName, lastName, email, phone, role}). 401 -> sign-in page.
  // No API answer at all (not running yet) -> demo user on localhost so the UI can still be reviewed.
  ESF.loadUser = function () {
    if (ESF.preview) return Promise.resolve(mockUser());
    return me().then(function (res) {
      if (res.status !== 401) return res;
      return fetch(apiUrl('/auth/refresh'), { method: 'POST', credentials: 'include' }).then(function (r) { return r.ok ? me() : r; });
    }).then(function (res) {
      if (res.status === 401) { toSignIn(); return new Promise(function () {}); }
      return res.json();
    }).then(function (body) {
      var u = body.user;
      u.role = u.role === 'admin' ? 'admin' : 'user'; // the API will send `role`; until then everyone is a normal user
      return u;
    }).catch(function (err) {
      console.error('[eStore Factory] Could not reach the API', err);
      if (local) { console.warn('[eStore Factory] Showing demo user'); return mockUser(); }
      throw err;
    });
  };

  // JSON call to the API with the session cookie; renews an expired session once. Throws {status, message} on errors.
  ESF.api = function (path, opts) {
    opts = opts || {};
    function go() {
      return fetch(apiUrl(path), {
        method: opts.method || 'GET', credentials: 'include',
        headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
    }
    return go().then(function (res) {
      if (res.status !== 401) return res;
      return fetch(apiUrl('/auth/refresh'), { method: 'POST', credentials: 'include' }).then(function (r) { return r.ok ? go() : res; });
    }).then(function (res) {
      if (res.status === 401) { toSignIn(); return new Promise(function () {}); }
      if (opts.raw) return res;
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok) { var e = new Error(body.error || body.message || 'Request failed'); e.status = res.status; e.code = body.code; throw e; }
        return body;
      });
    });
  };

  // A card is asked for only when something needs one: a BidBison plan, starting Refunzo, a SellerQI Fix it package. The card
  // page comes back to `back` once it is saved (nothing is charged there).
  ESF.cardPage = function (back) { return '/payment-method/?return=' + encodeURIComponent(back); };

  // Demo data in preview mode (or when the API is not running on localhost); the real API otherwise.
  function viaApi(path, fromApi, demo) {
    if (ESF.preview) return Promise.resolve(demo());
    return ESF.api(path).then(fromApi).catch(function (err) {
      if (local && !err.status) { console.warn('[eStore Factory] API unreachable, showing demo data for ' + path); return demo(); }
      throw err;
    });
  }
  var iso = function (d) { return d ? String(d).slice(0, 10) : null; };
  var COUNTRY = { US: 'United States', CA: 'Canada', MX: 'Mexico', UK: 'United Kingdom', GB: 'United Kingdom', DE: 'Germany', FR: 'France', IT: 'Italy', ES: 'Spain', IN: 'India', AE: 'United Arab Emirates', AU: 'Australia', JP: 'Japan' };

  ESF.countryName = function (code) { return COUNTRY[code] || code; };

  // -> { state: 'admin' | 'unavailable' | 'provisioning' | 'analysing' | 'ready', marketplaces? } from SellerQI, via eStore Factory.
  ESF.loadAnalysis = function () {
    if (ESF.preview) {
      var want = new URLSearchParams(location.search).get('analysis');
      var demo = JSON.parse(JSON.stringify(ESF.demo.analysis));
      if (want === 'ready') { demo.state = 'ready'; demo.marketplaces.forEach(function (m) { m.status = 'ready'; }); }
      else if (want === 'provisioning') demo = { state: 'provisioning' };
      return Promise.resolve(demo);
    }
    return ESF.api('/account/apps/sellerqi/analysis');
  };

  // -> { subscriptions: [one per app, status 'none' when not subscribed], paymentMethod, invoices }
  ESF.loadBilling = function () {
    return viaApi('/account/billing', function (b) {
      var byApp = {};
      b.subscriptions.forEach(function (s) { if (s.status === 'canceled') return; /* a cancelled plan shows as "not subscribed" */ byApp[s.app] = { app: s.app, plan: s.plan, price: s.price, interval: s.interval, status: s.status, renews: iso(s.renewsAt), since: iso(s.startedAt), features: s.features }; });
      var pm = b.paymentMethod;
      return {
        subscriptions: ESF.apps.map(function (a) { return byApp[a.id] || { app: a.id, status: 'none', features: [] }; }),
        paymentMethod: pm ? { brand: pm.brand, last4: pm.last4, expires: String(pm.expMonth).padStart(2, '0') + '/' + String(pm.expYear).slice(-2), name: 'Primary card' } : null,
        invoices: b.invoices.map(function (i) { return { id: i.number, uuid: i.id, date: iso(i.issuedAt), app: i.app, desc: i.description, amount: i.amount, status: i.status }; })
      };
    }, function () { return ESF.demo; });
  };
  ESF.loadAmazon = function () {
    return viaApi('/account/amazon', function (b) {
      return b.accounts.map(function (a) { return { country: a.country, name: COUNTRY[a.country] || a.country, sellerId: a.sellingPartnerId || '', sp: a.spConnected, ads: a.adsConnected, primary: a.isPrimary }; });
    }, function () { return ESF.demo.amazonAccounts; });
  };

  // Opens an app (or its admin panel) through single sign-on. Falls back to the app's plain link until its SSO is set up.
  // "Setting up your account" box shown the first time someone opens an app (their account inside the app is created by a worker).
  function showWait(title, text) {
    var wrap = document.createElement('div');
    wrap.className = 'esf-wait';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-live', 'polite');
    wrap.innerHTML = '<div class="esf-wait-card"><span class="esf-spin" aria-hidden="true"></span><h2></h2><p></p><button type="button" class="btn ghost" hidden>Close</button></div>';
    wrap.querySelector('h2').textContent = title;
    wrap.querySelector('p').textContent = text;
    var btn = wrap.querySelector('button');
    btn.addEventListener('click', function () { wrap.remove(); });
    document.body.appendChild(wrap);
    return {
      close: function () { wrap.remove(); },
      fail: function (msg) { wrap.querySelector('.esf-spin').hidden = true; wrap.querySelector('h2').textContent = 'Not ready yet'; wrap.querySelector('p').textContent = msg; btn.hidden = false; }
    };
  }

  function waitForAccount(appId, admin) {
    var app = ESF.apps.filter(function (a) { return a.id === appId; })[0] || { name: appId };
    var box = showWait('Setting up your ' + app.name + ' account', 'This only happens the first time. You will be taken there automatically.');
    var started = Date.now();
    return new Promise(function (resolve) {
      (function poll() {
        ESF.api('/account/apps/' + appId + '/status').then(function (r) {
          if (r.status === 'ready') { box.close(); return ESF.launch(appId, admin).then(resolve); }
          if (r.status === 'failed') { box.fail('We could not set up your account. Please try again, or contact support if it keeps happening.'); return resolve(); }
          if (Date.now() - started > 120000) { box.fail('This is taking longer than expected. Please try again in a minute.'); return resolve(); }
          setTimeout(poll, 2000);
        }).catch(function () { box.fail('We could not check your account. Check your connection and try again.'); resolve(); });
      })();
    });
  }

  // The first time, the API answers 202 { status: 'provisioning' } instead of a URL: we wait for the account to be created, then go in.
  ESF.launch = function (appId, admin) {
    var fallback = cfg.apps[appId][admin ? 'adminUrl' : 'url'];
    if (ESF.preview) { location.href = fallback; return Promise.resolve(); }
    return ESF.api('/account/apps/' + appId + '/launch', { method: 'POST', body: { admin: !!admin } }).then(function (r) {
      if (r.url) { location.href = r.url; return; }
      return waitForAccount(appId, admin);
    }).catch(function (err) {
      // Starting Refunzo needs a saved card (its commission is charged to it): save one, then come back and start it.
      if (err.code === 'CARD_REQUIRED') { location.href = ESF.cardPage('/service-selection/?launch=' + appId); return; }
      if (err.status === 501 || !err.status) { location.href = fallback; return; } // SSO not configured yet / API down
      alert(err.message);
    });
  };

  ESF.signOut = function () {
    return fetch(apiUrl('/auth/logout'), { method: 'POST', credentials: 'include' }).then(function (res) {
      if (res.ok || res.status === 401) { location.href = '/sign-in/'; return; }
      throw new Error('status ' + res.status);
    }).catch(function () {
      if (ESF.preview || local) { location.href = '/sign-in/'; return; }
      alert('Could not sign out. Check your connection and try again.');
    });
  };

  // ---- top bar ---------------------------------------------------------------------------------------------------
  ESF.renderTopbar = function (user, opts) {
    opts = opts || {};
    var qs = ESF.preview ? '?preview=' + ESF.preview : '';
    var esc = ESF.esc;
    var el = document.getElementById('topbar');
    el.className = 'topbar';
    el.innerHTML =
      '<a class="brand" href="/service-selection/' + qs + '" aria-label="eStore Factory apps"><img src="/assets/logo/logo-color.svg" alt="eStore Factory" width="160" height="23"></a>' +
      (opts.search ? '<div class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><label class="sr-only" for="app-search">Search apps</label><input id="app-search" type="search" placeholder="Search your apps" autocomplete="off"></div>' : '<div class="spacer"></div>') +
      '<span class="role-pill ' + (user.role === 'admin' ? '' : 'user') + '">' + (user.role === 'admin' ? 'ADMIN' : 'MEMBER') + '</span>' +
      '<div class="menu-wrap"><button type="button" class="avatar-btn" id="avatar-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="user-menu">' +
        '<span class="avatar">' + esc(ESF.initials(user)) + '</span><span class="nm">' + esc(user.firstName) + '</span></button>' +
      '<div class="menu" id="user-menu" role="menu" hidden>' +
        '<div class="who"><span class="avatar">' + esc(ESF.initials(user)) + '</span><div><b>' + esc(user.firstName + ' ' + user.lastName) + '</b><span>' + esc(user.email) + '</span></div></div>' +
        '<a role="menuitem" href="/service-selection/' + qs + '">My apps</a>' +
        (user.role === 'admin' ? '' : '<a role="menuitem" href="/account/' + qs + '">Account profile</a>' +
        '<a role="menuitem" href="/account/' + qs + '#subscription">Subscription &amp; billing</a>') +
        '<button type="button" role="menuitem" class="danger" id="signout-btn">Sign out</button>' +
      '</div></div>';
    var btn = document.getElementById('avatar-btn'), menu = document.getElementById('user-menu');
    function set(open) { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); }
    btn.addEventListener('click', function () { set(menu.hidden); });
    document.addEventListener('click', function (e) { if (!menu.hidden && !el.querySelector('.menu-wrap').contains(e.target)) set(false); });
    el.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !menu.hidden) { set(false); btn.focus(); } });
    document.getElementById('signout-btn').addEventListener('click', function () { this.disabled = true; this.textContent = 'Signing out…'; ESF.signOut(); });

    if (ESF.preview) {
      var bar = document.createElement('div');
      bar.className = 'preview-bar';
      bar.innerHTML = 'Preview mode (demo data) · view as: <a href="?preview=admin' + ESF.esc(location.hash) + '">Admin</a> · <a href="?preview=user' + ESF.esc(location.hash) + '">Normal user</a>';
      el.parentNode.insertBefore(bar, el.nextSibling);
    }
  };
})();
