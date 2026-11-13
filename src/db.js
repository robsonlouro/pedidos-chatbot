import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';

export const supabase = config.supabaseUrl && config.supabaseServiceKey
  ? createClient(config.supabaseUrl, config.supabaseServiceKey, { auth: { persistSession: false } })
  : null;
