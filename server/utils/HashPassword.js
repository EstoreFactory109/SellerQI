const bcrypt = require('bcryptjs');
const logger = require('./Logger.js');

// Customers moved from Refunzo keep their Refunzo password: it arrives as an argon2id hash. It is checked as such and,
// after the first successful sign-in, saved again in SellerQI's own format (bcrypt).
const ARGON2_PREFIX = '$argon2';
const isArgon2Hash = (hash) => typeof hash === 'string' && hash.startsWith(ARGON2_PREFIX);

const hashPassword = async (password) => {
    const saltRounds = 10;
    const generateSalt = await bcrypt.genSalt(saltRounds);
    return bcrypt.hash(password, generateSalt);
};

const verifyPassword = async (password, hashedPassword) => {
    if (!hashedPassword || typeof password !== 'string') return false;
    if (isArgon2Hash(hashedPassword)) {
        try {
            return await require('@node-rs/argon2').verify(hashedPassword, password);
        } catch (error) {
            logger.warn(`argon2 password check failed: ${error.message}`);
            return false;
        }
    }
    return bcrypt.compare(password, hashedPassword);
};

/**
 * After a successful sign-in with a password stored in another product's format: save it as bcrypt.
 * Never throws (the person is already signed in); only replaces the exact hash that was checked.
 */
const upgradeHashIfNeeded = async (userId, password, hashedPassword) => {
    if (!isArgon2Hash(hashedPassword)) return false;
    try {
        const User = require('../models/user-auth/userModel.js');
        const res = await User.updateOne({ _id: userId, password: hashedPassword }, { $set: { password: await hashPassword(password) } });
        return res.modifiedCount === 1;
    } catch (error) {
        logger.warn(`Could not re-save the password of ${userId}: ${error.message}`);
        return false;
    }
};

module.exports = { hashPassword, verifyPassword, upgradeHashIfNeeded, isArgon2Hash };
