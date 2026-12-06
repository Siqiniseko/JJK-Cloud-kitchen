'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/admin/rules');

test('partner lifecycle allows only forward/valid transitions', () => {
  assert.ok(rules.canTransitionPartner('APPLIED', 'UNDER_REVIEW'));
  assert.ok(rules.canTransitionPartner('UNDER_REVIEW', 'APPROVED'));
  assert.ok(rules.canTransitionPartner('APPROVED', 'ACTIVE'));
  assert.ok(rules.canTransitionPartner('ACTIVE', 'SUSPENDED'));
  assert.ok(rules.canTransitionPartner('SUSPENDED', 'ACTIVE'));
  assert.ok(rules.canTransitionPartner('APPLIED', 'CLOSED'));

  assert.equal(rules.canTransitionPartner('APPLIED', 'APPROVED'), false, 'cannot skip review');
  assert.equal(rules.canTransitionPartner('APPLIED', 'ACTIVE'), false);
  assert.equal(rules.canTransitionPartner('CLOSED', 'ACTIVE'), false, 'closed is terminal');
  assert.equal(rules.canTransitionPartner('NOPE', 'ACTIVE'), false);
});

test('only ACTIVE kitchens may receive live orders', () => {
  for (const s of rules.PARTNER_STATUSES) {
    assert.equal(rules.kitchenCanReceiveOrders(s), s === 'ACTIVE', s);
  }
});

test('role validation accepts the 7 system roles only', () => {
  assert.equal(rules.ROLE_NAMES.length, 7);
  assert.ok(rules.isValidRole('ADMIN'));
  assert.equal(rules.isValidRole('SUPERUSER'), false);
  assert.equal(rules.isValidRole(undefined), false);
});

test('admin cannot remove own admin access or the last admin', () => {
  const admin = { id: 'a1', role: 'ADMIN', active: true };
  assert.match(rules.checkUserChange({ actorId: 'a1', target: admin, nextRole: 'CUSTOMER', activeAdminCount: 3 }), /your own/);
  assert.match(rules.checkUserChange({ actorId: 'a1', target: admin, nextActive: false, activeAdminCount: 3 }), /your own/);
  assert.match(rules.checkUserChange({ actorId: 'a2', target: admin, nextActive: false, activeAdminCount: 1 }), /At least one/);
  assert.equal(rules.checkUserChange({ actorId: 'a2', target: admin, nextActive: false, activeAdminCount: 2 }), null);
  assert.equal(rules.checkUserChange({ actorId: 'a2', target: { id: 'c', role: 'CUSTOMER', active: true }, nextRole: 'KITCHEN_STAFF', activeAdminCount: 1 }), null);
  assert.equal(rules.checkUserChange({ actorId: 'a1', target: null }), 'User not found.');
});
