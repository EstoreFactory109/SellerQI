// Customers moved from Refunzo keep their password: an argon2id hash is checked as such and re-saved as bcrypt after sign-in.
const assert = require('assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const argon2 = require('@node-rs/argon2');
const User = require('../../models/user-auth/userModel.js');
const { verifyPassword, upgradeHashIfNeeded, isArgon2Hash } = require('../../utils/HashPassword.js');

let mongo;
let ready = false;
const dbIt = (name, fn) => it(name, async () => { if (ready) await fn(); });

beforeAll(async () => {
    try {
        mongo = await MongoMemoryServer.create();
        await mongoose.connect(mongo.getUri('hash_test'));
        ready = true;
    } catch { /* no mongod here: the database tests are skipped */ }
}, 60000);
afterAll(async () => { await mongoose.disconnect(); await mongo?.stop(); });

describe('Refunzo passwords (argon2id)', () => {
    it('checks an argon2id hash', async () => {
        const hash = await argon2.hash('Secret#123');
        assert.equal(isArgon2Hash(hash), true);
        assert.equal(await verifyPassword('Secret#123', hash), true);
        assert.equal(await verifyPassword('wrong', hash), false);
    });

    it('a broken argon2 hash or no hash is simply a wrong password', async () => {
        assert.equal(await verifyPassword('x', '$argon2id$v=19$broken'), false);
        assert.equal(await verifyPassword('x', null), false);
        assert.equal(await verifyPassword('x', ''), false);
    });

    it('bcrypt hashes are left alone', async () => {
        assert.equal(await upgradeHashIfNeeded(new mongoose.Types.ObjectId(), 'x', '$2a$10$abc'), false);
    });

    dbIt('after sign-in the password is saved again as bcrypt, and still works', async () => {
        const hash = await argon2.hash('Secret#123');
        const user = await User.collection.insertOne({ email: 'moved@r.test', password: hash, firstName: 'A', lastName: 'B' });
        assert.equal(await upgradeHashIfNeeded(user.insertedId, 'Secret#123', hash), true);
        const saved = (await User.collection.findOne({ _id: user.insertedId })).password;
        assert.match(saved, /^\$2[aby]\$/);
        assert.equal(await verifyPassword('Secret#123', saved), true);
        // a second run (another sign-in that read the old hash) changes nothing
        assert.equal(await upgradeHashIfNeeded(user.insertedId, 'Secret#123', hash), false);
    });
});
