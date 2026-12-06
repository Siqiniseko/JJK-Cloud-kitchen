'use strict';
/**
 * Order business rules (brief §5–§7). Pure functions with no I/O: pricing, validation,
 * lifecycle transitions and who may perform them, kitchen eligibility, allocation and reports.
 */

const TIME_ZONE = 'Africa/Johannesburg';
const DELIVERY_FEE_CENTS = 2500; // R25.00 flat delivery fee
const MAX_LINES = 30;
const MAX_QTY = 20;

const ORDER_STATUSES = Object.freeze([
  'PLACED', 'PAYMENT_CONFIRMED', 'PAYMENT_FAILED', 'ACCEPTED', 'REJECTED', 'PREPARING', 'QUALITY_CHECKED',
  'READY_FOR_COLLECTION', 'OUT_FOR_DELIVERY', 'COMPLETED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED',
]);

/** Allowed status graph. COMPLETED is only reachable after a fulfilment step. */
const TRANSITIONS = Object.freeze({
  PLACED: ['PAYMENT_CONFIRMED', 'PAYMENT_FAILED', 'CANCELLED'],
  PAYMENT_FAILED: ['PAYMENT_CONFIRMED', 'CANCELLED'],
  PAYMENT_CONFIRMED: ['ACCEPTED', 'REJECTED', 'REFUND_PENDING'],
  ACCEPTED: ['PREPARING', 'REFUND_PENDING'],
  PREPARING: ['QUALITY_CHECKED', 'REFUND_PENDING'],
  QUALITY_CHECKED: ['READY_FOR_COLLECTION', 'OUT_FOR_DELIVERY'],
  READY_FOR_COLLECTION: ['COMPLETED'],
  OUT_FOR_DELIVERY: ['COMPLETED'],
  REJECTED: ['PAYMENT_CONFIRMED', 'REFUND_PENDING'],
  REFUND_PENDING: ['REFUNDED'],
  COMPLETED: [],
  CANCELLED: [],
  REFUNDED: [],
});

/**
 * Who may trigger each transition through the generic status endpoint.
 * 'OPS' = Central Operations Manager (or an ADMIN account). Transitions not listed here
 * happen only through dedicated actions (payment, quality check, reassignment).
 */
const TRANSITION_ACTORS = Object.freeze({
  'PLACED>CANCELLED': ['CUSTOMER', 'OPS'],
  'PAYMENT_FAILED>CANCELLED': ['CUSTOMER', 'OPS'],
  'PAYMENT_CONFIRMED>ACCEPTED': ['KITCHEN_MANAGER'],
  'PAYMENT_CONFIRMED>REJECTED': ['KITCHEN_MANAGER'],
  'PAYMENT_CONFIRMED>REFUND_PENDING': ['CUSTOMER', 'OPS'],
  'ACCEPTED>PREPARING': ['KITCHEN_MANAGER', 'KITCHEN_STAFF'],
  'ACCEPTED>REFUND_PENDING': ['OPS'],
  'PREPARING>REFUND_PENDING': ['OPS'],
  'QUALITY_CHECKED>READY_FOR_COLLECTION': ['KITCHEN_MANAGER', 'KITCHEN_STAFF'],
  'QUALITY_CHECKED>OUT_FOR_DELIVERY': ['FULFILMENT_OPERATOR'],
  'READY_FOR_COLLECTION>COMPLETED': ['KITCHEN_MANAGER', 'KITCHEN_STAFF', 'FULFILMENT_OPERATOR'],
  'OUT_FOR_DELIVERY>COMPLETED': ['FULFILMENT_OPERATOR'],
  'REJECTED>REFUND_PENDING': ['OPS'],
  'REFUND_PENDING>REFUNDED': ['OPS'],
});

/** Statuses that occupy kitchen capacity. */
const ACTIVE_KITCHEN_STATUSES = Object.freeze(['PAYMENT_CONFIRMED', 'ACCEPTED', 'PREPARING', 'QUALITY_CHECKED']);
/** Statuses counted as revenue (paid and not refunded). */
const REVENUE_STATUSES = Object.freeze([
  'PAYMENT_CONFIRMED', 'ACCEPTED', 'PREPARING', 'QUALITY_CHECKED', 'READY_FOR_COLLECTION', 'OUT_FOR_DELIVERY', 'COMPLETED',
]);
const EXCEPTION_STATUSES = Object.freeze(['REJECTED', 'PAYMENT_FAILED', 'REFUND_PENDING']);

function actorClass(role) {
  return role === 'CENTRAL_OPERATIONS_MANAGER' || role === 'ADMIN' ? 'OPS' : role;
}

function canTransition(from, to) {
  return Boolean(TRANSITIONS[from]) && TRANSITIONS[from].includes(to);
}

/**
 * Validates a manual transition: graph, actor role and fulfilment method.
 * Returns null when allowed, otherwise { status, message }.
 */
