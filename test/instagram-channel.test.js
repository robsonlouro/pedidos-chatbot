import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DateTime } from 'luxon';

process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
const { createBusinessRuntime, defaultBusinessRuntime } = await import('../src/business.js');
const { addPizza, emptyCart, setFulfillment, setPayment } = await import('../src/cart.js');
const { CONFIRM_PREFIX, EDIT_PAYLOAD, REGISTER_FAILURE, createConversation, parseTextCommand, reviewButtons } = await import('../src/conversation.js');
const { INSTAGRAM_PATH, createInstagramChannelHandler, createInstagramResponder, createVitrineSender, forInstagram, sameSecret } = await import('../src/instagram-channel.js');
const { businessIdentity } = await import('../src/identity.js');
const { createMemoryOrderRepository } = await import('../src/order-repository.js');
const { createOrderService } = await import('../src/order-service.js');

const now = DateTime.fromISO('2026-11-14T20:00', { zone: 'America/Sao_Paulo' });
const SECRET = 's'.repeat(32);
const quiet = { error: () => {} };

function setup({ answer } = {}) {
  const runtime = createBusinessRuntime(defaultBusinessRuntime.business);
  const data = new Map();
  const key = (identity) => `${identity.businessId}:${identity.channel}:${identity.externalId}`;
  const sessions = {
    getSession: async (identity) => structuredClone(data.get(key(identity)) || { step: 'menu' }),
    saveSession: async (identity, session) => { data.set(key(identity), structuredClone(session)); },
  };
  const repository = createMemoryOrderRepository();
  const staff = [];
  const orderService = createOrderService({ runtime, repository, sessions, notifyStaff: async (message) => { staff.push(message); return 1; }, notifyCustomer: async () => {}, now: () => now });
  const asked = [];
  const conversation = createConversation({
    runtime, sessions, repository, orderService, log: quiet,
    answer: answer || (async (input) => { asked.push(input); return 'Resposta da IA'; }),
  });
  const respond = createInstagramResponder({ conversation, runtime });
  const identity = businessIdentity(runtime.businessId, 'instagram', '1789');
  return { runtime, sessions, repository, orderService, conversation, respond, identity, staff, asked };
}

