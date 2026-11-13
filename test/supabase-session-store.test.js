import test from 'node:test';
import assert from 'node:assert/strict';
import { businessIdentity } from '../src/identity.js';
import { createSupabaseSessionStore } from '../src/supabase-session-store.js';

function createFakeSupabase(initialSessions = []) {
  const sessions = new Map(initialSessions.map(({ identity, state }) => [
    JSON.stringify([identity.businessId, identity.channel, identity.externalId]),
    state,
  ]));
  const operations = [];

  return {
    sessions,
    operations,
    from(table) {
      const operation = { table, filters: [] };
      operations.push(operation);
      const builder = {
        select(columns) {
          operation.action = 'select';
          operation.columns = columns;
          return builder;
        },
        eq(column, value) {
          operation.filters.push([column, value]);
          return builder;
        },
        maybeSingle() {
          const filters = Object.fromEntries(operation.filters);
          const key = JSON.stringify([filters.business_id, filters.channel, filters.channel_user_id]);
          const state = sessions.get(key);
          return Promise.resolve({ data: state ? { state } : null, error: null });
        },
        upsert(row, options) {
          operation.action = 'upsert';
          operation.row = row;
          operation.options = options;
          sessions.set(JSON.stringify([row.business_id, row.channel, row.channel_user_id]), row.state);
          return Promise.resolve({ error: null });
        },
        delete() {
          operation.action = 'delete';
          return builder;
        },
        then(resolve, reject) {
          if (operation.action === 'delete') {
            const filters = Object.fromEntries(operation.filters);
            sessions.delete(JSON.stringify([filters.business_id, filters.channel, filters.channel_user_id]));
          }
          return Promise.resolve({ error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

test('reads sessions using all three identity fields', async () => {
  const shop = businessIdentity('pizzaria-bella', 'telegram', '123');
  const pizzeria = businessIdentity('pizzaria-centro', 'telegram', '123');
  const fake = createFakeSupabase([
    { identity: shop, state: { step: 'date', businessId: shop.businessId } },
    { identity: pizzeria, state: { step: 'order', businessId: pizzeria.businessId } },
  ]);
  const store = createSupabaseSessionStore(fake);
  const barberSession = await store.getSession(shop);
  const pizzeriaSession = await store.getSession(pizzeria);

  assert.equal(barberSession.step, 'date');
  assert.equal(pizzeriaSession.step, 'order');
  assert.deepEqual(fake.operations[0].filters, [
    ['business_id', 'pizzaria-bella'],
    ['channel', 'telegram'],
    ['channel_user_id', '123'],
  ]);
});

test('upserts business ID and matching composite conflict key', async () => {
  const fake = createFakeSupabase();
  const store = createSupabaseSessionStore(fake, () => new Date('2026-10-24T12:00:00.000Z'));
  const identity = businessIdentity('pizzaria-centro', 'instagram', 'ig-user-5');

  await store.saveSession(identity, { step: 'order' });
  const operation = fake.operations[0];

  assert.equal(operation.row.business_id, 'pizzaria-centro');
  assert.equal(operation.row.state.businessId, 'pizzaria-centro');
  assert.equal(operation.options.onConflict, 'business_id,channel,channel_user_id');
  assert.equal(operation.row.updated_at, '2026-10-24T12:00:00.000Z');
});

test('clears only the matching business session', async () => {
  const shop = businessIdentity('pizzaria-bella', 'telegram', '123');
  const pizzeria = businessIdentity('pizzaria-centro', 'telegram', '123');
  const fake = createFakeSupabase([
    { identity: shop, state: { step: 'date' } },
    { identity: pizzeria, state: { step: 'order' } },
  ]);
  const store = createSupabaseSessionStore(fake);

  await store.clearSession(shop);

  assert.equal(fake.sessions.has(JSON.stringify(['pizzaria-bella', 'telegram', '123'])), false);
  assert.equal(fake.sessions.has(JSON.stringify(['pizzaria-centro', 'telegram', '123'])), true);
  assert.deepEqual(fake.operations[0].filters, [
    ['business_id', 'pizzaria-bella'],
    ['channel', 'telegram'],
    ['channel_user_id', '123'],
  ]);
});

test('refuses unscoped identity at the Supabase repository boundary', async () => {
  const store = createSupabaseSessionStore(createFakeSupabase());
  await assert.rejects(
    () => store.getSession({ channel: 'telegram', externalId: '123' }),
    /precisa de businessId/,
  );
});
