// The routes file is loaded by no other test, so a handler used there but not imported only showed up as a crash on start
// (16 Dec: leaveClient). Loading it here catches that.
// Its SMTP check at load needs a real mail server; the routes only need it to be importable.
jest.mock('../../Services/Email/SendOtp.js', () => new Proxy({}, { get: (_t, key) => (key === '__esModule' ? false : jest.fn()) }));

describe('user routes', () => {
    it('load, and every route has a handler (including POST /leave-client)', () => {
        const router = require('../../routes/user.routes.js');
        const routes = router.stack.filter((l) => l.route).map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`);
        expect(routes).toContain('post /leave-client');
        for (const l of router.stack.filter((x) => x.route)) for (const s of l.route.stack) expect(typeof s.handle).toBe('function');
    });
});
