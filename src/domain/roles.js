'use strict';

/**
 * Role and kitchen partner lifecycle rules for JJKhozatech Cloud Kitchen.
 * Pure functions with no I/O so they can be unit-tested in isolation.
 */

const SYSTEM_ROLES = Object.freeze({
  CENTRAL_OPERATIONS_MANAGER: 'CENTRAL_OPERATIONS_MANAGER',
  KITCHEN_MANAGER: 'KITCHEN_MANAGER',
  KITCHEN_STAFF: 'KITCHEN_STAFF',
  CUSTOMER: 'CUSTOMER',
  FULFILMENT_OPERATOR: 'FULFILMENT_OPERATOR',
  VIEWER_AUDITOR: 'VIEWER_AUDITOR',
});

const ROLE_NAMES = Object.freeze(Object.values(SYSTEM_ROLES));

/**
 * The admin account (admin.html). It is kept as it is in the database and is not one of the
 * roles a manager can assign, so it never appears in ROLE_NAMES.
 */
const ADMIN_ROLE = 'ADMIN';

/** Kitchen lifecycle (brief §5): Applied → Under Review → Approved → Active → Suspended / Closed. */
const PARTNER_STATUSES = Object.freeze(['APPLIED', 'UNDER_REVIEW', 'APPROVED', 'ACTIVE', 'SUSPENDED', 'CLOSED', 'DECLINED']);

const PARTNER_TRANSITIONS = Object.freeze({
  APPLIED: ['UNDER_REVIEW', 'CLOSED', 'DECLINED'],
  UNDER_REVIEW: ['APPROVED', 'CLOSED', 'DECLINED'],
  APPROVED: ['ACTIVE', 'SUSPENDED', 'CLOSED'],
  ACTIVE: ['SUSPENDED', 'CLOSED'],
  SUSPENDED: ['ACTIVE', 'CLOSED'],
  CLOSED: [],
  DECLINED: [],
});

/** Applications in these statuses can still have their documents reviewed and a verdict given. */
const PARTNER_REVIEWABLE_STATUSES = Object.freeze(['APPLIED', 'UNDER_REVIEW']);

/** Per-document review. Every document starts as PENDING. */
const DOCUMENT_REVIEW_DECISIONS = Object.freeze(['ACCEPTED', 'DECLINED']);

const DOCUMENT_LABELS = Object.freeze({
  owner_id: 'Owner ID',
  cipc_certificate: 'CIPC certificate',
  business_address: 'Proof of business address',
  bank_proof: 'Proof of bank account',
  coa_certificate: 'Certificate of acceptability',
  menu: 'Menu',
  kitchen_banner: 'Kitchen banner',
});

function documentLabel(documentType) {
  return DOCUMENT_LABELS[documentType] || String(documentType || 'Document');
}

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

/** Roles that run user management and kitchen partner approvals in the operations workspace. */
const MANAGEMENT_ROLES = Object.freeze([SYSTEM_ROLES.CENTRAL_OPERATIONS_MANAGER, ADMIN_ROLE]);

/**
 * Checks whether a manager may change another user's role or status.
 * Returns null when allowed, or a human-readable reason when blocked.
 * - Nobody can change their own role or deactivate themselves.
 * - The admin account's role and status cannot be changed.
 * - At least one active Central Operations Manager must remain.
 */
function checkUserChange({ actorId, target, nextRole, nextActive, activeOpsManagerCount }) {
  if (!target) return 'User not found.';
  if (actorId === target.id) return 'You cannot change your own role or status.';
  if (target.role === ADMIN_ROLE) return 'The admin account cannot be changed here.';
  const removesOpsManager =
    target.role === SYSTEM_ROLES.CENTRAL_OPERATIONS_MANAGER &&
    target.active &&
    ((nextRole !== undefined && nextRole !== SYSTEM_ROLES.CENTRAL_OPERATIONS_MANAGER) || nextActive === false);
  if (removesOpsManager && activeOpsManagerCount <= 1) {
    return 'At least one active Central Operations Manager must remain.';
  }
  return null;
}

module.exports = {
  SYSTEM_ROLES,
  ROLE_NAMES,
  ADMIN_ROLE,
  PARTNER_STATUSES,
  PARTNER_TRANSITIONS,
  PARTNER_MANAGER_STATUSES,
  PARTNER_REVIEWABLE_STATUSES,
  DOCUMENT_REVIEW_DECISIONS,
  documentLabel,
  isValidRole,
  isValidPartnerStatus,
  canTransitionPartner,
  allowedPartnerTransitions,
  kitchenCanReceiveOrders,
  MANAGEMENT_ROLES,
  checkUserChange,
};