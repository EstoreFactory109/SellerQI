/**
 * Between the dashboard (SellerQI's React app) and the eStore Factory session. Pinned: the hand-off starts a new SellerQI
 * session from the eStore Factory one and lands on the dashboard (or the unfinished step; admins on the admin side); sign-out
 * from the dashboard ends both sessions; SellerQI's own sign-out leaves the "signed out" marker the dashboard reads.
 */
require('./setup.js');
const assert = require('assert/strict');

const mockSeen = { started: [], ended: 0, revoked: [] };
const mockPeople = { u1: { id: 'u1', sellerqiUserId: 'sq1', role: 'user' }, a1: { id: 'a1', sellerqiUserId: 'sq2', role: 'admin' } };
let mockLanding = 'https://dashboard.example.com';
jest.mock('../../esf/repositories/userRepository.js', () => ({ UserRepository: class { async findById(id) { return mockPeople[id]; } } }));
jest.mock('../../esf/auth/sellerqiSession.js', () => ({
    startSellerqiSession: async (_res, user) => { mockSeen.started.push(user.id); },
    endSellerqiSession: async () => { mockSeen.ended += 1; },
    SIGNED_OUT_MARKER: 'sqi_signed_out'
}));
jest.mock('../../esf/services/landing.js', () => ({ landingPath: async () => mockLanding }));
jest.mock('../../esf/services/authService.js', () => ({ AuthService: class { async logout(token) { mockSeen.revoked.push(token); return { ok: true }; } } }));

const { AuthController } = require('../../esf/controllers/authController.js');

const response = () => {
    const res = { cleared: [], redirect(url) { this.url = url; }, clearCookie(name) { this.cleared.push(name); }, cookie() { return this; } };
    return res;
};

describe('the dashboard hand-off', () => {
    beforeEach(() => { mockSeen.started = []; mockSeen.ended = 0; mockSeen.revoked = []; });
    const controller = new AuthController();

    it('starts a SellerQI session from the eStore Factory one and goes to the dashboard', async () => {
        const res = response();
        await controller.dashboard({ userId: 'u1' }, res);
        assert.deepEqual(mockSeen.started, ['u1']);
        assert.equal(res.url, 'https://dashboard.example.com/');
    });
    it('goes to the unfinished onboarding step instead, and admins to the admin side', async () => {
        mockLanding = '/connect-accounts/';
        const res = response();
        await controller.dashboard({ userId: 'u1' }, res);
        assert.equal(res.url, 'http://localhost:5500/connect-accounts/');
        mockLanding = 'https://dashboard.example.com';
        const admin = response();
        await controller.dashboard({ userId: 'a1' }, admin);
        assert.equal(admin.url, 'https://dashboard.example.com/manage-accounts');
    });
    it('someone who no longer exists is sent to sign in, with no session started', async () => {
        const res = response();
        await controller.dashboard({ userId: 'gone' }, res);
        assert.deepEqual(mockSeen.started, []);
        assert.match(res.url, /\/sign-in\//);
    });
    it('signing out from the dashboard ends the eStore Factory session and SellerQI\'s, then sign-in', async () => {
        const res = response();
        await controller.signOut({ cookies: { esf_rt: 'rt-1' } }, res);
        assert.deepEqual(mockSeen.revoked, ['rt-1']);
        assert.equal(mockSeen.ended, 1);
        assert.equal(res.url, 'http://localhost:5500/sign-in/');
        assert.ok(res.cleared.includes('esf_at') && res.cleared.includes('esf_rt'));
    });
});
