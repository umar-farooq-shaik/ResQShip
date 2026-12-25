import { createClient } from '@supabase/supabase-js';
import { env } from '../config/env.js';

let supabaseAdmin = null;

/**
 * Returns the backend-only Supabase admin client using SUPABASE_SERVICE_ROLE_KEY.
 * Never import or expose this in frontend code.
 */
export function getSupabaseAdmin() {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return null;
  }
  if (!supabaseAdmin) {
    supabaseAdmin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }
  return supabaseAdmin;
}
