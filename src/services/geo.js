'use strict';
/**
 * Locations: distance between two map positions, and turning an address into a position (and back)
 * with OpenStreetMap's free Nominatim service.
 *
 * Nominatim's rules: at most 1 request per second, a clear User-Agent, cache results, and no
 * search-as-you-type. Lookups only run when someone presses a button, are queued 1 per second,
 * and are cached for a day. Set GEOCODER_URL to use another Nominatim server, or GEOCODER=off to
 * switch lookups off (customers can still share their position and pick an area).
 */

const EARTH_RADIUS_KM = 6371;
const BASE_URL = (process.env.GEOCODER_URL || 'https://nominatim.openstreetmap.org').replace(/\/+$/, '');
const USER_AGENT = 'JJKhozatech-CloudKitchen/1.0 (kitchen finder)';
const COUNTRY = (process.env.GEOCODER_COUNTRY || 'za').toLowerCase();
const CACHE_MS = 24 * 60 * 60 * 1000;
const cache = new Map();
let queue = Promise.resolve();
let lastCall = 0;

function toNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
}

/** A position from user input, or null when it is missing or not a real place on Earth. */
function position(lat, lng) {
  const la = toNumber(lat);
  const lo = toNumber(lng);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180) return null;
  if (la === 0 && lo === 0) return null; // "0,0" is a browser default, not a kitchen
  return { lat: Math.round(la * 1e6) / 1e6, lng: Math.round(lo * 1e6) / 1e6 };
}

/** Straight-line distance in km (haversine). */
function distanceKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function enabled() { return process.env.GEOCODER !== 'off'; }

async function lookup(path) {
  if (!enabled()) {
    const err = new Error('Address lookup is switched off.');
    err.status = 503;
    throw err;
  }
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  // One request per second, in order.
  const run = queue.then(async () => {
    const wait = lastCall + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    const res = await fetch(BASE_URL + path, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', 'Accept-Language': 'en' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const err = new Error('The address service is busy. Please try again in a moment.');
      err.status = 503;
      throw err;
    }
    return res.json();
  });
  queue = run.catch(() => {});
  const data = await run;
  cache.set(path, { at: Date.now(), data });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return data;
}

function shortLabel(r) {
  const a = r.address || {};
  const street = [a.house_number, a.road].filter(Boolean).join(' ');
  const area = a.suburb || a.neighbourhood || a.village || a.town || a.city_district || '';
  const city = a.city || a.town || a.municipality || '';
  const parts = [street, area, city !== area ? city : ''].filter(Boolean);
  return (parts.length ? parts.join(', ') : String(r.display_name || '')).slice(0, 200);
}

/** Up to 5 places matching an address or place name. */
async function search(query) {
  const q = String(query || '').trim().slice(0, 150);
  if (q.length < 3) return [];
  const params = new URLSearchParams({ q, format: 'jsonv2', addressdetails: '1', limit: '5' });
  if (COUNTRY) params.set('countrycodes', COUNTRY);
  const rows = await lookup(`/search?${params}`);
  return (Array.isArray(rows) ? rows : [])
    .map((r) => ({ ...position(r.lat, r.lon), label: shortLabel(r), fullLabel: String(r.display_name || '').slice(0, 300) }))
    .filter((r) => Number.isFinite(r.lat));
}

/** The address nearest to a position (for "use my location" as a delivery address). */
async function reverse(lat, lng) {
  const p = position(lat, lng);
  if (!p) return null;
  // Rounded to about 10 m so nearby lookups share the cache.
  const params = new URLSearchParams({ lat: p.lat.toFixed(4), lon: p.lng.toFixed(4), format: 'jsonv2', addressdetails: '1', zoom: '18' });
  const r = await lookup(`/reverse?${params}`);
  if (!r || r.error) return null;
  return { ...p, label: shortLabel(r) };
}

module.exports = { position, distanceKm, search, reverse, enabled };
