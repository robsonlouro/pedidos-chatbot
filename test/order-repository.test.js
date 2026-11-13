import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseOrderRepository } from '../src/order-repository.js';

// Cliente falso que imita o encadeamento do supabase-js sobre uma tabela em memória.
function fakeClient({ raceOnInsert = false } = {}) {
  const rows = [];
  let sequence = 0;
  function query() {
    const filters = [];
    let action = 'select';
    let payload = null;
    let limit = Infinity;
    let order = null;
    const run = () => {
      if (action === 'insert') {
        if (raceOnInsert) {
          raceOnInsert = false;
          rows.push({ ...payload, order_number: (sequence += 1) });
          return { data: null, error: { code: '23505', message: 'duplicate key value' } };
        }
        if (rows.some((row) => row.business_id === payload.business_id && row.idempotency_key === payload.idempotency_key)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value' } };
        }
        const row = { ...payload, order_number: (sequence += 1), created_at: 'agora' };
        rows.push(row);
        return { data: row, error: null };
      }
      let found = rows.filter((row) => filters.every((filter) => filter(row)));
      if (action === 'update') {
        found.forEach((row) => Object.assign(row, payload));
      }
      if (order) found = [...found].sort((a, b) => (order.ascending ? 1 : -1) * (a[order.column] - b[order.column]));
      return { data: found.slice(0, limit), error: null };
    };
    const builder = {
      select: () => builder,
      insert: (value) => { action = 'insert'; payload = value; return builder; },
      update: (value) => { action = 'update'; payload = value; return builder; },
      eq: (column, value) => { filters.push((row) => row[column] === value); return builder; },
      in: (column, values) => { filters.push((row) => values.includes(row[column])); return builder; },
      order: (column, options) => { order = { column, ascending: options?.ascending !== false }; return builder; },
      limit: (value) => { limit = value; return builder; },
      single: async () => { const result = run(); return result.error ? result : { data: Array.isArray(result.data) ? result.data[0] : result.data, error: null }; },
      maybeSingle: async () => { const result = run(); return { data: Array.isArray(result.data) ? result.data[0] || null : result.data, error: result.error }; },
      then: (resolve, reject) => Promise.resolve(run()).then(resolve, reject),
    };
    return builder;
  }
  return { rows, from: (table) => { assert.equal(table, 'orders'); return query(); } };
}

const order = (key, externalId = '1') => ({
  businessId: 'pizzaria-bella', channel: 'telegram', externalId, customerName: 'Ana',
  items: [{ description: '1x Coca', totalCents: 1400 }], subtotalCents: 1400, deliveryFeeCents: 0, totalCents: 1400,
  fulfillment: { type: 'pickup' }, payment: { method: 'pix' }, idempotencyKey: key,
});

test('the same idempotency key returns the existing order', async () => {
  const client = fakeClient();
  const repository = createSupabaseOrderRepository(client);
  const first = await repository.create(order('k1'));
  const second = await repository.create(order('k1'));
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.order.orderNumber, first.order.orderNumber);
  assert.equal(client.rows.length, 1);
});

test('a concurrent insert with the same key resolves to the stored order', async () => {
  const client = fakeClient({ raceOnInsert: true });
  const result = await createSupabaseOrderRepository(client).create(order('k2'));
  assert.deepEqual({ created: result.created, number: result.order.orderNumber }, { created: false, number: 1 });
});

test('lists by customer newest first and open orders oldest first', async () => {
  const client = fakeClient();
  const repository = createSupabaseOrderRepository(client);
  await repository.create(order('a', '1'));
  await repository.create(order('b', '2'));
  await repository.create(order('c', '1'));
  await repository.updateStatus('pizzaria-bella', 1, 'entregue');
  const mine = await repository.listByCustomer({ businessId: 'pizzaria-bella', channel: 'telegram', externalId: '1' });
  assert.deepEqual(mine.map((item) => item.orderNumber), [3, 1]);
  const open = await repository.listOpen('pizzaria-bella');
  assert.deepEqual(open.map((item) => item.orderNumber), [2, 3]);
  await assert.rejects(repository.updateStatus('pizzaria-bella', 2, 'perdido'), /Status inválido/);
});
