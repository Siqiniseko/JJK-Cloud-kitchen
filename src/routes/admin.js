'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const rules = require('../admin/rules');

const { SYSTEM_ROLES } = rules;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Admin API (mounted at /api/admin). Every route requires an authenticated ADMIN,
 * except the read-only audit log which VIEWER_AUDITOR may also read.
 *
 * @param {object} deps
 * @param {object} deps.repo                 data repository
 * @param {Function} deps.requireRole        role-guard middleware factory
 * @param {Function} deps.verifyCsrf         CSRF guard for mutating requests
 * @param {Function} deps.toUserDto          user → public DTO mapper
 * @param {object} deps.validators           { email, phone, password } validators
 */
function createAdminRouter({ repo, requireRole, verifyCsrf, toUserDto, validators }) {
  const router = express.Router();
  const adminOnly = requireRole(SYSTEM_ROLES.ADMIN);
  const auditReaders = requireRole(SYSTEM_ROLES.ADMIN, SYSTEM_ROLES.VIEWER_AUDITOR);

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

  router.get('/overview', adminOnly, wrap('Load admin overview', async (_req, res) => {
    const [stats, recent] = await Promise.all([
      repo.getAdminStats(),
      repo.listAuditLogs({ limit: 10 }),
    ]);
    res.json({ ...stats, recentAuditEvents: recent });
  }));

  router.get('/roles', adminOnly, (_req, res) => {
    res.json({ roles: rules.ROLE_NAMES, partnerStatuses: rules.PARTNER_STATUSES, partnerTransitions: rules.PARTNER_TRANSITIONS });
  });

  // ---- Users ---------------------------------------------------------------

  router.get('/users', adminOnly, wrap('Load users', async (req, res) => {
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

  router.post('/users', adminOnly, verifyCsrf, wrap('Create user', async (req, res) => {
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
    await repo.recordAudit(actorId(req), 'ADMIN_USER_CREATED', user.id, `Created ${role} account for ${email}`);
    return res.status(201).json({ message: 'User created.', user: toUserDto(user) });
  }));

  async function applyUserChange(req, res, { nextRole, nextActive }) {
    const { id } = req.params;
    if (!UUID_PATTERN.test(id)) return res.status(404).json({ error: 'User not found.' });
    const target = await repo.findUserById(id);
    const activeAdminCount = await repo.countActiveUsersWithRole(SYSTEM_ROLES.ADMIN);
    const blocked = rules.checkUserChange({ actorId: actorId(req), target, nextRole, nextActive, activeAdminCount });
    if (blocked) {
      return res.status(target ? 409 : 404).json({ error: blocked });
    }

    if (nextRole !== undefined) {
      if (nextRole === target.role) return res.json({ message: 'No change.', user: toUserDto(target) });
      const updated = await repo.updateUserRole(id, nextRole);
      await repo.recordAudit(actorId(req), 'ADMIN_ROLE_CHANGED', id, `Role ${target.role} → ${nextRole} for ${target.email}`);
      return res.json({ message: 'Role updated.', user: toUserDto(updated) });
    }

    if (nextActive === target.active) return res.json({ message: 'No change.', user: toUserDto(target) });
    const updated = await repo.setUserActive(id, nextActive);
    await repo.recordAudit(
      actorId(req),
      nextActive ? 'ADMIN_USER_ACTIVATED' : 'ADMIN_USER_DEACTIVATED',
      id,
      `${nextActive ? 'Activated' : 'Deactivated'} ${target.email}`
    );
    return res.json({ message: nextActive ? 'User activated.' : 'User deactivated and signed out.', user: toUserDto(updated) });
  }

  router.patch('/users/:id/role', adminOnly, verifyCsrf, wrap('Update role', async (req, res) => {
    const role = str(req.body && req.body.role, 50);
    if (!rules.isValidRole(role)) return res.status(400).json({ error: 'Choose a valid role.' });
    return applyUserChange(req, res, { nextRole: role });
  }));

  router.patch('/users/:id/status', adminOnly, verifyCsrf, wrap('Update user status', async (req, res) => {
    const active = req.body && req.body.active;
    if (typeof active !== 'boolean') return res.status(400).json({ error: '`active` must be true or false.' });
    return applyUserChange(req, res, { nextActive: active });
  }));

  // ---- Kitchen partner applications ---------------------------------------------

  router.get('/partners', adminOnly, wrap('Load kitchen partners', async (req, res) => {
    const status = str(req.query.status, 30);
    if (status && !rules.isValidPartnerStatus(status)) {
      return res.status(400).json({ error: 'Unknown status filter.' });
    }
    const partners = await repo.listPartners({ status, search: str(req.query.search, 100) });
    return res.json({
      partners: partners.map((p) => ({ ...p, allowedTransitions: rules.allowedPartnerTransitions(p.status) })),
    });
  }));

  router.get('/partners/:id', adminOnly, wrap('Load kitchen partner', async (req, res) => {
    if (!UUID_PATTERN.test(req.params.id)) return res.status(404).json({ error: 'Kitchen partner not found.' });
    const partner = await repo.getPartner(req.params.id);
    if (!partner) return res.status(404).json({ error: 'Kitchen partner not found.' });
    return res.json({ partner: { ...partner, allowedTransitions: rules.allowedPartnerTransitions(partner.status) } });
  }));

  router.patch('/partners/:id/status', adminOnly, verifyCsrf, wrap('Update kitchen partner', async (req, res) => {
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
    if (nextStatus === 'CLOSED' && partner.status === 'APPLIED' && !notes) {
      return res.status(400).json({ error: 'Give a reason when rejecting an application.', fieldErrors: { notes: 'Reason required.' } });
    }

    const updated = await repo.updatePartnerStatus(id, nextStatus, notes || undefined);
    await repo.recordAudit(
      actorId(req),
      'ADMIN_PARTNER_STATUS',
      id,
      `${partner.businessName}: ${partner.status} → ${nextStatus}${notes ? ` (${notes})` : ''}`
    );

    // Promote the applicant to Kitchen Manager once approved, so they can manage their kitchen.
    if (rules.PARTNER_MANAGER_STATUSES.includes(nextStatus) && partner.userId) {
      const owner = await repo.findUserById(partner.userId);
      if (owner && owner.role === SYSTEM_ROLES.CUSTOMER) {
        await repo.updateUserRole(owner.id, SYSTEM_ROLES.KITCHEN_MANAGER);
        await repo.recordAudit(actorId(req), 'ADMIN_ROLE_CHANGED', owner.id, `Role CUSTOMER → KITCHEN_MANAGER for ${owner.email} (partner approved)`);
      }
    }

    return res.json({
      message: `Status changed to ${nextStatus}.`,
      partner: { ...updated, allowedTransitions: rules.allowedPartnerTransitions(nextStatus) },
    });
  }));

  router.get('/partners/:id/documents/:docId', adminOnly, wrap('Open document', async (req, res) => {
    const { id, docId } = req.params;
    if (!UUID_PATTERN.test(id) || !UUID_PATTERN.test(docId)) return res.status(404).json({ error: 'Document not found.' });
    const doc = await repo.getPartnerDocument(id, docId);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    await repo.recordAudit(actorId(req), 'ADMIN_DOCUMENT_VIEWED', docId, `Viewed document ${doc.fileName}`);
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
    return res.json({ logs });
  }));

  return router;
}

module.exports = { createAdminRouter };
