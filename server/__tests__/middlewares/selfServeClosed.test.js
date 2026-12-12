/**
 * ESF_SELF_SERVE_CLOSED: new sign-ups and new purchases go to eStore Factory; eStore Factory people
 * (User.sfUserId) still buy Fix it packages here; nothing changes while the switch is off.
 */

const mockFindById = jest.fn();
jest.mock('../../models/user-auth/userModel.js', () => ({ findById: (...a) => mockFindById(...a) }));
const userWith = (doc) => ({ select: () => ({ lean: async () => doc }) });

const { selfServeClosed, selfServeClosedUnlessEsf } = require('../../middlewares/Auth/selfServeClosed.js');

const mockRes = () => {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
};

const run = async (mw, req = { userId: 'u1' }) => {
    const res = mockRes();
    const next = jest.fn();
    await mw(req, res, next);
    return { status: res.status.mock.calls[0]?.[0], body: res.json.mock.calls[0]?.[0], next };
};

const saved = { ...process.env };
afterEach(() => {
    process.env = { ...saved };
    jest.clearAllMocks();
});

describe('self-serve switch', () => {
    test('off: every route works as before', async () => {
        delete process.env.ESF_SELF_SERVE_CLOSED;
        expect((await run(selfServeClosed('signup'))).next).toHaveBeenCalled();
        expect((await run(selfServeClosedUnlessEsf('purchase'))).next).toHaveBeenCalled();
        expect(mockFindById).not.toHaveBeenCalled();
    });

    test('on: a new sign-up is sent to eStore Factory', async () => {
        process.env.ESF_SELF_SERVE_CLOSED = 'true';
        process.env.ESF_PAGES_ORIGIN = 'https://www.example.com/';
        const { status, body, next } = await run(selfServeClosed('signup'));
        expect(next).not.toHaveBeenCalled();
        expect(status).toBe(403);
        expect(body.data).toEqual({ code: 'SELF_SERVE_CLOSED', url: 'https://www.example.com/sign-up/' });
    });

    test('on: a Fix it purchase goes ahead only for an account eStore Factory bills', async () => {
        process.env.ESF_SELF_SERVE_CLOSED = 'true';
        process.env.ESF_PAGES_ORIGIN = 'https://www.example.com';
        mockFindById.mockReturnValueOnce(userWith({ sfUserId: 'esf-u1' }));
        expect((await run(selfServeClosedUnlessEsf('purchase'))).next).toHaveBeenCalled();

        mockFindById.mockReturnValueOnce(userWith({}));
        const direct = await run(selfServeClosedUnlessEsf('purchase'));
        expect(direct.next).not.toHaveBeenCalled();
        expect(direct.status).toBe(403);
        expect(direct.body.data).toEqual({ code: 'SELF_SERVE_CLOSED', url: 'https://www.example.com/account/' });
    });

    test('on: a lookup error is passed on, not let through', async () => {
        process.env.ESF_SELF_SERVE_CLOSED = 'true';
        mockFindById.mockReturnValueOnce({ select: () => ({ lean: async () => { throw new Error('db down'); } }) });
        const { next, status } = await run(selfServeClosedUnlessEsf('purchase'));
        expect(next).toHaveBeenCalledWith(expect.any(Error));
        expect(status).toBeUndefined();
    });
});
