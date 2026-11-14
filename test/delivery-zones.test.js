import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';

process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
const { answerWithAI } = await import('../src/ai.js');
const { createBusinessRuntime, defaultBusinessRuntime } = await import('../src/business.js');
const { addPizza, cartSummary, emptyCart, missingForCheckout, paymentLabel, priceCart, setFulfillment, setPayment } = await import('../src/cart.js');
const { createZoneBook, validateZones, zoneKey } = await import('../src/delivery-zones.js');
const { refreshDeliveryZones, zonesFromRows } = await import('../src/delivery-zones-repository.js');
const { businessIdentity } = await import('../src/identity.js');
const { createMemoryOrderRepository } = await import('../src/order-repository.js');
const { createOrderService } = await import('../src/order-service.js');
const { seedSql } = await import('../scripts/delivery-zones-seed.js');

const now = DateTime.fromISO('2026-11-14T20:00', { zone: 'America/Sao_Paulo' });
const plain = (text) => text.replace(/ /g, ' ');
// Runtime próprio por teste: replace() muda a lista, e o runtime padrão é compartilhado.
const freshRuntime = () => createBusinessRuntime(defaultBusinessRuntime.business);
const ok = (result) => { assert.ok(result.ok, result.error); return result.cart; };
const pizza = (runtime) => ok(addPizza(runtime, emptyCart(), { size: 'media', flavors: ['calabresa'] }));
const feeOf = (runtime, name) => runtime.zones.find(name).zone?.feeCents;

test('Santos: 53 bairros a partir de R$ 5 no Campo Grande, crescendo com a distância', () => {
  const runtime = freshRuntime();
  assert.equal(runtime.zones.size, 53);
  assert.deepEqual(runtime.zones.feeRange(), { minCents: 500, maxCents: 1300 });
  assert.equal(feeOf(runtime, 'Campo Grande'), 500);
  assert.equal(feeOf(runtime, 'Boqueirão'), 700);
  assert.equal(feeOf(runtime, 'Centro'), 900);
  assert.equal(feeOf(runtime, 'Ponta da Praia'), 1100);
  assert.equal(feeOf(runtime, 'Piratininga'), 1300);
});

test('morros pagam R$ 2 a mais que a faixa de distância', () => {
  const runtime = freshRuntime();
  const morros = runtime.zones.list().filter((zone) => zone.region === 'Morros');
  assert.equal(morros.length, 17);
  assert.equal(feeOf(runtime, 'Morro Santa Terezinha'), 700, 'faixa de R$ 5');
  assert.equal(feeOf(runtime, 'Monte Serrat'), 900, 'faixa de R$ 7');
  assert.equal(feeOf(runtime, 'Morro Saboó'), 1100, 'faixa de R$ 9');
  assert.equal(feeOf(runtime, 'Saboó'), 900, 'o bairro plano de mesmo nome fica na faixa sem o adicional');
});

test('acha o bairro com acento, apelido, preposição ou no meio do endereço', () => {
  const { zones } = freshRuntime();
  const name = (text) => zones.find(text).zone?.name ?? null;
  assert.equal(name('pompeia'), 'Pompéia');
  assert.equal(name('Vila Matias'), 'Vila Mathias');
  assert.equal(name('morro da nova cintra'), 'Morro Nova Cintra');
  assert.equal(name('Nova Cintra'), 'Morro Nova Cintra');
  assert.equal(name('Morro do Saboó'), 'Morro Saboó');
  assert.equal(name('saboo'), 'Saboó');
  assert.equal(name('Rua Azevedo Sodré, 45 - Gonzaga'), 'Gonzaga');
  assert.equal(name('Rua Um, 10 - Morro do Saboó'), 'Morro Saboó', 'no meio do endereço, o nome mais longo vence');
  assert.equal(name('PONTA DA PRAIA'), 'Ponta da Praia');
  assert.equal(name('Guarujá'), null);
  assert.equal(zoneKey('Bairro do Embaré'), 'embare');
});

test('bairro desconhecido sugere nomes parecidos, sem listar toda "Vila"', () => {
  const { zones } = freshRuntime();
  assert.deepEqual(zones.find('Vila Matia').suggestions, ['Vila Mathias']);
  assert.deepEqual(zones.find('Guarujá').suggestions, []);
});

