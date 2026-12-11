/* Keeps a page private to signed-in users.
   Load in <head> (so the page is hidden before it paints) AND after config.js (see service-selection). It asks the API who is
   signed in (renewing an expired session once, like the other pages), then either shows the page or sends the person to sign-in.
   This is a convenience for honest users: the real protection is that every API call checks the session on the server. */
(function () {
  // Local UI review without an API: /service-selection/?preview=admin (localhost only; the pages then use demo data).
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /[?&]preview=(admin|user)/.test(location.search)) return;
  var root = document.documentElement;
  var hidden = root.style.visibility;
  root.style.visibility = 'hidden';

  function reveal() { root.style.visibility = hidden; }
  function apiUrl(path) { return window.ESF_CONFIG ? window.ESF_CONFIG.apiUrl(path) : path; }
  function toSignIn() { window.location.href = '/sign-in/?session=expired'; }

  function me() { return fetch(apiUrl('/auth/me'), { credentials: 'include' }); }

  function check() {
    // A hung API must not leave a blank page forever: after 8s show the page (API calls on it still need a valid session).
    var timer = setTimeout(reveal, 8000);
    Promise.resolve().then(me).then(function (res) {
      if (res.status !== 401) return res;
      return fetch(apiUrl('/auth/refresh'), { method: 'POST', credentials: 'include' }).then(function (refreshed) {
        return refreshed.ok ? me() : refreshed;
      });
    }).then(function (res) {
      clearTimeout(timer);
      if (res.status === 401) { toSignIn(); return; } // stays hidden while the browser navigates
      reveal();
    }).catch(function (err) {
      // No HTTP answer at all (API down / wrong apiBase): not the same as "signed out", so don't bounce the person.
      clearTimeout(timer);
      console.error('[eStore Factory] Could not check your session', err);
      reveal();
    });
  }

  // config.js (the API address) runs at the end of <body>, before DOMContentLoaded.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check); else check();
})();
