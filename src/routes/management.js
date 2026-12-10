'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const rules = require('../domain/roles');

const { SYSTEM_ROLES } = rules;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Management API (mounted at /api/management): users and roles, kitchen partner approvals
 * and the audit log. Run by Central Operations Managers from the
 * operations workspace. VIEWER_AUDITOR may read the audit log only.
 *
 * @param {object} deps
 * @param {object} deps.repo                 data repository
 * @param {Function} deps.requireRole        role-guard middleware factory
 * @param {Function} deps.verifyCsrf         CSRF guard for mutating requests
 * @param {Function} deps.toUserDto          user → public DTO mapper
 * @param {object} deps.validators           { email, phone, password } validators
 */
function createManagementRouter({ repo, requireRole, verifyCsrf, toUserDto, validators }) {
  const router = express.Router();
  const managers = requireRole(...rules.MANAGEMENT_ROLES);
  const auditReaders = requireRole(...rules.MANAGEMENT_ROLES, SYSTEM_ROLES.VIEWER_AUDITOR);

  const wrap = (label, handler) => async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      console.error(`${label} error:`, err instanceof Error ? err.message : 'Unknown error');
      if (!res.headersSent) {
        res.status(500).json({ error: `Unable to ${label.toLowerCase()} right now.` });
      }
    }
  };

  const actorId = (req) => req.authSession.user.id;
  const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

  // Moves a partner to a new status, records the audit entry and, once approved, promotes the owner.
  // Callers check the transition rules first.
  async function changePartnerStatus(req, partner, nextStatus, notes) {
    const updated = await repo.updatePartnerStatus(partner.id, nextStatus, notes || undefined);
    await repo.recordAudit(
      actorId(req),
      'PARTNER_STATUS_CHANGED',
      partner.id,
      `${partner.businessName}: ${partner.status} → ${nextStatus}${notes ? ` (${notes})` : ''}`
    );

    // Promote the applicant to Kitchen Manager once approved, so they can manage their kitchen.
    if (rules.PARTNER_MANAGER_STATUSES.includes(nextStatus) && partner.userId) {
      const owner = await repo.findUserById(partner.userId);
      if (owner && owner.role === SYSTEM_ROLES.CUSTOMER) {
        await repo.updateUserRole(owner.id, SYSTEM_ROLES.KITCHEN_MANAGER);
        await repo.recordAudit(actorId(req), 'ROLE_CHANGED', owner.id, `Role CUSTOMER → KITCHEN_MANAGER for ${owner.email} (partner approved)`);
      }
    }
    return updated;
  }

  router.get('/roles', managers, (_req, res) => {
    res.json({ roles: rules.ROLE_NAMES, partnerStatuses: rules.PARTNER_STATUSES, partnerTransitions: rules.PARTNER_TRANSITIONS });
  });

  // ---- Users ---------------------------------------------------------------

  router.get('/users', managers, wrap('Load users', async (req, res) => {
    const role = str(req.query.role, 50);
    const status = str(req.query.status, 10);
    if (role && !rules.isValidRole(role)) {
      return res.status(400).json({ error: 'Unknown role filter.' });
    }
    const users = await repo.listUsers({
      search: str(req.query.search, 100),
      role,
      status: status === 'active' || status === 'inactive' ? status : '',
    });
    return res.json({ users: users.map(toUserDto) });
  }));

  router.post('/users', managers, verifyCsrf, wrap('Create user', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const fullName = str(body.fullName, 120);
    const email = str(body.email, 260).toLowerCase();
    const phoneNumber = str(body.phoneNumber, 30);
    const role = str(body.role, 50);
    const password = typeof body.password === 'string' ? body.password : '';

    const fieldErrors = {};
    if (fullName.length < 2 || fullName.length > 80) fieldErrors.fullName = 'Enter a name (2–80 characters).';
    if (!validators.email(email)) fieldErrors.email = 'Enter a valid email address.';
    if (!validators.phone(phoneNumber)) fieldErrors.phoneNumber = 'Enter a valid phone number (9 to 15 digits).';
    if (!rules.isValidRole(role)) fieldErrors.role = 'Choose a valid role.';
    else if (role === SYSTEM_ROLES.KITCHEN_STAFF) fieldErrors.role = 'Kitchen Staff logins are created by their kitchen (My kitchen → Staff).';
    const pwError = validators.password(password);
    if (pwError) fieldErrors.password = pwError;
    if (Object.keys(fieldErrors).length) {
      return res.status(400).json({ error: 'Please check the highlighted fields.', fieldErrors });
    }
    if (await repo.findUserByEmail(email)) {
      return res.status(409).json({ error: 'A user with this email already exists.', fieldErrors: { email: 'Already registered.' } });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    let user;
    try {
      user = await repo.createCustomerUser({ fullName, email, phoneNumber, passwordHash, role });
    } catch (err) {
      if (err && err.code === 'DUPLICATE_EMAIL') {
        return res.status(409).json({ error: 'A user with this email already exists.' });
      }
      throw err;
    }
    await repo.recordAudit(actorId(req), 'USER_CREATED', user.id, `Created ${role} account for ${email}`);
    return res.status(201).json({ message: 'User created.', user: toUserDto(user) });
  }));

  async function applyUserChange(req, res, { nextRole, nextActive }) {
    const { id } = req.params;
    if (!UUID_PATTERN.test(id)) return res.status(404).json({ error: 'User not found.' });
    const target = await repo.findUserById(id);
    const activeOpsManagerCount = await repo.countActiveUsersWithRole(SYSTEM_ROLES.CENTRAL_OPERATIONS_MANAGER);
    const blocked = rules.checkUserChange({ actorId: actorId(req), target, nextRole, nextActive, activeOpsManagerCount });
    if (blocked) {
      return res.status(target ? 409 : 404).json({ error: blocked });
    }

    if (nextRole !== undefined) {
      if (nextRole === target.role) return res.json({ message: 'No change.', user: toUserDto(target) });
      const updated = await repo.updateUserRole(id, nextRole);
      await repo.recordAudit(actorId(req), 'ROLE_CHANGED', id, `Role ${target.role} → ${nextRole} for ${target.email}`);
      return res.json({ message: 'Role updated.', user: toUserDto(updated) });
    }

    if (nextActive === target.active) return res.json({ message: 'No change.', user: toUserDto(target) });
    const updated = await repo.setUserActive(id, nextActive);
    await repo.recordAudit(
      actorId(req),
      nextActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
      id,
      `${nextActive ? 'Activated' : 'Deactivated'} ${target.email}`
    );
    return res.json({ message: nextActive ? 'User activated.' : 'User deactivated and signed out.', user: toUserDto(updated) });
  }

  router.patch('/users/:id/role', managers, verifyCsrf, wrap('Update role', async (req, res) => {
    const role = str(req.body && req.body.role, 50);
    if (!rules.isValidRole(role)) return res.status(400).json({ error: 'Choose a valid role.' });
    return applyUserChange(req, res, { nextRole: role });
  }));

  router.patch('/users/:id/status', managers, verifyCsrf, wrap('Update user status', async (req, res) => {
    const active = req.body && req.body.active;
    if (typeof active !== 'boolean') return res.status(400).json({ error: '`active` must be true or false.' });
    return applyUserChange(req, res, { nextActive: active });
  }));

  // ---- Kitchen partner applications ---------------------------------------------

  router.get('/partners', managers, wrap('Load kitchen partners', async (req, res) => {
    const status = str(req.query.status, 30);
    if (status && !rules.isValidPartnerStatus(status)) {
      return res.status(400).json({ error: 'Unknown status filter.' });
    }
    const partners = await repo.listPartners({ status, search: str(req.query.search, 100) });
    return res.json({
      partners: partners.map((p) => ({ ...p, allowedTransitions: rules.allowedPartnerTransitions(p.status) })),
    });
  }));

  router.get('/partners/:id', managers, wrap('Load kitchen partner', async (req, res) => {
    if (!UUID_PATTERN.test(req.params.id)) return res.status(404).json({ error: 'Kitchen partner not found.' });
    const partner = await repo.getPartner(req.params.id);
    if (!partner) return res.status(404).json({ error: 'Kitchen partner not found.' });
    return res.json({ partner: { ...partner, allowedTransitions: rules.allowedPartnerTransitions(partner.status) } });
  }));

  router.patch('/partners/:id/status', managers, verifyCsrf, wrap('Update kitchen partner', async (req, res) => {
    const { id } = req.params;
    if (!UUID_PATTERN.test(id)) return res.status(404).json({ error: 'Kitchen partner not found.' });
    const nextStatus = str(req.body && req.body.status, 30);
    const notes = str(req.body && req.body.notes, 500);
    if (!rules.isValidPartnerStatus(nextStatus)) return res.status(400).json({ error: 'Choose a valid status.' });

    const partner = await repo.getPartner(id);
    if (!partner) return res.status(404).json({ error: 'Kitchen partner not found.' });
    if (!rules.canTransitionPartner(partner.status, nextStatus)) {
      return res.status(409).json({
        error: `A partner cannot move from ${partner.status} to ${nextStatus}.`,
        allowedTransitions: rules.allowedPartnerTransitions(partner.status),
      });
    }
    if ((nextStatus === 'DECLINED' || (nextStatus === 'CLOSED' && partner.status === 'APPLIED')) && !notes) {
      return res.status(400).json({ error: 'Give a reason when rejecting an application.', fieldErrors: { notes: 'Reason required.' } });
    }

    const updated = await changePartnerStatus(req, partner, nextStatus, notes);

    return res.json({
      message: `Status changed to ${nextStatus.toLowerCase().replace(/_/g, ' ')}.`,
      partner: { ...updated, allowedTransitions: rules.allowedPartnerTransitions(nextStatus) },
    });
  }));

  // Accept or decline ONE uploaded document. The first review moves the application to UNDER_REVIEW.
  router.patch('/partners/:id/documents/:docId', managers, verifyCsrf, wrap('Review document', async (req, res) => {
    const { id, docId } = req.params;
    if (!UUID_PATTERN.test(id) || !UUID_PATTERN.test(docId)) return res.status(404).json({ error: 'Document not found.' });
    const decision = str(req.body && req.body.decision, 20);
    const note = str(req.body && req.body.note, 300);
    if (!rules.DOCUMENT_REVIEW_DECISIONS.includes(decision)) {
      return res.status(400).json({ error: 'Choose accept or decline.' });
    }
    if (decision === 'DECLINED' && !note) {
      return res.status(400).json({ error: 'Give a reason for declining this document.', fieldErrors: { note: 'Reason required.' } });
    }

    const partner = await repo.getPartner(id);
    if (!partner) return res.status(404).json({ error: 'Kitchen partner not found.' });
    if (!rules.PARTNER_REVIEWABLE_STATUSES.includes(partner.status)) {
      return res.status(409).json({ error: `This application is already ${partner.status}; its documents can no longer be reviewed.` });
    }

    const doc = await repo.reviewPartnerDocument(id, docId, decision, decision === 'DECLINED' ? note : '');
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    const label = rules.documentLabel((partner.documents || []).find((d) => d.id === docId)?.documentType);
    await repo.recordAudit(
      actorId(req),
      'PARTNER_DOCUMENT_REVIEWED',
      docId,
      `${partner.businessName}: ${label} ${decision}${decision === 'DECLINED' ? ` (${note})` : ''}`
    );

    if (partner.status === 'APPLIED') {
      await changePartnerStatus(req, partner, 'UNDER_REVIEW');
    }
    return res.json({ message: `Document ${decision.toLowerCase()}.`, document: doc });
  }));

  // Final verdict: every document must be reviewed. One declined document declines the whole application.
  router.post('/partners/:id/verdict', managers, verifyCsrf, wrap('Submit verdict', async (req, res) => {
    const { id } = req.params;
    if (!UUID_PATTERN.test(id)) return res.status(404).json({ error: 'Kitchen partner not found.' });
    const partner = await repo.getPartner(id);
    if (!partner) return res.status(404).json({ error: 'Kitchen partner not found.' });
    if (!rules.PARTNER_REVIEWABLE_STATUSES.includes(partner.status)) {
      return res.status(409).json({ error: `This application is already ${partner.status}.` });
    }

    const docs = partner.documents || [];
    const reviewOf = (d) => d.reviewStatus || 'PENDING';
    if (!docs.length) return res.status(409).json({ error: 'This application has no documents to review.' });
    if (docs.some((d) => reviewOf(d) === 'PENDING')) {
      return res.status(409).json({ error: 'Review every document before the final verdict.' });
    }

    const declined = docs.filter((d) => reviewOf(d) === 'DECLINED');
    const nextStatus = declined.length ? 'DECLINED' : 'APPROVED';
    const notes = declined.length
      ? declined.map((d) => `${rules.documentLabel(d.documentType)}: ${d.reviewNote || 'No reason given'}`).join('; ').slice(0, 500)
      : '';

    // Normally already UNDER_REVIEW after the first document review; this keeps the transition rules satisfied.
    let current = partner;
    if (partner.status === 'APPLIED') {
      await changePartnerStatus(req, partner, 'UNDER_REVIEW');
      current = { ...partner, status: 'UNDER_REVIEW' };
    }
    const updated = await changePartnerStatus(req, current, nextStatus, notes);
    await repo.recordAudit(
      actorId(req),
      'PARTNER_VERDICT',
      id,
      `${partner.businessName}: ${nextStatus} (${docs.length - declined.length} accepted, ${declined.length} declined)`
    );

    return res.json({
      message: nextStatus === 'APPROVED' ? 'Application approved.' : 'Application declined.',
      status: nextStatus,
      partner: { ...updated, allowedTransitions: rules.allowedPartnerTransitions(nextStatus) },
    });
  }));

  router.get('/partners/:id/documents/:docId', managers, wrap('Open document', async (req, res) => {
    const { id, docId } = req.params;
    if (!UUID_PATTERN.test(id) || !UUID_PATTERN.test(docId)) return res.status(404).json({ error: 'Document not found.' });
    const doc = await repo.getPartnerDocument(id, docId);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    await repo.recordAudit(actorId(req), 'PARTNER_DOCUMENT_VIEWED', docId, `Viewed document ${doc.fileName}`);
    if (doc.signedUrl) return res.redirect(302, doc.signedUrl);
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${String(doc.fileName).replace(/["\r\n]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(doc.buffer);
  }));

  // ---- Audit log (read-only) ------------------------------------------------------

  router.get('/audit-logs', auditReaders, wrap('Load audit log', async (req, res) => {
    const action = str(req.query.action, 64).toUpperCase();
    const logs = await repo.listAuditLogs({ action, limit: req.query.limit });
    const actors = new Map();
    for (const id of new Set(logs.map((l) => l.actorId).filter((id) => UUID_PATTERN.test(String(id))))) {
      const u = await repo.findUserById(id);
      if (u) actors.set(id, { name: u.fullName, email: u.email, role: u.role });
    }
    return res.json({ logs: logs.map((l) => ({ ...l, actor: actors.get(l.actorId) || null })) });
  }));

  return router;
}

module.exports = { createManagementRouter };