/* Onboarding step 5: save a card with NO charge (a Stripe SetupIntent). The card form is Stripe's own iframe, so card details go to
   Stripe only. The API then reads the result from Stripe and makes this card the default for every app. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(window.location.search);
  // Where to go once the card is saved: the page that asked for it (?return=). Only this site's own pages, or the dashboard
  // (SellerQI's Tasks page, for a Fix it package); anything else goes to the services page.
  var NEXT = (function (back) {
    if (!back) return '/service-selection/';
    if (back.charAt(0) === '/' && back.charAt(1) !== '/' && back.charAt(1) !== '\\') return back;
    try {
      var url = new URL(back), dash = new URL(window.ESF_CONFIG.apps.sellerqi.url);
      if (url.protocol === 'https:' && url.origin === dash.origin) return url.toString();
    } catch (e) { /* not a URL */ }
    return '/service-selection/';
  })(params.get('return'));
  var stripe = null, elements = null;

  function apiUrl(path) { return window.ESF_CONFIG ? window.ESF_CONFIG.apiUrl(path) : path; }
  function toSignIn() { window.location.href = '/sign-in/?session=expired'; }

  // fetch + one silent session refresh on 401, like the other onboarding pages.
  function api(path, options) {
    var opts = Object.assign({ credentials: 'include', headers: { 'Content-Type': 'application/json' } }, options || {});
    function go() { return fetch(apiUrl(path), opts); }
    function read(res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (res.ok) return body;
        var err = new Error(body.error || 'Something went wrong. Please try again.');
        err.status = res.status; err.code = body.code;
        throw err;
      });
    }
    return go().catch(function () { throw new Error('We can’t reach the server right now. Please try again.'); }).then(function (res) {
      if (res.status !== 401) return read(res);
      return fetch(apiUrl('/auth/refresh'), { method: 'POST', credentials: 'include' }).then(function (refreshed) {
        if (!refreshed.ok) { toSignIn(); throw new Error('Please sign in again.'); }
        return go();
      }).then(function (retry) {
        if (retry.status === 401) { toSignIn(); throw new Error('Please sign in again.'); }
        return read(retry);
      });
    });
  }

  function show(id, on) { var el = $(id); if (el) el.hidden = !on; }
  function notice(text) { $('card-notice').textContent = text; show('card-notice', Boolean(text)); }
  function error(text) { $('card-error').textContent = text || ''; show('card-error', Boolean(text)); }
  function brandName(brand) { var b = String(brand || 'card'); return b.charAt(0).toUpperCase() + b.slice(1); }
  function goNext() { window.location.href = NEXT; }

  function showSaved(card) {
    show('card-loading', false);
    show('card-form', false);
    $('saved-text').textContent = brandName(card.brand) + ' ending in ' + card.last4 + ' · expires ' + String(card.expMonth).padStart(2, '0') + '/' + String(card.expYear).slice(-2);
    show('card-saved', true);
  }

  function openForm() {
    show('card-saved', false);
    show('card-loading', true);
    error('');
    api('/billing/setup-intent', { method: 'POST', body: '{}' }).then(function (setup) {
      if (typeof window.Stripe !== 'function') throw new Error('The secure card form could not load. Check your connection (or ad blocker) and refresh.');
      stripe = window.Stripe(setup.publishableKey);
      elements = stripe.elements({ clientSecret: setup.clientSecret, appearance: { theme: 'stripe', variables: { colorPrimary: '#E2231A', borderRadius: '12px' } } });
      var payment = elements.create('payment', { layout: 'tabs' });
      payment.on('ready', function () { $('card-submit').disabled = false; });
      payment.mount('#card-element');
      show('card-loading', false);
      show('card-form', true);
    }).catch(function (err) {
      show('card-loading', false);
      notice(err.message);
    });
  }

  // Asks the API to read the SetupIntent from Stripe and save the card. Goes on to the apps once it is saved.
  function verify(setupIntentId) {
    return api('/billing/setup-intent/verify', { method: 'POST', body: JSON.stringify({ setupIntentId: setupIntentId }) }).then(function (result) {
      if (result.saved) { goNext(); return; }
      show('card-loading', false);
      if (result.card) showSaved(result.card);
      notice(result.status === 'processing' ? 'Your bank is still checking the card. This page will be ready in a moment; refresh to see it.' : 'The card was not saved. Please try again.');
      if (!result.card) openForm();
    });
  }

  $('card-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!stripe || !elements) return;
    var button = $('card-submit');
    button.disabled = true;
    button.textContent = 'Saving...';
    error('');
    // Cards usually confirm in place (3-D Secure opens in a Stripe window); a redirect comes back here with ?setup_intent=...
    stripe.confirmSetup({ elements: elements, redirect: 'if_required', confirmParams: { return_url: window.location.origin + '/payment-method/' + (params.get('return') ? '?return=' + encodeURIComponent(params.get('return')) : '') } }).then(function (result) {
      if (result.error) throw new Error(result.error.message || 'Your card could not be saved.');
      return verify(result.setupIntent.id);
    }).catch(function (err) {
      error(err.message);
      button.disabled = false;
      button.textContent = 'Save card';
    });
  });
  $('continue-btn').addEventListener('click', goNext);
  $('use-other').addEventListener('click', openForm);

  // Back from a bank redirect: finish that setup instead of starting a new one.
  var returned = params.get('setup_intent');
  if (returned) {
    if (window.history && window.history.replaceState) window.history.replaceState(null, '', '/payment-method/' + (params.get('return') ? '?return=' + encodeURIComponent(params.get('return')) : ''));
    verify(returned).catch(function (err) { show('card-loading', false); notice(err.message); openForm(); });
    return;
  }

  api('/billing/payment-method').then(function (status) {
    if (status.card) { showSaved(status.card); return; }
    if (!status.enabled) {
      // Stripe is not configured on this server (e.g. local development): onboarding does not wait for a card.
      show('card-loading', false);
      notice('Card saving is not switched on yet. You can continue and add a card later.');
      show('card-saved', true);
      show('saved-row', false);
      show('use-other', false);
      return;
    }
    openForm();
  }).catch(function (err) { show('card-loading', false); notice(err.message); });
})();
