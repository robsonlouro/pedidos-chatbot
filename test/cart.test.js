import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { createBusinessRuntime, defaultBusinessRuntime, validateBusinessConfig } from '../src/business.js';
import { addItem, addPizza, cartFingerprint, cartSummary, emptyCart, missingForCheckout, priceCart, removeLine, setFulfillment, setPayment, setQuantity } from '../src/cart.js';

// Horário fixo nos testes: o arquivo de exemplo pode estar 24 horas aberto para demonstração.
// Taxa fixa de R$ 8 (sem bairros) nos testes antigos: o arquivo de exemplo usa taxa por bairro.
const fixedFee = { ...defaultBusinessRuntime.business.fulfillment, delivery: { enabled: true, fee: 8, estimate: '40 a 60 minutos' } };
const runtime = createBusinessRuntime({ ...defaultBusinessRuntime.business, fulfillment: fixedFee, hours: { openingTime: '11:00', closingTime: '23:30', closedWeekdays: [] } });

const openNow = DateTime.fromISO('2026-11-13T20:00', { zone: 'America/Sao_Paulo' });
const closedNow = DateTime.fromISO('2026-11-13T09:00', { zone: 'America/Sao_Paulo' });
// Intl separa "R$" do valor com espaço sem quebra (U+00A0).
const plain = (text) => text.replace(/ /g, ' ');
const ok = (result) => { assert.equal(result.ok, true, result.error); return result.cart; };

test('the pizzeria config is valid and prices become cents', () => {
  assert.deepEqual(validateBusinessConfig(runtime.business), []);
  assert.equal(runtime.pizzaUnitCents('grande', ['calabresa']), 5200);
  assert.equal(runtime.itemUnitCents('coca-2l'), 1400);
  assert.equal(runtime.itemUnitCents('calabresa'), null, 'pizza não tem preço único');
});

test('half-and-half charges the most expensive flavor', () => {
  const cart = ok(addPizza(runtime, emptyCart(), { size: 'grande', flavors: ['calabresa', 'quatro queijos'] }));
  const totals = priceCart(runtime, cart);
  assert.equal(totals.lines[0].unitCents, 6200);
  assert.match(totals.lines[0].description, /1x Pizza Grande \(8 fatias\) - meia Calabresa \/ meia Quatro Queijos/);
});

