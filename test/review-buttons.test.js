import test from 'node:test';
import assert from 'node:assert/strict';
import { clearReviewButtons, shouldClearReviewButtons } from '../src/review-buttons.js';

test('botões saem depois de pedido gravado, sem revisão, revisão antiga ou carrinho incompleto', () => {
  for (const status of ['placed', 'no_pending', 'stale', 'missing']) assert.equal(shouldClearReviewButtons(status), true, status);
});

test('botões ficam enquanto o pedido está sendo registrado ou em resultado desconhecido', () => {
  for (const status of ['busy', undefined, 'qualquer']) assert.equal(shouldClearReviewButtons(status), false, String(status));
});

test('remove o teclado da mensagem tocada', async () => {
  const calls = [];
  const ctx = { editMessageReplyMarkup: async (options) => { calls.push(options); } };
  assert.equal(await clearReviewButtons(ctx), true);
  assert.deepEqual(calls, [{ reply_markup: { inline_keyboard: [] } }]);
});

test('falha ao editar a mensagem não derruba a resposta', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const tooOld = { editMessageReplyMarkup: async () => { throw new Error("Bad Request: message can't be edited"); } };
  assert.equal(await clearReviewButtons(tooOld), false);
  assert.equal(warn.mock.callCount(), 1);

  const unchanged = { editMessageReplyMarkup: async () => { throw Object.assign(new Error('x'), { description: 'Bad Request: message is not modified' }); } };
  assert.equal(await clearReviewButtons(unchanged), false);
  assert.equal(warn.mock.callCount(), 1, 'mensagem já sem botões não gera aviso no log');
});
