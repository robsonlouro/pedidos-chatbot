import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';

process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
const { answerWithAI, MISSING_PREFIX, REVIEW_FOOTER } = await import('../src/ai.js');
const { defaultBusinessRuntime: runtime } = await import('../src/business.js');
const { addPizza, emptyCart, setFulfillment, setPayment } = await import('../src/cart.js');
const { businessIdentity } = await import('../src/identity.js');
const { createMemoryOrderRepository } = await import('../src/order-repository.js');
const { createOrderService } = await import('../src/order-service.js');

const now = DateTime.fromISO('2026-11-14T20:00', { zone: 'America/Sao_Paulo' });
const plain = (text) => text.replace(/ /g, ' ');

function setup() {
  const data = new Map();
  const key = (identity) => `${identity.businessId}:${identity.channel}:${identity.externalId}`;
  const sessions = {
    getSession: async (identity) => structuredClone(data.get(key(identity)) || { step: 'menu' }),
    saveSession: async (identity, session) => { data.set(key(identity), structuredClone(session)); },
  };
  const repository = createMemoryOrderRepository();
  const orderService = createOrderService({ runtime, repository, sessions, notifyStaff: async () => 1, notifyCustomer: async () => {}, now: () => now });
  const identity = businessIdentity(runtime.businessId, 'telegram', '42');
  return { sessions, repository, orderService, identity };
}

let callId = 0;
const call = (name, args = {}) => ({ role: 'assistant', content: null, tool_calls: [{ id: `g${(callId += 1)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const say = (content) => ({ role: 'assistant', content });
function scripted(steps) {
  let index = 0;
  return { chat: { completions: { create: async () => {
    const step = steps[index++];
    assert.ok(step, 'o modelo foi chamado mais vezes que o roteiro');
    return { choices: [{ message: step }] };
  } } } };
}

async function withCart(sessions, identity, build) {
  const step = (result) => { assert.ok(result.ok, result.error); return result.cart; };
  await sessions.saveSession(identity, { cart: build(step) });
}

const ask = (ctx, modelClient, text = 'ok') => answerWithAI({
  ...ctx, text, customerName: 'Ana', session: { history: [] }, runtime, modelClient, effects: ctx.effects, now,
});

const FAKE_CONFIRMATION = 'Perfeito! Vou ajustar o pedido.\n\n1x Pizza Média - Calabresa\nPagamento: Dinheiro (valor exato).\n\nConfere? Toque em "Confirmar pedido" ou responda "sim".';

test('modelo pede confirmação sem pagamento definido: o cliente vê o que falta, sem botões (incidente de 14/11, 11:27)', async () => {
  const ctx = { ...setup(), effects: {} };
  await withCart(ctx.sessions, ctx.identity, (step) => step(setFulfillment(runtime, step(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'] })), { type: 'retirada' })));

  const reply = await ask(ctx, scripted([say(FAKE_CONFIRMATION)]), 'nao preciso de troco, vou pagar o valor exato');

  assert.ok(reply.startsWith(MISSING_PREFIX), reply);
  assert.match(reply, /pagamento/i);
  assert.doesNotMatch(reply, /Confirmar pedido/);
  assert.equal(ctx.effects.review, undefined);
  assert.equal((await ctx.sessions.getSession(ctx.identity)).pendingOrder ?? null, null);
});

test('modelo pede confirmação com o carrinho completo e sem revisão: o código revisa e mostra o resumo oficial', async () => {
  const ctx = { ...setup(), effects: {} };
  await withCart(ctx.sessions, ctx.identity, (step) => step(setPayment(runtime, step(setFulfillment(runtime, step(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'] })), { type: 'retirada' })), { method: 'dinheiro' })));

  const reply = await ask(ctx, scripted([say(FAKE_CONFIRMATION)]));

  assert.match(plain(reply), /Total: R\$ 40,00/);
  assert.ok(reply.endsWith(REVIEW_FOOTER));
  assert.ok(ctx.effects.review?.confirmationKey);
  assert.equal((await ctx.sessions.getSession(ctx.identity)).pendingOrder.confirmationKey, ctx.effects.review.confirmationKey);
});

test('revisão anterior ainda válida é reaproveitada: os botões antigos continuam valendo', async () => {
  const ctx = { ...setup(), effects: {} };
  await withCart(ctx.sessions, ctx.identity, (step) => step(setPayment(runtime, step(setFulfillment(runtime, step(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'] })), { type: 'retirada' })), { method: 'pix' })));
  const first = await ctx.orderService.review(ctx.identity);

  const reply = await ask(ctx, scripted([say('A chave Pix vem depois. Pode tocar em "Confirmar pedido".')]), 'qual a chave pix?');

  assert.ok(reply.endsWith(REVIEW_FOOTER));
  assert.equal(ctx.effects.review.confirmationKey, first.confirmationKey);
  const placed = await ctx.orderService.confirm({ identity: ctx.identity, confirmationKey: first.confirmationKey, customerName: 'Ana' });
  assert.equal(placed.status, 'placed');
});

test('resposta comum do modelo não é trocada', async () => {
  const ctx = { ...setup(), effects: {} };
  const reply = await ask(ctx, scripted([say('Temos pizzas média e grande. Qual você prefere?')]), 'oi');
  assert.equal(reply, 'Temos pizzas média e grande. Qual você prefere?');
  assert.equal(ctx.effects.review, undefined);
});

test('dinheiro sem troco (troco_para 0) fecha o pedido', async () => {
  const ctx = { ...setup(), effects: {} };
  await withCart(ctx.sessions, ctx.identity, (step) => step(setFulfillment(runtime, step(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'] })), { type: 'retirada' })));

  const reply = await ask(ctx, scripted([call('definir_pagamento', { forma: 'dinheiro', troco_para: 0 }), say('Anotado!')]), 'sem troco');

  assert.match(plain(reply), /Total: R\$ 40,00/);
  assert.doesNotMatch(reply, /troco para/);
  assert.ok(ctx.effects.review);
});
