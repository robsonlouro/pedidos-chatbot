import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { createBusinessRuntime, defaultBusinessRuntime } from '../src/business.js';
import { addItem, addPizza, emptyCart, setFulfillment, setPayment, setQuantity } from '../src/cart.js';
import { businessIdentity } from '../src/identity.js';
import { createMemoryOrderRepository } from '../src/order-repository.js';
import { createOrderService, parseStatusCommand } from '../src/order-service.js';

// Horário fixo nos testes: o arquivo de exemplo pode estar 24 horas aberto para demonstração.
// Taxa fixa de R$ 8 (sem bairros) nos testes antigos: o arquivo de exemplo usa taxa por bairro.
const fixedFee = { ...defaultBusinessRuntime.business.fulfillment, delivery: { enabled: true, fee: 8, estimate: '40 a 60 minutos' } };
const runtime = createBusinessRuntime({ ...defaultBusinessRuntime.business, fulfillment: fixedFee, hours: { openingTime: '11:00', closingTime: '23:30', closedWeekdays: [] } });

const openNow = () => DateTime.fromISO('2026-11-13T20:00', { zone: 'America/Sao_Paulo' });
const plain = (text) => text.replace(/ /g, ' ');

function memorySessions() {
  const data = new Map();
  const key = (identity) => `${identity.businessId}:${identity.channel}:${identity.externalId}`;
  return {
    getSession: async (identity) => structuredClone(data.get(key(identity)) || { step: 'menu' }),
    saveSession: async (identity, session) => { data.set(key(identity), structuredClone(session)); },
  };
}

// Grande meia Calabresa (52) / meia Margherita (54) = 54; Coca 14; entrega 8. Total 76.
function readyCart() {
  let cart = addPizza(runtime, emptyCart(), { size: 'grande', flavors: ['calabresa', 'margherita'] }).cart;
  cart = addItem(runtime, cart, { product: 'coca' }).cart;
  cart = setFulfillment(runtime, cart, { type: 'entrega', address: 'Rua das Flores, 99 - Centro' }).cart;
  return setPayment(runtime, cart, { method: 'pix' }).cart;
}

function setup({ notifyStaff, now = openNow } = {}) {
  const sessions = memorySessions();
  const repository = createMemoryOrderRepository();
  const staff = [];
  const customers = [];
  const service = createOrderService({
    runtime,
    repository,
    sessions,
    notifyStaff: notifyStaff || (async (message) => { staff.push(message); return 1; }),
    notifyCustomer: async (order, message) => { customers.push({ to: order.externalId, message }); },
    now,
  });
  const identity = businessIdentity(runtime.businessId, 'telegram', '555');
  return { sessions, repository, staff, customers, service, identity };
}

