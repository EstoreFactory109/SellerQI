/* Account profile page: tabs + rendering. Data comes from ESF.loadUser() and ESF.demo (demo until the backend step). */
(function () {
  var esc = ESF.esc, $ = function (id) { return document.getElementById(id); };
  var fmtDate = function (iso) { return new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };
  var TABS = ['account', 'amazon', 'subscription', 'support'];

  function flash(el, text) {
    if (text) el.textContent = text;
    el.hidden = false;
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.hidden = true; }, 3500);
  }

  function fail(el, err) {
    el.textContent = err.message || 'Something went wrong. Try again.';
    el.style.cssText = 'background:rgba(179,38,30,.1);color:#B3261E';
    flash(el);
  }

  function showTab(name) {
    if (TABS.indexOf(name) === -1) name = 'account';
    TABS.forEach(function (t) {
      $('p-' + t).hidden = t !== name;
      $('t-' + t).setAttribute('aria-selected', String(t === name));
    });
    if (location.hash !== '#' + name) history.replaceState(null, '', location.search + '#' + name);
  }

  function renderAmazon(accounts) {
    var rows = accounts.map(function (a) {
      var st = function (ok) { return '<span class="status ' + (ok ? 'ok' : 'off') + '">' + (ok ? 'Connected' : 'Not connected') + '</span>'; };
      return '<tr><td><span class="flag">' + esc(a.country) + '</span><b>' + esc(a.name) + '</b>' + (a.primary ? ' <span class="chip active">Primary</span>' : '') + '</td>' +
        '<td class="mono">' + esc(a.sellerId || '—') + '</td><td>' + st(a.sp) + '</td><td>' + st(a.ads) + '</td>' +
        '<td class="num"><a class="btn ghost sm" href="/connect-accounts/">' + (a.sp && a.ads ? 'Manage' : 'Connect') + '</a></td></tr>';
    }).join('');
    $('amazon-rows').innerHTML = rows || '<tr><td colspan="5" class="empty-note">No marketplaces connected yet.</td></tr>';
  }

  // Apps whose plans are bought and managed inside eStore Factory (only BidBison for now); the others still send people to the app.
  var PLANS_PAGE = { bidbison: '/plans/bidbison/' };
  var paidHere = function (app) { return Object.prototype.hasOwnProperty.call(PLANS_PAGE, app); };
  var STATUS_CHIP = { active: ['active', 'Active'], trial: ['trial', 'Free trial'], past_due: ['none', 'Payment failed'], paused: ['none', 'Paused'] };

  function renderSubscriptions(billing) {
    var total = 0, active = 0, next = null;
    var cards = billing.subscriptions.map(function (s) {
      var app = ESF.app(s.app);
      var head = '<div class="sub-head"><span class="app-logo"><img src="' + esc(app.logo) + '" alt=""></span><div><h3>' + esc(app.name) + '</h3></div>';
      if (s.status === 'none') {
        return '<article class="sub-card empty" style="--accent:' + app.accent + '"><span class="app-logo"><img src="' + esc(app.logo) + '" alt=""></span>' +
          '<div><h3>' + esc(app.name) + '</h3><p class="sub" style="margin:4px 0 0">You are not subscribed to ' + esc(app.name) + '.</p></div>' +
          '<a class="btn sm" href="' + esc(paidHere(s.app) ? PLANS_PAGE[s.app] : ESF_CONFIG.apps[s.app].url) + '">Explore plans</a></article>';
      }
      active++; total += s.price;
      if (!next || s.renews < next) next = s.renews;
      return '<article class="sub-card" style="--accent:' + app.accent + '">' + head + '<span class="chip ' + (STATUS_CHIP[s.status] || STATUS_CHIP.active)[0] + '">' + (STATUS_CHIP[s.status] || STATUS_CHIP.active)[1] + '</span></div>' +
        '<span class="plan-name">' + esc(s.plan) + ' plan</span>' +
        '<div class="price"><b>' + ESF.money(s.price) + '</b><span>/ ' + esc(s.interval) + '</span></div>' +
        '<ul class="feat">' + s.features.map(function (f) { return '<li>' + esc(f) + '</li>'; }).join('') + '</ul>' +
        '<div class="renew"><span>Renews <b>' + esc(fmtDate(s.renews)) + '</b></span><span>Since <b>' + esc(fmtDate(s.since)) + '</b></span></div>' +
        (paidHere(s.app)
          // BidBison is paid for inside eStore Factory: changing or cancelling the plan happens on its plans page.
          ? '<div class="btns"><a class="btn ghost sm" href="' + PLANS_PAGE[s.app] + '">Change plan</a><a class="btn ghost sm" href="' + PLANS_PAGE[s.app] + '">Cancel</a></div></article>'
          : '<div class="btns"><button type="button" class="btn ghost sm" data-act="change" data-app="' + s.app + '">Change plan</button>' +
            '<button type="button" class="btn ghost sm" data-act="cancel" data-app="' + s.app + '">Cancel</button></div></article>');
    }).join('');
    $('sub-cards').innerHTML = cards;
    $('sub-summary').innerHTML =
      '<div><span>Active apps</span><b>' + active + ' of ' + ESF.apps.length + '</b></div>' +
      '<div><span>Monthly total</span><b>' + ESF.money(total) + '</b></div>' +
      '<div><span>Next renewal</span><b>' + (next ? esc(fmtDate(next)) : '—') + '</b></div>';
    $('sub-cards').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]');
      if (b) alert('Plan changes will be available once billing is connected (backend step).');
    });
    var pm = billing.paymentMethod;
    $('pm').innerHTML = !pm ? '<div><b>No card on file</b><span>Add one when you subscribe to an app.</span></div>' : '<span class="card-ico">' + esc(pm.brand) + '</span><div><b>' + esc(pm.name) + ' ending ' + esc(pm.last4) + '</b><span>Expires ' + esc(pm.expires) + '</span></div>' +
      '<button type="button" class="btn ghost sm" id="pm-update">Update card</button>';
    if ($('pm-update')) $('pm-update').onclick = function () {
      if (billing.subscriptions.some(function (x) { return x.status !== 'none' && paidHere(x.app); })) location.href = PLANS_PAGE.bidbison;
      else alert('Card management will be available once billing is connected (backend step).');
    };
  }

  function renderInvoices(invoices) {
    var rows = invoices.map(function (inv, i) {
      var app = ESF.app(inv.app);
      return '<tr><td class="mono"><b>' + esc(inv.id) + '</b></td><td>' + esc(fmtDate(inv.date)) + '</td>' +
        '<td><span class="dot-app" style="--accent:' + app.accent + '"><i></i>' + esc(app.name) + '</span></td><td>' + esc(inv.desc) + '</td>' +
        '<td class="num mono">' + ESF.money(inv.amount) + '</td><td><span class="status ' + (inv.status === 'paid' ? 'paid' : 'due') + '">' + (inv.status === 'paid' ? 'Paid' : 'Due') + '</span></td>' +
        '<td class="num"><button type="button" class="btn ghost sm" data-inv="' + i + '">Download</button></td></tr>';
    }).join('');
    $('inv-rows').innerHTML = rows || '<tr><td colspan="7" class="empty-note">No invoices yet.</td></tr>';
    $('inv-rows').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-inv]');
      if (b) downloadInvoice(invoices[Number(b.getAttribute('data-inv'))]);
    });
  }

  // Demo only: builds a printable HTML invoice in the browser. The backend step swaps this for a server-made PDF.
  function downloadInvoice(inv) {
    if (!ESF.preview && inv.uuid) { downloadFromApi(inv); return; }
    var app = ESF.app(inv.app), u = window.__user;
    var html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Invoice ' + esc(inv.id) + '</title><style>' +
      'body{font-family:system-ui,Segoe UI,sans-serif;color:#0A1A2E;max-width:720px;margin:40px auto;padding:0 24px}h1{color:#015091;margin:0}' +
      'table{width:100%;border-collapse:collapse;margin-top:28px}th,td{padding:12px;border-bottom:1px solid #DDE5EE;text-align:left}.r{text-align:right}' +
      '.paid{color:#17794A;font-weight:700}.top{display:flex;justify-content:space-between}</style></head><body>' +
      '<div class="top"><div><h1>eStore Factory</h1><p>Invoice ' + esc(inv.id) + '</p></div><div class="r"><p>Date: ' + esc(fmtDate(inv.date)) + '</p><p class="paid">' + esc(inv.status.toUpperCase()) + '</p></div></div>' +
      '<p><b>Billed to</b><br>' + esc(u.firstName + ' ' + u.lastName) + '<br>' + esc(u.email) + '</p>' +
      '<table><tr><th>Description</th><th>App</th><th class="r">Amount</th></tr><tr><td>' + esc(inv.desc) + '</td><td>' + esc(app.name) + '</td><td class="r">' + ESF.money(inv.amount) + '</td></tr>' +
      '<tr><td colspan="2" class="r"><b>Total</b></td><td class="r"><b>' + ESF.money(inv.amount) + '</b></td></tr></table>' +
      '<p style="margin-top:40px;color:#4A5A6C;font-size:13px">Demo invoice. Questions? support@estorefactory.com</p></body></html>';
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    a.download = 'invoice-' + inv.id + '.html';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  function downloadFromApi(inv) {
    ESF.api('/account/invoices/' + encodeURIComponent(inv.uuid) + '/download', { raw: true }).then(function (res) {
      if (!res.ok) throw new Error('status ' + res.status);
      return res.blob();
    }).then(function (blob) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'invoice-' + inv.id + '.html';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    }).catch(function () { alert('Could not download this invoice. Please try again.'); });
  }

  function wireForms(user) {
    $('f-first').value = user.firstName; $('f-last').value = user.lastName; $('f-phone').value = user.phone || ''; $('f-email').value = user.email;
    $('profile-form').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!$('f-first').value.trim() || !$('f-last').value.trim()) { $('f-first').focus(); return; }
      var t = $('profile-toast'); t.style.cssText = '';
      if (ESF.preview) { flash(t, 'Profile saved (preview only, not stored).'); return; }
      ESF.api('/account/profile', { method: 'PUT', body: { firstName: $('f-first').value.trim(), lastName: $('f-last').value.trim(), phone: $('f-phone').value.trim() } })
        .then(function () { flash(t, 'Profile saved.'); })
        .catch(function (err) { fail(t, err); });
    });
    $('pw-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var t = $('pw-toast'); t.style.cssText = '';
      if ($('pw-new').value.length < 8) { t.textContent = 'New password must be at least 8 characters.'; t.style.cssText = 'background:rgba(179,38,30,.1);color:#B3261E'; flash(t); return; }
      if ($('pw-new').value !== $('pw-conf').value) { t.textContent = 'Passwords do not match.'; t.style.cssText = 'background:rgba(179,38,30,.1);color:#B3261E'; flash(t); return; }
      var form = this;
      if (ESF.preview) { flash(t, 'Password updated (preview only, not stored).'); form.reset(); return; }
      ESF.api('/account/password', { method: 'PUT', body: { currentPassword: $('pw-cur').value, newPassword: $('pw-new').value } })
        .then(function (r) { flash(t, r.message || 'Password updated.'); form.reset(); })
        .catch(function (err) { fail(t, err); });
    });
    $('photo-btn').onclick = function () { alert('Photo upload will be available in the backend step.'); };
    $('support-form').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!$('s-subject').value.trim() || !$('s-msg').value.trim()) { ($('s-subject').value.trim() ? $('s-msg') : $('s-subject')).focus(); return; }
      flash($('support-toast')); this.reset();
    });
  }

  Promise.all([ESF.loadUser(), ESF.loadBilling(), ESF.loadAmazon()]).then(function (res) {
    var user = res[0], billing = res[1], amazon = res[2];
    window.__user = user;
    ESF.renderTopbar(user, {});
    $('side-avatar').textContent = ESF.initials(user); $('photo-avatar').textContent = ESF.initials(user);
    $('side-name').textContent = user.firstName + ' ' + user.lastName; $('side-email').textContent = user.email;
    wireForms(user); renderAmazon(amazon); renderSubscriptions(billing); renderInvoices(billing.invoices);
    document.querySelectorAll('.tab').forEach(function (t) { t.addEventListener('click', function () { showTab(t.getAttribute('data-tab')); }); });
    window.addEventListener('hashchange', function () { showTab(location.hash.slice(1)); });
    $('loading').hidden = true; $('layout').hidden = false;
    showTab(location.hash.slice(1));
  }).catch(function () { $('loading').textContent = 'We could not load your account. Check your connection and refresh.'; });
})();
