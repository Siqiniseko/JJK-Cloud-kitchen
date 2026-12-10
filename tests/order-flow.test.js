'use strict';
// End-to-end order journey through the REST API (in-memory store).
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.DEMO_PASSWORD = 'DemoPass123';
process.env.GEOCODER = 'off'; // no calls to OpenStreetMap from tests

const test = require('node:test');
const assert = require('node:assert/strict');
const { app, seedDemoData } = require('../server');

let server;
let base;
const tokens = {};

async function call(path, { method = 'GET', as, body } = {}) {
  const headers = { 'X-Requested-With': 'fetch', Accept: 'application/json' };
  if (as) headers.Authorization = `Bearer ${tokens[as]}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}

async function login(name, email, password = 'DemoPass123') {
  const r = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  tokens[name] = r.data.accessToken;
}

async function menuIds() {
  const m = await call('/api/catalog/menu?area=Soweto');
  assert.equal(m.status, 200);
  const items = m.data.categories.flatMap((c) => c.items);
  return { burger: items.find((i) => i.name === 'Classic Beef Burger'), chips: items.find((i) => i.name === 'Chips (Regular)') };
}

test.before(async () => {
  await seedDemoData();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  await login('ops', 'ops@jjk.demo');
  await login('manager', 'kitchen@jjk.demo');
  await login('staff', 'staff@jjk.demo');
  await login('driver', 'driver@jjk.demo');
  await login('auditor', 'auditor@jjk.demo');
  await login('customer', 'customer@jjk.demo');
});
test.after(() => new Promise((resolve) => server.close(resolve)));

test('catalogue lists active service areas and the brand menu', async () => {
  const areas = await call('/api/catalog/areas');
  assert.deepEqual(areas.data.areas, ['Soweto']);
  const { burger } = await menuIds();
  assert.equal(burger.priceCents, 8900);
  assert.equal(burger.available, true);
  assert.equal((await call('/api/catalog/menu?area=Sandton')).data.kitchens.length, 0);
});

test('delivery order: menu → kitchen → QC → delivery → completed, fully traceable', async () => {
  const { burger, chips } = await menuIds();
  const placed = await call('/api/orders', { method: 'POST', as: 'customer', body: {
    serviceArea: 'Soweto', fulfilmentMethod: 'DELIVERY', deliveryAddress: '12 Vilakazi St, Orlando West',
    items: [{ menuItemId: burger.id, quantity: 2, priceCents: 1 }, { menuItemId: chips.id, quantity: 1 }],
  } });
  assert.equal(placed.status, 201, JSON.stringify(placed.data));
  const o = placed.data.order;
  assert.equal(o.status, 'PLACED');
  assert.equal(o.totalCents, 2 * 8900 + 2900 + 2500, 'server-side pricing ignores client prices');
  assert.equal(o.kitchen.name, 'Soweto Grill House');
  const id = o.id;
  const status = (as, s, extra = {}) => call(`/api/orders/${id}/status`, { method: 'POST', as, body: { status: s, ...extra } });

  // Kitchen cannot accept before payment
  assert.equal((await status('manager', 'ACCEPTED')).status, 409);

  // Sandbox payment: failure then success
  const failed = await call(`/api/orders/${id}/payment`, { method: 'POST', as: 'customer', body: { simulateFailure: true } });
  assert.equal(failed.data.order.status, 'PAYMENT_FAILED');
  const paid = await call(`/api/orders/${id}/payment`, { method: 'POST', as: 'customer', body: {} });
  assert.equal(paid.data.order.status, 'PAYMENT_CONFIRMED');
  assert.equal(paid.data.order.payment.status, 'CONFIRMED');

  // Kitchen view hides customer contact details (data minimisation)
  const kView = await call(`/api/orders/${id}`, { as: 'staff' });
  assert.equal(kView.data.order.deliveryAddress, null);
  assert.equal(kView.data.order.customerPhone, null);

  assert.equal((await status('staff', 'ACCEPTED')).status, 403, 'staff cannot accept');
  assert.equal((await status('manager', 'ACCEPTED')).data.order.status, 'ACCEPTED');
  assert.equal((await status('staff', 'PREPARING')).data.order.status, 'PREPARING');

  // Failed QC keeps the order in preparation and records the exception
  const qcFail = await call(`/api/orders/${id}/quality-checks`, { method: 'POST', as: 'staff', body: {
    orderAccurate: true, packagingOk: false, foodQualityOk: true, exceptionNotes: 'Lid cracked', correctiveAction: 'Repacked',
  } });
  assert.equal(qcFail.data.order.status, 'PREPARING');
  const qcPass = await call(`/api/orders/${id}/quality-checks`, { method: 'POST', as: 'staff', body: { orderAccurate: true, packagingOk: true, foodQualityOk: true } });
  assert.equal(qcPass.data.order.status, 'QUALITY_CHECKED');
  assert.equal(qcPass.data.order.qualityChecks.length, 2);

  // Delivery steps need a claimed operator
  assert.equal((await status('driver', 'OUT_FOR_DELIVERY')).status, 403);
  const claimed = await call(`/api/orders/${id}/assignment`, { method: 'POST', as: 'driver', body: {} });
  assert.equal(claimed.data.order.fulfilment.status, 'ASSIGNED');
  assert.equal(claimed.data.order.deliveryAddress, '12 Vilakazi St, Orlando West', 'assigned driver sees the address');
  assert.equal((await status('driver', 'OUT_FOR_DELIVERY')).data.order.status, 'OUT_FOR_DELIVERY');
  assert.equal((await status('driver', 'COMPLETED')).status, 400, 'handover recipient required');
  const done = await status('driver', 'COMPLETED', { handoverTo: 'Cathy' });
  assert.equal(done.data.order.status, 'COMPLETED');
  assert.equal(done.data.order.fulfilment.handoverTo, 'Cathy');

  // Customer tracks the full history and leaves feedback once
  const track = await call(`/api/orders/${id}`, { as: 'customer' });
  assert.deepEqual(track.data.order.history.map((h) => h.to), [
    'PLACED', 'PAYMENT_FAILED', 'PAYMENT_CONFIRMED', 'ACCEPTED', 'PREPARING', 'QUALITY_CHECKED', 'OUT_FOR_DELIVERY', 'COMPLETED',
  ]);
  assert.equal((await call(`/api/orders/${id}/feedback`, { method: 'POST', as: 'customer', body: { rating: 5, comment: 'Lekker!' } })).status, 200);
  assert.equal((await call(`/api/orders/${id}/feedback`, { method: 'POST', as: 'customer', body: { rating: 4 } })).status, 409);

  // Reports and audit trail
  const rep = await call('/api/reports', { as: 'ops' });
  assert.ok(rep.data.sales.totals.revenueCents >= o.totalCents);
  const audit = await call('/api/management/audit-logs?action=ORDER_STATUS_CHANGED', { as: 'ops' });
  assert.equal(audit.data.logs.filter((l) => l.targetId === id).length, 4); // accept, prepare, out for delivery, complete
});

test('collection order handed over at the kitchen', async () => {
  const { burger } = await menuIds();
  const id = (await call('/api/orders', { method: 'POST', as: 'customer', body: { serviceArea: 'Soweto', fulfilmentMethod: 'COLLECTION', items: [{ menuItemId: burger.id, quantity: 1 }] } })).data.order.id;
  await call(`/api/orders/${id}/payment`, { method: 'POST', as: 'customer', body: {} });
  const st = (as, s, extra) => call(`/api/orders/${id}/status`, { method: 'POST', as, body: { status: s, ...extra } });
  await st('manager', 'ACCEPTED');
  await st('staff', 'PREPARING');
  await call(`/api/orders/${id}/quality-checks`, { method: 'POST', as: 'staff', body: { orderAccurate: true, packagingOk: true, foodQualityOk: true } });
  assert.equal((await st('staff', 'OUT_FOR_DELIVERY')).status, 403);
  assert.equal((await st('staff', 'READY_FOR_COLLECTION')).data.order.status, 'READY_FOR_COLLECTION');
  assert.equal((await st('staff', 'COMPLETED', { handoverTo: 'Cathy C.' })).data.order.status, 'COMPLETED');
});

test('rejection, reassignment and refund are controlled by operations', async () => {
  const { burger } = await menuIds();
  const id = (await call('/api/orders', { method: 'POST', as: 'customer', body: { serviceArea: 'Soweto', fulfilmentMethod: 'COLLECTION', items: [{ menuItemId: burger.id, quantity: 1 }] } })).data.order.id;
  await call(`/api/orders/${id}/payment`, { method: 'POST', as: 'customer', body: {} });
  assert.equal((await call(`/api/orders/${id}/status`, { method: 'POST', as: 'manager', body: { status: 'REJECTED' } })).status, 400, 'reason required');
  assert.equal((await call(`/api/orders/${id}/status`, { method: 'POST', as: 'manager', body: { status: 'REJECTED', note: 'Gas outage' } })).data.order.status, 'REJECTED');

  // Only one kitchen exists, so there is nowhere eligible to reassign to
  const eligible = await call(`/api/orders/${id}/eligible-kitchens`, { as: 'ops' });
  assert.equal(eligible.data.kitchens.length, 0);
  assert.equal((await call(`/api/orders/${id}/reassign`, { method: 'POST', as: 'customer', body: {} })).status, 403);

  assert.equal((await call(`/api/orders/${id}/status`, { method: 'POST', as: 'ops', body: { status: 'REFUND_PENDING', note: 'Kitchen rejected' } })).data.order.payment.status, 'REFUND_PENDING');
  const refunded = await call(`/api/orders/${id}/status`, { method: 'POST', as: 'ops', body: { status: 'REFUNDED' } });
  assert.equal(refunded.data.order.status, 'REFUNDED');
  assert.equal(refunded.data.order.payment.status, 'REFUNDED');
});

test('kitchen eligibility: unavailable items and suspended kitchens block orders', async () => {
  const { burger, chips } = await menuIds();
  const kitchens = (await call('/api/kitchens/mine', { as: 'manager' })).data.kitchens;
  const k = kitchens[0];
  assert.equal((await call(`/api/kitchens/${k.id}/menu/${burger.id}`, { method: 'PUT', as: 'staff', body: { available: false } })).status, 403);
  await call(`/api/kitchens/${k.id}/menu/${burger.id}`, { method: 'PUT', as: 'manager', body: { available: false } });
  const blocked = await call('/api/orders', { method: 'POST', as: 'customer', body: { serviceArea: 'Soweto', fulfilmentMethod: 'COLLECTION', items: [{ menuItemId: burger.id, quantity: 1 }] } });
  assert.equal(blocked.status, 409);
  assert.equal((await call('/api/orders', { method: 'POST', as: 'customer', body: { serviceArea: 'Soweto', fulfilmentMethod: 'COLLECTION', items: [{ menuItemId: chips.id, quantity: 1 }] } })).status, 201);
  await call(`/api/kitchens/${k.id}/menu/${burger.id}`, { method: 'PUT', as: 'manager', body: { available: true } });

  assert.equal((await call(`/api/kitchens/${k.id}`, { method: 'PATCH', as: 'manager', body: { operatingHours: '25:00-99:00' } })).status, 400);
});

test('permissions: scoping and read-only roles', async () => {
  // Customers only see their own orders; ops/auditor see everything; auditor cannot change anything
  const reg = await call('/api/auth/register', { method: 'POST', body: { fullName: 'Other Person', email: 'other@test.local', phoneNumber: '0820000001', password: 'Other1234', confirmPassword: 'Other1234', termsAccepted: true } });
  assert.equal((await call('/api/auth/verification/confirm', { method: 'POST', body: { email: 'other@test.local', code: reg.data.verification.previewCode } })).status, 200);
  await login('other', 'other@test.local', 'Other1234');
  assert.equal((await call('/api/orders', { as: 'other' })).data.orders.length, 0);
  const all = await call('/api/orders', { as: 'auditor' });
  assert.ok(all.data.orders.length >= 3);
  const someId = all.data.orders[0].id;
  assert.equal((await call(`/api/orders/${someId}`, { as: 'other' })).status, 404);
  assert.equal((await call(`/api/orders/${someId}/status`, { method: 'POST', as: 'auditor', body: { status: 'CANCELLED' } })).status, 403);
  assert.equal((await call('/api/menu/items', { method: 'POST', as: 'auditor', body: { name: 'X' } })).status, 403);
  assert.equal((await call('/api/orders', { method: 'POST', as: 'ops', body: {} })).status, 403, 'only customers place orders');
  assert.equal((await call('/api/orders')).status, 401);
});

test('operations manage the menu; unpublished items are hidden from customers', async () => {
  const menu = await call('/api/menu', { as: 'ops' });
  const cat = menu.data.categories[0];
  const created = await call('/api/menu/items', { method: 'POST', as: 'ops', body: { name: 'Vetkoek', categoryId: cat.id, priceCents: 3500 } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const names = async () => (await call('/api/catalog/menu?area=Soweto')).data.categories.flatMap((c) => c.items).map((i) => i.name);
  assert.equal((await names()).includes('Vetkoek'), false, 'new items start unpublished');
  await call(`/api/menu/items/${created.data.id}`, { method: 'PATCH', as: 'ops', body: { isPublished: true } });
  assert.equal((await names()).includes('Vetkoek'), true);
  assert.equal((await call('/api/menu/items', { method: 'POST', as: 'ops', body: { name: 'Bad', categoryId: cat.id, priceCents: -5 } })).status, 400);
});

test('kitchen manager adds a food photo that customers see on the menu', async () => {
  const { burger } = await menuIds();
  const kitchenId = (await call('/api/kitchens/mine', { as: 'manager' })).data.kitchens[0].id;
  const url = `/api/kitchens/${kitchenId}/menu/${burger.id}/photo`;
  // A tiny but real PNG (1×1 pixel).
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const send = (as, bytes, type, name) => {
    const form = new FormData();
    form.append('photo', new Blob([bytes], { type }), name);
    return fetch(base + url, { method: 'PUT', headers: { 'X-Requested-With': 'fetch', Authorization: `Bearer ${tokens[as]}` }, body: form })
      .then(async (res) => ({ status: res.status, data: await res.json() }));
  };

  assert.equal((await send('staff', png, 'image/png', 'a.png')).status, 403, 'staff cannot change photos');
  assert.equal((await send('manager', Buffer.from('not an image'), 'image/png', 'a.png')).status, 400, 'content is checked, not the file name');
  const saved = await send('manager', png, 'image/png', 'burger.png');
  assert.equal(saved.status, 200, JSON.stringify(saved.data));

  const item = (await menuIds()).burger;
  assert.equal(item.photoUrl, saved.data.photoUrl);
  const img = await fetch(base + item.photoUrl);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');

  assert.equal((await call(url, { method: 'DELETE', as: 'manager' })).status, 200);
  assert.equal((await menuIds()).burger.photoUrl, null);
  assert.equal((await fetch(base + item.photoUrl)).status, 404);
});

test('each kitchen role lands on its own page', async () => {
  const route = async (email) => (await call('/api/auth/login', { method: 'POST', body: { email, password: 'DemoPass123' } })).data.user.dashboardRoute;
  assert.equal(await route('kitchen@jjk.demo'), '/Kitchen.html');
  assert.equal(await route('staff@jjk.demo'), '/Staff.html');
  const page = await fetch(base + '/Staff.html');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /data-page="staff"/);
});

test('the kitchen manager creates a staff login that works straight away', async () => {
  const kitchenId = (await call('/api/kitchens/mine', { as: 'manager' })).data.kitchens[0].id;
  const url = `/api/kitchens/${kitchenId}/staff-accounts`;
  const body = { fullName: 'Nomsa Dlamini', email: 'nomsa@test.local', phoneNumber: '0821234567', password: 'Start1234' };

  assert.equal((await call(url, { method: 'POST', as: 'staff', body })).status, 403, 'staff cannot create logins');
  const weak = await call(url, { method: 'POST', as: 'manager', body: { ...body, password: 'short' } });
  assert.equal(weak.status, 400);
  assert.ok(weak.data.fieldErrors.password);

  const created = await call(url, { method: 'POST', as: 'manager', body });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal((await call(url, { method: 'POST', as: 'manager', body })).status, 409, 'one account per email');

  const kitchen = (await call('/api/kitchens/mine', { as: 'manager' })).data.kitchens[0];
  assert.ok(kitchen.staff.some((s) => s.email === 'nomsa@test.local'), 'linked to the kitchen');

  const signIn = await call('/api/auth/login', { method: 'POST', body: { email: 'nomsa@test.local', password: 'Start1234' } });
  assert.equal(signIn.status, 200);
  assert.equal(signIn.data.user.role, 'KITCHEN_STAFF');
  assert.equal(signIn.data.user.dashboardRoute, '/Staff.html');
  tokens.nomsa = signIn.data.accessToken;
  assert.equal((await call('/api/kitchens/mine', { as: 'nomsa' })).data.kitchens[0].id, kitchenId);
});

test('operations, drivers and auditors each have their own page', async () => {
  const route = async (email) => (await call('/api/auth/login', { method: 'POST', body: { email, password: 'DemoPass123' } })).data.user.dashboardRoute;
  assert.equal(await route('ops@jjk.demo'), '/Operations.html');
  assert.equal(await route('driver@jjk.demo'), '/Driver.html');
  assert.equal(await route('auditor@jjk.demo'), '/Auditor.html');
  for (const [page, name] of [['/Operations.html', 'ops'], ['/Driver.html', 'driver'], ['/Auditor.html', 'auditor']]) {
    const res = await fetch(base + page);
    assert.equal(res.status, 200);
    assert.match(await res.text(), new RegExp(`data-page="${name}"`));
  }
});

test('quality problems are visible to operations and auditors only, and the audit log names who acted', async () => {
  const { burger } = await menuIds();
  const id = (await call('/api/orders', { method: 'POST', as: 'customer', body: { serviceArea: 'Soweto', fulfilmentMethod: 'COLLECTION', items: [{ menuItemId: burger.id, quantity: 1 }] } })).data.order.id;
  await call(`/api/orders/${id}/payment`, { method: 'POST', as: 'customer', body: {} });
  await call(`/api/orders/${id}/status`, { method: 'POST', as: 'manager', body: { status: 'ACCEPTED' } });
  await call(`/api/orders/${id}/status`, { method: 'POST', as: 'staff', body: { status: 'PREPARING' } });
  const failed = await call(`/api/orders/${id}/quality-checks`, { method: 'POST', as: 'staff', body: {
    orderAccurate: true, packagingOk: false, foodQualityOk: true, exceptionNotes: 'Lid not sealed', correctiveAction: 'Repacked',
  } });
  assert.equal(failed.status, 200);

  const seen = await call('/api/quality-exceptions', { as: 'auditor' });
  assert.equal(seen.status, 200);
  const row = seen.data.exceptions.find((x) => x.orderId === id);
  assert.ok(row, 'failed check listed');
  assert.equal(row.packagingOk, false);
  assert.equal(row.resolved, false);
  assert.equal((await call('/api/quality-exceptions', { as: 'ops' })).status, 200);
  assert.equal((await call('/api/quality-exceptions', { as: 'staff' })).status, 403);
  assert.equal((await call('/api/quality-exceptions', { as: 'driver' })).status, 403);
  const auditorView = await call(`/api/orders/${id}`, { as: 'auditor' });
  assert.equal(auditorView.data.order.customerPhone, null, 'auditors do not see customer contact details');

  const logs = await call('/api/management/audit-logs?limit=50', { as: 'auditor' });
  assert.equal(logs.status, 200);
  const qc = logs.data.logs.find((l) => l.action === 'QUALITY_CHECK_FAILED');
  assert.ok(qc && qc.actor && qc.actor.role === 'KITCHEN_STAFF', 'audit entries name the person and role');
  assert.equal((await call('/api/management/audit-logs', { as: 'driver' })).status, 403);
});

test('a kitchen sells its own products, each with a photo, and orders for them go to that kitchen', async () => {
  const store = require('../src/db/store');
  const kitchenId = (await call('/api/kitchens/mine', { as: 'manager' })).data.kitchens[0].id;
  const category = (await call('/api/menu', { as: 'manager' })).data.categories[0];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const create = (as, fields, withPhoto = true, kid = kitchenId) => {
    const form = new FormData();
    Object.entries(fields).forEach(([k, v]) => form.append(k, String(v)));
    if (withPhoto) form.append('photo', new Blob([png], { type: 'image/png' }), 'kota.png');
    return fetch(`${base}/api/kitchens/${kid}/products`, { method: 'POST', headers: { 'X-Requested-With': 'fetch', Authorization: `Bearer ${tokens[as]}` }, body: form })
      .then(async (res) => ({ status: res.status, data: await res.json() }));
  };
  const fields = { name: 'Chicken Mayo Kota', categoryId: category.id, priceCents: 6500, description: 'Quarter loaf, chips, chicken mayo', allergens: 'gluten, egg' };

  // A photo is required, and only the kitchen manager (or operations) adds products.
  const noPhoto = await create('manager', fields, false);
  assert.equal(noPhoto.status, 400);
  assert.ok(noPhoto.data.fieldErrors.photo);
  assert.equal((await create('staff', fields)).status, 403, 'staff cannot add products');
  assert.equal((await create('manager', fields, true, '00000000-0000-4000-8000-000000000000')).status, 404, 'not your kitchen');
  assert.equal((await create('manager', { ...fields, priceCents: 0 })).status, 400);

  const made = await create('manager', fields);
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const product = made.data;
  assert.equal(product.kitchenId, kitchenId);
  assert.ok(product.photoUrl);
  assert.equal((await fetch(base + product.photoUrl)).status, 200);

  // It shows on the kitchen's page and its menu, never on the shared brand menu.
  const mine = (await call('/api/kitchens/mine', { as: 'manager' })).data.kitchens[0];
  assert.ok(mine.products.some((p) => p.id === product.id));
  assert.ok(!(await call('/api/menu', { as: 'ops' })).data.items.some((i) => i.id === product.id));
  const onMenu = (await call(`/api/catalog/menu?area=Soweto&kitchen=${kitchenId}`)).data.categories.flatMap((c) => c.items).find((i) => i.id === product.id);
  assert.ok(onMenu && onMenu.available && onMenu.kitchenId === kitchenId && onMenu.photoUrl);
  assert.equal((await call(`/api/kitchens/${kitchenId}/menu/${product.id}/photo`, { method: 'DELETE', as: 'manager' })).status, 400, 'a product keeps its photo');

  // A second kitchen in the same area does not list this product.
  const [other] = await store.insert('kitchens', { name: 'Other Kitchen', service_area: 'Soweto', status: 'ACTIVE', capacity: 50, operating_hours: null });
  const otherMenu = (await call(`/api/catalog/menu?area=Soweto&kitchen=${other.id}`)).data.categories.flatMap((c) => c.items);
  assert.ok(!otherMenu.some((i) => i.id === product.id));
  const otherProduct = (await create('ops', { ...fields, name: 'Other Kota' }, true, other.id)).data;

  // Orders with the product go to its kitchen; one kitchen per order.
  const order = (body) => call('/api/orders', { method: 'POST', as: 'customer', body: { serviceArea: 'Soweto', fulfilmentMethod: 'COLLECTION', ...body } });
  const placed = await order({ items: [{ menuItemId: product.id, quantity: 2 }] });
  assert.equal(placed.status, 201, JSON.stringify(placed.data));
  assert.equal(placed.data.order.kitchen.id, kitchenId);
  assert.equal(placed.data.order.totalCents, 13000);
  assert.equal((await order({ items: [{ menuItemId: product.id, quantity: 1 }, { menuItemId: otherProduct.id, quantity: 1 }] })).status, 400, 'mixed kitchens');
  assert.equal((await order({ kitchenId: other.id, items: [{ menuItemId: product.id, quantity: 1 }] })).status, 400, 'wrong kitchen');
  const { burger } = await menuIds();
  const chosen = await order({ kitchenId: other.id, items: [{ menuItemId: burger.id, quantity: 1 }] });
  assert.equal(chosen.data.order.kitchen.id, other.id, 'brand dishes go to the kitchen the customer chose');

  // Edit, switch off, then remove. A product that was ordered is archived so old orders keep their lines.
  const edited = await call(`/api/kitchens/${kitchenId}/products/${product.id}`, { method: 'PATCH', as: 'manager', body: { priceCents: 7000 } });
  assert.equal(edited.data.priceCents, 7000);
  assert.equal((await call(`/api/kitchens/${kitchenId}/menu/${product.id}`, { method: 'PUT', as: 'manager', body: { available: false } })).status, 200);
  assert.equal((await order({ items: [{ menuItemId: product.id, quantity: 1 }] })).status, 409, 'switched off');
  assert.equal((await call(`/api/kitchens/${kitchenId}/products/${product.id}`, { method: 'DELETE', as: 'manager' })).status, 200);
  assert.ok(!(await call('/api/kitchens/mine', { as: 'manager' })).data.kitchens[0].products.some((p) => p.id === product.id));
  assert.ok((await store.get('menu_items', { id: product.id })).archived_at, 'ordered product is archived');
  assert.equal((await call(`/api/orders/${placed.data.order.id}`, { as: 'customer' })).data.order.items[0].name, 'Chicken Mayo Kota');
  assert.equal((await call(`/api/kitchens/${other.id}/products/${otherProduct.id}`, { method: 'DELETE', as: 'ops' })).status, 200);
  assert.equal(await store.get('menu_items', { id: otherProduct.id }), null, 'never-ordered product is deleted');

  await store.update('kitchens', { id: other.id }, { status: 'SUSPENDED' });
});

test('customers find the kitchens near them, and delivery stays inside each kitchen\'s distance', async () => {
  const geo = require('../src/services/geo');
  // Vilakazi Street, Soweto → Orlando West is under 1 km; → Sandton is about 20 km.
  const kitchenAt = { lat: -26.2385, lng: 27.9086 };
  const near = { lat: -26.2360, lng: 27.9150 };
  const far = { lat: -26.1076, lng: 28.0567 };
  assert.ok(geo.distanceKm(kitchenAt, near) < 1);
  assert.ok(Math.abs(geo.distanceKm(kitchenAt, far) - 22) < 3);
  assert.equal(geo.position('abc', 1), null);
  assert.equal(geo.position(0, 0), null);
  assert.equal(geo.position(91, 0), null);

  const kitchenId = (await call('/api/kitchens/mine', { as: 'manager' })).data.kitchens[0].id;
  // Not placed yet: the kitchen is left out of "near me", and counted.
  const before = await call(`/api/catalog/nearby?lat=${near.lat}&lng=${near.lng}`);
  assert.equal(before.status, 200);
  assert.ok(!before.data.kitchens.some((k) => k.id === kitchenId));
  assert.ok(before.data.withoutLocation >= 1);
  assert.equal((await call('/api/catalog/nearby?lat=x&lng=1')).status, 400);

  // The manager sets the position and delivery distance; staff cannot.
  const set = (as, body) => call(`/api/kitchens/${kitchenId}`, { method: 'PATCH', as, body });
  assert.equal((await set('staff', { latitude: kitchenAt.lat, longitude: kitchenAt.lng })).status, 403);
  assert.equal((await set('manager', { latitude: 200, longitude: 1 })).status, 400);
  assert.equal((await set('manager', { deliveryRadiusKm: 0 })).status, 400);
  assert.equal((await set('manager', { latitude: kitchenAt.lat, longitude: kitchenAt.lng, locationLabel: 'Vilakazi St, Orlando West', deliveryRadiusKm: 5 })).status, 200);
  const mine = (await call('/api/kitchens/mine', { as: 'manager' })).data.kitchens[0];
  assert.equal(mine.latitude, kitchenAt.lat);
  assert.equal(mine.deliveryRadiusKm, 5);

  const nearList = (await call(`/api/catalog/nearby?lat=${near.lat}&lng=${near.lng}`)).data.kitchens;
  const here = nearList.find((k) => k.id === kitchenId);
  assert.ok(here && here.distanceKm < 1 && here.deliversToYou && here.acceptingOrders);
  const farOne = (await call(`/api/catalog/nearby?lat=${far.lat}&lng=${far.lng}`)).data.kitchens.find((k) => k.id === kitchenId);
  assert.ok(farOne.distanceKm > 15 && !farOne.deliversToYou, 'too far to deliver');

  // Delivery to a far position is refused; collection is fine; a near delivery keeps the position for the driver.
  const { burger } = await menuIds();
  const order = (method, at) => call('/api/orders', { method: 'POST', as: 'customer', body: {
    serviceArea: 'Soweto', kitchenId, fulfilmentMethod: method, deliveryAddress: method === 'DELIVERY' ? '1 Test Street, Soweto' : '',
    deliveryLatitude: at && at.lat, deliveryLongitude: at && at.lng, items: [{ menuItemId: burger.id, quantity: 1 }],
  } });
  const tooFar = await order('DELIVERY', far);
  assert.equal(tooFar.status, 409);
  assert.match(tooFar.data.error, /Delivers up to 5 km/);
  assert.equal((await order('COLLECTION', far)).status, 201);
  const ok = await order('DELIVERY', near);
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  assert.deepEqual(ok.data.order.deliveryPosition, near);
  assert.equal((await order('DELIVERY', null)).status, 201, 'without a shared position the area decides');

  // Address lookups need a login; with lookups switched off they answer 503, not an error page.
  assert.equal((await call('/api/geo/search?q=Vilakazi')).status, 401);
  assert.equal((await call('/api/geo/search?q=Vilakazi', { as: 'customer' })).status, 503);
  assert.equal((await call('/api/geo/search?q=ab', { as: 'customer' })).status, 400);
});
