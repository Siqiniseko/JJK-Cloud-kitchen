'use strict';
/** Demo data for the in-memory store (Supabase is seeded by migration 003). */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const store = require('./store');

const MENU = [
  ['Burgers', 1, [['Classic Beef Burger', 'Flame-grilled beef patty, cheddar, tomato, lettuce, house sauce', 8900, 'gluten, dairy, egg'],
    ['Peri-Peri Chicken Burger', 'Grilled chicken breast, peri-peri mayo, slaw', 8400, 'gluten, egg']]],
  ['Grills', 2, [['Quarter Chicken & Chips', 'Flame-grilled quarter chicken with chips', 7900, null],
    ['Boerewors Roll', 'Grilled boerewors in a fresh roll with chakalaka', 5900, 'gluten']]],
  ['Meals', 3, [['Pap, Wors & Chakalaka', 'Stiff pap, grilled boerewors, spicy chakalaka', 7500, null],
    ['Beef Stew & Rice', 'Slow-cooked beef stew with rice and veg', 8200, 'celery']]],
  ['Sides', 4, [['Chips (Regular)', 'Crispy chips with chicken salt', 2900, null], ['Coleslaw', 'Creamy coleslaw', 2200, 'egg']]],
  ['Beverages', 5, [['Rooibos Iced Tea', 'House-brewed rooibos iced tea, 500ml', 2500, null], ['Still Water', '500ml', 1500, null]]],
];

async function seedMenu() {
  if ((await store.list('menu_categories')).length) return;
  for (const [name, sort, items] of MENU) {
    const [cat] = await store.insert('menu_categories', { name, sort_order: sort, is_active: true });
    await store.insert('menu_items', items.map(([n, d, p, a]) => ({
      category_id: cat.id, name: n, description: d, price_cents: p, allergens: a, recipe_ref: null, is_published: true, is_available: true,
    })));
  }
}

/**
 * Demo accounts and one active kitchen so the full order journey can be shown
 * immediately. Only in in-memory mode; returns the shared demo password.
 */
async function seedDemo({ repo, password }) {
  if (!store.isMemory) return null;
  await seedMenu();
  if (await repo.findUserByEmail('ops@jjk.demo')) return null;
  const pw = password || `Demo-${crypto.randomBytes(4).toString('hex')}1`;
  const passwordHash = await bcrypt.hash(pw, 10);
  const mk = (fullName, email, role, extra = {}) => repo.createCustomerUser({
    fullName, email, phoneNumber: '+27 82 000 0000', passwordHash, role, ...extra,
  });
  await mk('Olwethu Ops', 'ops@jjk.demo', 'CENTRAL_OPERATIONS_MANAGER');
  const manager = await mk('Kagiso Kitchen', 'kitchen@jjk.demo', 'CUSTOMER', { accountType: 'kitchen_partner', kitchenName: 'Soweto Grill House', serviceArea: 'Soweto' });
  await repo.updateUserRole(manager.id, 'KITCHEN_MANAGER');
  await repo.updatePartnerStatus(manager.partnerApplication.id, 'ACTIVE', 'Demo kitchen');
  const [kitchen] = await store.list('kitchens', { match: { partner_id: manager.partnerApplication.id } });
  await store.update('kitchens', { id: kitchen.id }, { operating_hours: null, capacity: 20 });
  const staff = await mk('Sipho Staff', 'staff@jjk.demo', 'KITCHEN_STAFF');
  await store.insert('kitchen_members', { kitchen_id: kitchen.id, user_id: staff.id });
  await mk('Fikile Fulfilment', 'driver@jjk.demo', 'FULFILMENT_OPERATOR');
  await mk('Ayanda Auditor', 'auditor@jjk.demo', 'VIEWER_AUDITOR');
  await mk('Cathy Customer', 'customer@jjk.demo', 'CUSTOMER');
  return pw;
}

module.exports = { seedMenu, seedDemo };
