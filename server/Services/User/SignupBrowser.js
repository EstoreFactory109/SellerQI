// Ties a sign-up to the browser that made it (review fix: sign-up takeover by re-registration).
//
// Registering (or registering again before the code is entered) sets an httpOnly cookie with a random value and stores
// its sha256 on the user. When the code is entered, the password chosen at sign-up is kept only if the same browser
// presents that cookie. Otherwise the email owner is still verified and signed in, but the password is replaced by an
// unusable one, so a password typed by someone else (who re-registered the address) never stays on the account.
const crypto = require('crypto');
const { getHttpsCookieOptions } = require('../../utils/cookieConfig.js');

const SIGNUP_COOKIE = 'sqi_signup';
const SIGNUP_COOKIE_MAX_AGE = 24 * 60 * 60 * 1000;

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

/** A new sign-up value: the cookie to set and the hash to store. */
const newSignupNonce = () => {
    const nonce = crypto.randomBytes(32).toString('hex');
    return { nonce, hash: sha256(nonce) };
};

const setSignupCookie = (res, nonce) => res.cookie(SIGNUP_COOKIE, nonce, { ...getHttpsCookieOptions(), maxAge: SIGNUP_COOKIE_MAX_AGE });

const clearSignupCookie = (res) => {
    const { maxAge, expires, ...options } = getHttpsCookieOptions();
    res.clearCookie(SIGNUP_COOKIE, options);
};

/** True when the request comes from the browser that made the sign-up (or the sign-up predates this check). */
const isSignupBrowser = (req, storedHash) => {
    if (!storedHash) return true;
    const presented = req.cookies?.[SIGNUP_COOKIE];
    if (!presented) return false;
    const a = Buffer.from(sha256(presented), 'hex');
    const b = Buffer.from(String(storedHash), 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

module.exports = { SIGNUP_COOKIE, newSignupNonce, setSignupCookie, clearSignupCookie, isSignupBrowser };