async function readyCart({ runtime, sessions, identity }) {
  const ok = (result) => { assert.ok(result.ok, result.error); return result.cart; };
  let cart = ok(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'] }));
  cart = ok(setFulfillment(runtime, cart, { type: 'entrega', address: 'Rua Um, 10', neighborhood: 'Gonzaga' }));
  cart = ok(setPayment(runtime, cart, { method: 'pix' }));
  await sessions.saveSession(identity, { cart });
}

test('comandos digitados valem com ou sem barra e sem acento', () => {
  assert.equal(parseTextCommand('Cardápio'), 'menu');
  assert.equal(parseTextCommand('/meuspedidos'), 'orders');
  assert.equal(parseTextCommand('meus pedidos'), 'orders');
  assert.equal(parseTextCommand(' LIMPAR '), 'clear');
  assert.equal(parseTextCommand('quero o cardápio de pizzas'), null, 'frase com o comando no meio vai para a IA');
});

test('mensagem do Instagram vai para a IA com identidade do canal instagram', async () => {
  const ctx = setup();
  const { replies } = await ctx.respond({ userId: '1789', text: 'uma grande de calabresa', messageId: 'm1' });
  assert.deepEqual(replies, [{ text: 'Resposta da IA', buttons: [] }]);
  assert.deepEqual(ctx.asked[0].identity, { businessId: 'pizzaria-bella', channel: 'instagram', externalId: '1789' });
  assert.equal(ctx.asked[0].customerName, 'Cliente Instagram');
});

test('revisão da IA volta com os botões Confirmar e Alterar', async () => {
  const ctx = setup({ answer: async ({ effects }) => { effects.review = { confirmationKey: 'k1' }; return 'Resumo'; } });
  const { replies } = await ctx.respond({ userId: '1789', text: 'fecha o pedido' });
  assert.deepEqual(replies[0].buttons, reviewButtons('k1'));
  assert.ok(replies[0].buttons.every((button) => [...button.title].length <= 20), 'cabe no limite do Instagram');
});

test('botão Confirmar grava o pedido do Instagram e avisa a equipe; segundo toque não duplica', async () => {
  const ctx = setup();
  await readyCart(ctx);
  const review = await ctx.orderService.review(ctx.identity);
  const first = await ctx.respond({ userId: '1789', payload: `${CONFIRM_PREFIX}${review.confirmationKey}`, text: 'Confirmar pedido', messageId: 'c1' });
  assert.match(first.replies[0].text, /Pedido #1 recebido/);
  assert.match(first.replies[0].text, /"meus pedidos"/, 'sem comando de barra no Instagram');
  assert.doesNotMatch(first.replies[0].text, /\/meuspedidos/);
  assert.equal(ctx.repository.orders.length, 1);
  assert.equal(ctx.repository.orders[0].channel, 'instagram');
  assert.match(ctx.staff[0], /instagram 1789/);
  const again = await ctx.respond({ userId: '1789', payload: `${CONFIRM_PREFIX}${review.confirmationKey}`, text: 'Confirmar pedido', messageId: 'c2' });
  assert.match(again.replies[0].text, /Não há pedido aguardando confirmação/);
  assert.equal(ctx.repository.orders.length, 1);
});

test('"sim" digitado confirma a revisão antes da IA (Instagram no computador não tem botões)', async () => {
  const ctx = setup();
  await readyCart(ctx);
  await ctx.orderService.review(ctx.identity);
  const { replies } = await ctx.respond({ userId: '1789', text: 'sim' });
  assert.match(replies[0].text, /Pedido #1 recebido/);
  assert.equal(ctx.asked.length, 0, 'a IA não participa da confirmação');
});

test('Alterar derruba a revisão', async () => {
  const ctx = setup();
  await readyCart(ctx);
  await ctx.orderService.review(ctx.identity);
  const { replies } = await ctx.respond({ userId: '1789', payload: EDIT_PAYLOAD, text: 'Alterar' });
  assert.equal(replies[0].text, 'Claro! O que você quer mudar?');
  assert.equal((await ctx.sessions.getSession(ctx.identity)).pendingOrder, null);
});

test('reenvio com o mesmo ID de mensagem não responde de novo', async () => {
  const ctx = setup();
  await ctx.respond({ userId: '1789', text: 'oi', messageId: 'dup' });
  assert.deepEqual(await ctx.respond({ userId: '1789', text: 'oi', messageId: 'dup' }), { replies: [] });
  assert.equal(ctx.asked.length, 1);
});

test('cardápio, carrinho, meus pedidos e "humano" pelo Instagram', async () => {
  const ctx = setup();
  assert.match((await ctx.respond({ userId: '1789', text: 'cardápio' })).replies[0].text, /Cardápio da Pizzaria Bella/);
  assert.match((await ctx.respond({ userId: '1789', text: 'carrinho' })).replies[0].text, /carrinho está vazio/);
  assert.match((await ctx.respond({ userId: '1789', text: 'meus pedidos' })).replies[0].text, /ainda não tem pedidos/);
  assert.match((await ctx.respond({ userId: '1789', text: 'humano' })).replies[0].text, /Falar conosco/);
  assert.equal(ctx.asked.length, 0);
});

test('falha ao gravar vira aviso, sem derrubar a conversa', async () => {
  const ctx = setup();
  const broken = createConversation({
    runtime: ctx.runtime, sessions: ctx.sessions, repository: ctx.repository, log: quiet, answer: async () => 'x',
    orderService: { ...ctx.orderService, confirm: async () => { throw new Error('banco fora'); } },
  });
  const result = await broken.confirm(ctx.identity, 'k', 'Ana');
  assert.deepEqual(result, { status: 'error', reply: { text: REGISTER_FAILURE, buttons: [] } });
});

async function serve(handler) {
  const server = createServer((req, res) => (req.url === INSTAGRAM_PATH ? handler(req, res) : res.end()));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}${INSTAGRAM_PATH}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('porta HTTP: só com o segredo da vitrine e com userId', async (t) => {
  const ctx = setup();
  const app = await serve(createInstagramChannelHandler({ conversation: ctx.conversation, runtime: ctx.runtime, secret: SECRET, log: quiet }));
  t.after(app.close);
  const post = (headers, body) => fetch(app.url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
  assert.equal((await post({}, JSON.stringify({ userId: '1', text: 'oi' }))).status, 401);
  assert.equal((await post({ 'x-vitrine-secret': 'errado' }, JSON.stringify({ userId: '1', text: 'oi' }))).status, 401);
  assert.equal((await post({ 'x-vitrine-secret': SECRET }, '{quebrado')).status, 400);
  assert.equal((await post({ 'x-vitrine-secret': SECRET }, JSON.stringify({ text: 'oi' }))).status, 400);
  const ok = await post({ 'x-vitrine-secret': SECRET }, JSON.stringify({ userId: '1', text: 'oi' }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { replies: [{ text: 'Resposta da IA', buttons: [] }] });
});

test('sem segredo configurado, a porta recusa tudo', async (t) => {
  const ctx = setup();
  const app = await serve(createInstagramChannelHandler({ conversation: ctx.conversation, runtime: ctx.runtime, secret: null, log: quiet }));
  t.after(app.close);
  const response = await fetch(app.url, { method: 'POST', headers: { 'x-vitrine-secret': '' }, body: JSON.stringify({ userId: '1', text: 'oi' }) });
  assert.equal(response.status, 401);
  assert.equal(sameSecret('', null), false);
});

test('aviso de status ao cliente do Instagram sai pela vitrine, com o segredo', async () => {
  const calls = [];
  const sendInstagram = createVitrineSender({ url: 'https://vitrine.example/', secret: SECRET, fetchImpl: async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ ok: true }) }; } });
  await sendInstagram('1789', 'Seu pedido #1 saiu para entrega!');
  assert.equal(calls[0].url, 'https://vitrine.example/send');
  assert.equal(calls[0].init.headers['x-vitrine-secret'], SECRET);
  assert.deepEqual(JSON.parse(calls[0].init.body), { userId: '1789', text: 'Seu pedido #1 saiu para entrega!' });
  const late = createVitrineSender({ url: 'https://v.example', secret: SECRET, fetchImpl: async () => ({ ok: false, status: 502, json: async () => ({ error: 'fora_da_janela' }) }) });
  await assert.rejects(late('1', 'x'), /fora_da_janela/);
  await assert.rejects(createVitrineSender({ url: '', secret: SECRET })('1', 'x'), /VITRINE_URL/);
});

test('textos com comandos de barra viram comandos digitados no Instagram', async () => {
  assert.equal(forInstagram('Se tiver dúvidas, envie /humano.'), 'Se tiver dúvidas, escreva "humano".');
  assert.equal(forInstagram('confira em /meuspedidos'), 'confira em "meus pedidos"');
  const calls = [];
  const sendInstagram = createVitrineSender({ url: 'https://v.example', secret: SECRET, fetchImpl: async (url, init) => { calls.push(init); return { ok: true }; } });
  await sendInstagram('1', 'Seu pedido #2 foi cancelado pela pizzaria. Se tiver dúvidas, envie /humano.');
  assert.match(JSON.parse(calls[0].body).text, /escreva "humano"/);
});

test('vitrine dormindo (502 do Render): acorda pelo Supabase e repete o aviso', async () => {
  const responses = [{ ok: false, status: 502, json: async () => { throw new Error('html'); } }, new TypeError('fetch failed'), { ok: true }];
  let woke = 0;
  const sendInstagram = createVitrineSender({
    url: 'https://v.example', secret: SECRET, retryDelayMs: 1, wake: async () => { woke += 1; },
    fetchImpl: async () => { const next = responses.shift(); if (next instanceof Error) throw next; return next; },
  });
  await sendInstagram('1', 'Seu pedido saiu!');
  assert.equal(responses.length, 0, 'tentou de novo até dar certo');
  assert.equal(woke, 1, 'acorda uma vez só');
  let clock = 0;
  const giveUp = createVitrineSender({ url: 'https://v.example', secret: SECRET, retryDelayMs: 10, totalMs: 50, now: () => (clock += 20), fetchImpl: async () => ({ ok: false, status: 503, json: async () => null }) });
  await assert.rejects(giveUp('1', 'x'), /indisponível \(503\)/);
});
