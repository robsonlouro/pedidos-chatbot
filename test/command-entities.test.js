import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureCommandEntity, restoreCommandEntities } from '../src/command-entities.js';

test('comando colado como código ganha a marca de comando', () => {
  const message = { text: '/status 3 saiu', entities: [{ type: 'code', offset: 0, length: 14 }] };
  ensureCommandEntity(message);
  assert.deepEqual(message.entities[0], { type: 'bot_command', offset: 0, length: 7 });
  assert.equal(message.entities[1].type, 'code');
});

test('comando digitado normalmente não muda', () => {
  const entities = [{ type: 'bot_command', offset: 0, length: 7 }];
  const message = { text: '/status 3 saiu', entities };
  ensureCommandEntity(message);
  assert.equal(message.entities, entities);
});

test('comando com nome do bot e sem entidades', () => {
  const message = { text: '/pedidos@mvpcomerciobot' };
  ensureCommandEntity(message);
  assert.deepEqual(message.entities, [{ type: 'bot_command', offset: 0, length: 23 }]);
});

test('texto comum, barra no meio e mensagem sem texto não mudam', () => {
  for (const message of [{ text: 'uma calabresa' }, { text: 'meia/meia' }, { text: '/ status' }, { photo: [] }]) {
    ensureCommandEntity(message);
    assert.equal(message.entities, undefined);
  }
  assert.equal(ensureCommandEntity(undefined), undefined);
});

test('o middleware ajusta a mensagem e segue adiante', async () => {
  const ctx = { message: { text: '/status 3 saiu' } };
  let called = false;
  await restoreCommandEntities()(ctx, async () => { called = true; });
  assert.equal(called, true);
  assert.equal(ctx.message.entities[0].type, 'bot_command');
});
