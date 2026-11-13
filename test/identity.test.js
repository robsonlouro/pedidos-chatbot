import test from 'node:test';
import assert from 'node:assert/strict';
import { businessIdentity, identityKey, normalizeIdentity, telegramIdentity } from '../src/identity.js';

test('normaliza identificadores de canais diferentes sem misturá-los', () => {
  assert.equal(identityKey({ channel: 'telegram', externalId: '123' }), 'telegram:123');
  assert.equal(identityKey({ channel: 'instagram', externalId: '123' }), 'instagram:123');
  assert.notEqual(
    identityKey({ channel: 'telegram', externalId: '123' }),
    identityKey({ channel: 'instagram', externalId: '123' }),
  );
});

test('mantém compatibilidade com IDs simples do Telegram', () => {
  assert.deepEqual(normalizeIdentity('987'), { channel: 'telegram', externalId: '987' });
  assert.deepEqual(telegramIdentity(987), { channel: 'telegram', externalId: '987' });
});

test('normaliza o nome do canal e converte o ID externo em texto', () => {
  assert.deepEqual(normalizeIdentity({ channel: 'Instagram', externalId: 456 }), {
    channel: 'instagram',
    externalId: '456',
  });
});

test('rejeita identidade sem identificador', () => {
  assert.throws(() => telegramIdentity(undefined), /Identificador do contato ausente/);
});

test('scopes the same channel contact to separate businesses', () => {
  const shop = businessIdentity('pizzaria-bella', 'Telegram', '123');
  const pizzeria = businessIdentity('pizzaria-centro', 'telegram', '123');

  assert.deepEqual(shop, {
    businessId: 'pizzaria-bella',
    channel: 'telegram',
    externalId: '123',
  });
  assert.notEqual(identityKey(shop), identityKey(pizzeria));
  assert.equal(identityKey(shop), 'pizzaria-bella:telegram:123');
});

test('normalizes business-scoped identities and rejects blank identifiers', () => {
  assert.deepEqual(normalizeIdentity({
    businessId: ' pizzaria-centro ',
    channel: 'Instagram',
    externalId: 456,
  }), {
    businessId: 'pizzaria-centro',
    channel: 'instagram',
    externalId: '456',
  });
  assert.throws(() => businessIdentity('', 'telegram', '123'), /negócio ausente/);
  assert.throws(() => businessIdentity('pizzaria-bella', ' ', '123'), /canal ausente/);
  assert.throws(() => businessIdentity('pizzaria-bella', 'telegram', ' '), /contato ausente/);
});
