'use strict';

/**
 * Administration business rules for JJKhozatech Cloud Kitchen.
 * Pure functions with no I/O so they can be unit-tested in isolation.
 */

const SYSTEM_ROLES = Object.freeze({
  ADMIN: 'ADMIN',
  CENTRAL_OPERATIONS_MANAGER: 'CENTRAL_OPERATIONS_MANAGER',
  KITCHEN_MANAGER: 'KITCHEN_MANAGER',
  KITCHEN_STAFF: 'KITCHEN_STAFF',
  CUSTOMER: 'CUSTOMER',
  FULFILMENT_OPERATOR: 'FULFILMENT_OPERATOR',
  VIEWER_AUDITOR: 'VIEWER_AUDITOR',
});

const ROLE_NAMES = Object.freeze(Object.values(SYSTEM_ROLES));

/** Kitchen lifecycle (brief §5): Applied → Under Review → Approved → Active → Suspended / Closed. */
const PARTNER_STATUSES = Object.freeze(['APPLIED', 'UNDER_REVIEW', 'APPROVED', 'ACTIVE', 'SUSPENDED', 'CLOSED']);

const PARTNER_TRANSITIONS = Object.freeze({
  APPLIED: ['UNDER_REVIEW', 'CLOSED'],
  UNDER_REVIEW: ['APPROVED', 'CLOSED'],
  APPROVED: ['ACTIVE', 'SUSPENDED', 'CLOSED'],
  ACTIVE: ['SUSPENDED', 'CLOSED'],
  SUSPENDED: ['ACTIVE', 'CLOSED'],
  CLOSED: [],
});

/** Statuses after which the partner's owner works as a Kitchen Manager. */
const PARTNER_MANAGER_STATUSES = Object.freeze(['APPROVED', 'ACTIVE', 'SUSPENDED']);

function isValidRole(role) {
  return typeof role === 'string' && ROLE_NAMES.includes(role);
}

function isValidPartnerStatus(status) {
  return typeof status === 'string' && PARTNER_STATUSES.includes(status);
}

function canTransitionPartner(from, to) {
  return Boolean(PARTNER_TRANSITIONS[from]) && PARTNER_TRANSITIONS[from].includes(to);
}

function allowedPartnerTransitions(from) {
  return PARTNER_TRANSITIONS[from] ? PARTNER_TRANSITIONS[from].slice() : [];
}

/** Only kitchens that are approved and activated (status ACTIVE) may receive live orders (brief §5). */
function kitchenCanReceiveOrders(status) {
  return status === 'ACTIVE';
}

/**
 * Checks whether an administrator may change another user's role or status.
 * Returns null when allowed, or a human-readable reason when blocked.
 */
function checkUserChange({ actorId, target, nextRole, nextActive, activeAdminCount }) {
  if (!target) return 'User not found.';
  const isSelf = actorId === target.id;
  const removesAdmin =
    target.role === SYSTEM_ROLES.ADMIN &&
    target.active &&
    ((nextRole !== undefined && nextRole !== SYSTEM_ROLES.ADMIN) || nextActive === false);

  if (isSelf && removesAdmin) {
    return 'You cannot remove your own administrator access.';
  }
  if (removesAdmin && activeAdminCount <= 1) {
    return 'At least one active administrator must remain.';
  }
  return null;
}

module.exports = {
  SYSTEM_ROLES,
  ROLE_NAMES,
  PARTNER_STATUSES,
  PARTNER_TRANSITIONS,
  PARTNER_MANAGER_STATUSES,
  isValidRole,
  isValidPartnerStatus,
  canTransitionPartner,
  allowedPartnerTransitions,
  kitchenCanReceiveOrders,
  checkUserChange,
};
