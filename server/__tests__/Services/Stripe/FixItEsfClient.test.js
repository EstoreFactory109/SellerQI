/**
 * Buying any Fix it package makes the buyer an ESF client, for good.
 * Pinned: buying makes a normal seller an ESF client (marked as made by Fix it) and always
 * records the history; a seller staff already added is left as they are; nothing releases them.
 */
const mockUsers = new Map();
jest.mock('../../../models/user-auth/userModel.js', () => ({
  updateOne: async (filter, update) => {
    const u = mockUsers.get(filter._id);
    const ok = u && Object.entries(filter).every(([k, v]) => k === '_id' || (v && typeof v === 'object' && '$ne' in v ? u[k] !== v.$ne : u[k] === v));
    if (ok) Object.assign(u, update.$set);
    return { modifiedCount: ok ? 1 : 0 };
  },
}));
const FixItEsfClient = require('../../../Services/Stripe/FixItEsfClient.js');

beforeEach(() => { mockUsers.clear(); });

it('buying makes a normal seller an ESF client, marked as made by Fix it', async () => {
  mockUsers.set('u1', { isEsfClient: false });
  expect(await FixItEsfClient.enroll('u1')).toBe(true);
  expect(mockUsers.get('u1')).toMatchObject({ isEsfClient: true, esfViaFixIt: true, fixItHistory: true, esfAddedBy: null });
  expect(await FixItEsfClient.enroll('u1')).toBe(false); // a second purchase changes nothing
  expect(mockUsers.get('u1').isEsfClient).toBe(true);
});

it('a seller staff already added stays as they are', async () => {
  mockUsers.set('u2', { isEsfClient: true, esfAddedBy: 'staff1' });
  expect(await FixItEsfClient.enroll('u2')).toBe(false);
  expect(mockUsers.get('u2')).toMatchObject({ isEsfClient: true, esfAddedBy: 'staff1', fixItHistory: true });
  expect(mockUsers.get('u2').esfViaFixIt).toBeUndefined();
});

it('there is no automatic release: ESF client status is permanent', () => {
  expect(FixItEsfClient.release).toBeUndefined();
});
