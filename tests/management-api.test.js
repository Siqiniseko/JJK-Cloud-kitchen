'use strict';
// Management API (users & roles, kitchen partner approvals, audit log) run by operations managers.
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.OPS_EMAIL = 'opsboss@test.local';
process.env.OPS_PASSWORD = 'OpsPass123';

const test = require('node:test');
const assert = require('node:assert/strict');
const { app, ensureOpsManagerAccount } = require('../server');

let server;
let base;

async function call(path, { method = 'GET', token, body, form } = {}) {
  const headers = { 'X-Requested-With': 'fetch', Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + path, { method, headers, body: payload });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function login(email, password) {
  const r = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.accessToken;
}
const opsLogin = () => login('opsboss@test.local', 'OpsPass123');

function partnerForm(email) {
  const f = new FormData();
  Object.entries({
    accountType: 'kitchen_partner', fullName: 'Thandi Partner', email, phoneNumber: '082 123 4567',
    kitchenName: 'Thandi Grill', serviceArea: 'Soweto', password: 'Partner123', confirmPassword: 'Partner123', termsAccepted: 'true',
  }).forEach(([k, v]) => f.set(k, v));
  const pdf = new Blob(['%PDF-1.4 test'], { type: 'application/pdf' });
  for (const n of ['ownerId', 'cipcCertificate', 'businessAddress', 'bankProof', 'coaCertificate', 'menu']) f.set(n, pdf, `${n}.pdf`);
  f.set('kitchenBanner', new Blob(['\x89PNG'], { type: 'image/png' }), 'banner.png');
  return f;
}

test.before(async () => {
  await ensureOpsManagerAccount();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

test('ops manager bootstrapped from OPS_EMAIL lands on the workspace', async () => {
  const r = await call('/api/auth/login', { method: 'POST', body: { email: 'opsboss@test.local', password: 'OpsPass123' } });
  assert.equal(r.data.user.role, 'CENTRAL_OPERATIONS_MANAGER');
  assert.equal(r.data.user.dashboardRoute, '/Operations.html');
});

test('management API requires authentication and a management role', async () => {
  assert.equal((await call('/api/management/users')).status, 401);
  const reg = await call('/api/auth/register', { method: 'POST', body: {
    fullName: 'Cathy Customer', email: 'cathy@test.local', phoneNumber: '0821112222',
    password: 'Customer123', confirmPassword: 'Customer123', termsAccepted: true,
  } });
  assert.equal(reg.status, 201);
  const customerToken = await login('cathy@test.local', 'Customer123');
  assert.equal((await call('/api/management/users', { token: customerToken })).status, 403);
  assert.equal((await call('/api/management/partners', { token: customerToken })).status, 403);
  assert.equal((await call('/api/management/users', { token: await opsLogin() })).status, 200);
});

test('kitchen partner signup and ops-driven lifecycle', async () => {
  const reg = await call('/api/auth/register', { method: 'POST', form: partnerForm('thandi@test.local') });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const partnerId = reg.data.user.partnerApplication.id;
  const token = await opsLogin();

  const list = await call('/api/management/partners?status=APPLIED', { token });
  assert.ok(list.data.partners.some((p) => p.id === partnerId && p.documentCount === 7));
  const detail = await call(`/api/management/partners/${partnerId}`, { token });
  assert.equal(detail.data.partner.documents.length, 7);
  const doc = await fetch(`${base}/api/management/partners/${partnerId}/documents/${detail.data.partner.documents[0].id}`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(doc.status, 200);
  assert.equal(doc.headers.get('content-type'), 'application/pdf');

  const patch = (status, notes) => call(`/api/management/partners/${partnerId}/status`, { method: 'PATCH', token, body: { status, notes } });
  assert.equal((await patch('ACTIVE')).status, 409, 'cannot skip straight to ACTIVE');
  assert.equal((await patch('UNDER_REVIEW')).status, 200);
  assert.equal((await patch('APPROVED')).status, 200);
  const users = await call('/api/management/users?search=thandi', { token });
  assert.equal(users.data.users[0].role, 'KITCHEN_MANAGER', 'owner promoted on approval');
  assert.equal((await patch('ACTIVE')).data.partner.status, 'ACTIVE');
  const audit = await call('/api/management/audit-logs?action=PARTNER_STATUS_CHANGED', { token });
  assert.equal(audit.data.logs.length, 3);
});

test('rejecting an application requires a reason', async () => {
  const reg = await call('/api/auth/register', { method: 'POST', form: partnerForm('reject@test.local') });
  const partnerId = reg.data.user.partnerApplication.id;
  const token = await opsLogin();
  assert.equal((await call(`/api/management/partners/${partnerId}/status`, { method: 'PATCH', token, body: { status: 'CLOSED' } })).status, 400);
  assert.equal((await call(`/api/management/partners/${partnerId}/status`, { method: 'PATCH', token, body: { status: 'CLOSED', notes: 'CoA expired' } })).status, 200);
});

test('ops manage users: create a user, change role, deactivate (revokes session)', async () => {
  const token = await opsLogin();
  const staffAttempt = await call('/api/management/users', { method: 'POST', token, body: {
    fullName: 'Sipho Staff', email: 'sipho@test.local', phoneNumber: '0833334444', role: 'KITCHEN_STAFF', password: 'Staff1234',
  } });
  assert.equal(staffAttempt.status, 400, 'kitchen staff logins are created by their kitchen');
  const created = await call('/api/management/users', { method: 'POST', token, body: {
    fullName: 'Sipho Staff', email: 'sipho@test.local', phoneNumber: '0833334444', role: 'VIEWER_AUDITOR', password: 'Staff1234',
  } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.user.id;
  const staffToken = await login('sipho@test.local', 'Staff1234');

  assert.equal((await call(`/api/management/users/${id}/role`, { method: 'PATCH', token, body: { role: 'FULFILMENT_OPERATOR' } })).status, 200);
  assert.equal((await call('/api/auth/me', { token: staffToken })).status, 401, 'role change revokes old sessions');
  assert.equal((await call(`/api/management/users/${id}/status`, { method: 'PATCH', token, body: { active: false } })).status, 200);
  assert.equal((await call('/api/auth/login', { method: 'POST', body: { email: 'sipho@test.local', password: 'Staff1234' } })).status, 403);
});

test('only the six roles can be assigned, and managers cannot change themselves', async () => {
  const token = await opsLogin();
  const roles = (await call('/api/management/roles', { token })).data.roles;
  assert.deepEqual(roles.sort(), ['CENTRAL_OPERATIONS_MANAGER', 'CUSTOMER', 'FULFILMENT_OPERATOR', 'KITCHEN_MANAGER', 'KITCHEN_STAFF', 'VIEWER_AUDITOR']);
  const bad = await call('/api/management/users', { method: 'POST', token, body: {
    fullName: 'Super User', email: 'super@test.local', phoneNumber: '0833334445', role: 'SUPERUSER', password: 'Super1234',
  } });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.fieldErrors.role);
  const me = await call('/api/auth/me', { token });
  assert.equal((await call(`/api/management/users/${me.data.user.id}/status`, { method: 'PATCH', token, body: { active: false } })).status, 409);
  assert.equal((await call(`/api/management/users/${me.data.user.id}/role`, { method: 'PATCH', token, body: { role: 'CUSTOMER' } })).status, 409);
});

test('viewer/auditor can read the audit log but nothing else', async () => {
  const token = await opsLogin();
  await call('/api/management/users', { method: 'POST', token, body: {
    fullName: 'Ava Auditor', email: 'ava@test.local', phoneNumber: '0835556666', role: 'VIEWER_AUDITOR', password: 'Audit1234',
  } });
  const t = await login('ava@test.local', 'Audit1234');
  assert.equal((await call('/api/management/audit-logs', { token: t })).status, 200);
  assert.equal((await call('/api/management/users', { token: t })).status, 403);
});

test('workspace is served; source files stay blocked', async () => {
  const page = await fetch(`${base}/app`);
  assert.equal(page.status, 200);
  assert.equal((await fetch(`${base}/server.js`)).status, 404);
  assert.equal((await fetch(`${base}/src/routes/management.js`)).status, 404);
  assert.equal((await fetch(`${base}/tests/management-api.test.js`)).status, 404);
});
