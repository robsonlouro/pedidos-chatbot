import fs from 'node:fs';
import path from 'node:path';
import { supabase } from './db.js';
import { identityKey, normalizeIdentity } from './identity.js';
import { createSupabaseSessionStore } from './supabase-session-store.js';

// Sessões no Supabase; sem banco configurado, num arquivo local (perdido a cada deploy).
const directory = path.resolve('.data');
const file = path.join(directory, 'sessions.json');
const supabaseStore = supabase ? createSupabaseSessionStore(supabase) : null;
if (!supabaseStore) fs.mkdirSync(directory, { recursive: true });

function readLocal() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}
function writeLocal(data) { fs.writeFileSync(file, JSON.stringify(data, null, 2)); }

function requireScoped(value) {
  const identity = normalizeIdentity(value);
  if (!identity.businessId) throw new Error('Sessão precisa de businessId.');
  return identity;
}

export async function getSession(value) {
  const identity = requireScoped(value);
  if (supabaseStore) return supabaseStore.getSession(identity);
  return readLocal()[identityKey(identity)] || { step: 'menu', businessId: identity.businessId };
}

export async function saveSession(value, session) {
  const identity = requireScoped(value);
  if (supabaseStore) return supabaseStore.saveSession(identity, session);
  const data = readLocal();
  data[identityKey(identity)] = { ...session, businessId: identity.businessId, updatedAt: new Date().toISOString() };
  writeLocal(data);
}

export async function clearSession(value) {
  const identity = requireScoped(value);
  if (supabaseStore) return supabaseStore.clearSession(identity);
  const data = readLocal();
  delete data[identityKey(identity)];
  writeLocal(data);
}
