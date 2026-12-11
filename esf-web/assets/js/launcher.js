/* App launcher (service-selection page). */
(function () {
  var esc = ESF.esc;
  var qs = ESF.preview ? '?preview=' + ESF.preview : '';
  var fmtDate = function (iso) { return new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };

  Promise.all([ESF.loadUser(), ESF.loadBilling()]).then(function (res) {
    var user = res[0], billing = res[1];
    var isAdmin = user.role === 'admin';
    ESF.renderTopbar(user, { search: true });
    var subs = {};
    billing.subscriptions.forEach(function (s) { subs[s.app] = s; });

    // Apps shown as cards on this page (an app with launcher: false, such as SellerQI for now, has none).
    var shown = ESF.apps.filter(function (a) { return a.launcher !== false; });
    var cards = shown.map(function (a) {
      var s = subs[a.id] || { status: 'none' };
      var link = ESF_CONFIG.apps[a.id];
      var chip = s.status === 'active' ? '<span class="chip active">Subscribed</span>'
        : s.status === 'trial' ? '<span class="chip trial">Free trial</span>' : '<span class="chip none">Not subscribed</span>';
      var meta = s.status === 'none'
        ? '<div><b>—</b>Plan</div><div><b>—</b>Renews</div>'
        : '<div><b>' + esc(s.plan) + '</b>Plan</div><div><b>' + esc(fmtDate(s.renews)) + '</b>Renews</div>';
      var actions;
      if (isAdmin) {
        // Admins get one button per app: it signs them straight into that app's admin side.
        actions = '<a class="btn" href="' + esc(link.adminUrl) + '" data-app="' + a.id + '" data-admin="1">' + esc(a.cta) + '</a>';
      } else {
        actions = '<a class="btn" href="' + esc(link.url) + '" data-app="' + a.id + '">' + esc(a.cta) + '</a>';
      }
      return '<article class="app-card" style="--accent:' + a.accent + '" data-name="' + esc(a.name.toLowerCase()) + '">' +
        '<div class="app-top"><span class="app-logo"><img src="' + esc(a.logo) + '" alt=""></span>' + (isAdmin ? '' : chip) + '</div>' +
        '<div><h3>' + esc(a.name) + '</h3></div><p class="desc">' + esc(a.desc) + '</p>' +
        (isAdmin ? '' : '<div class="app-meta">' + meta + '</div>') +
        '<div class="app-actions">' + actions + '</div></article>';
    }).join('');

    // SellerQI is the person's dashboard. Admins open its admin side straight away; for members, "Open my dashboard" stays locked
    // until SellerQI has finished their first analysis, like SellerQI's own analyse-account page (see renderAnalysis below).
    var dash = ESF_CONFIG.apps.sellerqi;
    var main = document.getElementById('main');
    var appsHtml = '<h2 class="sec-title">Your apps</h2><section class="apps" id="apps" aria-label="Your apps">' + cards + '</section>' +
      '<p class="empty-note" id="no-match" hidden>No app matches your search.</p>';

    if (isAdmin) {
      main.innerHTML =
        '<section class="hello"><div><h1>Welcome back, ' + esc(user.firstName) + '</h1>' +
        '<p>You are signed in as an administrator. Open any app, or jump straight to its admin panel.</p></div>' +
        '<div class="quick"><a class="btn" href="' + esc(dash.adminUrl) + '" data-app="sellerqi" data-admin="1" id="open-dashboard">Open my dashboard</a></div></section>' +
        '<div class="admin-note"><b>Admin access</b> Open an app to be signed in to its admin side automatically.</div>' + appsHtml;
    } else {
      main.innerHTML = '<section class="analysis" id="analysis" aria-live="polite"></section>' + appsHtml;
      watchAnalysis(user);
    }

    main.addEventListener('click', function (e) {
      var a = e.target.closest('a[data-app]');
      if (!a) return;
      e.preventDefault();
      ESF.launch(a.getAttribute('data-app'), a.hasAttribute('data-admin'));
    });

    // Sent here right after signing in from an app (/sign-in/?service=...): go straight into that app.
    var wanted = new URLSearchParams(location.search).get('launch');
    if (wanted && shown.some(function (a) { return a.id === wanted; })) ESF.launch(wanted, false);

    var input = document.getElementById('app-search');
    input.addEventListener('input', function () {
      var q = input.value.trim().toLowerCase(), shown = 0;
      document.querySelectorAll('.app-card').forEach(function (c) {
        var hit = !q || c.getAttribute('data-name').indexOf(q) !== -1;
        c.hidden = !hit; if (hit) shown++;
      });
      document.getElementById('no-match').hidden = shown > 0;
    });
  }).catch(function () {
    document.getElementById('main').innerHTML = '<p class="empty-note">We could not load your apps. Check your connection and refresh.</p>';
  });
  // ---- SellerQI's first analysis -----------------------------------------------------------------------------------
  // Same wording, states and polling as SellerQI's analyse-account page: ask straight away, then every 60 seconds while the account
  // is being set up or a marketplace is still being prepared (or the last check failed), otherwise every 15 minutes. Stops once the
  // analysis is done. Never navigates on its own: the person clicks "Open my dashboard" when it unlocks.
  var FAST_MS = 60 * 1000, SLOW_MS = 15 * 60 * 1000;
  var MKT_STATUS = {
    ready: ['Ready', 'ok'], preparing: ['Preparing…', 'busy'], queued: ['Queued', 'wait'],
    failed: ['Needs a retry', 'warn'], not_started: ['Not started', 'muted'], unknown: ['Checking…', 'muted']
  };
  var STILL_WORKING = { preparing: 1, queued: 1, not_started: 1, unknown: 1 };
  var TILES = [
    ['Dashboard', 'Sales, trends and account health at a glance'],
    ['Issues', 'Catalog, listing and policy issues'],
    ['Keywords', 'Keyword research for listings and PPC'],
    ['Sponsored Ads', 'Campaign audit and wasted spend'],
    ['Profitability', 'Margins, COGS and net profit'],
    ['Reimbursement', 'FBA claims and recovery']
  ];
  var LOCK = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  var CHECK = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

  function nextDelay(result) {
    if (!result || result.state === 'provisioning' || result.state === 'unavailable') return FAST_MS;
    var busy = (result.marketplaces || []).some(function (m) { return STILL_WORKING[m.status]; });
    return busy ? FAST_MS : SLOW_MS;
  }

  function renderAnalysis(box, user, result, failed) {
    var esc = ESF.esc, qs = ESF.preview ? '?preview=' + ESF.preview : '';
    var done = !!result && result.state === 'ready';
    var checking = !result && !failed;
    var dash = ESF_CONFIG.apps.sellerqi;
    var mkts = (result && result.marketplaces) || [];

    var status;
    if (done) {
      status = '<span class="an-icon ok">' + CHECK + '</span><div><b>First audit complete</b>' +
        '<span>Your dashboard is unlocked and refreshes on its own from here.</span></div>';
    } else if (failed || (result && result.state === 'unavailable')) {
      status = '<span class="esf-spin sm" aria-hidden="true"></span><div><b>Scan in progress</b>' +
        '<span>We could not check your analysis just now. We\'ll keep trying.</span></div>';
    } else if (result && result.state === 'provisioning') {
      status = '<span class="esf-spin sm" aria-hidden="true"></span><div><b>Setting up your dashboard</b>' +
        '<span>We\'re creating your SellerQI account and connecting your Amazon data. The audit starts right after.</span></div>';
    } else {
      status = '<span class="esf-spin sm" aria-hidden="true"></span><div><b>' + (checking ? 'Checking status…' : 'Scan in progress') + '</b>' +
        '<span>A first full audit can take up to 24 hours on a large catalog.</span></div>';
    }

    var button = done
      ? '<a class="btn" href="' + esc(dash.url) + '" data-app="sellerqi" id="open-dashboard">Open my dashboard</a>'
      : '<button type="button" class="btn locked" id="open-dashboard" disabled aria-disabled="true" title="Unlocks when your analysis is ready">' + LOCK + 'Open my dashboard</button>' +
        '<span class="an-hint">Unlocks as soon as the first audit lands</span>';

    var list = mkts.length > 1
      ? '<div class="mkt-list"><b>Your marketplaces</b><ul>' + mkts.map(function (m) {
          var st = MKT_STATUS[m.status] || MKT_STATUS.not_started;
          return '<li><span>' + esc(ESF.countryName(m.country)) + '</span>' + (m.primary ? '<em>Main</em>' : '') +
            '<i class="mkt-st ' + st[1] + '">' + st[0] + '</i></li>';
        }).join('') + '</ul><p>Your main marketplace is prepared first. The others follow and appear in the marketplace switcher when ready.</p></div>'
      : '';

    box.innerHTML =
      '<span class="pill' + (done ? ' ok' : '') + '">' + (done ? '✓ Setup complete' : 'Step 4 of 4 · Almost there') + '</span>' +
      '<h1>' + (done ? 'You\'re all set, ' + esc(user.firstName) : 'Auditing your account') + '</h1>' +
      '<p class="an-intro">' + (done
        ? 'Your first audit has finished and your dashboard is unlocked. Everything below is now populated with your own data.'
        : 'We\'re pulling your catalog, orders, fees and ad data from Amazon and checking it for issues. You can close this tab — we\'ll email you the moment it\'s ready.') + '</p>' +
      '<div class="an-status' + (done ? ' done' : '') + '" role="status">' + status + (done ? '' : '<div class="scan-bar" aria-hidden="true"><i></i></div>') + '</div>' +
      list +
      '<div class="an-actions">' + button + '</div>' +
      '<div class="quick"><a class="btn ghost" href="/account/' + qs + '">Account profile</a>' +
      '<a class="btn ghost" href="/account/' + qs + '#subscription">Subscription &amp; billing</a></div>' +
      '<h2 class="sec-title">' + (done ? 'What\'s waiting for you' : 'What we\'re filling in') + '</h2>' +
      '<div class="tiles">' + TILES.map(function (t) { return '<div><b>' + t[0] + '</b><span>' + t[1] + '</span></div>'; }).join('') + '</div>' +
      '<p class="an-note">' + (done ? 'We emailed you a copy of the summary too.' : 'You can safely close this tab — we\'ll email you when the audit is done.') + '</p>';
  }

  function watchAnalysis(user) {
    var box = document.getElementById('analysis');
    var timer = null, busy = false, finished = false;
    renderAnalysis(box, user, null, false);

    function schedule(ms) { clearTimeout(timer); if (!finished) timer = setTimeout(check, ms); }
    function check() {
      if (busy || finished) return;
      busy = true;
      clearTimeout(timer);
      ESF.loadAnalysis().then(function (result) {
        busy = false;
        renderAnalysis(box, user, result, false);
        if (result && result.state === 'ready') { finished = true; return; }
        schedule(nextDelay(result));
      }, function (err) {
        busy = false;
        console.warn('[eStore Factory] analysis check failed', err && err.message);
        renderAnalysis(box, user, null, true);
        schedule(FAST_MS);
      });
    }
    // Coming back to the tab checks again straight away (SellerQI's page polls on a timer only; this just makes unlocking quicker).
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') check(); });
    check();
  }
})();
