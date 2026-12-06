'use strict';
// End-to-end tests of the admin API against the in-memory repository.
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.ADMIN_EMAIL = 'root@test.local';
process.env.ADMIN_PASSWORD = 'RootPass123';

const test = require('node:test');
const assert = require('node:assert/strict');
const { app, ensureAdminAccount } = require('../server');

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
  await ensureAdminAccount();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

test('admin API requires authentication and the ADMIN role', async () => {
  assert.equal((await call('/api/admin/overview')).status, 401);

  const reg = await call('/api/auth/register', { method: 'POST', body: {
    fullName: 'Cathy Customer', email: 'cathy@test.local', phoneNumber: '0821112222',
    password: 'Customer123', confirmPassword: 'Customer123', termsAccepted: true,
  } });
  assert.equal(reg.status, 201);
  const customerToken = await login('cathy@test.local', 'Customer123');
  assert.equal((await call('/api/admin/overview', { token: customerToken })).status, 403);
  assert.equal((await call('/api/admin/users', { token: customerToken })).status, 403);

  const adminToken = await login('root@test.local', 'RootPass123');
  const ov = await call('/api/admin/overview', { token: adminToken });
  assert.equal(ov.status, 200);
  assert.ok(ov.data.totalUsers >= 2);
});

test('kitchen partner signup works without Supabase and admin drives its lifecycle', async () => {
  const reg = await call('/api/auth/register', { method: 'POST', form: partnerForm('thandi@test.local') });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const partnerId = reg.data.user.partnerApplication.id;

  const adminToken = await login('root@test.local', 'RootPass123');
  const list = await call('/api/admin/partners?status=APPLIED', { token: adminToken });
  assert.ok(list.data.partners.some((p) => p.id === partnerId && p.documentCount === 7));

  const detail = await call(`/api/admin/partners/${partnerId}`, { token: adminToken });
  assert.equal(detail.data.partner.documents.length, 7);
  const doc = await fetch(`${base}/api/admin/partners/${partnerId}/documents/${detail.data.partner.documents[0].id}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(doc.status, 200);
  assert.equal(doc.headers.get('content-type'), 'application/pdf');

  const patch = (status, notes) => call(`/api/admin/partners/${partnerId}/status`, { method: 'PATCH', token: adminToken, body: { status, notes } });
  assert.equal((await patch('ACTIVE')).status, 409, 'cannot skip straight to ACTIVE');
  assert.equal((await patch('UNDER_REVIEW')).status, 200);
  assert.equal((await patch('APPROVED')).status, 200);

  // Owner is promoted to Kitchen Manager on approval
  const users = await call('/api/admin/users?search=thandi', { token: adminToken });
  assert.equal(users.data.users[0].role, 'KITCHEN_MANAGER');

  const active = await patch('ACTIVE');
  assert.equal(active.status, 200);
  assert.equal(active.data.partner.status, 'ACTIVE');

  const audit = await call('/api/admin/audit-logs?action=ADMIN_PARTNER_STATUS', { token: adminToken });
  assert.equal(audit.data.logs.length, 3);
});

test('rejecting an application requires a reason', async () => {
  const reg = await call('/api/auth/register', { method: 'POST', form: partnerForm('reject@test.local') });
  const partnerId = reg.data.user.partnerApplication.id;
  const adminToken = await login('root@test.local', 'RootPass123');
  const noReason = await call(`/api/admin/partners/${partnerId}/status`, { method: 'PATCH', token: adminToken, body: { status: 'CLOSED' } });
  assert.equal(noReason.status, 400);
  const ok = await call(`/api/admin/partners/${partnerId}/status`, { method: 'PATCH', token: adminToken, body: { status: 'CLOSED', notes: 'CoA expired' } });
  assert.equal(ok.status, 200);
});

test('admin manages users: create staff, change role, deactivate (revokes session)', async () => {
  const adminToken = await login('root@test.local', 'RootPass123');
  const created = await call('/api/admin/users', { method: 'POST', token: adminToken, body: {
    fullName: 'Sipho Staff', email: 'sipho@test.local', phoneNumber: '0833334444', role: 'KITCHEN_STAFF', password: 'Staff1234',
  } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.user.role, 'KITCHEN_STAFF');

  const bad = await call('/api/admin/users', { method: 'POST', token: adminToken, body: { fullName: 'x', email: 'nope', role: 'GOD', password: '1' } });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.fieldErrors.role);

  const staffToken = await login('sipho@test.local', 'Staff1234');
  const id = created.data.user.id;

  assert.equal((await call(`/api/admin/users/${id}/role`, { method: 'PATCH', token: adminToken, body: { role: 'FULFILMENT_OPERATOR' } })).status, 200);
  // Role change bumps the token version, so the old session no longer works
  assert.equal((await call('/api/auth/me', { token: staffToken })).status, 401);

  assert.equal((await call(`/api/admin/users/${id}/status`, { method: 'PATCH', token: adminToken, body: { active: false } })).status, 200);
  const blocked = await call('/api/auth/login', { method: 'POST', body: { email: 'sipho@test.local', password: 'Staff1234' } });
  assert.equal(blocked.status, 403);
});

test('admin cannot lock themselves out', async () => {
  const adminToken = await login('root@test.local', 'RootPass123');
  const me = await call('/api/auth/me', { token: adminToken });
  const r1 = await call(`/api/admin/users/${me.data.user.id}/status`, { method: 'PATCH', token: adminToken, body: { active: false } });
  assert.equal(r1.status, 409);
  const r2 = await call(`/api/admin/users/${me.data.user.id}/role`, { method: 'PATCH', token: adminToken, body: { role: 'CUSTOMER' } });
  assert.equal(r2.status, 409);
});

test('viewer/auditor can read the audit log but nothing else', async () => {
  const adminToken = await login('root@test.local', 'RootPass123');
  await call('/api/admin/users', { method: 'POST', token: adminToken, body: {
    fullName: 'Ava Auditor', email: 'ava@test.local', phoneNumber: '0835556666', role: 'VIEWER_AUDITOR', password: 'Audit1234',
  } });
  const t = await login('ava@test.local', 'Audit1234');
  assert.equal((await call('/api/admin/audit-logs', { token: t })).status, 200);
  assert.equal((await call('/api/admin/users', { token: t })).status, 403);
});

test('admin dashboard page is served and source files stay blocked', async () => {
  const page = await fetch(`${base}/dashboard/admin`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Partner applications/);
  assert.equal((await fetch(`${base}/server.js`)).status, 404);
  assert.equal((await fetch(`${base}/src/routes/admin.js`)).status, 404);
  assert.equal((await fetch(`${base}/tests/admin-api.test.js`)).status, 404);
});