test('lista inválida é recusada inteira', () => {
  assert.match(validateZones([{ id: 'a', name: 'Gonzaga', feeCents: 500 }, { id: 'b', name: 'gonzaga', feeCents: 600 }])[0], /dois bairros/);
  assert.match(validateZones([{ id: 'a', name: 'Gonzaga', feeCents: -1 }])[0], /taxa inválida/);
  assert.match(validateZones([{ id: 'a', name: 'X', feeCents: 1 }, { id: 'a', name: 'Y', feeCents: 1 }])[0], /id repetido/);
  const book = createZoneBook([{ id: 'a', name: 'Gonzaga', feeCents: 500 }]);
  assert.throws(() => book.replace([{ id: 'a', name: '', feeCents: 500 }]), /nome obrigatório/);
  assert.equal(book.find('Gonzaga').zone.feeCents, 500, 'a lista anterior continua valendo');
});

test('entrega guarda o bairro e a taxa dele no carrinho', () => {
  const runtime = freshRuntime();
  const cart = ok(setFulfillment(runtime, pizza(runtime), { type: 'entrega', address: 'Rua das Acácias, 45', neighborhood: 'Encruzilhada' }));
  assert.deepEqual(cart.fulfillment, { type: 'delivery', address: 'Rua das Acácias, 45', neighborhood: 'Encruzilhada', zoneId: 'encruzilhada', feeCents: 500 });
  assert.equal(priceCart(runtime, cart).deliveryFeeCents, 500);
  const summary = plain(cartSummary(runtime, cart));
  assert.match(summary, /Taxa de entrega: R\$ 5,00/);
  assert.match(summary, /Entrega em Rua das Acácias, 45, bairro Encruzilhada/);
});

test('sem bairro, ou fora da lista, a entrega não é aceita', () => {
  const runtime = freshRuntime();
  assert.match(setFulfillment(runtime, pizza(runtime), { type: 'entrega', address: 'Rua das Acácias, 45' }).error, /informe o bairro/);
  assert.match(setFulfillment(runtime, pizza(runtime), { type: 'entrega', address: 'Rua das Acácias, 45', neighborhood: 'Guarujá' }).error, /não encontrei o bairro "Guarujá".*fora da nossa lista/i);
  assert.match(setFulfillment(runtime, pizza(runtime), { type: 'entrega', address: 'Rua das Acácias, 45', neighborhood: 'Vila Matia' }).error, /Você quis dizer: Vila Mathias\?/);
  const inAddress = ok(setFulfillment(runtime, pizza(runtime), { type: 'entrega', address: 'Rua das Acácias, 45 - Boqueirão' }));
  assert.equal(inAddress.fulfillment.feeCents, 700, 'bairro escrito no endereço também vale');
});

test('mudar a tabela depois da revisão não muda o total revisado', async () => {
  const runtime = freshRuntime();
  const data = new Map();
  const sessions = { getSession: async () => structuredClone(data.get('s') || {}), saveSession: async (_, value) => { data.set('s', structuredClone(value)); } };
  const repository = createMemoryOrderRepository();
  const service = createOrderService({ runtime, repository, sessions, notifyStaff: async () => 1, notifyCustomer: async () => {}, now: () => now });
  const identity = businessIdentity(runtime.businessId, 'telegram', '7');
  let cart = ok(setFulfillment(runtime, pizza(runtime), { type: 'entrega', address: 'Rua das Acácias, 45', neighborhood: 'Gonzaga' }));
  cart = ok(setPayment(runtime, cart, { method: 'pix' }));
  await sessions.saveSession(identity, { cart });
  const review = await service.review(identity);
  assert.equal(review.totalCents, 4500);

  runtime.zones.replace(runtime.zones.list().map((zone) => ({ ...zone, feeCents: zone.feeCents + 1000 })));
  const placed = await service.confirm({ identity, confirmationKey: review.confirmationKey, customerName: 'Ana' });
  assert.equal(placed.status, 'placed');
  assert.equal(placed.order.totalCents, 4500);
  assert.equal(placed.order.deliveryFeeCents, 500);
});

test('carrinho antigo, com entrega sem bairro, pede o bairro antes de fechar', () => {
  const runtime = freshRuntime();
  const legacy = { ...pizza(runtime), fulfillment: { type: 'delivery', address: 'Rua das Acácias, 45' }, payment: { method: 'pix' } };
  assert.ok(missingForCheckout(runtime, legacy, now).includes('Falta informar o bairro da entrega.'));
});

test('pagamento na retirada aparece como "na retirada"', () => {
  const runtime = freshRuntime();
  assert.equal(paymentLabel(runtime, { method: 'dinheiro' }, { type: 'pickup' }), 'Dinheiro na retirada');
  assert.equal(paymentLabel(runtime, { method: 'cartao' }, { type: 'delivery' }), 'Cartão na entrega');
  assert.equal(paymentLabel(runtime, { method: 'dinheiro', changeForCents: 10000 }), 'Dinheiro na entrega (troco para R$ 100,00)');
  assert.equal(paymentLabel(runtime, { method: 'pix' }, { type: 'pickup' }), 'Pix');
});

