import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';

process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
const { answerWithAI, createTools, DUPLICATE_MESSAGE, REVIEW_FOOTER, REVIEW_MESSAGE, TOOL_FAILURE_MESSAGE } = await import('../src/ai.js');
const { createBusinessRuntime, defaultBusinessRuntime } = await import('../src/business.js');
// Taxa fixa de R$ 8 (sem bairros): estes testes cobrem o fluxo da IA, não a tabela de bairros.
const runtime = createBusinessRuntime({ ...defaultBusinessRuntime.business, fulfillment: { ...defaultBusinessRuntime.business.fulfillment, delivery: { enabled: true, fee: 8, estimate: '40 a 60 minutos' } } });
const { businessIdentity } = await import('../src/identity.js');
const { createMemoryOrderRepository } = await import('../src/order-repository.js');
const { createOrderService } = await import('../src/order-service.js');

const now = DateTime.fromISO('2026-11-13T20:00', { zone: 'America/Sao_Paulo' });

function memorySessions() {
  const data = new Map();
  const key = (identity) => `${identity.businessId}:${identity.channel}:${identity.externalId}`;
  return {
    getSession: async (identity) => structuredClone(data.get(key(identity)) || { step: 'menu' }),
    saveSession: async (identity, session) => { data.set(key(identity), structuredClone(session)); },
  };
}

