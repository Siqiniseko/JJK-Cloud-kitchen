'use strict';
const { createClient } = require('@supabase/supabase-js');

function isValidHttpsUrl(value) {
  if (!value || typeof value !== 'string') return false;
  try {
    return new URL(value.trim()).protocol === 'https:';
  } catch {
    return false;
  }
}

const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const supabaseServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
const useSupabase = isValidHttpsUrl(supabaseUrl) && supabaseServiceKey.length > 20;

/** Server-side Supabase client (service role), or null when running on the in-memory store. */
const supabase = useSupabase
  ? createClient(supabaseUrl, supabaseServiceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

module.exports = { supabase };
