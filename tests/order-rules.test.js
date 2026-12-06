'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../src/domain/orders');

const menu = new Map([
  ['a', { id: 'a', name: 'Burger', price_cents: 8900, is_published: true, is_available: true }],
  ['b', { id: 'b', name: 'Chips', price_cents: 2900, is_published: true, is_available: true }],
  ['x', { id: 'x', name: 'Hidden', price_cents: 1000, is_published: false, is_available: true }],
]);

test('pricing: totals use server prices, cents, and the delivery fee', () => {
  const p = r.priceOrder([{ menuItemId: 'a', quantity: 2 }, { menuItemId: 'b', quantity: 3 }], menu, 'DELIVERY');
  assert.deepEqual(p.errors, []);
  assert.equal(p.subtotalCents, 2 * 8900 + 3 * 2900);
  assert.equal(p.deliveryFeeCents, r.DELIVERY_FEE_CENTS);
  assert.equal(p.totalCents, 26500 + r.DELIVERY_FEE_CENTS);
  assert.equal(r.priceOrder([{ menuItemId: 'a', quantity: 1 }], menu, 'COLLECTION').totalCents, 8900);
});

test('pricing: unpublished or unknown items are rejected', () => {
  assert.equal(r.priceOrder([{ menuItemId: 'x', quantity: 1 }], menu, 'COLLECTION').errors.length, 1);
  assert.equal(r.priceOrder([{ menuItemId: 'zzz', quantity: 1 }], menu, 'COLLECTION').errors.length, 1);
});

test('order validation', () => {
  const ok = r.validateOrderRequest({ fulfilmentMethod: 'DELIVERY', serviceArea: 'Soweto', deliveryAddress: '12 Vilakazi St', items: [{ menuItemId: 'a', quantity: 1 }, { menuItemId: 'a', quantity: 2 }] });
  assert.deepEqual(ok.fieldErrors, {});
  assert.equal(ok.value.lines.length, 1, 'duplicate lines merge');
  assert.equal(ok.value.lines[0].quantity, 3);

  assert.ok(r.validateOrderRequest({ fulfilmentMethod: 'DELIVERY', serviceArea: 'Soweto', items: [{ menuItemId: 'a', quantity: 1 }] }).fieldErrors.deliveryAddress);
  assert.ok(r.validateOrderRequest({ fulfilmentMethod: 'COLLECTION', serviceArea: 'Soweto', items: [] }).fieldErrors.items);
  assert.ok(r.validateOrderRequest({ fulfilmentMethod: 'COLLECTION', serviceArea: 'Soweto', items: [{ menuItemId: 'a', quantity: 0 }] }).fieldErrors.items);
  assert.ok(r.validateOrderRequest({ fulfilmentMethod: 'COLLECTION', serviceArea: 'Soweto', items: [{ menuItemId: 'a', quantity: 1.5 }] }).fieldErrors.items);
  assert.ok(r.validateOrderRequest({ fulfilmentMethod: 'BOAT', serviceArea: 'Soweto', items: [{ menuItemId: 'a', quantity: 1 }] }).fieldErrors.fulfilmentMethod);
  assert.equal(r.validateOrderRequest({ fulfilmentMethod: 'COLLECTION', serviceArea: 'S', items: [{ menuItemId: 'a', quantity: 1 }] }).fieldErrors.serviceArea !== undefined, true);
});

test('workflow: valid transitions and no completion before fulfilment', () => {
  const path = ['PLACED', 'PAYMENT_CONFIRMED', 'ACCEPTED', 'PREPARING', 'QUALITY_CHECKED', 'READY_FOR_COLLECTION', 'COMPLETED'];
  for (let i = 0; i < path.length - 1; i++) assert.ok(r.canTransition(path[i], path[i + 1]), `${path[i]}→${path[i + 1]}`);
  for (const s of ['PLACED', 'PAYMENT_CONFIRMED', 'ACCEPTED', 'PREPARING', 'QUALITY_CHECKED']) {
    assert.equal(r.canTransition(s, 'COMPLETED'), false, `${s} cannot complete directly`);
  }
  assert.equal(r.canTransition('PLACED', 'PREPARING'), false);
  assert.equal(r.canTransition('COMPLETED', 'CANCELLED'), false);
});

