'use strict';
/**
 * Ordering service: menu, catalogue, orders, payments (sandbox), quality checks,
 * fulfilment, feedback, kitchen self-service, dashboards and reports.
 * Authorisation is enforced here, per action and per record (least privilege).
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const store = require('../db/store');
const photos = require('../db/photos');
const rules = require('../domain/orders');
const geo = require('./geo');

class AppError extends Error {
  constructor(status, message, fieldErrors) {
    super(message);
    this.status = status;
    this.fieldErrors = fieldErrors;
  }
}

const OPS_ROLES = ['CENTRAL_OPERATIONS_MANAGER'];
const READ_ALL_ROLES = [...OPS_ROLES, 'VIEWER_AUDITOR'];
const KITCHEN_ROLES = ['KITCHEN_MANAGER', 'KITCHEN_STAFF'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FULFILMENT_VISIBLE = ['ACCEPTED', 'PREPARING', 'QUALITY_CHECKED', 'READY_FOR_COLLECTION', 'OUT_FOR_DELIVERY', 'COMPLETED'];

const isOps = (u) => OPS_ROLES.includes(u.role);
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const photoUrl = (kitchenId, itemId, updatedAt) =>
  `/api/catalog/photos/${kitchenId}/${itemId}?v=${encodeURIComponent(String(updatedAt || ''))}`;
const bannerUrl = (kitchenId, updatedAt) =>
  `/api/catalog/banners/${kitchenId}?v=${encodeURIComponent(String(updatedAt || ''))}`;

// The file's first bytes decide its type, not the name or what the browser claims.
function imageTypeOf(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buffer.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const requireRoles = (user, roles) => {
  if (!roles.includes(user.role)) throw new AppError(403, 'Your role cannot do this.');
};
const requireUuid = (id, what = 'Record') => {
  if (!UUID.test(String(id || ''))) throw new AppError(404, `${what} not found.`);
};

function createOrderingService({ repo, validators }) {
  async function audit(user, action, targetId, details) {
    await repo.recordAudit(user ? user.id : 'system', action, targetId, details);
  }

  async function history(order, from, to, user, note) {
    await store.insert('order_status_history', {
      order_id: order.id, from_status: from, to_status: to,
      actor_user_id: user ? user.id : null, actor_role: user ? user.role : 'SYSTEM', note: note || null,
    });
  }

  // ---------------------------------------------------------------- Kitchens & scope
  async function kitchenIdsForUser(user) {
    const ids = new Set();
    if (user.role === 'KITCHEN_MANAGER') {
      const partnerIds = await repo.listPartnerIdsForUser(user.id);
      if (partnerIds.length) {
        (await store.list('kitchens', { in: { partner_id: partnerIds } })).forEach((k) => ids.add(k.id));
      }
    }
    if (KITCHEN_ROLES.includes(user.role)) {
      (await store.list('kitchen_members', { match: { user_id: user.id } })).forEach((m) => ids.add(m.kitchen_id));
    }
    return Array.from(ids);
  }

  async function activeOrderCount(kitchenId) {
    return (await store.list('orders', { match: { kitchen_id: kitchenId }, in: { status: rules.ACTIVE_KITCHEN_STATUSES } })).length;
  }

  async function unavailableItemIds(kitchenId) {
    return (await store.list('kitchen_menu_items', { match: { kitchen_id: kitchenId, is_available: false } })).map((r) => r.menu_item_id);
  }

  async function evaluateKitchens(kitchens, { serviceArea, itemIds = [], now = new Date() }) {
    return Promise.all(kitchens.map(async (kitchen) => {
      const [activeOrders, unavailable] = await Promise.all([activeOrderCount(kitchen.id), unavailableItemIds(kitchen.id)]);
      const result = rules.checkKitchenEligibility(kitchen, { serviceArea, activeOrders, now, itemIds, unavailableItemIds: unavailable });
      return { kitchen, activeOrders, unavailable, ...result };
    }));
  }

  async function kitchensInArea(area) {
    const active = await store.list('kitchens', { match: { status: 'ACTIVE' } });
    return active.filter((k) => rules.sameArea(k.service_area, area));
  }

  // ---------------------------------------------------------------- Locations
  const kitchenPosition = (k) => geo.position(k.latitude, k.longitude);
  const radiusOf = (k) => Number(k.delivery_radius_km) || 8;
  const round1 = (n) => Math.round(n * 10) / 10;

  /** Active kitchens nearest first, with how far away they are and whether they deliver there. */
  async function nearbyKitchens(lat, lng) {
    const here = geo.position(lat, lng);
    if (!here) throw new AppError(400, 'We could not read your location. Please try again or choose your area.');
    const active = await store.list('kitchens', { match: { status: 'ACTIVE' } });
    const placed = active.filter(kitchenPosition);
    const evaluated = await Promise.all(placed.map(async (k) => (await evaluateKitchens([k], { serviceArea: k.service_area }))[0]));
    const kitchens = evaluated.map((e) => {
      const k = e.kitchen;
      const distance = geo.distanceKm(here, kitchenPosition(k));
      return {
        id: k.id, name: k.name, serviceArea: k.service_area, operatingHours: k.operating_hours,
        distanceKm: round1(distance), deliveryRadiusKm: radiusOf(k), deliversToYou: distance <= radiusOf(k),
        acceptingOrders: e.eligible, locationLabel: k.location_label || null,
        bannerUrl: k.banner_path ? bannerUrl(k.id, k.banner_updated_at) : null,
      };
    }).sort((a, b) => a.distanceKm - b.distanceKm || a.name.localeCompare(b.name));
    return { kitchens, withoutLocation: active.length - placed.length };
  }

  function lookupFailed(err) {
    if (err instanceof AppError) return err;
    return new AppError(err && err.status === 503 ? 503 : 502, err && err.status === 503 ? err.message : 'The address service did not answer. Please try again in a moment.');
  }

  async function searchPlaces(query) {
    const q = str(query, 150);
    if (q.length < 3) throw new AppError(400, 'Type at least 3 letters of the address, street or suburb.');
    try { return { places: await geo.search(q) }; } catch (err) { throw lookupFailed(err); }
  }

  async function placeAt(lat, lng) {
    if (!geo.position(lat, lng)) throw new AppError(400, 'We could not read that location.');
    try { return { place: await geo.reverse(lat, lng) }; } catch (err) { throw lookupFailed(err); }
  }

  // ---------------------------------------------------------------- Catalogue (customer)
  async function serviceAreas() {
    const active = await store.list('kitchens', { match: { status: 'ACTIVE' } });
    const seen = new Map();
    active.forEach((k) => { const key = k.service_area.trim().toLowerCase(); if (!seen.has(key)) seen.set(key, k.service_area.trim()); });
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  }

  async function menuForArea(area, kitchenId) {
    const serviceArea = str(area, 120);
    if (serviceArea.length < 2) throw new AppError(400, 'Choose a service area.');
    const [kitchens, categories, allItems] = await Promise.all([
      kitchensInArea(serviceArea).then((list) => (kitchenId ? list.filter((k) => k.id === String(kitchenId)) : list)),
      store.list('menu_categories', { match: { is_active: true }, orderBy: 'sort_order', ascending: true }),
      store.list('menu_items', { match: { is_published: true, is_available: true }, orderBy: 'name', ascending: true }),
    ]);
    const kitchenById = new Map(kitchens.map((k) => [k.id, k]));
    const evaluated = await evaluateKitchens(kitchens, { serviceArea });
    const open = evaluated.filter((e) => e.eligible);
    const photoRows = kitchens.length
      ? (await store.list('kitchen_menu_items', { in: { kitchen_id: kitchens.map((k) => k.id) } })).filter((r) => r.photo_path)
      : [];
    const openIds = open.map((e) => e.kitchen.id);
    const photoFor = (item) => {
      const rows = photoRows.filter((r) => r.menu_item_id === item.id && (!item.kitchen_id || r.kitchen_id === item.kitchen_id));
      const row = rows.find((r) => openIds.includes(r.kitchen_id)) || rows[0];
      return row ? photoUrl(row.kitchen_id, item.id, row.photo_updated_at) : null;
    };
    // Brand dishes, plus each listed kitchen's own products (only once they have a photo).
    const items = allItems
      .filter((i) => !i.archived_at && (!i.kitchen_id || kitchenById.has(i.kitchen_id)))
      .filter((i) => !i.kitchen_id || photoFor(i));
    const availableAt = (i) => open.some((e) => (!i.kitchen_id || e.kitchen.id === i.kitchen_id) && !e.unavailable.includes(i.id));
    const shaped = categories.map((c) => ({
      id: c.id,
      name: c.name,
      items: items.filter((i) => i.category_id === c.id)
        // A kitchen's own products first, then the brand dishes.
        .sort((a, b) => (a.kitchen_id ? 0 : 1) - (b.kitchen_id ? 0 : 1))
        .map((i) => ({
          id: i.id, name: i.name, description: i.description, priceCents: i.price_cents, allergens: i.allergens,
          available: availableAt(i),
          photoUrl: photoFor(i),
          kitchenId: i.kitchen_id || null,
          kitchenName: i.kitchen_id ? kitchenById.get(i.kitchen_id).name : null,
        })),
    })).filter((c) => c.items.length);
    return {
      serviceArea,
      deliveryFeeCents: rules.DELIVERY_FEE_CENTS,
      kitchens: evaluated.map((e) => ({
        id: e.kitchen.id, name: e.kitchen.name, operatingHours: e.kitchen.operating_hours, acceptingOrders: e.eligible,
        bannerUrl: e.kitchen.banner_path ? bannerUrl(e.kitchen.id, e.kitchen.banner_updated_at) : null,
  })),
      categories: shaped,
    };
  }

  // ---------------------------------------------------------------- Menu management
  async function staffMenu(user) {
    requireRoles(user, [...READ_ALL_ROLES, ...KITCHEN_ROLES]);
    const [categories, items] = await Promise.all([
      store.list('menu_categories', { orderBy: 'sort_order', ascending: true }),
      store.list('menu_items', { orderBy: 'name', ascending: true }),
    ]);
    return {
      categories: categories.map((c) => ({ id: c.id, name: c.name, sortOrder: c.sort_order, isActive: c.is_active })),
      // The brand menu only. Each kitchen's own products come with /kitchens/mine.
      items: items.filter((i) => !i.kitchen_id).map(menuItemDto),
    };
  }

  function menuItemDto(i) {
    return {
      id: i.id, categoryId: i.category_id, name: i.name, description: i.description, priceCents: i.price_cents,
      allergens: i.allergens, recipeRef: i.recipe_ref, isPublished: i.is_published, isAvailable: i.is_available, updatedAt: i.updated_at,
      kitchenId: i.kitchen_id || null,
    };
  }

  // ---------------------------------------------------------------- A kitchen's own products
  // Kitchen managers add the products their kitchen sells. Every product needs a photo, and only that
  // kitchen can cook it, so orders with it always go to that kitchen.
  function productFields(b, { creating }) {
    const patch = {};
    const fe = {};
    if (b.name !== undefined || creating) { patch.name = str(b.name, 80); if (patch.name.length < 2) fe.name = 'Give the product a name (2–80 characters).'; }
    if (b.description !== undefined) patch.description = str(b.description, 300) || null;
    if (b.allergens !== undefined) patch.allergens = str(b.allergens, 200) || null;
    if (b.priceCents !== undefined || creating) {
      const cents = typeof b.priceCents === 'string' ? Number(b.priceCents) : b.priceCents;
      if (!Number.isInteger(cents) || cents <= 0 || cents > 1000000) fe.priceCents = 'Enter a price between R0.01 and R10,000.';
      else patch.price_cents = cents;
    }
    return { patch, fe };
  }

  async function checkCategory(categoryId, fe, patch) {
    if (!UUID.test(String(categoryId || ''))) { fe.categoryId = 'Choose a category.'; return; }
    const cat = await store.get('menu_categories', { id: categoryId });
    if (!cat || cat.is_active === false) fe.categoryId = 'Choose a category.';
    else patch.category_id = categoryId;
  }

  async function ownProduct(kitchenId, itemId) {
    requireUuid(itemId, 'Product');
    const item = await store.get('menu_items', { id: itemId });
    if (!item || item.kitchen_id !== kitchenId || item.archived_at) throw new AppError(404, 'Product not found.');
    return item;
  }

  async function createProduct(user, kitchenId, body, file) {
    await assertManagesKitchen(user, kitchenId);
    const b = body || {};
    const { patch, fe } = productFields(b, { creating: true });
    await checkCategory(b.categoryId, fe, patch);
    if (!file || !file.buffer || !file.buffer.length) fe.photo = 'Add a photo of the product.';
    else if (file.buffer.length > MAX_PHOTO_BYTES) fe.photo = 'The photo must be 3 MB or smaller.';
    else if (!imageTypeOf(file.buffer)) fe.photo = 'The photo must be a JPG, PNG or WebP image.';
    if (Object.keys(fe).length) throw new AppError(400, fe.photo && Object.keys(fe).length === 1 ? fe.photo : 'Please check the highlighted fields.', fe);

    const [row] = await store.insert('menu_items', { ...patch, kitchen_id: kitchenId, is_published: true, is_available: true });
    try {
      await setItemPhoto(user, kitchenId, row.id, file, { quiet: true });
    } catch (err) {
      await store.remove('menu_items', { id: row.id });
      throw err;
    }
    await audit(user, 'KITCHEN_PRODUCT_CREATED', kitchenId, `${row.name} @ ${row.price_cents}c (${row.id})`);
    return productDto(row, await store.get('kitchen_menu_items', { kitchen_id: kitchenId, menu_item_id: row.id }));
  }

  async function updateProduct(user, kitchenId, itemId, body) {
    await assertManagesKitchen(user, kitchenId);
    await ownProduct(kitchenId, itemId);
    const b = body || {};
    const { patch, fe } = productFields(b, { creating: false });
    if (b.categoryId !== undefined) await checkCategory(b.categoryId, fe, patch);
    if (Object.keys(fe).length) throw new AppError(400, 'Please check the highlighted fields.', fe);
    const [row] = await store.update('menu_items', { id: itemId }, patch);
    await audit(user, 'KITCHEN_PRODUCT_UPDATED', kitchenId, `${itemId} ${JSON.stringify(patch)}`);
    return productDto(row, await store.get('kitchen_menu_items', { kitchen_id: kitchenId, menu_item_id: itemId }));
  }

  /** Removes a product. One that was ever ordered is archived instead, so old orders keep their history. */
  async function deleteProduct(user, kitchenId, itemId) {
    await assertManagesKitchen(user, kitchenId);
    const item = await ownProduct(kitchenId, itemId);
    const ordered = (await store.list('order_items', { match: { menu_item_id: itemId }, limit: 1 })).length > 0;
    const link = await store.get('kitchen_menu_items', { kitchen_id: kitchenId, menu_item_id: itemId });
    if (ordered) {
      await store.update('menu_items', { id: itemId }, { archived_at: new Date().toISOString(), is_published: false });
    } else {
      if (link) await store.remove('kitchen_menu_items', { kitchen_id: kitchenId, menu_item_id: itemId });
      await store.remove('menu_items', { id: itemId });
      if (link && link.photo_path) await photos.deletePhoto(link.photo_path);
    }
    await audit(user, 'KITCHEN_PRODUCT_REMOVED', kitchenId, `${item.name} (${itemId})${ordered ? ' archived' : ''}`);
    return { kitchenId, itemId, removed: true };
  }

  function productDto(i, link) {
    return {
      ...menuItemDto(i),
      photoUrl: link && link.photo_path ? photoUrl(i.kitchen_id, i.id, link.photo_updated_at) : null,
      onToday: !link || link.is_available !== false,
    };
  }

  async function saveCategory(user, id, body) {
    requireRoles(user, OPS_ROLES);
    const b = body || {};
    const patch = {};
    if (b.name !== undefined) {
      const name = str(b.name, 60);
      if (name.length < 2) throw new AppError(400, 'Category name must be 2–60 characters.', { name: 'Required.' });
      patch.name = name;
    }
    if (b.sortOrder !== undefined) {
      if (!Number.isInteger(b.sortOrder) || b.sortOrder < 0 || b.sortOrder > 999) throw new AppError(400, 'Sort order must be 0–999.');
      patch.sort_order = b.sortOrder;
    }
    if (b.isActive !== undefined) patch.is_active = Boolean(b.isActive);
    try {
      if (!id) {
        if (!patch.name) throw new AppError(400, 'Category name is required.', { name: 'Required.' });
        const [row] = await store.insert('menu_categories', { sort_order: 0, is_active: true, ...patch });
        await audit(user, 'MENU_CATEGORY_CREATED', row.id, row.name);
        return row;
      }
      requireUuid(id, 'Category');
      const [row] = await store.update('menu_categories', { id }, patch);
      if (!row) throw new AppError(404, 'Category not found.');
      await audit(user, 'MENU_CATEGORY_UPDATED', id, JSON.stringify(patch));
      return row;
    } catch (err) {
      if (err.code === '23505') throw new AppError(409, 'A category with this name already exists.');
      throw err;
    }
  }

  async function saveMenuItem(user, id, body) {
    requireRoles(user, OPS_ROLES);
    const b = body || {};
    const patch = {};
    const fe = {};
    if (b.name !== undefined) { patch.name = str(b.name, 80); if (patch.name.length < 2) fe.name = 'Name must be 2–80 characters.'; }
    if (b.description !== undefined) patch.description = str(b.description, 300) || null;
    if (b.allergens !== undefined) patch.allergens = str(b.allergens, 200) || null;
    if (b.recipeRef !== undefined) patch.recipe_ref = str(b.recipeRef, 60) || null;
    if (b.priceCents !== undefined) {
      if (!Number.isInteger(b.priceCents) || b.priceCents <= 0 || b.priceCents > 1000000) fe.priceCents = 'Price must be between R0.01 and R10,000.';
      else patch.price_cents = b.priceCents;
    }
    if (b.categoryId !== undefined) {
      if (!UUID.test(String(b.categoryId)) || !(await store.get('menu_categories', { id: b.categoryId }))) fe.categoryId = 'Choose a category.';
      else patch.category_id = b.categoryId;
    }
    if (b.isPublished !== undefined) patch.is_published = Boolean(b.isPublished);
    if (b.isAvailable !== undefined) patch.is_available = Boolean(b.isAvailable);
    if (!id) {
      if (!patch.name) fe.name = fe.name || 'Name is required.';
      if (!patch.price_cents) fe.priceCents = fe.priceCents || 'Price is required.';
      if (!patch.category_id) fe.categoryId = fe.categoryId || 'Choose a category.';
    }
    if (Object.keys(fe).length) throw new AppError(400, 'Please check the highlighted fields.', fe);
    if (!id) {
      const [row] = await store.insert('menu_items', { is_published: false, is_available: true, ...patch });
      await audit(user, 'MENU_ITEM_CREATED', row.id, `${row.name} @ ${row.price_cents}c`);
      return menuItemDto(row);
    }
    requireUuid(id, 'Menu item');
    const [row] = await store.update('menu_items', { id }, patch);
    if (!row) throw new AppError(404, 'Menu item not found.');
    await audit(user, 'MENU_ITEM_UPDATED', id, JSON.stringify(patch));
    return menuItemDto(row);
  }

  // ---------------------------------------------------------------- Orders
  function orderNumber() {
    const d = new Date();
    const ymd = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
    return `JJK-${ymd}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }

  async function createOrder(user, body) {
    requireRoles(user, ['CUSTOMER']);
    const { value, fieldErrors } = rules.validateOrderRequest(body);
    if (Object.keys(fieldErrors).length) throw new AppError(400, 'Please check your order details.', fieldErrors);

    const ids = value.lines.map((l) => l.menuItemId).filter((id) => UUID.test(id));
    const menuItems = ids.length ? await store.list('menu_items', { in: { id: ids } }) : [];
    const priced = rules.priceOrder(value.lines, new Map(menuItems.map((i) => [i.id, i])), value.fulfilmentMethod);
    if (priced.errors.length) throw new AppError(400, priced.errors.join(' '), { items: priced.errors.join(' ') });

    // A kitchen's own products can only be cooked by that kitchen, and one order goes to one kitchen.
    // When the customer ordered from a chosen kitchen, the order goes there too.
    const owners = new Set(menuItems.filter((i) => i.kitchen_id).map((i) => i.kitchen_id));
    if (menuItems.some((i) => i.archived_at)) throw new AppError(400, 'An item in your cart is no longer sold. Remove it and try again.');
    if (owners.size > 1) throw new AppError(400, 'Your cart has products from different kitchens. Order from one kitchen at a time.', { items: 'One kitchen per order.' });
    const wanted = body && typeof body.kitchenId === 'string' && UUID.test(body.kitchenId) ? body.kitchenId : null;
    const owner = owners.size ? Array.from(owners)[0] : null;
    if (owner && wanted && owner !== wanted) throw new AppError(400, 'Your cart has products from another kitchen. Order from one kitchen at a time.', { items: 'One kitchen per order.' });
    const onlyKitchen = owner || wanted;

    const candidates = await evaluateKitchens((await kitchensInArea(value.serviceArea)).filter((k) => !onlyKitchen || k.id === onlyKitchen), {
      serviceArea: value.serviceArea, itemIds: priced.lines.map((l) => l.menuItemId),
    });
    // Delivery to a shared location: only kitchens that deliver that far.
    const dropAt = value.fulfilmentMethod === 'DELIVERY' && body ? geo.position(body.deliveryLatitude, body.deliveryLongitude) : null;
    if (dropAt) {
      candidates.forEach((c) => {
        const at = kitchenPosition(c.kitchen);
        if (at && geo.distanceKm(at, dropAt) > radiusOf(c.kitchen)) {
          c.eligible = false;
          c.reasons = c.reasons.concat(`Delivers up to ${radiusOf(c.kitchen)} km, and you are ${round1(geo.distanceKm(at, dropAt))} km away. Choose collection instead.`);
        }
      });
    }
    const eligible = candidates.filter((c) => c.eligible);
    if (!eligible.length) {
      const reasons = Array.from(new Set(candidates.flatMap((c) => c.reasons)));
      if (onlyKitchen) {
        throw new AppError(409, candidates.length
          ? `${candidates[0].kitchen.name} cannot take this order right now (${reasons.join(' ')})`
          : `This kitchen does not deliver to ${value.serviceArea}.`);
      }
      throw new AppError(409, candidates.length
        ? `No kitchen in ${value.serviceArea} can take this order right now (${reasons.join(' ')})`
        : `There are no active kitchens in ${value.serviceArea} yet.`);
    }
    const chosen = rules.chooseKitchen(eligible).kitchen;

    const [order] = await store.insert('orders', {
      order_number: orderNumber(),
      customer_user_id: user.id,
      customer_name: user.fullName,
      customer_phone: user.phoneNumber,
      kitchen_id: chosen.id,
      status: 'PLACED',
      fulfilment_method: value.fulfilmentMethod,
      service_area: chosen.service_area,
      delivery_address: value.deliveryAddress,
      ...(dropAt ? { delivery_latitude: dropAt.lat, delivery_longitude: dropAt.lng } : {}),
      notes: value.notes || null,
      subtotal_cents: priced.subtotalCents,
      delivery_fee_cents: priced.deliveryFeeCents,
      total_cents: priced.totalCents,
    });
    try {
      await store.insert('order_items', priced.lines.map((l) => ({
        order_id: order.id, menu_item_id: l.menuItemId, item_name: l.itemName, quantity: l.quantity,
        unit_price_cents: l.unitPriceCents, line_total_cents: l.lineTotalCents, notes: l.notes,
      })));
      await store.insert('payments', {
        order_id: order.id, reference: `PAY-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
        amount_cents: priced.totalCents, method: 'SANDBOX_CARD', status: 'PENDING',
      });
      await store.insert('fulfilments', { order_id: order.id, method: value.fulfilmentMethod, status: 'PENDING' });
      await history(order, null, 'PLACED', user, `Allocated to ${chosen.name}`);
    } catch (err) {
      await store.remove('orders', { id: order.id });
      throw err;
    }
    await audit(user, 'ORDER_PLACED', order.id, `${order.order_number} → ${chosen.name}, total ${priced.totalCents}c`);
    return getOrder(user, order.id);
  }

  /** Sandbox payment: no card data is collected or stored. */
  async function payOrder(user, id, body) {
    requireUuid(id, 'Order');
    const order = await store.get('orders', { id });
    if (!order || order.customer_user_id !== user.id) throw new AppError(404, 'Order not found.');
    if (!['PLACED', 'PAYMENT_FAILED'].includes(order.status)) throw new AppError(409, 'This order does not need payment.');
    const succeed = !(body && body.simulateFailure === true);
    const to = succeed ? 'PAYMENT_CONFIRMED' : 'PAYMENT_FAILED';
    const [updated] = await store.update('orders', { id, status: order.status }, { status: to });
    if (!updated) throw new AppError(409, 'The order changed while paying. Please refresh.');
    await store.update('payments', { order_id: id }, {
      status: succeed ? 'CONFIRMED' : 'FAILED',
      failure_reason: succeed ? null : 'Sandbox: card declined (simulated)',
      reconciled: succeed,
    });
    await history(order, order.status, to, user, succeed ? 'Sandbox payment approved' : 'Sandbox payment declined');
    await audit(user, succeed ? 'PAYMENT_CONFIRMED' : 'PAYMENT_FAILED', id, `${order.order_number} ${order.total_cents}c (sandbox)`);
    return getOrder(user, id);
  }

  async function loadOrderContext(order) {
    const [items, payments, fulfilment, checks, hist, feedback, kitchen] = await Promise.all([
      store.list('order_items', { match: { order_id: order.id } }),
      store.list('payments', { match: { order_id: order.id }, orderBy: 'created_at', ascending: true }),
      store.get('fulfilments', { order_id: order.id }),
      store.list('quality_checks', { match: { order_id: order.id }, orderBy: 'created_at', ascending: true }),
      store.list('order_status_history', { match: { order_id: order.id }, orderBy: 'created_at', ascending: true }),
      store.get('feedback', { order_id: order.id }),
      store.get('kitchens', { id: order.kitchen_id }),
    ]);
    return { items, payments, fulfilment, checks, hist, feedback, kitchen };
  }

  /** Can this user see this order? Returns a reason string when not. */
  async function canView(user, order, fulfilment) {
    if (READ_ALL_ROLES.includes(user.role)) return true;
    if (user.role === 'CUSTOMER') return order.customer_user_id === user.id;
    if (KITCHEN_ROLES.includes(user.role)) return (await kitchenIdsForUser(user)).includes(order.kitchen_id);
    if (user.role === 'FULFILMENT_OPERATOR') return fulfilmentCanSee(user, order, fulfilment);
    return false;
  }

  function fulfilmentCanSee(user, order, f) {
    if (!FULFILMENT_VISIBLE.includes(order.status)) return false;
    if (f && f.operator_user_id) return f.operator_user_id === user.id;
    if (order.status === 'COMPLETED') return false;
    return order.fulfilment_method === 'DELIVERY' || order.status === 'READY_FOR_COLLECTION';
  }

  function orderDto(order, ctx, user) {
    const f = ctx.fulfilment;
    const isKitchen = KITCHEN_ROLES.includes(user.role);
    const assignedToMe = f && f.operator_user_id === user.id;
    const showContact = !isKitchen && user.role !== 'VIEWER_AUDITOR' && (user.role !== 'FULFILMENT_OPERATOR' || assignedToMe || order.fulfilment_method === 'COLLECTION');
    const payment = ctx.payments ? ctx.payments[ctx.payments.length - 1] : null;
    return {
      id: order.id,
      orderNumber: order.order_number,
      status: order.status,
      fulfilmentMethod: order.fulfilment_method,
      serviceArea: order.service_area,
      // Data minimisation: kitchens never see the customer's address or phone.
      customerName: isKitchen ? String(order.customer_name).split(' ')[0] : order.customer_name,
      customerPhone: showContact ? order.customer_phone : null,
      deliveryAddress: showContact ? order.delivery_address : null,
      deliveryPosition: showContact && order.delivery_latitude != null ? { lat: order.delivery_latitude, lng: order.delivery_longitude } : null,
      notes: order.notes,
      kitchen: ctx.kitchen ? { id: ctx.kitchen.id, name: ctx.kitchen.name } : { id: order.kitchen_id, name: 'Kitchen' },
      subtotalCents: order.subtotal_cents,
      deliveryFeeCents: order.delivery_fee_cents,
      totalCents: order.total_cents,
      items: (ctx.items || []).map((i) => ({
        name: i.item_name, quantity: i.quantity, unitPriceCents: i.unit_price_cents, lineTotalCents: i.line_total_cents, notes: i.notes,
      })),
      payment: payment ? { reference: payment.reference, status: payment.status, method: payment.method, amountCents: payment.amount_cents, failureReason: payment.failure_reason } : null,
      fulfilment: f ? {
        method: f.method, status: f.status, operatorUserId: f.operator_user_id, assignedToMe: Boolean(assignedToMe),
        handoverTo: f.handover_to, handoverNotes: f.handover_notes, completedAt: f.completed_at,
      } : null,
      qualityChecks: (ctx.checks || []).map((q) => ({
        passed: q.passed, orderAccurate: q.order_accurate, packagingOk: q.packaging_ok, foodQualityOk: q.food_quality_ok,
        exceptionNotes: q.exception_notes, correctiveAction: q.corrective_action, createdAt: q.created_at,
      })),
      history: (ctx.hist || []).map((h) => ({ from: h.from_status, to: h.to_status, role: h.actor_role, note: h.note, at: h.created_at })),
      feedback: ctx.feedback ? { rating: ctx.feedback.rating, comment: ctx.feedback.comment, isComplaint: ctx.feedback.is_complaint } : null,
      // Delivery steps belong to the operator who claimed the delivery; anyone on duty can hand over a collection.
      nextActions: rules.nextActionsFor({ status: order.status, role: user.role, fulfilmentMethod: order.fulfilment_method })
        .filter(() => user.role !== 'FULFILMENT_OPERATOR' || order.status === 'READY_FOR_COLLECTION' || assignedToMe),
      canPay: user.role === 'CUSTOMER' && ['PLACED', 'PAYMENT_FAILED'].includes(order.status),
      canQualityCheck: (isKitchen || isOps(user)) && order.status === 'PREPARING',
      canClaim: user.role === 'FULFILMENT_OPERATOR' && order.fulfilment_method === 'DELIVERY'
        && ['ACCEPTED', 'PREPARING', 'QUALITY_CHECKED'].includes(order.status) && f && !f.operator_user_id,
      canReassign: isOps(user) && ['PAYMENT_CONFIRMED', 'ACCEPTED', 'REJECTED'].includes(order.status),
      canGiveFeedback: user.role === 'CUSTOMER' && order.status === 'COMPLETED' && !ctx.feedback,
      createdAt: order.created_at,
      updatedAt: order.updated_at,
      acceptedAt: order.accepted_at,
      completedAt: order.completed_at,
    };
  }

  async function getOrder(user, id) {
    requireUuid(id, 'Order');
    const order = await store.get('orders', { id });
    if (!order) throw new AppError(404, 'Order not found.');
    const ctx = await loadOrderContext(order);
    if (!(await canView(user, order, ctx.fulfilment))) throw new AppError(404, 'Order not found.');
    return orderDto(order, ctx, user);
  }

  async function scopedOrders(user) {
    if (READ_ALL_ROLES.includes(user.role)) return store.list('orders', { orderBy: 'created_at', limit: 1000 });
    if (user.role === 'CUSTOMER') return store.list('orders', { match: { customer_user_id: user.id }, orderBy: 'created_at', limit: 500 });
    if (KITCHEN_ROLES.includes(user.role)) {
      const ids = await kitchenIdsForUser(user);
      return ids.length ? store.list('orders', { in: { kitchen_id: ids }, orderBy: 'created_at', limit: 1000 }) : [];
    }
    if (user.role === 'FULFILMENT_OPERATOR') {
      const orders = await store.list('orders', { in: { status: FULFILMENT_VISIBLE }, orderBy: 'created_at', limit: 1000 });
      const fs = orders.length ? await store.list('fulfilments', { in: { order_id: orders.map((o) => o.id) } }) : [];
      const byOrder = new Map(fs.map((f) => [f.order_id, f]));
      return orders.filter((o) => fulfilmentCanSee(user, o, byOrder.get(o.id)));
    }
    return [];
  }

  async function listOrders(user, query = {}) {
    let orders = await scopedOrders(user);
    const status = str(query.status, 30);
    if (status === 'ACTIVE') orders = orders.filter((o) => !['COMPLETED', 'CANCELLED', 'REFUNDED'].includes(o.status));
    else if (status === 'EXCEPTIONS') orders = orders.filter((o) => rules.EXCEPTION_STATUSES.includes(o.status));
    else if (status) orders = orders.filter((o) => o.status === status);
    if (query.kitchenId) orders = orders.filter((o) => o.kitchen_id === query.kitchenId);
    const search = str(query.search, 80).toLowerCase();
    if (search) orders = orders.filter((o) => o.order_number.toLowerCase().includes(search) || String(o.customer_name).toLowerCase().includes(search));
    const sort = str(query.sort, 20);
    orders = orders.slice().sort((a, b) => {
      if (sort === 'oldest') return String(a.created_at).localeCompare(String(b.created_at));
      if (sort === 'total') return b.total_cents - a.total_cents;
      return String(b.created_at).localeCompare(String(a.created_at));
    }).slice(0, 300);

    const ids = orders.map((o) => o.id);
    const kitchenIds = Array.from(new Set(orders.map((o) => o.kitchen_id)));
    const [items, fulfilments, kitchens, payments] = ids.length ? await Promise.all([
      store.list('order_items', { in: { order_id: ids } }),
      store.list('fulfilments', { in: { order_id: ids } }),
      store.list('kitchens', { in: { id: kitchenIds } }),
      store.list('payments', { in: { order_id: ids } }),
    ]) : [[], [], [], []];
    const kById = new Map(kitchens.map((k) => [k.id, k]));
    return orders.map((o) => orderDto(o, {
      items: items.filter((i) => i.order_id === o.id),
      fulfilment: fulfilments.find((f) => f.order_id === o.id) || null,
      payments: payments.filter((p) => p.order_id === o.id),
      kitchen: kById.get(o.kitchen_id),
    }, user));
  }

  async function transition(user, id, body) {
    requireUuid(id, 'Order');
    const to = str(body && body.status, 30);
    if (!rules.ORDER_STATUSES.includes(to)) throw new AppError(400, 'Choose a valid status.');
    const note = str(body && body.note, 300);
    const order = await store.get('orders', { id });
    if (!order) throw new AppError(404, 'Order not found.');
    const fulfilment = await store.get('fulfilments', { order_id: id });
    if (!(await canView(user, order, fulfilment))) throw new AppError(404, 'Order not found.');

    const blocked = rules.checkTransition({ from: order.status, to, role: user.role, fulfilmentMethod: order.fulfilment_method });
    if (blocked) throw new AppError(blocked.status, blocked.message);

    if (user.role === 'FULFILMENT_OPERATOR' && order.fulfilment_method === 'DELIVERY' && (!fulfilment || fulfilment.operator_user_id !== user.id)) {
      throw new AppError(403, 'Claim this delivery before updating it.');
    }
    if (to === 'REJECTED' && note.length < 3) throw new AppError(400, 'Give a reason for rejecting the order.', { note: 'Reason required.' });
    if (to === 'REFUND_PENDING' && isOps(user) && note.length < 3) throw new AppError(400, 'Give a reason for the refund.', { note: 'Reason required.' });

    const patch = { status: to };
    const now = new Date().toISOString();
    if (to === 'ACCEPTED') patch.accepted_at = now;
    let handoverTo = '';
    if (to === 'COMPLETED') {
      handoverTo = str(body && body.handoverTo, 80);
      if (handoverTo.length < 2) throw new AppError(400, 'Record who received the order.', { handoverTo: 'Required.' });
      patch.completed_at = now;
    }

    const [updated] = await store.update('orders', { id, status: order.status }, patch);
    if (!updated) throw new AppError(409, 'This order was just updated by someone else. Please refresh.');

    if (to === 'OUT_FOR_DELIVERY') await store.update('fulfilments', { order_id: id }, { status: 'IN_TRANSIT' });
    if (to === 'COMPLETED') {
      await store.update('fulfilments', { order_id: id }, {
        status: 'HANDED_OVER', handover_to: handoverTo, handover_notes: str(body && body.handoverNotes, 300) || null, completed_at: now,
        ...(fulfilment && !fulfilment.operator_user_id && user.role === 'FULFILMENT_OPERATOR' ? { operator_user_id: user.id } : {}),
      });
    }
    if (to === 'REFUND_PENDING') await store.update('payments', { order_id: id, status: 'CONFIRMED' }, { status: 'REFUND_PENDING' });
    if (to === 'REFUNDED') await store.update('payments', { order_id: id, status: 'REFUND_PENDING' }, { status: 'REFUNDED' });

    await history(order, order.status, to, user, note || (handoverTo ? `Handed over to ${handoverTo}` : null));
    await audit(user, 'ORDER_STATUS_CHANGED', id, `${order.order_number}: ${order.status} → ${to}${note ? ` (${note})` : ''}`);
    return getOrder(user, id);
  }

  async function qualityCheck(user, id, body) {
    requireUuid(id, 'Order');
    if (!KITCHEN_ROLES.includes(user.role) && !isOps(user)) throw new AppError(403, 'Your role cannot do this.');
    const order = await store.get('orders', { id });
    if (!order || !(await canView(user, order, null))) throw new AppError(404, 'Order not found.');
    if (order.status !== 'PREPARING') throw new AppError(409, 'Quality checks are recorded while an order is being prepared.');
    const b = body || {};
    const checks = { order_accurate: b.orderAccurate === true, packaging_ok: b.packagingOk === true, food_quality_ok: b.foodQualityOk === true };
    const passed = checks.order_accurate && checks.packaging_ok && checks.food_quality_ok;
    const exceptionNotes = str(b.exceptionNotes, 300);
    const correctiveAction = str(b.correctiveAction, 300);
    if (!passed && (exceptionNotes.length < 3 || correctiveAction.length < 3)) {
      throw new AppError(400, 'Describe the problem and the corrective action for a failed check.', {
        exceptionNotes: exceptionNotes.length < 3 ? 'Required.' : undefined, correctiveAction: correctiveAction.length < 3 ? 'Required.' : undefined,
      });
    }
    await store.insert('quality_checks', {
      order_id: id, checked_by: user.id, ...checks, passed, exception_notes: exceptionNotes || null, corrective_action: correctiveAction || null,
    });
    if (passed) {
      const [updated] = await store.update('orders', { id, status: 'PREPARING' }, { status: 'QUALITY_CHECKED' });
      if (!updated) throw new AppError(409, 'This order was just updated by someone else. Please refresh.');
      await history(order, 'PREPARING', 'QUALITY_CHECKED', user, 'Quality check passed');
    }
    await audit(user, passed ? 'QUALITY_CHECK_PASSED' : 'QUALITY_CHECK_FAILED', id, `${order.order_number}${passed ? '' : `: ${exceptionNotes}`}`);
    return getOrder(user, id);
  }

  /** Fulfilment operator claims a delivery, or ops assigns one to an operator. */
  async function assignDelivery(user, id, body) {
    requireUuid(id, 'Order');
    let operatorId;
    let operatorName = user.fullName;
    if (user.role === 'FULFILMENT_OPERATOR') operatorId = user.id;
    else if (isOps(user)) {
      operatorId = str(body && body.operatorUserId, 64);
      requireUuid(operatorId, 'Operator');
      const op = await repo.findUserById(operatorId);
      if (!op || op.role !== 'FULFILMENT_OPERATOR' || !op.active) throw new AppError(400, 'Choose an active fulfilment operator.');
      operatorName = op.fullName;
    } else throw new AppError(403, 'Your role cannot do this.');

    const order = await store.get('orders', { id });
    if (!order) throw new AppError(404, 'Order not found.');
    if (order.fulfilment_method !== 'DELIVERY') throw new AppError(409, 'Only delivery orders are assigned to operators.');
    if (!['ACCEPTED', 'PREPARING', 'QUALITY_CHECKED'].includes(order.status)) throw new AppError(409, 'This order cannot be assigned right now.');
    const match = isOps(user) ? { order_id: id } : { order_id: id, status: 'PENDING' };
    const [f] = await store.update('fulfilments', match, { operator_user_id: operatorId, status: 'ASSIGNED', assigned_at: new Date().toISOString() });
    if (!f) throw new AppError(409, 'Another operator has already claimed this delivery.');
    await audit(user, 'DELIVERY_ASSIGNED', id, `${order.order_number} → ${operatorName}`);
    return getOrder(user, id);
  }

  async function eligibleKitchensForOrder(user, id) {
    requireRoles(user, OPS_ROLES);
    requireUuid(id, 'Order');
    const order = await store.get('orders', { id });
    if (!order) throw new AppError(404, 'Order not found.');
    const items = await store.list('order_items', { match: { order_id: id } });
    const evaluated = await evaluateKitchens(await kitchensInArea(order.service_area), {
      serviceArea: order.service_area, itemIds: items.map((i) => i.menu_item_id),
    });
    return evaluated.filter((e) => e.kitchen.id !== order.kitchen_id).map((e) => ({
      id: e.kitchen.id, name: e.kitchen.name, eligible: e.eligible, reasons: e.reasons, activeOrders: e.activeOrders, capacity: e.kitchen.capacity,
    }));
  }

  /** Authorised manual reassignment to another eligible kitchen (ops only, before preparation). */
  async function reassign(user, id, body) {
    requireRoles(user, OPS_ROLES);
    requireUuid(id, 'Order');
    const kitchenId = str(body && body.kitchenId, 64);
    const reason = str(body && body.reason, 300);
    requireUuid(kitchenId, 'Kitchen');
    if (reason.length < 3) throw new AppError(400, 'Give a reason for the reassignment.', { reason: 'Required.' });
    const order = await store.get('orders', { id });
    if (!order) throw new AppError(404, 'Order not found.');
    if (!['PAYMENT_CONFIRMED', 'ACCEPTED', 'REJECTED'].includes(order.status)) throw new AppError(409, 'Orders can only be reassigned before preparation starts.');
    if (order.kitchen_id === kitchenId) throw new AppError(409, 'The order is already with this kitchen.');
    const kitchen = await store.get('kitchens', { id: kitchenId });
    const items = await store.list('order_items', { match: { order_id: id } });
    const [check] = await evaluateKitchens(kitchen ? [kitchen] : [], { serviceArea: order.service_area, itemIds: items.map((i) => i.menu_item_id) });
    if (!check || !check.eligible) throw new AppError(409, `That kitchen cannot take this order: ${check ? check.reasons.join(' ') : 'not found.'}`);
    const [updated] = await store.update('orders', { id, status: order.status }, { kitchen_id: kitchenId, status: 'PAYMENT_CONFIRMED', accepted_at: null });
    if (!updated) throw new AppError(409, 'This order was just updated by someone else. Please refresh.');
    await store.update('fulfilments', { order_id: id }, { operator_user_id: null, status: 'PENDING', assigned_at: null });
    await history(order, order.status, 'PAYMENT_CONFIRMED', user, `Reassigned to ${kitchen.name}: ${reason}`);
    await audit(user, 'ORDER_REASSIGNED', id, `${order.order_number} → ${kitchen.name} (${reason})`);
    return getOrder(user, id);
  }

  async function addFeedback(user, id, body) {
    requireUuid(id, 'Order');
    const order = await store.get('orders', { id });
    if (!order || order.customer_user_id !== user.id) throw new AppError(404, 'Order not found.');
    if (order.status !== 'COMPLETED') throw new AppError(409, 'Feedback can be left once the order is completed.');
    const rating = Number(body && body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new AppError(400, 'Choose a rating from 1 to 5.', { rating: 'Required.' });
    if (await store.get('feedback', { order_id: id })) throw new AppError(409, 'You have already left feedback for this order.');
    const isComplaint = Boolean(body && body.isComplaint);
    const comment = str(body && body.comment, 500);
    if (isComplaint && comment.length < 5) throw new AppError(400, 'Describe your complaint.', { comment: 'Required.' });
    await store.insert('feedback', { order_id: id, customer_user_id: user.id, rating, comment: comment || null, is_complaint: isComplaint });
    await audit(user, isComplaint ? 'COMPLAINT_SUBMITTED' : 'FEEDBACK_SUBMITTED', id, `${order.order_number}: ${rating}/5`);
    return getOrder(user, id);
  }

  async function listFeedback(user) {
    requireRoles(user, READ_ALL_ROLES);
    const rows = await store.list('feedback', { orderBy: 'created_at', limit: 300 });
    const orders = rows.length ? await store.list('orders', { in: { id: rows.map((r) => r.order_id) } }) : [];
    const byId = new Map(orders.map((o) => [o.id, o]));
    return rows.map((r) => ({
      orderId: r.order_id, orderNumber: byId.get(r.order_id) ? byId.get(r.order_id).order_number : '', rating: r.rating,
      comment: r.comment, isComplaint: r.is_complaint, createdAt: r.created_at,
    }));
  }

  // ---------------------------------------------------------------- Kitchen self-service
  async function myKitchens(user) {
    let kitchens;
    if (READ_ALL_ROLES.includes(user.role)) kitchens = await store.list('kitchens', { orderBy: 'name', ascending: true });
    else if (KITCHEN_ROLES.includes(user.role)) {
      const ids = await kitchenIdsForUser(user);
      kitchens = ids.length ? await store.list('kitchens', { in: { id: ids } }) : [];
    } else throw new AppError(403, 'Your role cannot do this.');
    return Promise.all(kitchens.map(async (k) => {
      const [unavailable, members, activeOrders, itemRows, ownItems] = await Promise.all([
        unavailableItemIds(k.id), store.list('kitchen_members', { match: { kitchen_id: k.id } }), activeOrderCount(k.id),
        store.list('kitchen_menu_items', { match: { kitchen_id: k.id } }),
        store.list('menu_items', { match: { kitchen_id: k.id }, orderBy: 'name', ascending: true }),
      ]);
      const linkOf = new Map(itemRows.map((r) => [r.menu_item_id, r]));
      const products = ownItems.filter((i) => !i.archived_at).map((i) => productDto(i, linkOf.get(i.id)));
      const itemPhotos = {};
      itemRows.filter((r) => r.photo_path).forEach((r) => { itemPhotos[r.menu_item_id] = photoUrl(k.id, r.menu_item_id, r.photo_updated_at); });
      const staff = await Promise.all(members.map(async (m) => {
        const u = await repo.findUserById(m.user_id);
        return u ? { id: u.id, fullName: u.fullName, email: u.email } : null;
      }));
      return {
        id: k.id, name: k.name, serviceArea: k.service_area, operatingHours: k.operating_hours, capacity: k.capacity,
        status: k.status, activeOrders, unavailableItemIds: unavailable, staff: staff.filter(Boolean), itemPhotos, products, bannerUrl: k.banner_path ? bannerUrl(k.id, k.banner_updated_at) : null,
        canManage: isOps(user) || user.role === 'KITCHEN_MANAGER',
        latitude: k.latitude ?? null, longitude: k.longitude ?? null, locationLabel: k.location_label || null, deliveryRadiusKm: radiusOf(k),
      };
    }));
  }

  async function assertManagesKitchen(user, kitchenId) {
    requireUuid(kitchenId, 'Kitchen');
    if (isOps(user)) return;
    if (user.role !== 'KITCHEN_MANAGER') throw new AppError(403, 'Only the kitchen manager can change this.');
    const partnerIds = await repo.listPartnerIdsForUser(user.id);
    const kitchen = await store.get('kitchens', { id: kitchenId });
    if (!kitchen || !partnerIds.includes(kitchen.partner_id)) throw new AppError(404, 'Kitchen not found.');
  }

  async function updateKitchen(user, kitchenId, body) {
    await assertManagesKitchen(user, kitchenId);
    const b = body || {};
    const patch = {};
    if (b.operatingHours !== undefined) {
      const h = str(b.operatingHours, 20);
      if (h && !/^([01]\d|2[0-3]):[0-5]\d\s*-\s*([01]\d|2[0-3]):[0-5]\d$/.test(h)) {
        throw new AppError(400, 'Use the format HH:MM-HH:MM, e.g. 09:00-21:00.', { operatingHours: 'Invalid format.' });
      }
      patch.operating_hours = h || null;
    }
    if (b.capacity !== undefined) {
      if (!Number.isInteger(b.capacity) || b.capacity < 1 || b.capacity > 500) throw new AppError(400, 'Capacity must be 1–500 active orders.', { capacity: 'Invalid.' });
      patch.capacity = b.capacity;
    }
    if (b.latitude !== undefined || b.longitude !== undefined) {
      if (b.latitude === null && b.longitude === null) {
        Object.assign(patch, { latitude: null, longitude: null, location_label: null });
      } else {
        const p = geo.position(b.latitude, b.longitude);
        if (!p) throw new AppError(400, 'That location is not valid. Search for the kitchen address again.', { location: 'Invalid.' });
        Object.assign(patch, { latitude: p.lat, longitude: p.lng });
      }
    }
    if (b.locationLabel !== undefined && patch.latitude !== null) patch.location_label = str(b.locationLabel, 200) || null;
    if (b.deliveryRadiusKm !== undefined) {
      const r = Number(b.deliveryRadiusKm);
      if (!Number.isFinite(r) || r < 0.5 || r > 100) throw new AppError(400, 'Delivery distance must be from 0.5 to 100 km.', { deliveryRadiusKm: 'Invalid.' });
      patch.delivery_radius_km = Math.round(r * 10) / 10;
    }
    const [row] = await store.update('kitchens', { id: kitchenId }, patch);
    if (!row) throw new AppError(404, 'Kitchen not found.');
    await audit(user, 'KITCHEN_UPDATED', kitchenId, JSON.stringify(patch));
    return row;
  }

  async function setItemAvailability(user, kitchenId, itemId, body) {
    await assertManagesKitchen(user, kitchenId);
    requireUuid(itemId, 'Menu item');
    const item = await store.get('menu_items', { id: itemId });
    if (!item || (item.kitchen_id && item.kitchen_id !== kitchenId)) throw new AppError(404, 'Menu item not found.');
    const available = Boolean(body && body.available);
    await store.upsert('kitchen_menu_items', { kitchen_id: kitchenId, menu_item_id: itemId, is_available: available }, 'kitchen_id,menu_item_id');
    await audit(user, 'KITCHEN_MENU_AVAILABILITY', kitchenId, `${itemId} available=${available}`);
    return { kitchenId, itemId, available };
  }

  // ---------------------------------------------------------------- Food photos (per kitchen, per dish)
  async function setItemPhoto(user, kitchenId, itemId, file, { quiet = false } = {}) {
    await assertManagesKitchen(user, kitchenId);
    requireUuid(itemId, 'Menu item');
    const item = await store.get('menu_items', { id: itemId });
    if (!item || (item.kitchen_id && item.kitchen_id !== kitchenId)) throw new AppError(404, 'Menu item not found.');
    if (!file || !file.buffer || !file.buffer.length) throw new AppError(400, 'Choose a photo to upload.', { photo: 'Required.' });
    if (file.buffer.length > MAX_PHOTO_BYTES) throw new AppError(400, 'The photo must be 3 MB or smaller.', { photo: 'Too large.' });
    const type = imageTypeOf(file.buffer);
    if (!type) throw new AppError(400, 'The photo must be a JPG, PNG or WebP image.', { photo: 'Wrong type.' });

    const existing = await store.get('kitchen_menu_items', { kitchen_id: kitchenId, menu_item_id: itemId });
    const path = `${kitchenId}/${itemId}-${crypto.randomUUID()}.${type.ext}`;
    await photos.savePhoto(path, file.buffer, type.mime);
    const now = new Date().toISOString();
    try {
      await store.upsert('kitchen_menu_items', {
        kitchen_id: kitchenId, menu_item_id: itemId, photo_path: path, photo_updated_at: now,
        is_available: existing ? existing.is_available !== false : true,
      }, 'kitchen_id,menu_item_id');
    } catch (err) {
      await photos.deletePhoto(path);
      if (/photo_path/.test(String(err && err.message))) throw new AppError(503, 'Food photos are not set up in the database yet (migration 007).');
      throw err;
    }
    if (existing && existing.photo_path) await photos.deletePhoto(existing.photo_path);
    if (!quiet) await audit(user, 'KITCHEN_MENU_PHOTO_UPLOADED', kitchenId, `${item.name} (${itemId})`);
    return { kitchenId, itemId, photoUrl: photoUrl(kitchenId, itemId, now) };
  }

  async function removeItemPhoto(user, kitchenId, itemId) {
    await assertManagesKitchen(user, kitchenId);
    requireUuid(itemId, 'Menu item');
    const item = await store.get('menu_items', { id: itemId });
    if (item && item.kitchen_id) throw new AppError(400, 'Your own products always need a photo. Choose "Change photo" instead.');
    const existing = await store.get('kitchen_menu_items', { kitchen_id: kitchenId, menu_item_id: itemId });
    if (!existing || !existing.photo_path) return { kitchenId, itemId, photoUrl: null };
    await store.update('kitchen_menu_items', { kitchen_id: kitchenId, menu_item_id: itemId }, { photo_path: null, photo_updated_at: null });
    await photos.deletePhoto(existing.photo_path);
    await audit(user, 'KITCHEN_MENU_PHOTO_REMOVED', kitchenId, itemId);
    return { kitchenId, itemId, photoUrl: null };
  }

  // ---------------------------------------------------------------- Kitchen banner (one per kitchen)
async function setKitchenBanner(user, kitchenId, file) {
  await assertManagesKitchen(user, kitchenId);
  if (!file || !file.buffer || !file.buffer.length) throw new AppError(400, 'Choose a banner to upload.', { photo: 'Required.' });
  if (file.buffer.length > MAX_PHOTO_BYTES) throw new AppError(400, 'The banner must be 3 MB or smaller.', { photo: 'Too large.' });
  const type = imageTypeOf(file.buffer);
  if (!type) throw new AppError(400, 'The banner must be a JPG, PNG or WebP image.', { photo: 'Wrong type.' });

  const existing = await store.get('kitchens', { id: kitchenId });
  if (!existing) throw new AppError(404, 'Kitchen not found.');
  const path = `banners/${kitchenId}-${crypto.randomUUID()}.${type.ext}`;
  await photos.savePhoto(path, file.buffer, type.mime);
  const now = new Date().toISOString();
  try {
    await store.update('kitchens', { id: kitchenId }, { banner_path: path, banner_updated_at: now });
  } catch (err) {
    await photos.deletePhoto(path);
    if (/banner_path/.test(String(err && err.message))) throw new AppError(503, 'Kitchen banners are not set up in the database yet (migration 008).');
    throw err;
  }
  if (existing.banner_path) await photos.deletePhoto(existing.banner_path);
  await audit(user, 'KITCHEN_BANNER_UPLOADED', kitchenId, existing.name);
  return { kitchenId, bannerUrl: bannerUrl(kitchenId, now) };
}

async function removeKitchenBanner(user, kitchenId) {
  await assertManagesKitchen(user, kitchenId);
  const existing = await store.get('kitchens', { id: kitchenId });
  if (!existing || !existing.banner_path) return { kitchenId, bannerUrl: null };
  await store.update('kitchens', { id: kitchenId }, { banner_path: null, banner_updated_at: null });
  await photos.deletePhoto(existing.banner_path);
  await audit(user, 'KITCHEN_BANNER_REMOVED', kitchenId, existing.name);
  return { kitchenId, bannerUrl: null };
}

/** Public: a live kitchen's banner. Returns { buffer, mimeType } or null. */
async function getKitchenBanner(kitchenId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(kitchenId))) return null;
  const k = await store.get('kitchens', { id: kitchenId });
  if (!k || k.status !== 'ACTIVE' || !k.banner_path) return null;
  return photos.readPhoto(k.banner_path);
}

  /** Public: the photo a kitchen gave a dish. Returns { buffer, mimeType } or null. */
  async function getItemPhoto(kitchenId, itemId) {
    if (!UUID.test(String(kitchenId || '')) || !UUID.test(String(itemId || ''))) return null;
    const row = await store.get('kitchen_menu_items', { kitchen_id: kitchenId, menu_item_id: itemId });
    return row && row.photo_path ? photos.readPhoto(row.photo_path) : null;
  }

  /**
   * The kitchen manager (or operations) creates a Kitchen Staff login for their kitchen: name, email, phone and a
   * starting password. The account is linked to the kitchen straight away; the staff member can change the password later.
   */
  async function createStaffAccount(user, kitchenId, body) {
    await assertManagesKitchen(user, kitchenId);
    const kitchen = await store.get('kitchens', { id: kitchenId });
    if (!kitchen) throw new AppError(404, 'Kitchen not found.');
    const b = body || {};
    const fullName = str(b.fullName, 120);
    const email = str(b.email, 260).toLowerCase();
    const phoneNumber = str(b.phoneNumber, 30);
    const password = typeof b.password === 'string' ? b.password : '';
    const fieldErrors = {};
    if (fullName.length < 2 || fullName.length > 80) fieldErrors.fullName = 'Enter their name (2–80 characters).';
    if (!validators.email(email)) fieldErrors.email = 'Enter a valid email address.';
    if (!validators.phone(phoneNumber)) fieldErrors.phoneNumber = 'Enter a valid phone number (9 to 15 digits).';
    const pwError = validators.password(password);
    if (pwError) fieldErrors.password = pwError;
    if (Object.keys(fieldErrors).length) throw new AppError(400, 'Please check the highlighted fields.', fieldErrors);
    if (await repo.findUserByEmail(email)) {
      throw new AppError(409, 'This email already has an account. If they are Kitchen Staff, add them with "Add existing staff" instead.', { email: 'Already registered.' });
    }
    let staff;
    try {
      staff = await repo.createCustomerUser({ fullName, email, phoneNumber, passwordHash: await bcrypt.hash(password, 12), role: 'KITCHEN_STAFF' });
    } catch (err) {
      if (err && err.code === 'DUPLICATE_EMAIL') throw new AppError(409, 'This email already has an account.', { email: 'Already registered.' });
      throw err;
    }
    await store.insert('kitchen_members', { kitchen_id: kitchenId, user_id: staff.id });
    await audit(user, 'USER_CREATED', staff.id, `Created KITCHEN_STAFF account for ${email} (${kitchen.name})`);
    await audit(user, 'KITCHEN_STAFF_ADDED', kitchenId, email);
    return { staff: { id: staff.id, fullName: staff.fullName, email: staff.email }, signInUrl: '/' };
  }

  async function addStaff(user, kitchenId, body) {
    await assertManagesKitchen(user, kitchenId);
    const email = str(body && body.email, 254).toLowerCase();
    const staff = email ? await repo.findUserByEmail(email) : null;
    if (!staff || !staff.active || staff.role !== 'KITCHEN_STAFF') {
      throw new AppError(400, 'No active Kitchen Staff account with that email. Create a new staff login instead.', { email: 'Not found.' });
    }
    if (await store.get('kitchen_members', { kitchen_id: kitchenId, user_id: staff.id })) return { added: false };
    await store.insert('kitchen_members', { kitchen_id: kitchenId, user_id: staff.id });
    await audit(user, 'KITCHEN_STAFF_ADDED', kitchenId, staff.email);
    return { added: true };
  }

  async function removeStaff(user, kitchenId, staffId) {
    await assertManagesKitchen(user, kitchenId);
    requireUuid(staffId, 'Staff member');
    await store.remove('kitchen_members', { kitchen_id: kitchenId, user_id: staffId });
    await audit(user, 'KITCHEN_STAFF_REMOVED', kitchenId, staffId);
    return { removed: true };
  }

  // ---------------------------------------------------------------- Customer profile
  async function getProfile(user) {
    const c = await store.get('customers', { user_id: user.id });
    return {
      fullName: user.fullName, email: user.email, phoneNumber: user.phoneNumber,
      defaultAddress: c ? c.default_address : null, serviceArea: c ? c.service_area : null,
      preferredMethod: c && c.preferred_method ? c.preferred_method : null,
      memberSince: user.createdAt || null,
    };
  }

  const METHODS = ['COLLECTION', 'DELIVERY'];

  async function updateProfile(user, body) {
    requireRoles(user, ['CUSTOMER']);
    const b = body && typeof body === 'object' ? body : {};
    const defaultAddress = str(b.defaultAddress, 300);
    const serviceArea = str(b.serviceArea, 120);
    const preferredMethod = str(b.preferredMethod, 20).toUpperCase();
    if (preferredMethod && !METHODS.includes(preferredMethod)) {
      throw new AppError(400, 'Please check your details.', { preferredMethod: 'Choose collection or delivery.' });
    }
    if (preferredMethod === 'DELIVERY' && defaultAddress.length > 0 && defaultAddress.length < 5) {
      throw new AppError(400, 'Please check your details.', { defaultAddress: 'Enter at least 5 characters.' });
    }
    const row = {
      user_id: user.id, full_name: user.fullName, phone_number: user.phoneNumber,
      default_address: defaultAddress || null, service_area: serviceArea || null,
      preferred_method: preferredMethod || null,
    };
    try {
      await store.upsert('customers', row, 'user_id');
    } catch (err) {
      // Database without migration 006 yet: save everything except the preferred method.
      if (!/preferred_method/.test(String(err && err.message))) throw err;
      delete row.preferred_method;
      await store.upsert('customers', row, 'user_id');
    }
    await audit(user, 'CUSTOMER_PROFILE_UPDATED', user.id, 'Delivery preferences updated');
    return getProfile(user);
  }

  // ---------------------------------------------------------------- Dashboards & reports
  async function kitchenNames() {
    const ks = await store.list('kitchens');
    return Object.fromEntries(ks.map((k) => [k.id, k.name]));
  }

  async function dashboard(user) {
    const orders = await scopedOrders(user);
    return { buckets: rules.dashboardBuckets(orders), totalOrders: orders.length };
  }

  function inRange(orders, query) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(query.from || '') ? new Date(`${query.from}T00:00:00+02:00`) : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(query.to || '') ? new Date(`${query.to}T23:59:59.999+02:00`) : null;
    return orders.filter((o) => (!from || new Date(o.created_at) >= from) && (!to || new Date(o.created_at) <= to));
  }

  async function reports(user, query = {}) {
    requireRoles(user, [...READ_ALL_ROLES, 'KITCHEN_MANAGER']);
    const orders = inRange(await scopedOrders(user), query);
    const names = await kitchenNames();
    return { sales: rules.salesReport(orders, names), performance: rules.performanceReport(orders, names) };
  }

  /** Failed quality checks across all kitchens, newest first, for operations and auditors. */
  async function qualityExceptions(user) {
    requireRoles(user, READ_ALL_ROLES);
    const checks = (await store.list('quality_checks', { orderBy: 'created_at', ascending: false })).filter((q) => !q.passed).slice(0, 200);
    if (!checks.length) return { exceptions: [] };
    const orders = await store.list('orders', { in: { id: Array.from(new Set(checks.map((q) => q.order_id))) } });
    const byId = new Map(orders.map((o) => [o.id, o]));
    const names = await kitchenNames();
    const people = new Map();
    for (const id of new Set(checks.map((q) => q.checked_by).filter(Boolean))) {
      const u = await repo.findUserById(id);
      people.set(id, u ? u.fullName : 'Unknown');
    }
    const FIXED = ['QUALITY_CHECKED', 'READY_FOR_COLLECTION', 'OUT_FOR_DELIVERY', 'COMPLETED'];
    return {
      exceptions: checks.map((q) => {
        const o = byId.get(q.order_id) || {};
        return {
          id: q.id, orderId: q.order_id, orderNumber: o.order_number || '—', kitchenName: names[o.kitchen_id] || 'Kitchen', orderStatus: o.status || null,
          orderAccurate: q.order_accurate, packagingOk: q.packaging_ok, foodQualityOk: q.food_quality_ok,
          exceptionNotes: q.exception_notes, correctiveAction: q.corrective_action, checkedBy: people.get(q.checked_by) || '—',
          createdAt: q.created_at, resolved: FIXED.includes(o.status),
        };
      }),
    };
  }

  async function listOperators(user) {
    requireRoles(user, OPS_ROLES);
    const users = await repo.listUsers({ role: 'FULFILMENT_OPERATOR', status: 'active' });
    return users.map((u) => ({ id: u.id, fullName: u.fullName }));
  }

  return {
    serviceAreas, menuForArea, nearbyKitchens, searchPlaces, placeAt, staffMenu, saveCategory, saveMenuItem, createProduct, updateProduct, deleteProduct,
    createOrder, payOrder, getOrder, listOrders, transition, qualityCheck, assignDelivery, createStaffAccount,
    eligibleKitchensForOrder, reassign, addFeedback, listFeedback,
    myKitchens, updateKitchen, setItemAvailability, addStaff, removeStaff,
    getProfile, updateProfile, dashboard, reports, listOperators, qualityExceptions,
    setItemPhoto, removeItemPhoto, getItemPhoto, setKitchenBanner, removeKitchenBanner, getKitchenBanner,
  };
}

module.exports = { createOrderingService, AppError };
