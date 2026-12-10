/**
 * Name and email for the Support form, taken from the signed-in user so a seller does not retype what the app
 * already has. Returns empty strings when there is no user (the form stays blank and editable).
 * @param {{firstName?: string, lastName?: string, email?: string}|null|undefined} user
 * @returns {{name: string, email: string}}
 */
export function supportPrefill(user) {
  const name = [user?.firstName, user?.lastName]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' ');
  return { name, email: String(user?.email || '').trim() };
}

/** Open the chat bubble (Tawk) if it has loaded; false when it has not (blocked or still loading). */
export function openChat() {
  const api = typeof window !== 'undefined' ? window.Tawk_API : null;
  if (api && typeof api.maximize === 'function') {
    api.maximize();
    return true;
  }
  return false;
}
