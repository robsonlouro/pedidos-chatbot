import test from 'node:test';
import assert from 'node:assert/strict';
import { SESSION_IDLE_MS, expireIdleSession, withIdleExpiry } from '../src/session-expiry.js';

const now = new Date('2026-11-14T20:00:00Z');
const ago = (ms) => new Date(now.getTime() - ms).toISOString();
const old = {
  businessId: 'pizzaria-bella',
  customerName: 'Ana',
  cart: { lines: [{ id: 'l1' }], fulfillment: { type: 'delivery', address: 'Rua Um, 10' }, payment: { method: 'pix' } },
  pendingOrder: { confirmationKey: 'k' },
  history: [{ role: 'user', content: 'uma calabresa' }],
};

test('conversa parada há mais de 3 horas recomeça sem carrinho, revisão e histórico', () => {
  const fresh = expireIdleSession({ ...old, updatedAt: ago(SESSION_IDLE_MS + 1000) }, { now });
  assert.deepEqual(fresh, { step: 'menu', businessId: 'pizzaria-bella', customerName: 'Ana' });
});

test('conversa recente fica como está', () => {
  const session = { ...old, updatedAt: ago(SESSION_IDLE_MS - 1000) };
  assert.equal(expireIdleSession(session, { now }), session);
});

test('atendimento humano em andamento não expira', () => {
  const session = { ...old, handoff: { active: true }, updatedAt: ago(SESSION_IDLE_MS * 10) };
  assert.equal(expireIdleSession(session, { now }), session);
});

test('sessão nova ou sem data não muda', () => {
  const blank = { step: 'menu', businessId: 'pizzaria-bella' };
  assert.equal(expireIdleSession(blank, { now }), blank);
});

test('o embrulho aplica a expiração na leitura e mantém o resto da loja', async () => {
  const saveSession = async () => {};
  const store = withIdleExpiry({ getSession: async () => ({ ...old, updatedAt: ago(SESSION_IDLE_MS * 2) }), saveSession }, { now: () => now });
  assert.equal((await store.getSession({})).cart, undefined);
  assert.equal(store.saveSession, saveSession);
});
