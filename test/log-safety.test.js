import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { GrammyError, BotError } from 'grammy';
import { safeError } from '../src/log-safety.js';

const SECRET = 'segredo_ficticio_de_teste_0123456789abcdef';

function setWebhookError() {
  return new GrammyError(
    "Call to 'setWebhook' failed!",
    { ok: false, error_code: 401, description: 'Unauthorized', parameters: {} },
    'setWebhook',
    { url: 'https://bot.example/telegram/webhook', secret_token: SECRET },
  );
}

test('the raw grammY error would leak the webhook secret into logs', () => {
  assert.match(inspect(setWebhookError()), new RegExp(SECRET));
});

test('keeps the failure description and drops the request payload', () => {
  const logged = inspect(safeError(setWebhookError()), { depth: 5 });

  assert.doesNotMatch(logged, new RegExp(SECRET));
  assert.doesNotMatch(logged, /payload|secret_token/);
  assert.match(logged, /setWebhook/);
  assert.match(logged, /401/);
  assert.match(logged, /Unauthorized/);
});

test('does not log the customer message carried by a BotError', () => {
  const ctx = { update: { update_id: 42, message: { text: 'meu telefone é 11 99999-0000', chat: { id: 777 } } } };
  const sendError = new GrammyError(
    "Call to 'sendMessage' failed!",
    { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' },
    'sendMessage',
    { chat_id: 777, text: 'resposta com dados do cliente' },
  );
  const logged = inspect(safeError(new BotError(sendError, ctx)), { depth: 5 });

  assert.doesNotMatch(logged, /99999-0000|resposta com dados|chat_id/);
  assert.match(logged, /updateId: 42/);
  assert.match(logged, /403/);
});

test('network errors never log the bot token from the Telegram URL (incident of 14/11/2026)', () => {
  const token = '123456789:AAFicticioTokenDeTeste_0123456789-abc';
  const url = `https://api.telegram.org/bot${token}/setWebhook`;
  const fetchError = Object.assign(new Error(`request to ${url} failed, reason: `), { name: 'FetchError', code: 'ETIMEDOUT', type: 'system' });
  const httpError = Object.assign(new Error("Network request for 'setWebhook' failed!"), { name: 'HttpError', error: fetchError });
  const logged = inspect(safeError(httpError), { depth: 6 });

  assert.doesNotMatch(logged, /AAFicticioTokenDeTeste/);
  assert.match(logged, /bot<token>\/setWebhook/);
  assert.match(logged, /ETIMEDOUT/);

  const viaCause = inspect(safeError(new Error('falhou', { cause: fetchError })), { depth: 6 });
  assert.doesNotMatch(viaCause, /AAFicticioTokenDeTeste/);
  assert.match(viaCause, /ETIMEDOUT/, 'o motivo da falha continua no log');
  assert.equal(safeError(`erro em ${url}`).message, 'erro em https://api.telegram.org/bot<token>/setWebhook');
});

test('summarizes plain errors and non-error values', () => {
  assert.equal(safeError(new Error('agenda indisponível')).message, 'agenda indisponível');
  assert.deepEqual(safeError('falhou'), { message: 'falhou' });
  assert.deepEqual(safeError(undefined), { message: 'undefined' });
});
