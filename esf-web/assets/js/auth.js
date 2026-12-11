/* eStore Factory account screens: Sign in, Sign up, Forgot password */
(function () {
  var params = new URLSearchParams(window.location.search);
  var form = document.getElementById('auth-form');
  if (!form) return;
  var kind = form.dataset.kind;
  // The API lives on its own origin (see config.js); every request to it goes through api().
  function api(path) { return window.ESF_CONFIG ? window.ESF_CONFIG.apiUrl(path) : path; }

  // Keep the visitor's source (utm_*) on the form and on links between the account screens
  var utm = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
  document.querySelectorAll('input[data-utm]').forEach(function (inp) {
    var v = params.get(inp.name);
    if (v) inp.value = v;
  });
  document.querySelectorAll('a.js-carry').forEach(function (a) {
    try {
      var url = new URL(a.getAttribute('href'), window.location.href);
      utm.concat(['service', 'state']).forEach(function (k) { if (params.get(k)) url.searchParams.set(k, params.get(k)); });
      a.href = /^https?:/i.test(a.getAttribute('href')) ? url.href : url.pathname + url.search;
    } catch (e) {}
  });

  // Show / hide password
  document.querySelectorAll('.toggle').forEach(function (btn) {
    var input = document.getElementById(btn.getAttribute('aria-controls'));
    btn.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      input.focus({ preventScroll: true });
    });
  });

  // Caps Lock warning
  document.querySelectorAll('input[type="password"]').forEach(function (input) {
    var caps = document.getElementById(input.id + '-caps');
    if (!caps) return;
    function check(e) { if (e.getModifierState) caps.hidden = !e.getModifierState('CapsLock'); }
    input.addEventListener('keydown', check);
    input.addEventListener('keyup', check);
    input.addEventListener('blur', function () { caps.hidden = true; });
  });

  // Password strength hint
  var pwHint = document.getElementById('password-hint');
  var pw = document.getElementById('password');
  var pwCriteria = document.getElementById('password-criteria');
  function passwordRules(value) {
    return {
      length: value.length >= 8,
      upper: /[A-Z]/.test(value),
      lower: /[a-z]/.test(value),
      number: /[0-9]/.test(value),
      special: /[!@#$%^&*(),.?":{}|<>]/.test(value)
    };
  }
  function passwordError(value) {
    var rules = passwordRules(value || '');
    var labels = {
      length: 'at least 8 characters',
      upper: '1 uppercase letter',
      lower: '1 lowercase letter',
      number: '1 number',
      special: '1 special character'
    };
    var missing = Object.keys(rules).filter(function (k) { return !rules[k]; }).map(function (k) { return labels[k]; });
    return missing.length ? 'Password still needs: ' + missing.join(', ') + '.' : '';
  }
  function updatePasswordCriteria() {
    if (!pw || !pwCriteria) return;
    var rules = passwordRules(pw.value);
    pwCriteria.hidden = !pw.value;
    Object.keys(rules).forEach(function (rule) {
      var item = pwCriteria.querySelector('[data-rule="' + rule + '"]');
      if (item) item.classList.toggle('ok', rules[rule]);
    });
    if (pwHint) pwHint.hidden = !!pw.value;
  }
  if (pw) {
    pw.addEventListener('input', updatePasswordCriteria);
    updatePasswordCriteria();
  }

  // Validation
  var emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  function message(input) {
    var v = input.value.trim();
    if (input.type === 'checkbox') return input.checked ? '' : 'You must agree to the Terms of Use and Privacy Policy.';
    if (input.name === 'firstname' || input.name === 'lastname') {
      if (!v) return input.name === 'firstname' ? 'Enter your first name.' : 'Enter your last name.';
      // Any-language letters plus spaces, hyphens, apostrophes and dots (José, O'Brien, Mary-Jane). Matches the server.
      return /^[\p{L}\p{M}][\p{L}\p{M}'’ .-]+$/u.test(v) ? '' : 'Use letters, spaces, hyphens or apostrophes only (at least 2 characters).';
    }
    if (input.name === 'countryCode') {
      if (!v || v === '+' || v.length < 2) return 'Country code is required.';
      return /^\+\d{1,3}$/.test(v) ? '' : 'Enter a country code like +1.';
    }
    if (input.name === 'phone_local') {
      var phone = v.replace(/\s+/g, '');
      var country = document.getElementById('country_code');
      var min = country ? Number(country.getAttribute('data-min')) || 7 : 7;
      var max = country ? Number(country.getAttribute('data-max')) || 15 : 15;
      if (!phone) return 'Phone number is required.';
      return new RegExp('^\\d{' + min + ',' + max + '}$').test(phone) ? '' : 'Enter a valid phone number with ' + (min === max ? min : min + '-' + max) + ' digits.';
    }
    if (/^otp_digit_/.test(input.name)) return /^\d$/.test(v) ? '' : 'Enter the 6-digit code from your email.';
    if (input.name === 'name') return v ? '' : 'Enter your full name.';
    if (input.type === 'email') {
      if (!v) return 'Enter your email address.';
      return emailRe.test(v) ? '' : 'Enter an email address like name@company.com.';
    }
    if (input.name === 'password') {
      if (!input.value) return kind === 'sign-up' ? 'Choose a password of at least 8 characters.' : 'Enter your password.';
      if (kind === 'sign-up') {
        if (new Blob([input.value]).size > 72) return 'Use at most 72 characters (bytes) for your password.';
        return passwordError(input.value);
      }
      if (input.minLength > 0 && input.value.length < input.minLength) return 'Use at least ' + input.minLength + ' characters.';
    }
    return '';
  }
  var fields = Array.prototype.slice.call(form.querySelectorAll('input[required]:not([type="hidden"]), select[required]'));
  function show(input, text) {
    var isOtp = /^otp_digit_/.test(input.name);
    var err = isOtp ? document.getElementById('otp-err') : document.getElementById(input.id + '-err');
    input.setAttribute('aria-invalid', text ? 'true' : 'false');
    if (err) {
      if (isOtp && !text) {
        var hasOtpError = Array.prototype.some.call(form.querySelectorAll('[name^="otp_digit_"]'), function (otpInput) {
          return otpInput.getAttribute('aria-invalid') === 'true';
        });
        if (hasOtpError) return;
      }
      err.textContent = text;
      err.hidden = !text;
    }
  }
  fields.forEach(function (input) {
    input.addEventListener('blur', function () { if (input.value) show(input, message(input)); });
    input.addEventListener('input', function () { if (input.getAttribute('aria-invalid') === 'true') show(input, message(input)); });
    input.addEventListener('change', function () { if (input.getAttribute('aria-invalid') === 'true') show(input, message(input)); });
  });

  // Message from the account system, e.g. /sign-in/?error=1
  var alertBox = document.getElementById('form-alert');
  if (alertBox && params.get('error')) alertBox.hidden = false;
  var known = params.get('email');
  var emailInput = document.getElementById('email');
  if (known && emailInput && !emailInput.value) emailInput.value = known;

  // Submit
  var btn = form.querySelector('button[type="submit"]');
  var label = btn ? btn.querySelector('.label') : null;
  var idle = label ? label.textContent : '';
  var terms = document.getElementById('termsCheckbox');
  function setAlert(text) {
    if (!alertBox) return;
    var p = alertBox.querySelector('p');
    if (p) p.textContent = text;
    alertBox.hidden = false;
  }
  // Messages passed back by redirects (Google sign-up failure, expired session)
  if (params.get('google') === 'failed') {
    var gReason = params.get('reason');
    setAlert('Google sign-up did not complete. ' + (gReason ? gReason + ' ' : '') + 'Please try again.');
  }
  if (params.get('reset') === '1') { setAlert('Your password was updated. Sign in with the new password.'); alertBox.classList.add('ok'); }
  if (params.get('session') === 'expired') setAlert('Your session expired. Please sign in again.');
  function formPayload() {
    var payload = {};
    // FormData.forEach, not Array.prototype.slice.call(fd.entries()): entries() is an iterator with no length, so slice
    // returned [] and every form was submitted as {}.
    new FormData(form).forEach(function (value, key) {
      payload[key] = value;
    });
    return payload;
  }
  function afterAuthSuccess(data) {
    if (kind === 'sign-up') {
      var email = document.getElementById('email');
      window.location.href = '/otp-verification/?email=' + encodeURIComponent(email ? email.value.trim() : '') + (params.get('service') ? '&service=' + encodeURIComponent(params.get('service')) + (params.get('state') ? '&state=' + encodeURIComponent(params.get('state')) : '') : '');
      return;
    }
    if (kind === 'otp' || kind === 'sign-in') {
      // Sent here by one of the apps (/sign-in/?service=bidbison): go back to that app. Only a known app name counts; the
      // address to go to comes from the server (or config.js), never from the URL.
      var service = params.get('service');
      var apps = (window.ESF_CONFIG && window.ESF_CONFIG.apps) || {};
      if (service && Object.prototype.hasOwnProperty.call(apps, service)) {
        fetch(api('/account/apps/' + service + '/launch'), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params.get('state') ? { state: params.get('state') } : {}) })
          .then(function (res) { return res.ok ? res.json() : Promise.reject(res.status); })
          .then(function (body) { window.location.href = body.url || '/service-selection/?launch=' + encodeURIComponent(service); })
          .catch(function (status) { continueOnboarding(status === 501 ? apps[service].url : null); });
        return;
      }
      // Where the server says to go: the dashboard once onboarding (and the first analysis) is done, else the step to finish.
      if (data && typeof data.next === 'string' && data.next) { window.location.href = data.next; return; }
      continueOnboarding(null);
    }
  }
  function continueOnboarding(appUrl) {
    if (appUrl) { window.location.href = appUrl; return; }
    {
      // Resume where the seller stopped (marketplaces -> connect accounts -> Ads profile -> service). The server decides.
      fetch(api('/onboarding/next'), { credentials: 'include' }).then(function (res) {
        return res.ok ? res.json() : Promise.reject(new Error('status ' + res.status));
      }).then(function (body) {
        window.location.href = (body && body.next && body.next.path) || '/marketplace-selection/';
      }).catch(function (err) {
        // Signed in fine; only the lookup failed. The selection page resumes from whatever was saved.
        console.error('[eStore Factory] Could not work out your next step', err);
        window.location.href = '/marketplace-selection/';
      });
    }
  }
  function syncDerivedFields() {
    var first = document.getElementById('firstname');
    var last = document.getElementById('lastname');
    var name = document.getElementById('name');
    var country = document.getElementById('country_code');
    var local = document.getElementById('phone_local');
    var phone = document.getElementById('phone');
    var otp = document.getElementById('otp');
    var otpInputs = Array.prototype.slice.call(form.querySelectorAll('[name^="otp_digit_"]'));
    if (name && first && last) name.value = (first.value.trim() + ' ' + last.value.trim()).trim();
    if (phone && country && local) phone.value = (country.value.trim() + ' ' + local.value.trim()).trim();
    if (otp && otpInputs.length) otp.value = otpInputs.map(function (input) { return input.value.trim(); }).join('');
  }
  function syncButton() {
    if (!btn || kind !== 'sign-up' || !terms) return;
    btn.disabled = !terms.checked || btn.classList.contains('is-busy');
  }
  function busy(on) {
    if (!btn) return;
    btn.classList.toggle('is-busy', on);
    btn.setAttribute('aria-disabled', String(on));
    if (label) label.textContent = on ? btn.dataset.busy : idle;
    syncButton();
  }
  if (terms) terms.addEventListener('change', syncButton);
  form.addEventListener('input', syncDerivedFields);
  var countrySelect = document.getElementById('country_code');
  function syncPhoneCountry() {
    var local = document.getElementById('phone_local');
    var hint = document.getElementById('phone-hint');
    var min = countrySelect ? Number(countrySelect.getAttribute('data-min')) || 7 : 7;
    var max = countrySelect ? Number(countrySelect.getAttribute('data-max')) || 15 : 15;
    if (hint) hint.textContent = 'Enter ' + (min === max ? min : min + '-' + max) + ' digits for your phone number';
    if (local) {
      local.maxLength = max + Math.floor(max / 3);
      if (local.getAttribute('aria-invalid') === 'true') show(local, message(local));
    }
    if (countrySelect) show(countrySelect, message(countrySelect));
    syncDerivedFields();
  }
  if (countrySelect) {
    var countryButton = document.getElementById('country_button');
    var countryMenu = document.getElementById('country_list');
    var countryOptions = countryMenu ? Array.prototype.slice.call(countryMenu.querySelectorAll('[role="option"]')) : [];
    function closeCountryMenu() {
      if (!countryButton || !countryMenu) return;
      countryButton.setAttribute('aria-expanded', 'false');
      countryMenu.hidden = true;
    }
    function openCountryMenu() {
      if (!countryButton || !countryMenu) return;
      countryButton.setAttribute('aria-expanded', 'true');
      countryMenu.hidden = false;
      countryMenu.classList.toggle('drop-up', countryButton.getBoundingClientRect().bottom + countryMenu.offsetHeight + 12 > window.innerHeight);
      var selected = countryMenu.querySelector('[aria-selected="true"]') || countryOptions[0];
      if (selected) selected.focus({ preventScroll: true });
    }
    function setCountry(option) {
      if (!option || !countryButton) return;
      countryOptions.forEach(function (item) { item.setAttribute('aria-selected', String(item === option)); });
      countrySelect.value = option.dataset.value || '';
      countrySelect.setAttribute('data-min', option.dataset.min || '7');
      countrySelect.setAttribute('data-max', option.dataset.max || '15');
      var flag = countryButton.querySelector('.country-flag');
      var code = countryButton.querySelector('.country-code');
      if (flag) flag.textContent = option.dataset.flag || '';
      if (code) code.textContent = option.dataset.code || option.dataset.value || '';
      syncPhoneCountry();
      closeCountryMenu();
      countryButton.focus({ preventScroll: true });
    }
    if (countryButton && countryMenu) {
      countryButton.addEventListener('click', function () {
        if (countryMenu.hidden) openCountryMenu(); else closeCountryMenu();
      });
      countryButton.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openCountryMenu();
        }
      });
      countryOptions.forEach(function (option, index) {
        option.addEventListener('click', function () { setCountry(option); });
        option.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCountry(option); }
          if (e.key === 'Escape') { e.preventDefault(); closeCountryMenu(); countryButton.focus({ preventScroll: true }); }
          if (e.key === 'ArrowDown') { e.preventDefault(); (countryOptions[index + 1] || countryOptions[0]).focus({ preventScroll: true }); }
          if (e.key === 'ArrowUp') { e.preventDefault(); (countryOptions[index - 1] || countryOptions[countryOptions.length - 1]).focus({ preventScroll: true }); }
        });
      });
      document.addEventListener('click', function (e) {
        if (countryMenu.hidden) return;
        if (!countryButton.contains(e.target) && !countryMenu.contains(e.target)) closeCountryMenu();
      });
    }
    syncPhoneCountry();
  }
  document.querySelectorAll('[data-google-signup]').forEach(function (link) {
    link.addEventListener('click', function (e) {
      syncDerivedFields();
      var phoneLocal = document.getElementById('phone_local');
      var phoneHidden = document.getElementById('phone');
      var firstError = null;
      if (phoneLocal) {
        var phoneMessage = message(phoneLocal);
        show(phoneLocal, phoneMessage);
        if (phoneMessage) firstError = phoneLocal;
      }
      if (terms) {
        var termsMessage = message(terms);
        show(terms, termsMessage);
        if (termsMessage && !firstError) firstError = terms;
      }
      if (firstError) {
        e.preventDefault();
        firstError.focus();
        return;
      }
      try {
        // Resolve against the API origin: this link starts the Google flow on the server, not on this page's host.
        var url = new URL(link.getAttribute('href'), new URL(api('/'), window.location.href).href);
        if (phoneHidden) url.searchParams.set('phone', phoneHidden.value);
        url.searchParams.set('allTermsAndConditionsAgreed', 'true');
        utm.forEach(function (k) { if (params.get(k)) url.searchParams.set(k, params.get(k)); });
        link.href = url.href;
      } catch (err) {}
    });
  });
  var otpInputs = Array.prototype.slice.call(form.querySelectorAll('[name^="otp_digit_"]'));
  if (otpInputs.length) {
    function fillOtp(value) {
      String(value || '').replace(/\D/g, '').slice(0, otpInputs.length).split('').forEach(function (digit, index) {
        otpInputs[index].value = digit;
        show(otpInputs[index], '');
      });
      syncDerivedFields();
      var next = otpInputs.find(function (input) { return !input.value; });
      (next || otpInputs[otpInputs.length - 1]).focus({ preventScroll: true });
    }
    otpInputs.forEach(function (input, index) {
      input.addEventListener('input', function () {
        var digits = input.value.replace(/\D/g, '');
        if (digits.length > 1) { fillOtp(digits); return; }
        input.value = digits;
        show(input, message(input));
        syncDerivedFields();
        if (digits && otpInputs[index + 1]) otpInputs[index + 1].focus({ preventScroll: true });
      });
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Backspace' && !input.value && otpInputs[index - 1]) otpInputs[index - 1].focus({ preventScroll: true });
      });
      input.addEventListener('paste', function (e) {
        e.preventDefault();
        fillOtp((e.clipboardData || window.clipboardData).getData('text'));
      });
    });
  }
  var resendOtp = document.querySelector('[data-resend-otp]');
  if (resendOtp) {
    resendOtp.addEventListener('click', function () {
      var email = document.getElementById('email');
      if (!email || !email.value) { setAlert('Email is missing. Please go back and sign up again.'); return; }
      var left = 60; // matches the server-side cooldown
      var resendTimer;
      resendOtp.disabled = true;
      resendOtp.textContent = 'Send again in ' + left + 's';
      if (alertBox) alertBox.hidden = true;
      fetch(api('/auth/resend-otp'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.value })
      }).then(function (res) {
        if (res.ok) return;
        return res.json().catch(function () { return {}; }).then(function (body) {
          // The server refused or failed: report it and let them retry now instead of waiting out a countdown for nothing.
          clearInterval(resendTimer);
          resendOtp.disabled = false;
          resendOtp.textContent = 'Send the code again';
          setAlert(body.error || 'Could not send a new code. Please try again.');
        });
      }).catch(function () {
        clearInterval(resendTimer);
        resendOtp.disabled = false;
        resendOtp.textContent = 'Send the code again';
        setAlert('Could not send a new code. Check your connection and try again.');
      });
      resendTimer = setInterval(function () {
        left -= 1;
        if (left <= 0) {
          clearInterval(resendTimer);
          resendOtp.disabled = false;
          resendOtp.textContent = 'Send the code again';
          return;
        }
        resendOtp.textContent = 'Send again in ' + left + 's';
      }, 1000);
    });
  }
  syncDerivedFields();
  syncButton();
  window.addEventListener('pageshow', function () { busy(false); });
  form.addEventListener('submit', function (e) {
    if (btn && btn.classList.contains('is-busy')) { e.preventDefault(); return; }
    syncDerivedFields();
    var first = null;
    fields.forEach(function (input) {
      var m = message(input);
      show(input, m);
      if (m && !first) first = input;
    });
    if (first) { e.preventDefault(); first.focus(); return; }
    if (alertBox) alertBox.hidden = true;
    busy(true);
    if (kind === 'sign-up' || kind === 'sign-in' || kind === 'otp') {
      e.preventDefault();
      var requestUrl = api(form.getAttribute('action'));
      fetch(requestUrl, {
        method: form.method || 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formPayload())
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) {
          if (!res.ok) {
            var failure = new Error(body.error || body.message || 'Request failed.');
            failure.code = body.code;
            failure.status = res.status;
            failure.fields = body.fields;
            failure.requestId = body.requestId || res.headers.get('X-Request-Id');
            throw failure;
          }
          return body;
        });
      }).then(afterAuthSuccess).catch(function (err) {
        // Full diagnostics for the developer console. The values the person typed are deliberately not included.
        console.error('[eStore Factory] ' + (form.method || 'POST').toUpperCase() + ' ' + requestUrl + ' failed',
          { status: err.status || 'no response', code: err.code, message: err.message, fields: err.fields, requestId: err.requestId });
        var typed = document.getElementById('email');
        var typedEmail = typed ? encodeURIComponent(typed.value.trim()) : '';
        // Signed up but never verified: send them to the code screen instead of leaving them stuck.
        if (err.code === 'EMAIL_NOT_VERIFIED' && kind === 'sign-in') { window.location.href = '/otp-verification/?email=' + typedEmail + (params.get('service') ? '&service=' + encodeURIComponent(params.get('service')) + (params.get('state') ? '&state=' + encodeURIComponent(params.get('state')) : '') : ''); return; }
        if (err.code === 'ALREADY_VERIFIED' && kind === 'otp') { window.location.href = '/sign-in/?email=' + typedEmail; return; }
        busy(false);

        // No HTTP status means the request never got an answer: API not running, wrong apiBase in config.js, or the
        // browser blocked it (CORS). The browser's own error ("Failed to fetch") doesn't say which, so we do.
        if (!err.status) {
          setAlert('We can’t reach the server right now. Please check your connection and try again.');
          console.error('[eStore Factory] No response from ' + (window.ESF_CONFIG ? window.ESF_CONFIG.apiBase : '(same origin)') +
            '. Is the API running, and is apiBase in assets/js/config.js correct? If the Network tab shows a CORS error, the page\'s origin (' +
            window.location.origin + ') must be listed in the server\'s CORS_ORIGIN.');
          return;
        }

        // Validation problems from the server: mark the exact fields, not just a banner.
        if (err.fields) {
          var inputIds = { firstname: 'firstname', lastname: 'lastname', email: 'email', password: 'password', phone: 'phone_local', allTermsAndConditionsAgreed: 'termsCheckbox' };
          var firstBad = null;
          Object.keys(err.fields).forEach(function (name) {
            var el = inputIds[name] && document.getElementById(inputIds[name]);
            if (el) { show(el, err.fields[name]); if (!firstBad) firstBad = el; }
          });
          if (firstBad) firstBad.focus();
        }

        var text = err.message || 'Something went wrong. Please try again.';
        // Server-side faults: give them a reference they can quote, which matches a line in the server log.
        if (err.status >= 500 && err.requestId) text += ' (reference: ' + err.requestId + ')';
        setAlert(text);
      });
    }
  });

  // Forgot password: "Check your email", shown after the reset link is sent (/forgot-password/?sent=1)
  var again = document.getElementById('send-again');
  var timer = null;
  function cooldown() {
    if (!again) return;
    var left = 30;
    again.disabled = true;
    clearInterval(timer);
    again.textContent = 'Send again in ' + left + 's';
    timer = setInterval(function () {
      left -= 1;
      if (left <= 0) { clearInterval(timer); again.disabled = false; again.textContent = 'Send the link again'; return; }
      again.textContent = 'Send again in ' + left + 's';
    }, 1000);
  }
  function sentState(on) {
    var h1 = document.querySelector('h1');
    document.getElementById('ask').hidden = on;
    document.getElementById('ask-lead').hidden = on;
    document.getElementById('sent').hidden = !on;
    h1.textContent = on ? 'Check your email' : 'Reset your password';
    document.title = (on ? 'Check your email' : 'Reset your password') + ' | eStore Factory';
  }
  if (kind === 'forgot' && params.get('sent')) {
    var who = document.getElementById('sent-email');
    if (known) who.textContent = known; else who.parentNode.innerHTML = 'If there’s an account for that email, a link to set a new password is on its way. It can take a few minutes, so check your spam folder too.';
    sentState(true);
    cooldown();
  }
  if (again) again.addEventListener('click', function () {
    if (!emailInput.value) { sentState(false); emailInput.focus(); return; }
    form.submit();
  });
  var other = document.getElementById('use-other');
  if (other) other.addEventListener('click', function () {
    clearInterval(timer);
    sentState(false);
    emailInput.select();
    emailInput.focus();
  });
})();
