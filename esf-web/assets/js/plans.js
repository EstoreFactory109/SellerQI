/* BidBison plans & payment page. All prices, trial lengths and rules come from the API (which reads Stripe); this page only
   shows them and asks the API to act. A plan is charged to the card saved on the card page (/payment-method/); if the bank asks
   for 3-D Secure, Stripe.js shows its own window here. Card details never touch eStore Factory. Preview without an API: add ?preview=user on localhost. */
(function () {
  var esc = ESF.esc, $ = function (id) { return document.getElementById(id); };
  var BASE = '/billing/bidbison';
  var state = { interval: new URLSearchParams(location.search).get('interval') === 'year' ? 'year' : 'month', catalog: null, details: null, busy: false };

  var fmtDate = function (iso) { return iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'; };

  // ---- API (demo answers in preview mode) -----------------------------------------------------------------------
  var PREVIEW_PLANS = [['starter', 'Starter', 'Self-serve · 1 marketplace', 'The complete platform for one Amazon marketplace.', 1, 49], ['growth', 'Growth', 'Self-serve · 2 marketplaces', 'Run the platform across two Amazon marketplaces.', 2, 79],
    ['scale', 'Scale', 'Self-serve · 3 marketplaces', 'Manage three Amazon marketplaces on one plan.', 3, 129], ['unlimited', 'Unlimited', 'Self-serve · Unlimited marketplaces', 'Every marketplace you sell in, on one plan.', -1, 179]];
  function api(path, opts) {
    if (!ESF.preview) return ESF.api(BASE + path, opts);
    if (path.indexOf('/plans') === 0) {
      var yearly = /interval=year/.test(path); // demo numbers only: yearly = 10 x monthly, 60-day trial
      return Promise.resolve({ billingEnabled: true, interval: yearly ? 'year' : 'month', intervals: { month: true, year: true }, collectCard: true, trialDays: yearly ? 60 : 14,
        plans: PREVIEW_PLANS.map(function (p) { var amount = p[5] * (yearly ? 10 : 1); return { key: p[0], name: p[1], tag: p[2], description: p[3], marketplaces: p[4], interval: yearly ? 'year' : 'month', available: true, amount: amount, currency: 'USD', formatted: '$' + amount + '.00', trialDays: yearly ? 60 : 14 }; }) });
    }
    if (path.indexOf('/details') === 0) return Promise.resolve({ billingEnabled: true, status: 'none', hasAccess: false, subscription: null, canChange: false, canCancel: false, canReactivate: false, canAddCard: false, card: null });
    return Promise.reject(new Error('Preview only: nothing was sent.'));
  }

  // ---- small UI helpers -----------------------------------------------------------------------------------------
  function notice(kind, text) {
    var n = $('notice');
    n.className = 'notice ' + kind;
    n.textContent = text;
    n.hidden = false;
    if (n.scrollIntoView) n.scrollIntoView({ block: 'nearest' });
  }
  function clearNotice() { $('notice').hidden = true; }

  function setBusy(on) {
    state.busy = on;
    Array.prototype.forEach.call(document.querySelectorAll('#plans button, #current button'), function (b) { b.disabled = on || b.hasAttribute('data-locked'); });
  }

  // A small confirm box (a real dialog: focus moves in, Escape cancels). Resolves {ok, reason}.
  function confirmBox(o) {
    return new Promise(function (resolve) {
      var m = $('modal'), yes = $('modal-yes'), no = $('modal-no'), reason = $('modal-reason'), err = $('modal-error');
      $('modal-title').textContent = o.title; $('modal-text').textContent = o.text;
      yes.textContent = o.yes; no.textContent = o.no;
      $('modal-reason-wrap').hidden = !o.reason; reason.value = ''; err.hidden = true;
      m.hidden = false; yes.focus();
      var previous = document.activeElement;
      function done(ok) {
        if (ok && o.reason && !reason.value) { err.textContent = 'Please choose a reason.'; err.hidden = false; return; }
        m.hidden = true;
        yes.onclick = no.onclick = null; document.removeEventListener('keydown', onKey);
        if (previous && previous.focus) previous.focus();
        resolve({ ok: ok, reason: reason.value });
      }
      function onKey(e) { if (e.key === 'Escape') done(false); }
      yes.onclick = function () { done(true); }; no.onclick = function () { done(false); };
      document.addEventListener('keydown', onKey);
    });
  }

  // Stripe.js is only needed when the bank asks the person to confirm (3-D Secure), so it is loaded only then.
  function loadStripe(key) {
    if (window.Stripe) return Promise.resolve(window.Stripe(key));
    return new Promise(function (resolve, reject) {
      var tag = document.createElement('script');
      tag.src = 'https://js.stripe.com/v3/';
      tag.onload = function () { window.Stripe ? resolve(window.Stripe(key)) : reject(new Error('Stripe could not load.')); };
      tag.onerror = function () { reject(new Error('We could not reach Stripe. Check your connection and try again.')); };
      document.head.appendChild(tag);
    });
  }

  function confirmWithBank(r) {
    if (!r.requiresAction || !r.action) return Promise.resolve(r);
    if (!r.publishableKey) return Promise.reject(new Error('Your bank asked to confirm this payment, but we could not open the confirmation. Please try again.'));
    return loadStripe(r.publishableKey).then(function (stripe) {
      return r.action.kind === 'setup' ? stripe.confirmCardSetup(r.action.clientSecret) : stripe.confirmCardPayment(r.action.clientSecret);
    }).then(function (result) {
      if (result && result.error) throw new Error(result.error.message || 'Your bank did not confirm the payment.');
      return api('/details');
    });
  }

  // ---- rendering ------------------------------------------------------------------------------------------------
  var STATUS = { trialing: ['trial', 'Free trial'], active: ['active', 'Active'], canceling: ['trial', 'Cancels at period end'], past_due: ['due', 'Payment failed'], paused: ['due', 'Paused'], incomplete: ['none', 'Incomplete'] };

  function renderCurrent() {
    var d = state.details, s = d.subscription, el = $('current');
    if (!s || s.status === 'canceled') { el.hidden = true; return; }
    var st = STATUS[s.status] || ['none', s.status];
    var alerts = '';
    if (s.status === 'past_due') alerts = '<div class="alert warn"><b>Your last payment failed.</b> We couldn’t charge the card on file. Update your payment method to restore access; your data is untouched.</div>';
    else if (s.status === 'paused') alerts = '<div class="alert warn"><b>Access paused.</b> Your free trial ended without a payment method. Add a card to restore access; nothing is deleted.</div>';
    else if (s.status === 'trialing' && !d.card) alerts = '<div class="alert warn"><b>No payment method on file.</b> Add a card before your trial ends to keep access. Nothing is charged until then.</div>';
    else if (s.status === 'canceling') alerts = '<div class="alert warn"><b>Cancellation scheduled.</b> Your plan stays active until ' + esc(fmtDate(s.renewsAt)) + ' and will not renew.</div>';
    var when = s.status === 'trialing' ? ['Trial ends', fmtDate(s.trialEnd)] : s.status === 'canceling' ? ['Access until', fmtDate(s.renewsAt)] : ['Next billing', fmtDate(s.renewsAt)];
    var btns = '';
    if (d.canAddCard) btns += '<button type="button" class="btn ghost sm" data-act="card">' + (d.card ? 'Update payment method' : 'Add payment method') + '</button>';
    if (d.canReactivate) btns += '<button type="button" class="btn sm" data-act="reactivate">Keep my plan</button>';
    if (d.canCancel) btns += '<button type="button" class="btn ghost sm" data-act="cancel">Cancel plan</button>';
    el.innerHTML = '<div class="cur-head"><h2 id="current-h">Your BidBison plan</h2><span class="chip ' + st[0] + '">' + esc(st[1]) + '</span></div>' + alerts +
      '<div class="cur-grid"><div><span>Plan</span><b>' + esc(s.planName) + '</b></div>' +
      '<div><span>Billing</span><b>' + (s.interval === 'year' ? 'Yearly' : 'Monthly') + '</b></div>' +
      '<div><span>Price</span><b>' + esc(s.formatted) + ' / ' + (s.interval === 'year' ? 'yr' : 'mo') + '</b></div>' +
      '<div><span>' + when[0] + '</span><b>' + esc(when[1]) + '</b></div>' +
      '<div><span>Marketplaces</span><b>' + (s.marketplaces === -1 ? 'Unlimited' : s.marketplaces == null ? '—' : esc(s.marketplaces)) + '</b></div>' +
      '<div><span>Payment method</span><b>' + (d.card ? esc(d.card.brand.toUpperCase()) + ' •••• ' + esc(d.card.last4) : 'None on file') + '</b></div></div>' +
      (btns ? '<div class="btns">' + btns + '</div>' : '');
    el.hidden = false;
  }

  function renderPlans() {
    var c = state.catalog, d = state.details, s = d.subscription && d.subscription.status !== 'canceled' ? d.subscription : null;
    var switching = d.canChange && !d.canReactivate;
    $('interval').hidden = !c.intervals.year;
    Array.prototype.forEach.call(document.querySelectorAll('#interval button'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-interval') === state.interval)); });
    $('trial-banner').innerHTML = s ? '' : '<b>Try ' + esc(c.trialDays) + ' days free.</b> ' + (c.collectCard
      ? 'Every plan starts with a ' + esc(c.trialDays) + '-day free trial. Cancel any time before it ends and you won’t be charged.'
      : 'Every plan starts with a ' + esc(c.trialDays) + '-day free trial and no card is needed. Add a card before it ends to keep access.');
    if (!c.billingEnabled) notice('error', 'Payments are not switched on yet, so plans cannot be bought right now. Please check back soon.');
    $('plans').innerHTML = c.plans.map(function (p) {
      var current = s && s.plan === p.key && s.interval === p.interval;
      var label, locked = false;
      if (!c.billingEnabled || !p.available) { label = 'Unavailable'; locked = true; }
      else if (current) { label = 'Current plan'; locked = true; }
      else if (d.canReactivate) { label = 'Cancellation scheduled'; locked = true; }
      else if (switching) label = 'Switch to ' + p.name;
      else if (s) { label = 'Unavailable'; locked = true; }
      else label = 'Start ' + p.trialDays + '-day free trial';
      return '<article class="plan-card' + (current ? ' current' : '') + '"><span class="plan-tag">' + esc(p.tag) + '</span><h3>' + esc(p.name) + '</h3>' +
        '<p class="plan-desc">' + esc(p.description) + '</p>' +
        '<div class="plan-price"><b>' + (p.formatted ? esc(p.formatted) : '—') + '</b><span>/ ' + (p.interval === 'year' ? 'yr' : 'mo') + '</span></div>' +
        (s ? '' : '<span class="trial-pill">' + esc(p.trialDays) + '-day free trial</span>') +
        '<button type="button" class="btn' + (current ? ' ghost' : '') + '" data-plan="' + esc(p.key) + '" data-name="' + esc(p.name) + '"' + (locked ? ' disabled data-locked="1"' : '') + '>' + esc(label) + '</button></article>';
    }).join('');
  }

  // BidBison's "done for you" service ($499/month). Like in BidBison it is not bought here: the button opens an e-mail to their team.
  var MANAGED = { tag: 'Managed service', title: 'We run it for you', text: 'Done-for-you management by the team that built the tool.', price: '$499', per: '/mo',
    note: 'Flat monthly fee · cancel anytime · no free trial', email: 'support@bidbison.com',
    bullets: ['A dedicated Amazon PPC specialist on your account', 'Strategy, bids, keywords and negatives handled for you', 'The same live dashboard, full transparency', 'Regular reviews and reporting', 'Everything in the self-serve platform, run by experts'] };
  function renderManaged() {
    $('managed').innerHTML = '<div class="managed-main"><span class="plan-tag">' + esc(MANAGED.tag) + '</span><h3>' + esc(MANAGED.title) + '</h3><p>' + esc(MANAGED.text) + '</p>' +
      '<ul>' + MANAGED.bullets.map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul></div>' +
      '<div class="managed-side"><div class="plan-price"><b>' + esc(MANAGED.price) + '</b><span>' + esc(MANAGED.per) + '</span></div><p>' + esc(MANAGED.note) + '</p>' +
      '<a class="btn" href="mailto:' + MANAGED.email + '?subject=Managed%20Service%20Inquiry">Talk to our team</a></div>';
  }

  function render() { renderCurrent(); renderPlans(); renderManaged(); }

  // ---- loading --------------------------------------------------------------------------------------------------
  function loadAll() {
    return Promise.all([api('/plans?interval=' + state.interval), api('/details')]).then(function (r) {
      state.catalog = r[0]; state.details = r[1];
      state.interval = r[0].interval;
      render();
    });
  }

  function guard(promise, failMessage) {
    setBusy(true);
    return promise.catch(function (err) {
      notice('error', (err && err.message) || failMessage);
    }).then(function () { setBusy(false); });
  }

  // ---- actions --------------------------------------------------------------------------------------------------
  function buy(plan, name) {
    // No card yet: this is the moment one is asked for. Back here afterwards, the same package is offered again.
    if (!state.details.card) { location.assign(ESF.cardPage('/plans/bidbison/?pick=' + encodeURIComponent(plan) + '&interval=' + state.interval)); return; }
    var card = state.details.card, p = (state.catalog.plans || []).filter(function (x) { return x.key === plan; })[0] || {};
    var cardText = card ? card.brand.toUpperCase() + ' •••• ' + card.last4 : 'your saved card';
    var text = p.trialDays ? 'Your ' + p.trialDays + '-day free trial starts now. ' + cardText + ' is charged ' + (p.formatted || '') + ' when it ends, unless you cancel before then.'
      : cardText + ' is charged ' + (p.formatted || '') + ' today.';
    confirmBox({ title: 'Start the ' + name + ' plan?', yes: 'Start plan', no: 'Not now', text: text }).then(function (r) {
      if (!r.ok) return;
      clearNotice();
      guard(api('/subscribe', { method: 'POST', body: { plan: plan, interval: state.interval } }).then(confirmWithBank).then(function (d) {
        state.details = d; render();
        if (d.hasAccess) notice('ok', 'You’re all set! Your BidBison plan is active. We’re setting up your BidBison account and loading your Amazon data; you can open BidBison from your apps in a moment.');
        else notice('info', 'Your bank has not confirmed the payment yet. Refresh in a moment.');
      }), 'We could not start your plan.');
    });
  }

  function switchTo(plan, name) {
    var s = state.details.subscription;
    var changesCycle = s && s.interval !== state.interval;
    confirmBox({ title: 'Switch to ' + name + '?', yes: 'Yes, switch plan', no: 'No, keep current',
      text: changesCycle ? 'Your billing cycle changes to ' + (state.interval === 'year' ? 'yearly' : 'monthly') + ' starting today. Unused time on your current plan is credited against the new price.'
        : 'The new price applies from your next renewal. Nothing is charged today.' }).then(function (r) {
      if (!r.ok) return;
      clearNotice();
      guard(api('/change-plan', { method: 'POST', body: { plan: plan, interval: state.interval } }).then(function (d) { state.details = d; return api('/plans?interval=' + state.interval); }).then(function (c) { state.catalog = c; render(); notice('ok', 'Plan updated. You are now on the ' + name + ' plan.'); }), 'We could not change your plan.');
    });
  }

  function cancelPlan() {
    var trial = state.details.subscription && state.details.subscription.status === 'trialing';
    confirmBox({ title: 'Cancel your plan?', yes: 'Cancel plan', no: 'Keep plan', reason: true,
      text: trial ? 'You are on a free trial, so cancelling ends it now and removes access to BidBison. You will not be charged.'
        : 'Your plan stays active until the end of the period you have paid for, then stops.' }).then(function (r) {
      if (!r.ok) return;
      clearNotice();
      guard(api('/cancel', { method: 'POST', body: { reason: r.reason } }).then(function (d) { state.details = d; render(); notice('ok', trial ? 'Your trial has been cancelled.' : 'Cancellation scheduled. Your plan stays active until the end of the period.'); }), 'We could not cancel your plan.');
    });
  }

  function reactivate() {
    clearNotice();
    guard(api('/reactivate', { method: 'POST' }).then(function (d) { state.details = d; render(); notice('ok', 'Your plan will keep renewing.'); }), 'We could not update your plan.');
  }

  // One saved card serves every app; the card page replaces it, and a plan paused for lack of a card comes back on its own.
  function addCard() {
    location.assign(ESF.cardPage('/plans/bidbison/'));
  }

  // Back from the card page with a package chosen before it: offer that package again.
  function resumePick() {
    var q = new URLSearchParams(location.search), pick = q.get('pick');
    if (!pick) return;
    history.replaceState(null, '', location.pathname);
    var p = (state.catalog.plans || []).filter(function (x) { return x.key === pick; })[0];
    if (p && state.details.card && !state.details.canChange) buy(p.key, p.name);
  }

  // Stripe sends the person back here. The API checks the session really is theirs and refreshes their plan from Stripe.
  function handleReturn() {
    var q = new URLSearchParams(location.search), kind = q.get('checkout'), sid = q.get('session_id');
    if (!kind) return Promise.resolve();
    history.replaceState(null, '', location.pathname);
    if (kind === 'cancel') { notice('info', 'Checkout was cancelled. No charge was made. You can pick a plan again whenever you are ready.'); return Promise.resolve(); }
    if (!sid) return Promise.resolve();
    return api('/checkout/verify?session_id=' + encodeURIComponent(sid)).then(function (r) {
      if (!r.verified) { notice('info', 'We have not received your payment yet. Refresh in a moment.'); return; }
      notice('ok', kind === 'card' ? 'Payment method saved.' : 'You’re all set! Your BidBison plan is active. We’re getting your BidBison account ready; you can open BidBison from your apps in a moment.');
    }).catch(function () { notice('info', 'We could not confirm your payment yet. If you were charged, your plan will appear here shortly.'); });
  }

  // ---- start ----------------------------------------------------------------------------------------------------
  ESF.loadUser().then(function (user) {
    ESF.renderTopbar(user, {});
    return handleReturn().then(loadAll).then(resumePick);
  }).then(function () {
    $('loading').hidden = true; $('content').hidden = false;
    $('plans').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-plan]');
      if (!b || b.disabled || state.busy) return;
      (state.details.canChange && !state.details.canReactivate ? switchTo : buy)(b.getAttribute('data-plan'), b.getAttribute('data-name'));
    });
    $('current').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]');
      if (!b || state.busy) return;
      ({ cancel: cancelPlan, reactivate: reactivate, card: addCard })[b.getAttribute('data-act')]();
    });
    $('interval').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-interval]');
      if (!b || state.busy || b.getAttribute('data-interval') === state.interval) return;
      state.interval = b.getAttribute('data-interval');
      guard(api('/plans?interval=' + state.interval).then(function (c) { state.catalog = c; state.interval = c.interval; renderPlans(); }), 'We could not load those prices.');
    });
  }).catch(function () { $('loading').textContent = 'We could not load the plans. Check your connection and refresh.'; });
})();
