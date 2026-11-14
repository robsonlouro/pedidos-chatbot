import { isHandoffActive } from './handoff-service.js';

// Conversa parada há muito tempo recomeça do zero: carrinho, revisão pendente e histórico da IA
// de um pedido antigo não podem entrar no pedido novo (endereço e pagamento velhos iam junto).
// Fica só o nome do cliente. Atendimento humano em andamento não expira por aqui.
export const SESSION_IDLE_MS = 3 * 60 * 60 * 1000;

export function expireIdleSession(session, { now = new Date(), idleMs = SESSION_IDLE_MS } = {}) {
  if (!session || isHandoffActive(session)) return session;
  const last = Date.parse(session.updatedAt);
  if (!Number.isFinite(last) || now.getTime() - last <= idleMs) return session;
  const fresh = { step: 'menu' };
  if (session.businessId) fresh.businessId = session.businessId;
  if (session.customerName) fresh.customerName = session.customerName;
  return fresh;
}

export function withIdleExpiry(sessions, { now = () => new Date(), idleMs = SESSION_IDLE_MS } = {}) {
  return Object.freeze({
    ...sessions,
    getSession: async (identity) => expireIdleSession(await sessions.getSession(identity), { now: now(), idleMs }),
  });
}