let callId = 0;
const call = (name, args = {}) => ({ role: 'assistant', content: null, tool_calls: [{ id: `c${(callId += 1)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const say = (content) => ({ role: 'assistant', content });
const lastResult = (messages) => JSON.parse(messages.at(-1).content);

function scripted(steps, seen = []) {
  let index = 0;
  return {
    chat: { completions: { create: async ({ messages }) => {
      seen.push(messages);
      const step = steps[index++];
      assert.ok(step, 'o modelo foi chamado mais vezes que o roteiro');
      return { choices: [{ message: step(messages) }] };
    } } },
  };
}

function setup() {
  const sessions = memorySessions();
  const repository = createMemoryOrderRepository();
  const orderService = createOrderService({
    runtime, repository, sessions, notifyStaff: async () => 1, notifyCustomer: async () => {}, now: () => now,
  });
  const identity = businessIdentity(runtime.businessId, 'telegram', '42');
  return { sessions, repository, orderService, identity };
}

test('no tool can place an order: placing is only for the button or a typed yes', () => {
  const names = createTools(runtime).map((tool) => tool.function.name);
  assert.deepEqual(names, ['ver_cardapio', 'adicionar_pizza', 'adicionar_item', 'alterar_quantidade', 'ver_carrinho', 'definir_entrega', 'consultar_taxa_entrega', 'definir_pagamento', 'revisar_pedido', 'consultar_meus_pedidos']);
});

test('one message can build the whole order with sequential tools', async () => {
  const { sessions, repository, orderService, identity } = setup();
  const effects = {};
  const results = [];
  const reply = await answerWithAI({
    identity, text: 'quero uma grande meia calabresa meia margherita e uma coca, entrega na Rua das Flores 99 Centro, pago no pix',
    customerName: 'Ana', session: await sessions.getSession(identity), runtime, sessions, orderService, repository, effects, now,
    modelClient: scripted([
      () => call('adicionar_pizza', { tamanho: 'grande', sabores: ['calabresa', 'margherita'] }),
      (m) => { results.push(lastResult(m)); return call('adicionar_item', { produto: 'coca-2l' }); },
      (m) => { results.push(lastResult(m)); return call('definir_entrega', { tipo: 'entrega', endereco: 'Rua das Flores, 99 - Centro' }); },
      (m) => { results.push(lastResult(m)); return call('definir_pagamento', { forma: 'pix' }); },
      (m) => { results.push(lastResult(m)); return call('revisar_pedido'); },
      (m) => { results.push(lastResult(m)); return say('Confere o resumo? Total de R$ 76,00.'); },
    ]),
  });
  assert.match(reply.replace(/ /g, ' '), /Total: R\$ 76,00/, 'a resposta é o resumo oficial, não o texto do modelo');
  assert.ok(reply.endsWith(REVIEW_FOOTER));
  assert.equal(results.length, 5);
  assert.ok(results.every((result) => result.ok), JSON.stringify(results));
  assert.match(results[4].resumo.replace(/ /g, ' '), /Total: R\$ 76,00/);
  assert.ok(effects.review);
  assert.equal(repository.orders.length, 0, 'a revisão não faz o pedido');
});

test('reviewing attaches the confirmation and never places the order by itself', async () => {
  const { sessions, repository, orderService, identity } = setup();
  const effects = {};
  let review;
  const seen = [];
  const reply = await answerWithAI({
    identity, text: 'uma média de calabresa pra retirar, pago no cartão', customerName: 'Rui',
    session: await sessions.getSession(identity), runtime, sessions, orderService, repository, effects, now,
    modelClient: scripted([
      () => ({ role: 'assistant', content: null, tool_calls: [
        { id: 'a', type: 'function', function: { name: 'adicionar_pizza', arguments: JSON.stringify({ tamanho: 'media', sabores: ['calabresa'] }) } },
        { id: 'b', type: 'function', function: { name: 'definir_entrega', arguments: JSON.stringify({ tipo: 'retirada' }) } },
        { id: 'c', type: 'function', function: { name: 'definir_pagamento', arguments: JSON.stringify({ forma: 'cartao' }) } },
      ] }),
      () => call('revisar_pedido'),
      (m) => { review = lastResult(m); return say('**Resumo:** 1 pizza média de calabresa, R$ 40,00. Confirma?'); },
    ], seen),
  });
  assert.equal(review.ok, true);
  assert.equal(review.message, REVIEW_MESSAGE);
  assert.match(review.resumo.replace(/ /g, ' '), /Total: R\$ 40,00/);
  assert.ok(effects.review?.confirmationKey);
  assert.equal(reply, `${review.resumo}\n\n${REVIEW_FOOTER}`, 'o resumo do modelo é trocado pelo oficial');
  assert.equal(repository.orders.length, 0);
  const session = await sessions.getSession(identity);
  assert.equal(session.pendingOrder.confirmationKey, effects.review.confirmationKey);
  assert.equal(session.history.at(-1).content, reply);
  assert.match(seen[0][0].content, /Nunca diga que o pedido foi feito/);
  assert.match(seen[0][0].content, /A pizzaria está aberta/);
});

test('changing the cart through the AI drops a previous review', async () => {
  const { sessions, repository, orderService, identity } = setup();
  const effects = {};
  await answerWithAI({
    identity, text: 'pizza média de calabresa, retirada, cartão', customerName: 'Rui', session: await sessions.getSession(identity),
    runtime, sessions, orderService, repository, effects, now,
    modelClient: scripted([
      () => ({ role: 'assistant', content: null, tool_calls: [
        { id: 'a', type: 'function', function: { name: 'adicionar_pizza', arguments: JSON.stringify({ tamanho: 'media', sabores: ['calabresa'] }) } },
        { id: 'b', type: 'function', function: { name: 'definir_entrega', arguments: JSON.stringify({ tipo: 'retirada' }) } },
        { id: 'c', type: 'function', function: { name: 'definir_pagamento', arguments: JSON.stringify({ forma: 'cartao' }) } },
        { id: 'd', type: 'function', function: { name: 'revisar_pedido', arguments: '{}' } },
      ] }),
      () => say('Confirma?'),
    ]),
  });
  const oldKey = (await sessions.getSession(identity)).pendingOrder.confirmationKey;
  const next = {};
  const reply = await answerWithAI({
    identity, text: 'põe uma água também', customerName: 'Rui', session: await sessions.getSession(identity),
    runtime, sessions, orderService, repository, effects: next, now,
    modelClient: scripted([() => call('adicionar_item', { produto: 'agua' }), () => say('Adicionei a água.')]),
  });
  // O código revisa de novo: chave nova, resumo com a água; a chave antiga não confirma mais nada.
  assert.match(reply, /Água/);
  assert.notEqual(next.review.confirmationKey, oldKey);
  assert.equal((await sessions.getSession(identity)).pendingOrder.confirmationKey, next.review.confirmationKey);
  assert.equal((await orderService.confirm({ identity, confirmationKey: oldKey })).status, 'stale');
  assert.equal(repository.orders.length, 0);
});

test('a failing tool becomes a result for the model, not a crash', async () => {
  const { sessions, orderService, identity } = setup();
  const broken = { listByCustomer: async () => { throw new Error('Supabase fora do ar'); } };
  let result;
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    await answerWithAI({
      identity, text: 'meus pedidos?', customerName: 'Rui', session: await sessions.getSession(identity),
      runtime, sessions, orderService, repository: broken, effects: {}, now,
      modelClient: scripted([() => call('consultar_meus_pedidos'), (m) => { result = lastResult(m); return say('Desculpe, tente de novo em alguns minutos.'); }]),
    });
  } finally {
    console.error = original;
  }
  assert.deepEqual(result, { ok: false, systemFailure: true, message: TOOL_FAILURE_MESSAGE });
  assert.ok(logged.some((line) => line.includes('Falha na ferramenta consultar_meus_pedidos')));
});

test('invalid choices come back as tool errors the model can explain', async () => {
  const { sessions, repository, orderService, identity } = setup();
  let result;
  await answerWithAI({
    identity, text: 'pizza de abacaxi', customerName: 'Rui', session: await sessions.getSession(identity),
    runtime, sessions, orderService, repository, effects: {}, now,
    modelClient: scripted([() => call('adicionar_pizza', { tamanho: 'grande', sabores: ['abacaxi'] }), (m) => { result = lastResult(m); return say('Não temos abacaxi.'); }]),
  });
  assert.deepEqual(result, { ok: false, message: 'Sabor não encontrado no cardápio: abacaxi.' });
});

test('a cart change after review in the same turn removes the review buttons', async () => {
  const { sessions, repository, orderService, identity } = setup();
  const effects = {};
  await answerWithAI({
    identity, text: 'média de calabresa, retirada, cartão... ah, e uma água', customerName: 'Rui', session: await sessions.getSession(identity),
    runtime, sessions, orderService, repository, effects, now,
    modelClient: scripted([
      () => ({ role: 'assistant', content: null, tool_calls: [
        { id: 'a', type: 'function', function: { name: 'adicionar_pizza', arguments: JSON.stringify({ tamanho: 'media', sabores: ['calabresa'] }) } },
        { id: 'b', type: 'function', function: { name: 'definir_entrega', arguments: JSON.stringify({ tipo: 'retirada' }) } },
        { id: 'c', type: 'function', function: { name: 'definir_pagamento', arguments: JSON.stringify({ forma: 'cartao' }) } },
        { id: 'd', type: 'function', function: { name: 'revisar_pedido', arguments: '{}' } },
        { id: 'e', type: 'function', function: { name: 'adicionar_item', arguments: JSON.stringify({ produto: 'agua' }) } },
      ] }),
      () => say('Adicionei a água. Quer revisar?'),
    ]),
  });
  // A revisão do meio do turno caiu; o código revisou o carrinho final, já com a água.
  assert.match(effects.review.summary, /Água/);
  assert.equal((await sessions.getSession(identity)).pendingOrder.confirmationKey, effects.review.confirmationKey);
});

test('the same add repeated in one message does not double the cart (incident of 14/11/2026)', async () => {
  const { sessions, repository, orderService, identity } = setup();
  const effects = {};
  const results = [];
  const reply = await answerWithAI({
    identity, text: 'grande meia calabresa meia margherita e uma coca 2 litros, entrega na Rua das Acácias, 45 - Jardim América, pix',
    customerName: 'Ana', session: await sessions.getSession(identity), runtime, sessions, orderService, repository, effects, now,
    modelClient: scripted([
      () => ({ role: 'assistant', content: null, tool_calls: [
        { id: 'a', type: 'function', function: { name: 'adicionar_pizza', arguments: JSON.stringify({ tamanho: 'grande', sabores: ['calabresa', 'margherita'] }) } },
        { id: 'b', type: 'function', function: { name: 'adicionar_item', arguments: JSON.stringify({ produto: 'coca-2l' }) } },
        { id: 'c', type: 'function', function: { name: 'definir_entrega', arguments: JSON.stringify({ tipo: 'entrega', endereco: 'Rua das Acácias, 45 - Jardim América' }) } },
        { id: 'd', type: 'function', function: { name: 'definir_pagamento', arguments: JSON.stringify({ forma: 'pix' }) } },
      ] }),
      () => ({ role: 'assistant', content: null, tool_calls: [
        { id: 'e', type: 'function', function: { name: 'adicionar_pizza', arguments: JSON.stringify({ tamanho: 'grande', sabores: ['calabresa', 'margherita'] }) } },
        { id: 'f', type: 'function', function: { name: 'adicionar_item', arguments: JSON.stringify({ produto: 'coca-2l' }) } },
      ] }),
      (m) => { results.push(JSON.parse(m.at(-2).content), JSON.parse(m.at(-1).content)); return say('Parece que houve um erro. Você pediu 1 pizza e 1 coca, total R$ 76,00. Confirma?'); },
    ]),
  });
  assert.ok(results.every((result) => result.duplicate && result.message === DUPLICATE_MESSAGE));
  assert.equal((await sessions.getSession(identity)).cart.lines.length, 2);
  assert.match(reply.replace(/ /g, ' '), /Total: R\$ 76,00/);
  assert.doesNotMatch(reply, /erro/, 'o texto inventado pelo modelo não vai para o cliente');
  assert.ok(effects.review, 'o código revisou mesmo sem o modelo chamar revisar_pedido');
  assert.equal(repository.orders.length, 0);
});

test('an incomplete cart keeps the model reply and shows no buttons', async () => {
  const { sessions, repository, orderService, identity } = setup();
  const effects = {};
  const reply = await answerWithAI({
    identity, text: 'uma grande de calabresa', customerName: 'Ana', session: await sessions.getSession(identity),
    runtime, sessions, orderService, repository, effects, now,
    modelClient: scripted([() => call('adicionar_pizza', { tamanho: 'grande', sabores: ['calabresa'] }), () => say('Anotado! Entrega ou retirada?')]),
  });
  assert.equal(reply, 'Anotado! Entrega ou retirada?');
  assert.equal(effects.review, undefined);
  assert.equal((await sessions.getSession(identity)).pendingOrder ?? null, null);
});
