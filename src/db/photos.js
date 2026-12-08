'use strict';
/**
 * Food photos uploaded by kitchens. Supabase: the private `menu-photos` storage bucket.
 * In-memory mode: kept in process memory (lost on restart, like the rest of the demo data).
 * Photos reach browsers only through the server (GET /api/catalog/photos/...), never directly.
 */
const { supabase } = require('./client');

const BUCKET = 'menu-photos';
const mem = new Map(); // path -> { buffer, mimeType }

async function savePhoto(path, buffer, mimeType) {
  if (!supabase) {
    mem.set(path, { buffer, mimeType });
    return;
  }
  const { error } = await supabase.storage.from(BUCKET).upload(path, buffer, { contentType: mimeType, upsert: true });
  if (error) throw new Error('Failed to store the photo.', { cause: error });
}

/** Returns { buffer, mimeType } or null when the photo does not exist. */
async function readPhoto(path) {
  if (!supabase) return mem.get(path) || null;
  const { data, error } = await supabase.storage.from(BUCKET).download(path);
  if (error || !data) return null;
  return { buffer: Buffer.from(await data.arrayBuffer()), mimeType: data.type || 'image/jpeg' };
}

async function deletePhoto(path) {
  if (!path) return;
  if (!supabase) {
    mem.delete(path);
    return;
  }
  const { error } = await supabase.storage.from(BUCKET).remove([path]);
  if (error) console.error('Photo delete error:', error.message);
}

module.exports = { savePhoto, readPhoto, deletePhoto };
