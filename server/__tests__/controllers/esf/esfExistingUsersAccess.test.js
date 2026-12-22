/**
 * Adopting existing SellerQI sellers is for the owner and admins.
 *
 * The linkable list is every seller who is not a client yet, with name, email and
 * phone. A member sees only the clients allocated to them and never client
 * identities, so a member may neither read that list nor adopt from it.
 */

jest.mock('../../../utils/Logger.js', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const mockGetLinkableUsers = jest.fn();
const mockLinkUsersToEsf = jest.fn();
jest.mock('../../../Services/User/esfLinkableUsers.js', () => ({
    getLinkableUsers: (...a) => mockGetLinkableUsers(...a),
    linkUsersToEsf: (...a) => mockLinkUsersToEsf(...a),
}));

const { listLinkableUsers, linkExistingUsers } = require('../../../controllers/esf/esf.js');

const OWNER = { _id: 's1', accessType: 'esfUser', esfRole: 'owner' };
const ADMIN = { _id: 's2', accessType: 'esfUser', esfRole: 'admin' };
const MEMBER = { _id: 's3', accessType: 'esfUser', esfRole: 'member', esfAllowedClients: ['c1'] };
const SUPER = { _id: 's4', accessType: 'superAdmin' };

const mockRes = () => {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
};

/** AsyncHandler does not return its promise: flush rather than await. */
const run = async (handler, req) => {
    const res = mockRes();
    handler(req, res, jest.fn());
    await new Promise((resolve) => setImmediate(resolve));
    return { status: res.status.mock.calls[0]?.[0], body: res.json.mock.calls[0]?.[0] };
};

const req = (esfUser, extra = {}) => ({
    esfUserId: esfUser._id, esfUser, esfRole: esfUser.esfRole, params: {}, query: {}, body: {}, ...extra,
});

beforeEach(() => {
    jest.clearAllMocks();
    mockGetLinkableUsers.mockResolvedValue({ users: [], total: 0 });
    mockLinkUsersToEsf.mockResolvedValue({ linked: 1, requested: 1 });
});

describe('the list of existing SellerQI sellers', () => {
    test('a member is refused and the list is never read', async () => {
        const { status } = await run(listLinkableUsers, req(MEMBER));
        expect(status).toBe(403);
        expect(mockGetLinkableUsers).not.toHaveBeenCalled();
    });

    test.each([['owner', OWNER], ['admin', ADMIN], ['super admin', SUPER]])('the %s gets it', async (_label, who) => {
        const { status } = await run(listLinkableUsers, req(who));
        expect(status).toBe(200);
        expect(mockGetLinkableUsers).toHaveBeenCalledTimes(1);
    });
});

describe('adopting existing sellers as clients', () => {
    test('a member is refused and nobody is linked', async () => {
        const { status } = await run(linkExistingUsers, req(MEMBER, { body: { userIds: ['u1'] } }));
        expect(status).toBe(403);
        expect(mockLinkUsersToEsf).not.toHaveBeenCalled();
    });

    test.each([['owner', OWNER], ['admin', ADMIN], ['super admin', SUPER]])('the %s can adopt', async (_label, who) => {
        const { status } = await run(linkExistingUsers, req(who, { body: { userIds: ['u1'] } }));
        expect(status).toBe(200);
        expect(mockLinkUsersToEsf).toHaveBeenCalledWith(['u1'], who._id);
    });
});
