'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/domain/roles');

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

test('role validation accepts the 6 system roles only', () => {
  assert.equal(rules.ROLE_NAMES.length, 6);
  assert.ok(rules.isValidRole('CENTRAL_OPERATIONS_MANAGER'));
  assert.equal(rules.isValidRole('SUPERUSER'), false);
  assert.equal(rules.isValidRole('ADMIN'), false, 'ADMIN cannot be assigned by managers');
  assert.equal(rules.isValidRole(undefined), false);
});

test('managers cannot change themselves; one ops manager must remain', () => {
  const ops = { id: 'o1', role: 'CENTRAL_OPERATIONS_MANAGER', active: true };
  const staff = { id: 's1', role: 'KITCHEN_STAFF', active: true };
  assert.match(rules.checkUserChange({ actorId: 'o1', target: ops, nextActive: false, activeOpsManagerCount: 3 }), /your own/);
  assert.match(rules.checkUserChange({ actorId: 'o2', target: ops, nextRole: 'CUSTOMER', activeOpsManagerCount: 1 }), /At least one/);
  assert.match(rules.checkUserChange({ actorId: 'o2', target: ops, nextActive: false, activeOpsManagerCount: 1 }), /At least one/);
  assert.equal(rules.checkUserChange({ actorId: 'o2', target: ops, nextActive: false, activeOpsManagerCount: 2 }), null);
  assert.equal(rules.checkUserChange({ actorId: 'o1', target: staff, nextRole: 'FULFILMENT_OPERATOR', activeOpsManagerCount: 1 }), null);
  assert.equal(rules.checkUserChange({ actorId: 'o1', target: null }), 'User not found.');
  const admin = { id: 'a1', role: 'ADMIN', active: true };
  assert.match(rules.checkUserChange({ actorId: 'o1', target: admin, nextRole: 'CUSTOMER', activeOpsManagerCount: 1 }), /admin account/);
  assert.match(rules.checkUserChange({ actorId: 'o1', target: admin, nextActive: false, activeOpsManagerCount: 1 }), /admin account/);
  assert.deepEqual(rules.MANAGEMENT_ROLES, ['CENTRAL_OPERATIONS_MANAGER', 'ADMIN']);
});
