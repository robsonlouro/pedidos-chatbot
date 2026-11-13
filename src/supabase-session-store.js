import { normalizeIdentity } from './identity.js';

function requireBusinessIdentity(value) {
  const identity = normalizeIdentity(value);
  if (!identity.businessId) throw new Error('Identidade de sessão precisa de businessId.');
  return identity;
}

export function createSupabaseSessionStore(client, now = () => new Date()) {
  if (typeof client?.from !== 'function') throw new Error('Cliente Supabase inválido.');

  async function getSession(value) {
    const identity = requireBusinessIdentity(value);
    const { data, error } = await client
      .from('conversation_sessions')
      .select('state')
      .eq('business_id', identity.businessId)
      .eq('channel', identity.channel)
      .eq('channel_user_id', identity.externalId)
      .maybeSingle();
    if (error) throw new Error(`Supabase sessions: ${error.message}`);
    return data?.state || { step: 'menu', businessId: identity.businessId };
  }

  async function saveSession(value, session) {
    const identity = requireBusinessIdentity(value);
    const state = { ...session, businessId: identity.businessId, updatedAt: now().toISOString() };
    const row = {
      business_id: identity.businessId,
      channel: identity.channel,
      channel_user_id: identity.externalId,
      state,
      updated_at: state.updatedAt,
      ...(identity.channel === 'telegram' ? { telegram_chat_id: identity.externalId } : {}),
    };
    const { error } = await client.from('conversation_sessions').upsert(row, {
      onConflict: 'business_id,channel,channel_user_id',
    });
    if (error) throw new Error(`Supabase sessions: ${error.message}`);
  }

  async function clearSession(value) {
    const identity = requireBusinessIdentity(value);
    const { error } = await client
      .from('conversation_sessions')
      .delete()
      .eq('business_id', identity.businessId)
      .eq('channel', identity.channel)
      .eq('channel_user_id', identity.externalId);
    if (error) throw new Error(`Supabase sessions: ${error.message}`);
  }

  return Object.freeze({ getSession, saveSession, clearSession });
}
