const { randomInt } = require('crypto');
const { PasswordService } = require('./passwordService.js');
const OTP_TTL_MINUTES = 10;
class OtpService {
    constructor(passwordService = new PasswordService()) {
        this.passwordService = passwordService;
    }
    generate() {
        return String(randomInt(100000, 1000000));
    }
    expiresAt() {
        return new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000);
    }
    hash(otp) {
        return this.passwordService.hash(otp);
    }
    verify(otp, hash) {
        return this.passwordService.verify(otp, hash);
    }
}

module.exports = { OTP_TTL_MINUTES, OtpService };
