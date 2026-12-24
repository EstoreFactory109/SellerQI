/**
 * Plain-language answers for the sign-up and profile forms.
 *
 * A save that the database refuses used to reach the user as "Internal server error in registering user", whatever the
 * reason. The usual reason is a phone number that is already on another account (users.phone carries a unique index,
 * see models/user-auth/userModel.js), which the user can fix in seconds once they are told. The technical error still
 * goes to the log; the user gets one of the sentences below.
 */
const UserModel = require('../../models/user-auth/userModel.js');

const SIGNUP_MESSAGES = Object.freeze({
    // Sign-up: the number belongs to an account that may well be the user's own.
    phoneTaken: 'This phone number is already linked to another account. Sign in to that account, or use a different number.',
    // Profile, phone modal, agency client: the user is already signed in, so only a different number helps.
    phoneTakenElsewhere: 'This phone number is already linked to another account. Please use a different number.',
    emailTaken: 'An account with this email already exists. Sign in instead, or reset your password.',
    emailTakenElsewhere: 'An account with this email already exists. Please use a different email.',
    notRealPhone: 'Please enter a real phone number.',
    signupFailed: "We couldn't create your account right now. Please try again in a few minutes.",
    googleSignupFailed: "We couldn't create your account with Google right now. Please try again in a few minutes.",
    codeNotSent: "We couldn't send your verification code right now. Please try again in a few minutes.",
    saveFailed: "We couldn't save your changes right now. Please try again in a few minutes.",
});

/**
 * True for an obvious stand-in instead of a phone number: the last 8 digits all the same (0000000000, +1 1111111111).
 * These are typed to get past a required field, and the first such sign-up keeps the number, so every later one is
 * refused. Country codes vary in length, so the end of the number is checked. Counting runs (1234567890, 9876543210)
 * are left alone: some are real numbers somewhere.
 */
const isPlaceholderPhone = (value) => {
    const digits = String(value || '').replace(/\D/g, '');
    return digits.length >= 8 && /^(\d)\1{7}$/.test(digits.slice(-8));
};

/** Whether `phone` (as stored: "+" and digits) is already on an account other than `exceptUserId`. */
const phoneBelongsToAnother = async (phone, exceptUserId = null) => {
    if (!phone) return false;
    const filter = { phone };
    if (exceptUserId) filter._id = { $ne: exceptUserId };
    return Boolean(await UserModel.exists(filter));
};

/** Whether `email` is already the login address of an account other than `exceptUserId`. */
const emailBelongsToAnother = async (email, exceptUserId = null) => {
    if (!email) return false;
    const filter = { email: String(email).trim().toLowerCase() };
    if (exceptUserId) filter._id = { $ne: exceptUserId };
    return Boolean(await UserModel.exists(filter));
};

// The field a duplicate-key error is about: keyPattern on current drivers, the index name in the message otherwise.
const duplicateField = (error) => {
    const key = Object.keys(error.keyPattern || error.keyValue || {})[0];
    if (key) return key;
    const match = /index: ([A-Za-z0-9_.]+?)_1\b/.exec(String(error.message || ''));
    return match ? match[1] : '';
};

/**
 * The plain-language answer for a failed save, or null when the reason is not one the user can act on (the caller then
 * answers with its own "try again in a few minutes"). `signedIn` picks the wording for someone who already has an
 * account open (profile, phone modal, agency adding a client) over the sign-up wording.
 */
const describeSaveError = (error, { signedIn = false } = {}) => {
    if (!error) return null;
    if (error.code === 11000 || error.code === 11001) {
        const field = duplicateField(error);
        if (field === 'phone') return { status: 409, message: signedIn ? SIGNUP_MESSAGES.phoneTakenElsewhere : SIGNUP_MESSAGES.phoneTaken };
        if (field === 'email') return { status: 409, message: signedIn ? SIGNUP_MESSAGES.emailTakenElsewhere : SIGNUP_MESSAGES.emailTaken };
        return null;
    }
    if (error.name === 'ValidationError' && error.errors) {
        // The schema's own messages are written for users ("First name must not exceed 50 characters"); Mongoose's
        // defaults ("Path `x` is required.", cast errors) are not, and are left to the generic answer.
        const first = Object.values(error.errors).find((e) => e && e.kind !== 'ObjectId' && e.name !== 'CastError');
        if (first && first.message && !/Path `/.test(first.message)) return { status: 400, message: first.message };
    }
    return null;
};

module.exports = {
    SIGNUP_MESSAGES,
    isPlaceholderPhone,
    phoneBelongsToAnother,
    emailBelongsToAnother,
    describeSaveError,
};
