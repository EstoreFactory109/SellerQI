/* Forgot password: email -> 6-digit code + new password, against the API (/auth/forgot-password, /auth/reset-password). */
(function () {
  var params = new URLSearchParams(location.search);
  var $ = function (id) { return document.getElementById(id); };
  function api(path) { return window.ESF_CONFIG ? window.ESF_CONFIG.apiUrl(path) : path; }

  var ask = $('ask-form'), reset = $('reset-form'), alertBox = $('form-alert'), alertText = $('form-alert-text');
  var email = $('email'), code = $('code'), pw = $('new-password'), confirmPw = $('confirm-password');
  var timer = null;

  if (params.get('email')) email.value = params.get('email');

  // Keep the visitor's source / requested app on links between the account screens.
  document.querySelectorAll('a.js-carry').forEach(function (a) {
    var url = new URL(a.getAttribute('href'), location.href);
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'service'].forEach(function (k) { if (params.get(k)) url.searchParams.set(k, params.get(k)); });
    a.href = url.pathname + url.search;
  });

  document.querySelectorAll('.toggle').forEach(function (btn) {
    var input = $(btn.getAttribute('aria-controls'));
    btn.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
  });

  function fieldError(input, text) {
    var el = $(input.id + '-err');
    el.textContent = text || ''; el.hidden = !text;
    input.setAttribute('aria-invalid', text ? 'true' : 'false');
    return !text;
  }
  function setAlert(text) { alertText.textContent = text || ''; alertBox.hidden = !text; }
  function busy(form, on) {
    var b = form.querySelector('button[type="submit"]');
    b.disabled = on; b.classList.toggle('is-busy', on);
    b.querySelector('.label').textContent = on ? b.getAttribute('data-busy') : b.getAttribute('data-label');
  }
  document.querySelectorAll('button[type="submit"]').forEach(function (b) { b.setAttribute('data-label', b.querySelector('.label').textContent); });

  function post(path, body) {
    return fetch(api(path), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) { var e = new Error(data.error || data.message || 'Request failed.'); e.status = res.status; e.fields = data.fields; throw e; }
          return data;
        });
      });
  }

  function cooldown(seconds) {
    var again = $('send-again'), left = seconds;
    clearInterval(timer);
    again.disabled = true; again.textContent = 'Send again in ' + left + 's';
    timer = setInterval(function () {
      left -= 1;
      if (left <= 0) { clearInterval(timer); again.disabled = false; again.textContent = 'Send the code again'; return; }
      again.textContent = 'Send again in ' + left + 's';
    }, 1000);
  }

  function showStep(two) {
    ask.hidden = two; reset.hidden = !two;
    $('title').textContent = two ? 'Check your email' : 'Reset your password';
    $('lead').textContent = two ? '' : 'Enter the email you signed up with and we’ll send you a 6-digit code.';
    $('lead').hidden = two;
    document.title = (two ? 'Check your email' : 'Reset your password') + ' | eStore Factory';
    setAlert('');
    (two ? code : email).focus();
  }

  function sendCode() {
    var value = email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) { fieldError(email, 'Enter a valid email address.'); email.focus(); return Promise.resolve(false); }
    fieldError(email, '');
    busy(ask, true);
    return post('/auth/forgot-password', { email: value }).then(function () {
      busy(ask, false);
      $('sent-note').textContent = 'If there’s an account for ' + value + ', a 6-digit code is on its way. It expires in 10 minutes. Check your spam folder too.';
      showStep(true); cooldown(60);
      return true;
    }).catch(function (err) {
      busy(ask, false);
      setAlert(err.status ? err.message : 'We can’t reach the server right now. Please check your connection and try again.');
      return false;
    });
  }

  ask.addEventListener('submit', function (e) { e.preventDefault(); sendCode(); });
  $('send-again').addEventListener('click', function () { sendCode(); });
  $('use-other').addEventListener('click', function () { clearInterval(timer); showStep(false); email.select(); });
  code.addEventListener('input', function () { code.value = code.value.replace(/\D/g, '').slice(0, 6); });

  reset.addEventListener('submit', function (e) {
    e.preventDefault();
    var ok = fieldError(code, /^\d{6}$/.test(code.value) ? '' : 'Enter the 6-digit code.');
    ok = fieldError(pw, pw.value.length >= 8 ? '' : 'Use at least 8 characters.') && ok;
    ok = fieldError(confirmPw, confirmPw.value === pw.value ? '' : 'The passwords do not match.') && ok;
    if (!ok) { (reset.querySelector('[aria-invalid="true"]') || code).focus(); return; }
    setAlert(''); busy(reset, true);
    post('/auth/reset-password', { email: email.value.trim(), code: code.value, newPassword: pw.value }).then(function () {
      var url = new URL('/sign-in/', location.href);
      url.searchParams.set('reset', '1'); url.searchParams.set('email', email.value.trim());
      if (params.get('service')) url.searchParams.set('service', params.get('service'));
      location.href = url.pathname + url.search;
    }).catch(function (err) {
      busy(reset, false);
      if (err.fields && err.fields.newPassword) fieldError(pw, err.fields.newPassword);
      setAlert(err.status ? err.message : 'We can’t reach the server right now. Please check your connection and try again.');
    });
  });
})();
