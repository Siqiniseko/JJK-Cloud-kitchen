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
// New sign-ups verify with the code; without an email service the test server returns it as a preview.
async function verify(email, reg) {
  const code = reg.data.verification.previewCode;
  assert.match(code, /^\d{6}$/);
  const r = await call('/api/auth/verification/confirm', { method: 'POST', body: { email, code } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r;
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
  await verify('cathy@test.local', reg);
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

test('a new account must verify its email or phone before it can sign in', async () => {
  const body = { fullName: 'Vera Verify', email: 'vera@test.local', phoneNumber: '082 555 0101', password: 'Verify123', confirmPassword: 'Verify123', termsAccepted: true };
  const reg = await call('/api/auth/register', { method: 'POST', body });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.user.emailVerified, false);
  assert.equal(reg.data.verification.required, true);
  assert.equal(reg.data.verification.channel, 'email');
  assert.equal(reg.data.verification.sentTo, 'v***@test.local');
  assert.equal(reg.data.accessToken, undefined, 'no session before verifying');

  const blocked = await call('/api/auth/login', { method: 'POST', body: { email: body.email, password: body.password } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.verificationRequired, true);
  assert.equal(blocked.data.accessToken, undefined);

  // Asking again within a minute is refused; the first code still works.
  const tooSoon = await call('/api/auth/verification/send', { method: 'POST', body: { email: body.email, channel: 'sms' } });
  assert.equal(tooSoon.status, 429);

  const wrong = await call('/api/auth/verification/confirm', { method: 'POST', body: { email: body.email, code: reg.data.verification.previewCode === '000000' ? '111111' : '000000' } });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error, /4 tries left/);

  const ok = await verify(body.email, reg);
  assert.equal(ok.data.user.emailVerified, true);
  assert.ok(ok.data.accessToken, 'verifying signs the person in');
  const again = await call('/api/auth/verification/confirm', { method: 'POST', body: { email: body.email, code: reg.data.verification.previewCode } });
  assert.equal(again.status, 400, 'a code works only once');
  assert.ok(await login(body.email, body.password));

  // Already verified (or unknown) accounts get the same neutral answer.
  const neutral = await call('/api/auth/verification/send', { method: 'POST', body: { email: 'nobody@test.local' } });
  assert.equal(neutral.status, 200);
  assert.equal(neutral.data.verification.required, false);

  const logs = await call('/api/management/audit-logs?action=ACCOUNT_VERIFIED', { token: await opsLogin() });
  assert.ok(logs.data.logs.some((l) => l.targetId === ok.data.user.id));
});

test('codes go by email while SMS is not set up, and too many wrong codes lock the code', async () => {
  const body = { fullName: 'Sam Sms', email: 'sam@test.local', phoneNumber: '082 555 0202', password: 'SmsPass123', confirmPassword: 'SmsPass123', termsAccepted: true, verifyBy: 'sms' };
  const reg = await call('/api/auth/register', { method: 'POST', body });
  assert.equal(reg.data.verification.channel, 'email', 'asking for SMS falls back to email');
  assert.equal(reg.data.verification.sentTo, 's**@test.local');
  assert.equal(reg.data.verification.channels.sms, false, 'the SMS option is not offered');
  const bad = reg.data.verification.previewCode === '999999' ? '888888' : '999999';
  for (let i = 0; i < 5; i++) await call('/api/auth/verification/confirm', { method: 'POST', body: { email: body.email, code: bad } });
  const locked = await call('/api/auth/verification/confirm', { method: 'POST', body: { email: body.email, code: reg.data.verification.previewCode } });
  assert.equal(locked.status, 429, 'locked after 5 wrong tries');
  const users = await call('/api/management/users?search=sam@test.local', { token: await opsLogin() });
  assert.equal(users.status, 200);
});

test('accounts made by operations or a kitchen manager are verified already', async () => {
  const token = await opsLogin();
  const made = await call('/api/management/users', { method: 'POST', token, body: {
    fullName: 'Dina Driver', email: 'dina@test.local', phoneNumber: '0833330000', role: 'FULFILMENT_OPERATOR', password: 'Driver1234',
  } });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  assert.ok(await login('dina@test.local', 'Driver1234'));
});

test('password reset codes are sent to the person, not shown, when a provider is set up', async () => {
  const notify = require('../src/services/notify');
  assert.equal(notify.toE164('082 123 4567'), '+27821234567');
  assert.equal(notify.toE164('+44 7700 900123'), '+447700900123');
  assert.equal(notify.toE164('12'), null);
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.deepEqual(notify.channels(), { email: false, sms: false });
    const r = await call('/api/auth/forgot-password', { method: 'POST', body: { email: 'opsboss@test.local' } });
    assert.equal(r.status, 503, 'production without an email service never reveals the code');
    assert.equal(r.data.previewCode, undefined);
  } finally {
    process.env.NODE_ENV = prev;
  }
});

test('with an email service set up, the code is emailed and never shown on screen', async () => {
  const notify = require('../src/services/notify');
  const sent = [];
  notify.useTestTransport({ sendMail: async (msg) => { sent.push(msg); } });
  try {
    const body = { fullName: 'Gugu Gmail', email: 'gugu@test.local', phoneNumber: '082 555 0303', password: 'Gmail12345', confirmPassword: 'Gmail12345', termsAccepted: true };
    const reg = await call('/api/auth/register', { method: 'POST', body });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.verification.previewCode, undefined, 'no code in the response');
    assert.equal(reg.data.verification.sendError, undefined);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'gugu@test.local');
    assert.match(sent[0].subject, /Verify your JJKhozatech account/);
    const code = sent[0].text.match(/\d{6}/)[0];
    assert.match(sent[0].html, new RegExp(code));
    const ok = await call('/api/auth/verification/confirm', { method: 'POST', body: { email: body.email, code } });
    assert.equal(ok.status, 200);

    const reset = await call('/api/auth/forgot-password', { method: 'POST', body: { email: body.email } });
    assert.equal(reset.status, 200);
    assert.equal(reset.data.previewCode, undefined);
    assert.match(reset.data.message, /g\*+@test\.local/);
    assert.match(sent[1].subject, /Reset your JJKhozatech password/);
  } finally {
    notify.useTestTransport(null);
  }
});

test('Gmail settings switch email sending on, even in production', () => {
  const notify = require('../src/services/notify');
  const saved = { NODE_ENV: process.env.NODE_ENV, GMAIL_USER: process.env.GMAIL_USER, GMAIL_APP_PASSWORD: process.env.GMAIL_APP_PASSWORD };
  process.env.NODE_ENV = 'production';
  try {
    assert.equal(notify.channels().email, false);
    process.env.GMAIL_USER = 'jjk.kitchen@gmail.com';
    process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';
    assert.equal(notify.emailReady(), true);
    assert.deepEqual(notify.channels(), { email: true, sms: false });
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
