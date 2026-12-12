const crypto = require('crypto');

// A 5-digit sign-up code (the React and eStore Factory OTP screens both take 5 digits), from a secure random source.
const generateOTP = () => String(crypto.randomInt(10000, 100000));

// Codes are stored hashed: a copy of the database never shows a usable code.
const hashOTP = (otp) => crypto.createHash('sha256').update(String(otp).trim()).digest('hex');

module.exports = { generateOTP, hashOTP };
