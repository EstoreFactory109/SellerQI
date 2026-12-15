// Opening an app's admin from the eStore Factory admin page hands the admin a fresh 15-minute sign-in cookie (esf_at),
// so the app's sign-in never meets an expired one. A seller's launch is unchanged.
jest.mock('../../../Services/Platform/PlatformToken.js', () => ({ setPlatformCookie: jest.fn(async () => true) }));

const assert = require('assert/strict');
const { setPlatformCookie } = require('../../../Services/Platform/PlatformToken.js');
const { launch, launcher } = require('../../../controllers/platform/AppsController.js');

const call = (req) => new Promise((resolve, reject) => {
    const res = { statusCode: 200 };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; resolve(res); return res; };
    launch({ params: { app: 'bidbison' }, body: {}, ...req }, res, (err) => (err ? reject(err) : resolve(res)));
});

describe('admin launch renews the app sign-in cookie', () => {
    beforeEach(() => { setPlatformCookie.mockImplementation(async () => true); });

    it('sets esf_at for an admin launch that gives a url', async () => {
        jest.spyOn(launcher, 'launch').mockResolvedValue({ url: 'https://advertising.estorefactory.com/manage-user' });
        const res = await call({ userId: 'admin-1', body: { admin: true } });
        assert.equal(res.statusCode, 200);
        expect(setPlatformCookie).toHaveBeenCalledWith(expect.anything(), 'admin-1');
    });

    it('leaves a seller launch alone', async () => {
        jest.spyOn(launcher, 'launch').mockResolvedValue({ url: 'https://advertising.estorefactory.com/' });
        await call({ userId: 'seller-1', body: {} });
        expect(setPlatformCookie).not.toHaveBeenCalled();
    });

    it('sets nothing when the admin launch is refused', async () => {
        jest.spyOn(launcher, 'launch').mockRejectedValue(Object.assign(new Error('Admin access required.'), { statusCode: 403 }));
        const res = await call({ userId: 'seller-1', body: { admin: true } });
        assert.equal(res.statusCode, 403);
        expect(setPlatformCookie).not.toHaveBeenCalled();
    });
});