function checkTransition({ from, to, role, fulfilmentMethod }) {
  if (!canTransition(from, to)) return { status: 409, message: `An order cannot move from ${from} to ${to}.` };
  const actors = TRANSITION_ACTORS[`${from}>${to}`];
  if (!actors) return { status: 409, message: `${to} is set by its own action, not by a status change.` };
  if (!actors.includes(actorClass(role))) return { status: 403, message: 'Your role cannot make this change.' };
  if (to === 'READY_FOR_COLLECTION' && fulfilmentMethod !== 'COLLECTION') {
    return { status: 409, message: 'Only collection orders can be marked ready for collection.' };
  }
  if (to === 'OUT_FOR_DELIVERY' && fulfilmentMethod !== 'DELIVERY') {
    return { status: 409, message: 'Only delivery orders can go out for delivery.' };
  }
  return null;
}

function nextActionsFor({ status, role, fulfilmentMethod }) {
  return (TRANSITIONS[status] || []).filter((to) => !checkTransition({ from: status, to, role, fulfilmentMethod }));
}

/** Validates the customer's checkout request. Returns { value, fieldErrors }. */
function validateOrderRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  const fieldErrors = {};
  const method = b.fulfilmentMethod === 'DELIVERY' ? 'DELIVERY' : b.fulfilmentMethod === 'COLLECTION' ? 'COLLECTION' : null;
  const serviceArea = typeof b.serviceArea === 'string' ? b.serviceArea.trim() : '';
  const deliveryAddress = typeof b.deliveryAddress === 'string' ? b.deliveryAddress.trim() : '';
  const notes = typeof b.notes === 'string' ? b.notes.trim().slice(0, 300) : '';

  if (!method) fieldErrors.fulfilmentMethod = 'Choose collection or delivery.';
  if (serviceArea.length < 2 || serviceArea.length > 120) fieldErrors.serviceArea = 'Choose your service area.';
  if (method === 'DELIVERY' && (deliveryAddress.length < 5 || deliveryAddress.length > 300)) {
    fieldErrors.deliveryAddress = 'Enter a delivery address (5–300 characters).';
  }

  const lines = [];
  if (!Array.isArray(b.items) || b.items.length === 0) {
    fieldErrors.items = 'Add at least one item to your order.';
  } else if (b.items.length > MAX_LINES) {
    fieldErrors.items = `An order can have at most ${MAX_LINES} lines.`;
  } else {
    const merged = new Map();
    for (const raw of b.items) {
      const id = raw && typeof raw.menuItemId === 'string' ? raw.menuItemId : '';
      const qty = raw ? Number(raw.quantity) : NaN;
      if (!id || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
        fieldErrors.items = `Each item needs a quantity from 1 to ${MAX_QTY}.`;
        break;
      }
      const lineNotes = typeof raw.notes === 'string' ? raw.notes.trim().slice(0, 200) : '';
      const key = `${id}|${lineNotes}`;
      const prev = merged.get(key);
      merged.set(key, { menuItemId: id, quantity: (prev ? prev.quantity : 0) + qty, notes: lineNotes });
    }
    for (const line of merged.values()) {
      if (line.quantity > MAX_QTY) fieldErrors.items = `At most ${MAX_QTY} of one item per order.`;
      lines.push(line);
    }
  }

  return {
    value: { fulfilmentMethod: method, serviceArea, deliveryAddress: method === 'DELIVERY' ? deliveryAddress : null, notes, lines },
    fieldErrors,
  };
}

/**
 * Prices order lines against the menu (server-side prices only; client prices are ignored).
 * menuById: Map of id → { id, name, price_cents, is_published, is_available }.
 */
function priceOrder(lines, menuById, fulfilmentMethod) {
  const errors = [];
  const priced = lines.map((line) => {
    const item = menuById.get(line.menuItemId);
    if (!item || !item.is_published || !item.is_available) {
      errors.push(`${item ? item.name : 'An item'} is not available.`);
      return null;
    }
    return {
      menuItemId: item.id,
      itemName: item.name,
      quantity: line.quantity,
      unitPriceCents: item.price_cents,
      lineTotalCents: item.price_cents * line.quantity,
      notes: line.notes || null,
    };
  }).filter(Boolean);
  const subtotalCents = priced.reduce((sum, l) => sum + l.lineTotalCents, 0);
  const deliveryFeeCents = fulfilmentMethod === 'DELIVERY' ? DELIVERY_FEE_CENTS : 0;
  return { errors, lines: priced, subtotalCents, deliveryFeeCents, totalCents: subtotalCents + deliveryFeeCents };
}

