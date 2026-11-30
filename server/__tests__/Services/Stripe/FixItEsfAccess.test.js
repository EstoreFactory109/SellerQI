/**
 * The "Completed" button on the Seller Central access guide.
 * Pinned: only a Fix it buyer can mark it; it is recorded once, and the team is emailed once
 * however many times it is clicked; a repeat returns the date already recorded.
 */
jest.mock('../../../Services/Email/SendFixItPurchaseEmail.js', () => ({ sendEsfAccessSharedEmail: jest.fn() }));
jest.mock('../../../models/system/FixItPurchaseModel.js', () => ({ exists: jest.fn() }));
jest.mock('../../../models/user-auth/userModel.js', () => {
  const users = new Map();
  const query = (value) => ({ select: () => query(value), lean: async () => (value ? { ...value } : null) });
  return {
    _users: users,
    findById: (id) => query(users.get(String(id)) || null),
    findOneAndUpdate: (filter, update) => {
      const user = users.get(String(filter._id));
      if (!user || user.esfAccessSharedAt != null) return query(null);
      Object.assign(user, update.$set);
      return query(user);
    },
  };
});

const UserModel = require('../../../models/user-auth/userModel.js');
const FixItPurchase = require('../../../models/system/FixItPurchaseModel.js');
const { sendEsfAccessSharedEmail } = require('../../../Services/Email/SendFixItPurchaseEmail.js');
const { isShared, markShared } = require('../../../Services/Stripe/FixItEsfAccess.js');

beforeEach(() => {
  UserModel._users.clear();
  UserModel._users.set('u1', { _id: 'u1', esfAccessSharedAt: null });
  FixItPurchase.exists.mockResolvedValue({ _id: 'p1' });
  sendEsfAccessSharedEmail.mockResolvedValue('m1');
});

it('records it once, tells the team once, and a repeat returns the same date', async () => {
  expect(await isShared('u1')).toBe(false);
  const first = await markShared('u1');
  expect(first.esfAccessSharedAt).toBeInstanceOf(Date);
  expect(FixItPurchase.exists).toHaveBeenCalledWith({ userId: 'u1', status: 'paid' });
  const again = await markShared('u1');
  expect(again.esfAccessSharedAt).toEqual(first.esfAccessSharedAt);
  expect(sendEsfAccessSharedEmail).toHaveBeenCalledTimes(1);
  expect(sendEsfAccessSharedEmail).toHaveBeenCalledWith('u1', first.esfAccessSharedAt);
  expect(await isShared('u1')).toBe(true);
});

it('only a Fix it buyer can mark it', async () => {
  FixItPurchase.exists.mockResolvedValue(null);
  await expect(markShared('u1')).rejects.toMatchObject({ statusCode: 403 });
  expect(UserModel._users.get('u1').esfAccessSharedAt).toBeNull();
  expect(sendEsfAccessSharedEmail).not.toHaveBeenCalled();
});

it('a failing email never fails the click', async () => {
  sendEsfAccessSharedEmail.mockRejectedValue(new Error('SES down'));
  await expect(markShared('u1')).resolves.toMatchObject({ esfAccessSharedAt: expect.any(Date) });
});
