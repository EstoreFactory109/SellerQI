// The launch route takes a seller's session, or, when there is none, the admin's own session (SuperAdminToken):
// the admin page opens the apps' admin sides with the admin session alone.
jest.mock('../../../middlewares/Auth/auth.js', () => jest.fn((req, res, next) => { req.userId = 'seller-1'; next(); }));
jest.mock('../../../middlewares/Auth/superAdminAuth.js', () => jest.fn((req, res, next) => {
    if (req.cookies.SuperAdminToken !== 'good') return res.status(403).json({ message: 'SuperAdmin access required' });
    req.SuperAdminId = 'admin-1';
    return next();
}));
jest.mock('../../../controllers/platform/AppsController.js', () => ({ launch: jest.fn((req, res) => res.json({ userId: req.userId })), status: jest.fn(), dashboardAccess: jest.fn(), acceptDashboardAccess: jest.fn() }));

const assert = require('assert/strict');
const auth = require('../../../middlewares/Auth/auth.js');
const superAdminAuth = require('../../../middlewares/Auth/superAdminAuth.js');
const router = require('../../../routes/apps.routes.js');

const launchGuard = router.stack.find((layer) => layer.route?.path === '/:app/launch' && layer.route.methods.post).route.stack[0].handle;
const call = (cookies) => new Promise((resolve) => {
    const res = { statusCode: 200 };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; resolve(res); return res; };
    launchGuard({ cookies }, res, () => resolve({ statusCode: 'next', userId: undefined, req: true }));
});

describe('launch route sign-in check', () => {
    beforeEach(() => {
        auth.mockImplementation((req, res, next) => { req.userId = 'seller-1'; next(); });
        superAdminAuth.mockImplementation((req, res, next) => {
            if (req.cookies.SuperAdminToken !== 'good') return res.status(403).json({ message: 'SuperAdmin access required' });
            req.SuperAdminId = 'admin-1';
            return next();
        });
    });

    it('uses the seller check when the seller cookie is there', async () => {
        const req = { cookies: { IBEXAccessToken: 'x', SuperAdminToken: 'good' } };
        await new Promise((resolve) => launchGuard(req, {}, resolve));
        assert.equal(req.userId, 'seller-1');
        expect(superAdminAuth).not.toHaveBeenCalled();
    });

    it('signs the admin in from SuperAdminToken alone', async () => {
        const req = { cookies: { SuperAdminToken: 'good' } };
        await new Promise((resolve) => launchGuard(req, {}, resolve));
        assert.equal(req.userId, 'admin-1');
        expect(auth).not.toHaveBeenCalled();
    });

    it('refuses a SuperAdminToken that is not a super admin', async () => {
        const res = await call({ SuperAdminToken: 'seller-token' });
        assert.equal(res.statusCode, 403);
    });

    it('leaves no cookie at all to the seller check (its 401)', async () => {
        const req = { cookies: {} };
        await new Promise((resolve) => launchGuard(req, {}, resolve));
        expect(auth).toHaveBeenCalled();
    });
});
