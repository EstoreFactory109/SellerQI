const bcrypt = require('bcryptjs');
const SALT_ROUNDS = 12;
let dummyHash;
class PasswordService {
    async hash(password) {
        return bcrypt.hash(password, SALT_ROUNDS);
    }
    async verify(password, hash) {
        return bcrypt.compare(password, hash);
    }
    // Burn the same CPU time as a real check so "no such user" isn't distinguishable from "wrong password" by timing.
    async verifyDummy(password) {
        dummyHash ??= bcrypt.hash('timing-equalizer', SALT_ROUNDS);
        await bcrypt.compare(password, await dummyHash);
    }
}

module.exports = { PasswordService };
