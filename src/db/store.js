'use strict';
/**
 * Minimal table store used by the ordering module. Same API on Supabase (PostgREST)
 * and on an in-memory fallback, so business logic is written once.
 *
 *   list(table, { match, in: { col: [..] }, orderBy, ascending, limit })
 *   get(table, match) / insert(table, rowOrRows) / update(table, match, patch)
 *   upsert(table, row, onConflict) / remove(table, match)
 *
 * `update` only touches rows matching every key in `match`, which callers use for
 * optimistic concurrency (e.g. { id, status: 'PREPARING' }).
 */
const crypto = require('crypto');
const { supabase } = require('./client');

const NO_ID_TABLES = new Set(['kitchen_menu_items', 'kitchen_members', 'verification_codes']);
const UPDATED_AT_TABLES = new Set([
  'kitchens', 'customers', 'menu_categories', 'menu_items', 'kitchen_menu_items', 'orders', 'payments', 'fulfilments',
]);
const mem = new Map();
const tableRows = (t) => { if (!mem.has(t)) mem.set(t, []); return mem.get(t); };
const clone = (r) => (r ? { ...r } : r);
const matches = (row, match = {}) => Object.keys(match).every((k) => row[k] === match[k]);

function fail(op, table, error) {
  const err = new Error(`Database ${op} on ${table} failed: ${error.message}`);
  err.code = error.code;
  throw err;
}

const memoryStore = {
  async list(table, opts = {}) {
    let rows = tableRows(table).filter((r) => matches(r, opts.match));
    if (opts.in) {
      for (const [col, values] of Object.entries(opts.in)) rows = rows.filter((r) => values.includes(r[col]));
    }
    if (opts.orderBy) {
      const dir = opts.ascending ? 1 : -1;
      rows = rows.slice().sort((a, b) => (a[opts.orderBy] > b[opts.orderBy] ? dir : a[opts.orderBy] < b[opts.orderBy] ? -dir : 0));
    }
    if (opts.limit) rows = rows.slice(0, opts.limit);
    return rows.map(clone);
  },
  async get(table, match) {
    return clone(tableRows(table).find((r) => matches(r, match)) || null);
  },
  async insert(table, input) {
    const now = new Date().toISOString();
    const list = Array.isArray(input) ? input : [input];
    const rows = list.map((r) => ({
      ...(NO_ID_TABLES.has(table) ? {} : { id: crypto.randomUUID() }),
      created_at: now,
      updated_at: now,
      ...r,
    }));
    tableRows(table).push(...rows);
    return rows.map(clone);
  },
  async update(table, match, patch) {
    const now = new Date().toISOString();
    const updated = [];
    tableRows(table).forEach((r) => {
      if (matches(r, match)) { Object.assign(r, patch, { updated_at: now }); updated.push(clone(r)); }
    });
    return updated;
  },
  async upsert(table, row, onConflict) {
    const keys = onConflict.split(',');
    const match = Object.fromEntries(keys.map((k) => [k, row[k]]));
    const existing = await memoryStore.update(table, match, row);
    return existing.length ? existing : memoryStore.insert(table, row);
  },
  async remove(table, match) {
    const rows = tableRows(table);
    for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i], match)) rows.splice(i, 1);
  },
  reset() { mem.clear(); },
};

function applyFilters(query, opts = {}) {
  for (const [k, v] of Object.entries(opts.match || {})) query = v === null ? query.is(k, null) : query.eq(k, v);
  for (const [k, v] of Object.entries(opts.in || {})) query = query.in(k, v);
  return query;
}

const supabaseStore = {
  async list(table, opts = {}) {
    let q = applyFilters(supabase.from(table).select('*'), opts);
    if (opts.in && Object.values(opts.in).some((v) => v.length === 0)) return [];
    if (opts.orderBy) q = q.order(opts.orderBy, { ascending: Boolean(opts.ascending) });
    q = q.limit(opts.limit || 1000);
    const { data, error } = await q;
    if (error) fail('list', table, error);
    return data || [];
  },
  async get(table, match) {
    const { data, error } = await applyFilters(supabase.from(table).select('*'), { match }).limit(1).maybeSingle();
    if (error) fail('get', table, error);
    return data || null;
  },
  async insert(table, input) {
    const { data, error } = await supabase.from(table).insert(input).select('*');
    if (error) fail('insert', table, error);
    return data || [];
  },
  async update(table, match, patch) {
    const body = UPDATED_AT_TABLES.has(table) ? { ...patch, updated_at: new Date().toISOString() } : patch;
    const { data, error } = await applyFilters(supabase.from(table).update(body), { match }).select('*');
    if (error) fail('update', table, error);
    return data || [];
  },
  async upsert(table, row, onConflict) {
    const { data, error } = await supabase.from(table).upsert(row, { onConflict }).select('*');
    if (error) fail('upsert', table, error);
    return data || [];
  },
  async remove(table, match) {
    const { error } = await applyFilters(supabase.from(table).delete(), { match });
    if (error) fail('delete', table, error);
  },
  reset() {},
};

module.exports = supabase ? supabaseStore : memoryStore;
module.exports.isMemory = !supabase;
