(function () {
  var marketplaces = [
    ['CA','Canada','NA','🇨🇦'],['US','United States','NA','🇺🇸'],['MX','Mexico','NA','🇲🇽'],['BR','Brazil','NA','🇧🇷'],
    ['IE','Ireland','EU','🇮🇪'],['ES','Spain','EU','🇪🇸'],['UK','United Kingdom','EU','🇬🇧'],['FR','France','EU','🇫🇷'],['BE','Belgium','EU','🇧🇪'],['NL','Netherlands','EU','🇳🇱'],['DE','Germany','EU','🇩🇪'],['IT','Italy','EU','🇮🇹'],['SE','Sweden','EU','🇸🇪'],['ZA','South Africa','EU','🇿🇦'],['PL','Poland','EU','🇵🇱'],['EG','Egypt','EU','🇪🇬'],['TR','Turkey','EU','🇹🇷'],['SA','Saudi Arabia','EU','🇸🇦'],['AE','UAE','EU','🇦🇪'],['IN','India','EU','🇮🇳'],
    ['SG','Singapore','FE','🇸🇬'],['AU','Australia','FE','🇦🇺'],['JP','Japan','FE','🇯🇵']
  ];
  var regionNames = { NA: 'North America', EU: 'Europe', FE: 'Far East' };
  var regionOf = {};
  marketplaces.forEach(function (m) { regionOf[m[0]] = m[2]; });
  var params = new URLSearchParams(window.location.search);

  // Everything that comes from the server or Amazon is untrusted text: escape before it goes into innerHTML.
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function apiUrl(path) { return window.ESF_CONFIG ? window.ESF_CONFIG.apiUrl(path) : path; }

  // Native form posts (start Amazon connection) go straight to the API server.
  document.querySelectorAll('form[action^="/onboarding/"]').forEach(function (form) {
    form.setAttribute('action', apiUrl(form.getAttribute('action')));
  });

  function toSignIn() { window.location.href = '/sign-in/?session=expired'; }

  function jsonOptions(options) {
    return Object.assign({ credentials: 'include', headers: { 'Content-Type': 'application/json' } }, options || {});
  }

  function readError(res) {
    return res.json().catch(function () { return {}; }).then(function (body) {
      var failure = new Error(body.error || 'Request failed.');
      failure.status = res.status;
      failure.requestId = body.requestId || res.headers.get('X-Request-Id');
      console.error('[eStore Factory] ' + res.url + ' failed', { status: res.status, code: body.code, message: failure.message, requestId: failure.requestId });
      throw failure;
    });
  }

  // fetch + one silent session refresh on 401; if the session can't be renewed, go to sign-in.
  function api(path, options) {
    return fetch(apiUrl(path), jsonOptions(options)).catch(function (err) {
      // fetch() only rejects when there was no HTTP answer at all (API down, wrong apiBase, CORS).
      console.error('[eStore Factory] No response from ' + apiUrl(path) + '. Is the API running, and is apiBase in assets/js/config.js correct?', err);
      throw new Error('We can’t reach the server right now. Please try again.');
    }).then(function (res) {
      if (res.status !== 401) return res.ok ? res.json() : readError(res);
      return fetch(apiUrl('/auth/refresh'), { method: 'POST', credentials: 'include' }).then(function (refreshed) {
        if (!refreshed.ok) { toSignIn(); throw new Error('Please sign in again.'); }
        return fetch(apiUrl(path), jsonOptions(options));
      }).then(function (retry) {
        if (retry.status === 401) { toSignIn(); throw new Error('Please sign in again.'); }
        return retry.ok ? retry.json() : readError(retry);
      });
    });
  }

  // Shows a message at the top of the page card (e.g. why an Amazon connection failed).
  function showPageError(message) {
    var card = document.querySelector('.card');
    if (!card || !message) return;
    var box = document.getElementById('page-error');
    if (!box) {
      box = document.createElement('p');
      box.id = 'page-error';
      box.className = 'error';
      box.setAttribute('role', 'alert');
      var heading = card.querySelector('h1');
      if (heading && heading.nextSibling) card.insertBefore(box, heading.nextSibling); else card.insertBefore(box, card.firstChild);
    }
    box.textContent = message;
  }

  function showRedirectError() {
    if (params.get('reason')) showPageError(params.get('reason'));
    else if (params.get('error')) showPageError('The Amazon connection did not complete. Please try again.');
  }

  var regionOrder = ['NA', 'EU', 'FE'];
  var nameOf = {}, flagOf = {};
  marketplaces.forEach(function (m) { nameOf[m[0]] = m[1]; flagOf[m[0]] = m[3]; });

  // Selection step: the page only SAVES which marketplaces the seller sells in. Connecting to Amazon happens on the next page.
  function renderMarketplaceGrid() {
    var grid = document.getElementById('marketplace-grid');
    var form = document.getElementById('selection-form');
    if (!grid || !form) return;
    grid.innerHTML = regionOrder.map(function (region) {
      return '<section class="region-group" aria-labelledby="rg-' + region + '"><h2 class="region-title" id="rg-' + region + '">' + regionNames[region] + '</h2><div class="grid">' +
        marketplaces.filter(function (m) { return m[2] === region; }).map(function (m) {
          return '<label class="market"><input type="checkbox" name="plannedCountries" value="' + m[0] + '"><span>' + m[3] + ' ' + esc(m[1]) + ' <em class="badge" hidden>Main</em></span></label>';
        }).join('') + '</div></section>';
    }).join('');

    // `selected` keeps click order: the first marketplace picked is the main one. `locked` are already connected to Amazon:
    // they stay selected (the server never drops a connected marketplace).
    var selected = ['US'];
    var locked = [];
    var note = document.createElement('p');
    note.className = 'small';
    note.setAttribute('aria-live', 'polite');
    grid.appendChild(note);

    function sync() {
      grid.querySelectorAll('input[name="plannedCountries"]').forEach(function (input) {
        input.checked = selected.indexOf(input.value) !== -1;
        input.disabled = locked.indexOf(input.value) !== -1;
        var badge = input.parentNode.querySelector('.badge');
        if (badge) badge.hidden = input.value !== selected[0];
      });
      var regions = regionOrder.filter(function (r) { return selected.some(function (c) { return regionOf[c] === r; }); });
      note.textContent = selected.length + (selected.length === 1 ? ' marketplace' : ' marketplaces') + ' selected' +
        (regions.length ? ' across ' + regions.map(function (r) { return regionNames[r]; }).join(' and ') : '') + '. Main marketplace: ' + (nameOf[selected[0]] || 'none') + '.' +
        (locked.length ? ' Marketplaces already connected to Amazon stay selected.' : '');
    }

    grid.addEventListener('change', function (e) {
      if (e.target.name !== 'plannedCountries') return;
      var code = e.target.value;
      if (e.target.checked) selected.push(code);
      else selected = selected.filter(function (c) { return c !== code; });
      if (!selected.length) selected = [code]; // always keep at least one
      sync();
    });
    sync();

    // Come back later and the saved choices are already ticked (the page does not start from scratch).
    api('/onboarding/checklist').then(function (data) {
      var saved = data.accounts || [];
      if (!saved.length) return;
      var main = saved.filter(function (a) { return a.primary; })[0];
      selected = saved.map(function (a) { return a.country; }).filter(function (c) { return !main || c !== main.country; });
      if (main) selected.unshift(main.country);
      locked = saved.filter(function (a) { return a.spApi; }).map(function (a) { return a.country; });
      sync();
    }).catch(function () { /* keep the default; saving still works and a real error shows then */ });

    var saveButton = document.getElementById('selection-save');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var old = document.getElementById('page-error');
      if (old) old.remove();
      saveButton.disabled = true;
      saveButton.textContent = 'Saving...';
      api('/onboarding/marketplaces', { method: 'POST', body: JSON.stringify({ countries: selected, primary: selected[0] }) })
        .then(function () { window.location.href = '/connect-accounts/'; })
        .catch(function (err) {
          showPageError(err.message);
          saveButton.disabled = false;
          saveButton.textContent = 'Save and continue';
        });
    });
  }

  // Connect step: one card per Amazon region the seller selected marketplaces in. Amazon authorises per region, so one
  // Seller Central approval (and one Ads login) covers every selected marketplace in the region.
  function renderConnectStatus() {
    var box = document.getElementById('connect-status');
    if (!box) return;
    var continueButton = document.getElementById('continue-btn');
    var hint = document.getElementById('continue-hint');

    function pill(ok, yes, no) { return '<span class="pill' + (ok ? ' ok' : '') + '">' + (ok ? yes : no) + '</span>'; }
    function startForm(path, region, label, disabled, primary) {
      return '<form method="post" action="' + esc(apiUrl(path)) + '"><input type="hidden" name="region" value="' + esc(region) + '">' +
        '<button class="btn' + (primary ? '' : ' secondary') + ' compact" type="submit"' + (disabled ? ' disabled' : '') + '>' + label + '</button></form>';
    }

    function regionCard(region, accounts) {
      var spOk = accounts.some(function (a) { return a.spApi; });
      var adsOk = accounts.some(function (a) { return a.ads; });
      var items = accounts.map(function (a) {
        var profile = a.ads
          ? (a.profileId ? ' <span class="small">Ads profile ' + esc(a.profileName || a.profileId) + '</span> <a href="/profile-selection/?country=' + encodeURIComponent(a.country) + '&amp;region=' + encodeURIComponent(a.region) + '">Change</a>'
            : ' <a href="/profile-selection/?country=' + encodeURIComponent(a.country) + '&amp;region=' + encodeURIComponent(a.region) + '">Choose Ads profile</a>')
          : '';
        return '<li>' + (flagOf[a.country] || '') + ' ' + esc(nameOf[a.country] || a.country) + (a.primary ? ' <em class="badge">Main</em>' : '') + profile + '</li>';
      }).join('');
      return '<section class="region-card" data-region="' + esc(region) + '" aria-labelledby="rc-' + esc(region) + '">' +
        '<h2 class="region-title" id="rc-' + esc(region) + '">' + esc(regionNames[region] || region) + '</h2>' +
        '<ul class="region-markets">' + items + '</ul>' +
        '<div class="status-row">Seller Central ' + pill(spOk, 'Connected', 'Not connected') + startForm('/onboarding/spapi/start', region, spOk ? 'Reconnect' : 'Connect Seller Central', false, !spOk) + '</div>' +
        '<div class="status-row">Amazon Ads ' + pill(adsOk, 'Connected', spOk ? 'Not connected' : 'Connect Seller Central first') + (spOk ? startForm('/onboarding/ads/start', region, adsOk ? 'Reconnect' : 'Connect Amazon Ads', false, false) : '') + '</div>' +
        '</section>';
    }

    api('/onboarding/checklist').then(function (data) {
      var accounts = data.accounts || [];
      if (!accounts.length) {
        box.innerHTML = '<p class="error">You have not selected any marketplaces yet.</p><p><a class="btn" href="/marketplace-selection/">Select marketplaces</a></p>';
        return;
      }
      box.innerHTML = regionOrder.filter(function (r) { return accounts.some(function (a) { return a.region === r; }); }).map(function (r) {
        return regionCard(r, accounts.filter(function (a) { return a.region === r; }));
      }).join('');

      // The server decides (same rule as after sign-in): you can move on once your MAIN marketplace has Seller Central AND
      // Ads connected. Other regions are optional extras and can wait.
      var next = data.next || {};
      var ready = next.step === 'profile' || next.step === 'services';
      var main = accounts.filter(function (a) { return a.primary; })[0] || accounts[0];
      if (continueButton) {
        continueButton.disabled = !ready;
        continueButton.onclick = function () { window.location.href = next.path; };
      }
      if (hint) {
        var pending = regionOrder.filter(function (r) { return accounts.some(function (a) { return a.region === r; }) && !accounts.some(function (a) { return a.region === r && a.spApi && a.ads; }); });
        var missing = [];
        if (!main.spApi) missing.push('Seller Central');
        if (!main.ads) missing.push('Amazon Ads');
        hint.textContent = !ready
          ? 'Connect ' + missing.join(' and ') + ' for ' + (regionNames[main.region] || main.region) + ' (your main marketplace) to continue.'
          : (pending.length ? 'Still to connect: ' + pending.map(function (r) { return regionNames[r]; }).join(', ') + '. You can continue now and connect them later.' : '');
      }
    }).catch(function (err) { box.innerHTML = '<p class="error">' + esc(err.message) + '</p>'; });
  }

  function renderProfiles() {
    var form = document.getElementById('profile-form');
    if (!form) return;
    var select = document.getElementById('profile-select');
    var error = document.getElementById('profile-error');
    var country = (params.get('country') || 'US').toUpperCase();
    var region = (params.get('region') || 'NA').toUpperCase();

    function setOptions(items) {
      select.innerHTML = '';
      items.forEach(function (item) {
        var option = document.createElement('option');
        option.value = item.value;
        option.textContent = item.label; // textContent: profile names come from Amazon
        select.appendChild(option);
      });
    }

    api('/onboarding/profiles?country=' + encodeURIComponent(country) + '&region=' + encodeURIComponent(region)).then(function (data) {
      var profiles = data.profiles || [];
      if (!profiles.length) { setOptions([{ value: '', label: 'No profiles returned by Amazon' }]); return; }
      setOptions([{ value: '', label: 'Choose a profile' }].concat(profiles.map(function (p) {
        return { value: p.profileId, label: (p.name || 'Profile') + ' · ' + p.profileId + (p.countryCode === country ? ' · matches marketplace' : '') };
      })));
    }).catch(function (err) { error.hidden = false; error.textContent = err.message; setOptions([{ value: '', label: 'Could not load profiles' }]); });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!select.value) return;
      error.hidden = true;
      // Only the id is sent: the server looks the profile up with Amazon and stores Amazon's name and currency.
      // Next is the card page (or straight to the apps when this server does not take cards): the server decides.
      api('/onboarding/profiles', { method: 'POST', body: JSON.stringify({ country: country, region: region, profileId: select.value }) })
        .then(function () {
          return api('/onboarding/next').then(function (r) { return (r && r.next && r.next.path) || '/service-selection/'; }, function () { return '/service-selection/'; });
        })
        .then(function (path) { window.location.href = path; })
        .catch(function (err) { error.hidden = false; error.textContent = err.message; });
    });
  }

  showRedirectError();
  renderMarketplaceGrid();
  renderConnectStatus();
  renderProfiles();
})();