function localHHMM(now) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('hour')}:${get('minute')}`;
}

/** Operating hours "HH:MM-HH:MM" (overnight allowed). Empty/unparseable = always open. */
function isWithinOperatingHours(hours, now = new Date()) {
  const m = typeof hours === 'string' ? hours.trim().match(/^(\d{2}):(\d{2})\s*-\s*(\d{2}):(\d{2})$/) : null;
  if (!m) return true;
  const open = `${m[1]}:${m[2]}`;
  const close = `${m[3]}:${m[4]}`;
  const t = localHHMM(now);
  return open <= close ? t >= open && t < close : t >= open || t < close;
}

const sameArea = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/**
 * Kitchen eligibility for a live order: ACTIVE, serves the area, open now, under capacity,
 * and has every requested item available. Returns { eligible, reasons }.
 */
function checkKitchenEligibility(kitchen, { serviceArea, activeOrders = 0, now = new Date(), itemIds = [], unavailableItemIds = [] }) {
  const reasons = [];
  if (!kitchen) return { eligible: false, reasons: ['Kitchen not found.'] };
  if (kitchen.status !== 'ACTIVE') reasons.push('Kitchen is not active.');
  if (!sameArea(kitchen.service_area, serviceArea)) reasons.push('Kitchen does not serve this area.');
  if (!isWithinOperatingHours(kitchen.operating_hours, now)) reasons.push('Kitchen is closed right now.');
  if (activeOrders >= (kitchen.capacity || 1)) reasons.push('Kitchen is at capacity.');
  const missing = itemIds.filter((id) => unavailableItemIds.includes(id));
  if (missing.length) reasons.push('Kitchen does not have every item available.');
  return { eligible: reasons.length === 0, reasons };
}

/** Allocation: lowest load (active orders / capacity), then name for a stable result. */
function chooseKitchen(candidates) {
  return candidates
    .slice()
    .sort((a, b) => a.activeOrders / (a.kitchen.capacity || 1) - b.activeOrders / (b.kitchen.capacity || 1)
      || String(a.kitchen.name).localeCompare(String(b.kitchen.name)))[0] || null;
}

function localDate(iso) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

/** Report 1: sales (paid, not refunded) by local date and kitchen. */
function salesReport(orders, kitchenNames = {}) {
  const rows = new Map();
  for (const o of orders) {
    if (!REVENUE_STATUSES.includes(o.status)) continue;
    const date = localDate(o.created_at);
    const key = `${date}|${o.kitchen_id}`;
    const row = rows.get(key) || { date, kitchenId: o.kitchen_id, kitchenName: kitchenNames[o.kitchen_id] || 'Unknown', orders: 0, revenueCents: 0 };
    row.orders += 1;
    row.revenueCents += o.total_cents;
    rows.set(key, row);
  }
  const list = Array.from(rows.values()).sort((a, b) => b.date.localeCompare(a.date) || a.kitchenName.localeCompare(b.kitchenName));
  return {
    rows: list,
    totals: list.reduce((t, r) => ({ orders: t.orders + r.orders, revenueCents: t.revenueCents + r.revenueCents }), { orders: 0, revenueCents: 0 }),
  };
}

/** Report 2: order status and performance by kitchen. */
function performanceReport(orders, kitchenNames = {}) {
  const byStatus = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0]));
  const kitchens = new Map();
  for (const o of orders) {
    byStatus[o.status] = (byStatus[o.status] || 0) + 1;
    const k = kitchens.get(o.kitchen_id) || {
      kitchenId: o.kitchen_id, kitchenName: kitchenNames[o.kitchen_id] || 'Unknown',
      total: 0, completed: 0, rejected: 0, exceptions: 0, totalMinutes: 0,
    };
    k.total += 1;
    if (o.status === 'COMPLETED') {
      k.completed += 1;
      if (o.completed_at) k.totalMinutes += (new Date(o.completed_at) - new Date(o.created_at)) / 60000;
    }
    if (o.status === 'REJECTED') k.rejected += 1;
    if (EXCEPTION_STATUSES.includes(o.status)) k.exceptions += 1;
    kitchens.set(o.kitchen_id, k);
  }
  return {
    byStatus,
    kitchens: Array.from(kitchens.values()).map(({ totalMinutes, ...k }) => ({
      ...k,
      avgMinutesToComplete: k.completed ? Math.round(totalMinutes / k.completed) : null,
    })),
  };
}

/** Dashboard buckets required by the brief (§7). */
function dashboardBuckets(orders) {
  const b = { awaitingAcceptance: 0, inPreparation: 0, ready: 0, completed: 0, exceptions: 0, awaitingPayment: 0 };
  for (const o of orders) {
    if (o.status === 'PAYMENT_CONFIRMED') b.awaitingAcceptance += 1;
    else if (['ACCEPTED', 'PREPARING', 'QUALITY_CHECKED'].includes(o.status)) b.inPreparation += 1;
    else if (['READY_FOR_COLLECTION', 'OUT_FOR_DELIVERY'].includes(o.status)) b.ready += 1;
    else if (o.status === 'COMPLETED') b.completed += 1;
    else if (EXCEPTION_STATUSES.includes(o.status)) b.exceptions += 1;
    else if (o.status === 'PLACED') b.awaitingPayment += 1;
  }
  return b;
}

module.exports = {
  TIME_ZONE, DELIVERY_FEE_CENTS, ORDER_STATUSES, TRANSITIONS, TRANSITION_ACTORS,
  ACTIVE_KITCHEN_STATUSES, REVENUE_STATUSES, EXCEPTION_STATUSES,
  actorClass, canTransition, checkTransition, nextActionsFor, validateOrderRequest, priceOrder,
  isWithinOperatingHours, checkKitchenEligibility, chooseKitchen, salesReport, performanceReport, dashboardBuckets, sameArea,
};