test('review lists what is missing and stores no pending order', async () => {
  const { service, sessions, identity } = setup();
  await sessions.saveSession(identity, { cart: addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'] }).cart });
  const review = await service.review(identity);
  assert.equal(review.ok, false);
  assert.deepEqual(review.missing, ['Falta escolher entrega ou retirada.', 'Falta escolher a forma de pagamento.']);
  assert.equal((await sessions.getSession(identity)).pendingOrder, null);
});

test('a typed yes after review places one order, clears the cart and notifies the staff', async () => {
  const { service, sessions, repository, staff, identity } = setup();
  await sessions.saveSession(identity, { cart: readyCart(), customerName: 'Ana' });
  const review = await service.review(identity);
  assert.equal(review.ok, true);
  assert.equal(review.totalCents, 7600);

  const session = await sessions.getSession(identity);
  assert.equal(await service.answerTyped({ identity, text: 'sim mas sem cebola', session }), null, 'resposta condicional não confirma');
  const reply = plain(await service.answerTyped({ identity, text: 'Sim, pode mandar!', session, customerName: 'Ana Souza' }));
  assert.match(reply, /^Pedido #1 recebido!/);
  assert.match(reply, /Total: R\$ 76,00/);
  assert.match(reply, /Chave Pix: pix@pizzariabella\.exemplo/);

  assert.equal(repository.orders.length, 1);
  assert.deepEqual(
    { total: repository.orders[0].totalCents, fee: repository.orders[0].deliveryFeeCents, name: repository.orders[0].customerName, status: repository.orders[0].status },
    { total: 7600, fee: 800, name: 'Ana Souza', status: 'recebido' },
  );
  const after = await sessions.getSession(identity);
  assert.deepEqual(after.cart.lines, []);
  assert.equal(after.pendingOrder, null);
  assert.equal(after.lastOrderNumber, 1);
  assert.equal(staff.length, 1);
  assert.match(plain(staff[0]), /Novo pedido #1[\s\S]*meia Calabresa \/ meia Margherita[\s\S]*Total: R\$ 76,00 · Pix[\s\S]*\/status 1 preparo/);
});

test('without a review, "sim" goes to the conversation and places nothing', async () => {
  const { service, sessions, repository, identity } = setup();
  await sessions.saveSession(identity, { cart: readyCart() });
  assert.equal(await service.answerTyped({ identity, text: 'sim', session: await sessions.getSession(identity) }), null);
  assert.equal((await service.confirm({ identity })).status, 'no_pending');
  assert.equal(repository.orders.length, 0);
});

test('a cart change after review makes the confirmation stale', async () => {
  const { service, sessions, repository, identity } = setup();
  await sessions.saveSession(identity, { cart: readyCart() });
  const { confirmationKey } = await service.review(identity);
  const session = await sessions.getSession(identity);
  // Mudança gravada sem passar pela IA (que já derrubaria a revisão): a impressão digital pega.
  await sessions.saveSession(identity, { ...session, cart: setQuantity(session.cart, 'L2', 3).cart });
  const result = await service.confirm({ identity, confirmationKey });
  assert.equal(result.status, 'stale');
  assert.equal(repository.orders.length, 0);
});

test('an old button does not confirm a newer review', async () => {
  const { service, sessions, repository, identity } = setup();
  await sessions.saveSession(identity, { cart: readyCart() });
  const first = await service.review(identity);
  await service.review(identity);
  assert.equal((await service.confirm({ identity, confirmationKey: first.confirmationKey })).status, 'stale');
  assert.equal(repository.orders.length, 0);
});

test('double taps and retries never duplicate the order', async () => {
  const { service, sessions, repository, staff, identity } = setup();
  await sessions.saveSession(identity, { cart: readyCart() });
  const { confirmationKey } = await service.review(identity);
  const [one, two] = await Promise.all([
    service.confirm({ identity, confirmationKey }),
    service.confirm({ identity, confirmationKey }),
  ]);
  assert.deepEqual([one.status, two.status].sort(), ['busy', 'placed']);
  assert.equal(repository.orders.length, 1);
  // Retentativa com a mesma chave (ex.: falha depois de gravar): devolve o mesmo pedido.
  const again = await repository.create({ ...repository.orders[0] });
  assert.equal(again.created, false);
  assert.equal(staff.length, 1);
});

test('closing time between review and confirmation blocks the order', async () => {
  let current = openNow();
  const { service, sessions, repository, identity } = setup({ now: () => current });
  await sessions.saveSession(identity, { cart: readyCart() });
  const { confirmationKey } = await service.review(identity);
  current = DateTime.fromISO('2026-11-13T23:45', { zone: 'America/Sao_Paulo' });
  const result = await service.confirm({ identity, confirmationKey });
  assert.equal(result.status, 'missing');
  assert.match(result.reply, /fechada agora/);
  assert.equal(repository.orders.length, 0);
});

test('a staff notification failure still keeps the order', async () => {
  const { service, sessions, repository, identity } = setup({ notifyStaff: async () => { throw new Error('Telegram fora'); } });
  await sessions.saveSession(identity, { cart: readyCart() });
  const { confirmationKey } = await service.review(identity);
  const result = await service.confirm({ identity, confirmationKey });
  assert.equal(result.status, 'placed');
  assert.match(result.staffError.message, /Telegram fora/);
  assert.equal(repository.orders.length, 1);
});

test('status updates notify the customer', async () => {
  const { service, sessions, customers, identity } = setup();
  await sessions.saveSession(identity, { cart: readyCart() });
  const { confirmationKey } = await service.review(identity);
  await service.confirm({ identity, confirmationKey });
  const result = await service.updateStatus({ businessId: runtime.businessId, orderNumber: 1, status: 'saiu_para_entrega' });
  assert.equal(result.notified, true);
  assert.deepEqual(customers, [{ to: '555', message: 'Seu pedido #1 saiu para entrega! 🛵' }]);
  assert.equal((await service.updateStatus({ businessId: runtime.businessId, orderNumber: 99, status: 'entregue' })).status, 'not_found');
  assert.equal((await service.updateStatus({ businessId: 'outra-loja', orderNumber: 1, status: 'entregue' })).status, 'not_found');
});

test('parses staff status commands', () => {
  assert.deepEqual(parseStatusCommand('12 preparo'), { orderNumber: 12, status: 'em_preparo' });
  assert.deepEqual(parseStatusCommand('#7 Saiu para entrega'), { orderNumber: 7, status: 'saiu_para_entrega' });
  assert.deepEqual(parseStatusCommand('3 concluído'), { orderNumber: 3, status: 'entregue' });
  assert.deepEqual(parseStatusCommand('3 voando'), { orderNumber: 3, status: null });
  assert.equal(parseStatusCommand('preparo'), null);
});
