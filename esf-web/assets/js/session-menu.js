/* Small "Account" menu with Sign out, for pages that need a signed-in user.
   Quiet on purpose (small muted text in the corner), but a real, labelled, keyboard-reachable control:
   people on shared computers must always be able to end their session.
   Add to a private page with:  <script src="/assets/js/session-menu.js"></script>  (after config.js) */
(function () {
  if (document.getElementById('account-menu')) return;

  function apiUrl(path) { return window.ESF_CONFIG ? window.ESF_CONFIG.apiUrl(path) : path; }

  var root = document.createElement('div');
  root.className = 'acct';
  root.id = 'account-menu';
  root.innerHTML =
    '<button type="button" class="acct-btn" id="account-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="account-list">Account <span aria-hidden="true">▴</span></button>' +
    '<div class="acct-menu" id="account-list" role="menu" aria-labelledby="account-btn" hidden>' +
      '<div class="acct-who" id="account-who" hidden></div>' +
      '<button type="button" class="acct-item" role="menuitem" id="account-signout">Sign out</button>' +
      '<div class="acct-err" id="account-err" role="alert" hidden></div>' +
    '</div>';
  document.body.appendChild(root);

  var button = document.getElementById('account-btn');
  var menu = document.getElementById('account-list');
  var who = document.getElementById('account-who');
  var signOut = document.getElementById('account-signout');
  var errorBox = document.getElementById('account-err');
  var loadedWho = false;

  function setOpen(open) {
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) {
      errorBox.hidden = true;
      signOut.focus();
      loadWho();
    }
  }

  // Shows which account this browser is signed in as (useful on a shared computer). Failure is not an error: it just stays hidden.
  function loadWho() {
    if (loadedWho) return;
    loadedWho = true;
    fetch(apiUrl('/auth/me'), { credentials: 'include' }).then(function (res) {
      return res.ok ? res.json() : null;
    }).then(function (body) {
      if (body && body.user && body.user.email) {
        who.textContent = 'Signed in as ' + body.user.email; // textContent: never innerHTML for server data
        who.hidden = false;
      }
    }).catch(function () { loadedWho = false; });
  }

  function goToSignIn() { window.location.href = '/sign-in/'; }

  function doSignOut() {
    signOut.disabled = true;
    signOut.textContent = 'Signing out…';
    errorBox.hidden = true;
    fetch(apiUrl('/auth/logout'), { method: 'POST', credentials: 'include' }).then(function (res) {
      // 200 = session ended. 401 = there was no session anyway. Either way the person is signed out.
      if (res.ok || res.status === 401) { goToSignIn(); return; }
      throw new Error('status ' + res.status);
    }).catch(function (err) {
      // Do NOT pretend it worked: if the server didn't confirm, the session may still be alive.
      console.error('[eStore Factory] Sign out failed', err);
      signOut.disabled = false;
      signOut.textContent = 'Sign out';
      errorBox.textContent = 'Could not sign out. Check your connection and try again.';
      errorBox.hidden = false;
    });
  }

  button.addEventListener('click', function () { setOpen(menu.hidden); });
  signOut.addEventListener('click', doSignOut);
  document.addEventListener('click', function (e) {
    if (!menu.hidden && !root.contains(e.target)) setOpen(false);
  });
  root.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !menu.hidden) { setOpen(false); button.focus(); }
  });
})();
