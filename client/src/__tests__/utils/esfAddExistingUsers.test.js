import { describe, it, expect } from 'vitest';
import { canAddExistingUsers } from '../../utils/esfActivityAccess.js';

// The "Existing users" tab lists every SellerQI seller who is not a client yet, with
// contact details. Only the owner, admins and platform super admins see it.
describe('canAddExistingUsers', () => {
  it.each([
    ['owner', { esfRole: 'owner' }],
    ['owner by flag', { isOwner: true, esfRole: 'member' }],
    ['admin', { esfRole: 'admin' }],
    ['super admin', { accessType: 'superAdmin' }],
  ])('shows it to the %s', (_label, user) => {
    expect(canAddExistingUsers(user)).toBe(true);
  });

  it.each([
    ['member', { esfRole: 'member' }],
    ['no role', {}],
    ['nobody signed in', null],
  ])('hides it from %s', (_label, user) => {
    expect(canAddExistingUsers(user)).toBe(false);
  });
});