test('resolves sizes and flavors by alias and rejects what is not on the menu', () => {
  const cart = ok(addPizza(runtime, emptyCart(), { size: 'família', flavors: ['muçarela'], quantity: 2, notes: 'sem orégano' }));
  assert.deepEqual(cart.lines[0], { id: 'L1', kind: 'pizza', size: 'grande', flavors: ['mussarela'], quantity: 2, notes: 'sem orégano' });
  assert.match(addPizza(runtime, emptyCart(), { size: 'gigante', flavors: ['calabresa'] }).error, /Tamanho não encontrado/);
  assert.match(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['abacaxi com nutella'] }).error, /Sabor não encontrado/);
  assert.match(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['coca'] }).error, /Sabor não encontrado/);
  assert.match(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa', 'mussarela', 'portuguesa'] }).error, /até 2 sabores/);
  assert.match(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'], quantity: 0 }).error, /quantidade/);
  assert.match(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'], quantity: 1.5 }).error, /quantidade/);
  assert.match(addItem(runtime, emptyCart(), { product: 'calabresa' }).error, /use adicionar_pizza/);
});

test('repeated flavors count as a single flavor', () => {
  const cart = ok(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa', 'Calabresa'] }));
  assert.deepEqual(cart.lines[0].flavors, ['calabresa']);
});

test('totals add the delivery fee only for delivery', () => {
  let cart = ok(addPizza(runtime, emptyCart(), { size: 'grande', flavors: ['margherita'], quantity: 2 }));
  cart = ok(addItem(runtime, cart, { product: 'coca', quantity: 1 }));
  assert.deepEqual(priceCart(runtime, cart), { ...priceCart(runtime, cart), subtotalCents: 12200, deliveryFeeCents: 0, totalCents: 12200 });
  const delivery = ok(setFulfillment(runtime, cart, { type: 'entrega', address: 'Rua A, 10 - Centro' }));
  assert.equal(priceCart(runtime, delivery).totalCents, 13000);
  const pickup = ok(setFulfillment(runtime, delivery, { type: 'retirada' }));
  assert.equal(priceCart(runtime, pickup).totalCents, 12200);
});

test('changing and removing lines', () => {
  let cart = ok(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'] }));
  cart = ok(addItem(runtime, cart, { product: 'agua', quantity: 3 }));
  cart = ok(setQuantity(cart, 'L2', 1));
  assert.equal(priceCart(runtime, cart).subtotalCents, 4400);
  cart = ok(setQuantity(cart, 'L1', 0));
  assert.deepEqual(cart.lines.map((line) => line.id), ['L2']);
  assert.match(removeLine(cart, 'L9').error, /não está no carrinho/);
  cart = ok(addItem(runtime, cart, { product: 'guarana' }));
  assert.equal(cart.lines.at(-1).id, 'L3', 'ids não são reaproveitados');
});

test('delivery needs a real address; payment accepts aliases and change', () => {
  assert.match(setFulfillment(runtime, emptyCart(), { type: 'entrega', address: 'perto' }).error, /endereço completo/);
  assert.match(setFulfillment(runtime, emptyCart(), { type: 'drone' }).error, /entrega ou retirada/);
  assert.deepEqual(ok(setPayment(runtime, emptyCart(), { method: 'débito' })).payment, { method: 'cartao' });
  assert.deepEqual(ok(setPayment(runtime, emptyCart(), { method: 'dinheiro', changeFor: '100,50' })).payment, { method: 'dinheiro', changeForCents: 10050 });
  // "Sem troco": o modelo manda 0 (incidente de 14/11/2026, 11:27).
  assert.deepEqual(ok(setPayment(runtime, emptyCart(), { method: 'dinheiro', changeFor: 0 })).payment, { method: 'dinheiro' });
  assert.match(setPayment(runtime, emptyCart(), { method: 'dinheiro', changeFor: -5 }).error, /troco/);
  assert.match(setPayment(runtime, emptyCart(), { method: 'bitcoin' }).error, /indisponível/);
});

test('checkout lists everything that is missing', () => {
  assert.deepEqual(missingForCheckout(runtime, emptyCart(), openNow), ['O carrinho está vazio.']);
  const small = ok(addItem(runtime, emptyCart(), { product: 'agua' }));
  assert.deepEqual(missingForCheckout(runtime, small, openNow).map(plain), [
    'O pedido mínimo é R$ 30,00 (sem a taxa de entrega).',
    'Falta escolher entrega ou retirada.',
    'Falta escolher a forma de pagamento.',
  ]);
  let ready = ok(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'] }));
  ready = ok(setFulfillment(runtime, ready, { type: 'entrega', address: 'Rua A, 10 - Centro' }));
  ready = ok(setPayment(runtime, ready, { method: 'dinheiro', changeFor: 20 }));
  assert.match(missingForCheckout(runtime, ready, openNow)[0], /troco precisa ser para um valor maior que o total/);
  ready = ok(setPayment(runtime, ready, { method: 'pix' }));
  assert.deepEqual(missingForCheckout(runtime, ready, openNow), []);
  assert.match(missingForCheckout(runtime, ready, closedNow)[0], /fechada agora/);
});

test('opening hours that cross midnight', () => {
  const late = createBusinessRuntime({ ...runtime.business, hours: { openingTime: '18:00', closingTime: '01:00', closedWeekdays: [1] } });
  const at = (iso) => late.isOpen(DateTime.fromISO(iso, { zone: 'America/Sao_Paulo' }));
  assert.equal(at('2026-11-13T23:30'), true, 'sexta à noite');
  assert.equal(at('2026-11-14T00:30'), true, 'madrugada de sábado ainda é o turno de sexta');
  assert.equal(at('2026-11-14T01:00'), false);
  assert.equal(at('2026-11-16T19:00'), false, 'segunda fechado');
  assert.equal(at('2026-11-17T00:30'), false, 'madrugada de terça é o turno de segunda');
});

test('equal opening and closing times mean open 24 hours', () => {
  const allDay = createBusinessRuntime({ ...runtime.business, hours: { openingTime: '00:00', closingTime: '00:00', closedWeekdays: [1] } });
  const at = (iso) => allDay.isOpen(DateTime.fromISO(iso, { zone: 'America/Sao_Paulo' }));
  assert.equal(at('2026-11-14T00:00'), true, 'meia-noite');
  assert.equal(at('2026-11-14T08:23'), true, 'manhã');
  assert.equal(at('2026-11-14T23:59'), true, 'fim do dia');
  assert.equal(at('2026-11-16T12:00'), false, 'segunda fechado');
});

test('the fingerprint changes with any cart change', () => {
  const base = ok(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'] }));
  const fingerprint = cartFingerprint(base);
  assert.equal(cartFingerprint(structuredClone(base)), fingerprint);
  assert.notEqual(cartFingerprint(ok(setQuantity(base, 'L1', 2))), fingerprint);
  assert.notEqual(cartFingerprint(ok(setPayment(runtime, base, { method: 'pix' }))), fingerprint);
});

test('summary shows lines, fee, total, fulfillment and payment', () => {
  let cart = ok(addPizza(runtime, emptyCart(), { size: 'grande', flavors: ['portuguesa'] }));
  cart = ok(setFulfillment(runtime, cart, { type: 'entrega', address: 'Rua das Palmeiras, 45 - Jardim', reference: 'portão azul' }));
  cart = ok(setPayment(runtime, cart, { method: 'dinheiro', changeFor: 100 }));
  const summary = plain(cartSummary(runtime, cart));
  assert.match(summary, /1x Pizza Grande \(8 fatias\) - Portuguesa - R\$ 58,00/);
  assert.match(summary, /Taxa de entrega: R\$ 8,00/);
  assert.match(summary, /Total: R\$ 66,00/);
  assert.match(summary, /Entrega em Rua das Palmeiras, 45 - Jardim - portão azul/);
  assert.match(summary, /Dinheiro na entrega \(troco para R\$ 100,00\)/);
});

test('rejects configs that would break pricing', () => {
  const broken = structuredClone(runtime.business);
  broken.menu.items[0].prices = { media: 42 };
  broken.menu.items.push({ ...broken.menu.items[1] });
  broken.payment.methods = ['pix', 'cheque'];
  const issues = validateBusinessConfig(broken).join('\n');
  assert.match(issues, /prices precisa de um preço em reais para cada tamanho/);
  assert.match(issues, /id está duplicado/);
  assert.match(issues, /payment.methods/);
  const fraction = structuredClone(runtime.business);
  fraction.menu.items[7].price = 14.999;
  assert.match(validateBusinessConfig(fraction).join('\n'), /até dois decimais/);
});