test('workflow: role permissions per transition', () => {
  const t = (from, to, role, m = 'COLLECTION') => r.checkTransition({ from, to, role, fulfilmentMethod: m });
  assert.equal(t('PAYMENT_CONFIRMED', 'ACCEPTED', 'KITCHEN_MANAGER'), null);
  assert.equal(t('PAYMENT_CONFIRMED', 'ACCEPTED', 'KITCHEN_STAFF').status, 403, 'staff cannot accept');
  assert.equal(t('PAYMENT_CONFIRMED', 'ACCEPTED', 'CUSTOMER').status, 403);
  assert.equal(t('ACCEPTED', 'PREPARING', 'KITCHEN_STAFF'), null);
  assert.equal(t('PREPARING', 'QUALITY_CHECKED', 'KITCHEN_STAFF').status, 409, 'QC only via quality check action');
  assert.equal(t('PLACED', 'PAYMENT_CONFIRMED', 'CUSTOMER').status, 409, 'payment only via payment action');
  assert.equal(t('QUALITY_CHECKED', 'OUT_FOR_DELIVERY', 'FULFILMENT_OPERATOR', 'COLLECTION').status, 409, 'method must match');
  assert.equal(t('QUALITY_CHECKED', 'OUT_FOR_DELIVERY', 'FULFILMENT_OPERATOR', 'DELIVERY'), null);
  assert.equal(t('QUALITY_CHECKED', 'READY_FOR_COLLECTION', 'KITCHEN_STAFF', 'DELIVERY').status, 409);
  assert.equal(t('REFUND_PENDING', 'REFUNDED', 'CENTRAL_OPERATIONS_MANAGER'), null);
  assert.equal(t('REFUND_PENDING', 'REFUNDED', 'VIEWER_AUDITOR').status, 403, 'auditor is read-only');
  assert.equal(t('PLACED', 'CANCELLED', 'CUSTOMER'), null);
});

test('kitchen eligibility', () => {
  const k = { status: 'ACTIVE', service_area: 'Soweto', capacity: 2, operating_hours: null };
  const base = { serviceArea: 'soweto ', activeOrders: 0, itemIds: ['a'], unavailableItemIds: [] };
  assert.equal(r.checkKitchenEligibility(k, base).eligible, true);
  assert.equal(r.checkKitchenEligibility({ ...k, status: 'APPROVED' }, base).eligible, false, 'approved but not active');
  assert.equal(r.checkKitchenEligibility({ ...k, status: 'SUSPENDED' }, base).eligible, false);
  assert.equal(r.checkKitchenEligibility(k, { ...base, serviceArea: 'Sandton' }).eligible, false);
  assert.equal(r.checkKitchenEligibility(k, { ...base, activeOrders: 2 }).eligible, false, 'capacity');
  assert.equal(r.checkKitchenEligibility(k, { ...base, unavailableItemIds: ['a'] }).eligible, false, 'item unavailable');
});

test('operating hours in South African time, including overnight', () => {
  const at = (hhmmUtc) => new Date(`2026-06-01T${hhmmUtc}:00Z`); // SAST = UTC+2
  assert.equal(r.isWithinOperatingHours('09:00-21:00', at('08:00')), true); // 10:00
  assert.equal(r.isWithinOperatingHours('09:00-21:00', at('06:30')), false); // 08:30
  assert.equal(r.isWithinOperatingHours('09:00-21:00', at('19:00')), false); // 21:00 closes
  assert.equal(r.isWithinOperatingHours('18:00-02:00', at('23:00')), true); // 01:00 overnight
  assert.equal(r.isWithinOperatingHours('', at('03:00')), true);
});

test('allocation picks the least-loaded kitchen', () => {
  const pick = r.chooseKitchen([
    { kitchen: { name: 'A', capacity: 10 }, activeOrders: 5 },
    { kitchen: { name: 'B', capacity: 20 }, activeOrders: 5 },
  ]);
  assert.equal(pick.kitchen.name, 'B');
});

test('reports: sales exclude unpaid and refunded orders', () => {
  const orders = [
    { status: 'COMPLETED', kitchen_id: 'k1', total_cents: 1000, created_at: '2026-06-01T10:00:00Z', completed_at: '2026-06-01T10:30:00Z' },
    { status: 'PREPARING', kitchen_id: 'k1', total_cents: 500, created_at: '2026-06-01T11:00:00Z' },
    { status: 'REFUNDED', kitchen_id: 'k1', total_cents: 9999, created_at: '2026-06-01T11:00:00Z' },
    { status: 'PLACED', kitchen_id: 'k2', total_cents: 9999, created_at: '2026-06-01T11:00:00Z' },
  ];
  const s = r.salesReport(orders, { k1: 'One' });
  assert.equal(s.totals.revenueCents, 1500);
  assert.equal(s.totals.orders, 2);
  const p = r.performanceReport(orders, { k1: 'One' });
  assert.equal(p.byStatus.COMPLETED, 1);
  assert.equal(p.kitchens.find((k) => k.kitchenId === 'k1').avgMinutesToComplete, 30);
  const d = r.dashboardBuckets(orders);
  assert.equal(d.inPreparation, 1);
  assert.equal(d.completed, 1);
});