function fakeSupabase(result) {
  const chain = { select: () => chain, eq: () => chain, order: () => chain, then: (resolve, reject) => Promise.resolve(result).then(resolve, reject) };
  return { from: (table) => { assert.equal(table, 'delivery_zones'); return chain; } };
}
const quietLog = () => ({ warn: () => {}, error: () => {} });

test('a lista do banco substitui a do arquivo', async () => {
  const runtime = freshRuntime();
  const rows = [{ id: 'gonzaga', name: 'Gonzaga', region: 'Orla', aliases: null, fee_cents: 650 }];
  const result = await refreshDeliveryZones({ supabase: fakeSupabase({ data: rows, error: null }), runtime, log: quietLog() });
  assert.deepEqual(result, { status: 'loaded', count: 1 });
  assert.equal(feeOf(runtime, 'Gonzaga'), 650);
  assert.equal(feeOf(runtime, 'Boqueirão'), undefined, 'bairro fora do banco deixa de ser atendido');
  assert.deepEqual(zonesFromRows(rows)[0].aliases, []);
});

test('banco vazio, com erro ou com linha inválida mantém a lista atual', async () => {
  const runtime = freshRuntime();
  assert.equal((await refreshDeliveryZones({ supabase: fakeSupabase({ data: [], error: null }), runtime, log: quietLog() })).status, 'empty');
  assert.equal((await refreshDeliveryZones({ supabase: fakeSupabase({ data: null, error: new Error('relation "delivery_zones" does not exist') }), runtime, log: quietLog() })).status, 'error');
  const bad = [{ id: 'gonzaga', name: 'Gonzaga', fee_cents: -5 }];
  assert.equal((await refreshDeliveryZones({ supabase: fakeSupabase({ data: bad, error: null }), runtime, log: quietLog() })).status, 'error');
  assert.equal(runtime.zones.size, 53);
  assert.equal(feeOf(runtime, 'Gonzaga'), 500);
});

test('o SQL inicial tem os 53 bairros e escapa aspas', () => {
  const sql = seedSql(defaultBusinessRuntime.business);
  assert.equal((sql.match(/\('pizzaria-bella'/g) || []).length, 53);
  assert.match(sql, /'morro-santa-terezinha', 'Morro Santa Terezinha', 'Morros', array\['Santa Terezinha'/);
  assert.match(sql, /on conflict \(business_id, id\) do update/);
  const quoted = seedSql({ id: 'x', displayName: 'X', fulfillment: { delivery: { zones: [{ id: 'a', name: "D'Ávila", fee: 5 }] } } });
  assert.match(quoted, /'D''Ávila'/);
});

test('pela IA: consulta a taxa e fecha a entrega com o bairro', async () => {
  const runtime = freshRuntime();
  const data = new Map();
  const sessions = { getSession: async () => structuredClone(data.get('s') || { step: 'menu' }), saveSession: async (_, value) => { data.set('s', structuredClone(value)); } };
  const repository = createMemoryOrderRepository();
  const orderService = createOrderService({ runtime, repository, sessions, notifyStaff: async () => 1, notifyCustomer: async () => {}, now: () => now });
  const identity = businessIdentity(runtime.businessId, 'telegram', '9');
  let id = 0;
  const call = (name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id: `z${(id += 1)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  const results = [];
  const steps = [
    call('consultar_taxa_entrega', { bairro: 'morro da nova cintra' }),
    (m) => { results.push(JSON.parse(m.at(-1).content)); return call('adicionar_pizza', { tamanho: 'media', sabores: ['calabresa'] }); },
    () => call('definir_entrega', { tipo: 'entrega', endereco: 'Rua Um, 10', bairro: 'Nova Cintra' }),
    () => call('definir_pagamento', { forma: 'pix' }),
    () => ({ role: 'assistant', content: 'Pronto!' }),
  ];
  let index = 0;
  const modelClient = { chat: { completions: { create: async ({ messages }) => {
    const step = steps[index++];
    return { choices: [{ message: typeof step === 'function' ? step(messages) : step }] };
  } } } };
  const effects = {};
  const reply = await answerWithAI({ identity, text: 'uma media de calabresa, entrega na Rua Um, 10, Nova Cintra, pix', customerName: 'Ana', session: { history: [] }, runtime, sessions, orderService, repository, modelClient, effects, now });
  assert.deepEqual(results[0], { ok: true, bairro: 'Morro Nova Cintra', taxa: 'R$ 9,00' });
  assert.match(plain(reply), /Taxa de entrega: R\$ 9,00/);
  assert.match(plain(reply), /Total: R\$ 49,00/);
  assert.ok(effects.review, 'pedido completo sai com o resumo oficial e os botões');
});
