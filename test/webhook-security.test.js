import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Bot } from 'grammy';
import {
  validateWebhookSecret,
  createUpdateDeduplicator,
  ignoreRepeatedUpdates,
  createTelegramWebhookHandler,
  catchHandlerErrors,
  HANDLER_FAILURE_REPLY,
} from '../src/webhook-security.js';

const SECRET = 'a'.repeat(16) + '_B-9'.repeat(4);

test('refuses missing, placeholder, malformed or short webhook secrets', () => {
  for (const value of [undefined, '', '   ', 'gere-um-segredo-longo', 'segredo com espaço e acentuação-123', 'curto_demais']) {
    assert.throws(() => validateWebhookSecret(value), /TELEGRAM_WEBHOOK_SECRET/, String(value));
  }
  assert.equal(validateWebhookSecret(`  ${SECRET}  `), SECRET);
});

test('detects repeated update ids and forgets the oldest beyond the limit', () => {
  const updates = createUpdateDeduplicator({ maxSize: 2 });

  assert.equal(updates.isDuplicate(1), false);
  assert.equal(updates.isDuplicate(1), true);
  assert.equal(updates.isDuplicate(2), false);
  assert.equal(updates.isDuplicate(3), false);
  assert.equal(updates.isDuplicate(1), false, 'o ID mais antigo saiu da memória');
  assert.equal(updates.isDuplicate(undefined), false);
});

// Bot com botInfo fixo: o grammY não chama getMe e o teste não usa a rede.
function testBot() {
  return new Bot('123:test', {
    botInfo: { id: 1, is_bot: true, first_name: 'Teste', username: 'teste_bot', can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false },
  });
}

async function startWebhook(bot, options) {
  const handleUpdate = createTelegramWebhookHandler(bot, { secret: SECRET, ...options });
  const server = createServer((req, res) => handleUpdate(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const post = (update, secret = SECRET) => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
    body: JSON.stringify(update),
    // Sem resposta HTTP, o Telegram trataria a entrega como falha e reenviaria.
    signal: AbortSignal.timeout(2_000),
  });
  return { post, close: () => new Promise((resolve) => server.close(resolve)) };
}

const message = (updateId, text = 'oi') => ({
  update_id: updateId,
  message: { message_id: updateId, date: 0, chat: { id: 7, type: 'private' }, from: { id: 7, is_bot: false, first_name: 'Cliente' }, text },
});

test('rejects webhook requests with the wrong secret before running handlers', async () => {
  const bot = testBot();
  let handled = 0;
  bot.on('message', () => { handled += 1; });
  const webhook = await startWebhook(bot);
  try {
    const response = await webhook.post(message(1), 'segredo-errado-com-tamanho-suficiente');
    assert.equal(response.status, 401);
    assert.equal(handled, 0);
  } finally {
    await webhook.close();
  }
});

test('answers 200 after the timeout and finishes the slow handler in background', async () => {
  const bot = testBot();
  let finished = false;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  bot.on('message', async () => { await gate; finished = true; });
  const webhook = await startWebhook(bot, { timeoutMilliseconds: 50 });
  try {
    const response = await webhook.post(message(10));
    assert.equal(response.status, 200, 'o Telegram não deve receber erro e reenviar');
    assert.equal(finished, false, 'o handler ainda estava em andamento');
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(finished, true);
  } finally {
    release();
    await webhook.close();
  }
});

test('runs handlers once when Telegram redelivers the same update', async () => {
  const bot = testBot();
  bot.use(ignoreRepeatedUpdates(createUpdateDeduplicator()));
  let handled = 0;
  bot.on('message', () => { handled += 1; });
  const webhook = await startWebhook(bot);
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal((await webhook.post(message(20))).status, 200);
    assert.equal((await webhook.post(message(20))).status, 200);
    assert.equal((await webhook.post(message(21))).status, 200);
    assert.equal(handled, 2);
  } finally {
    console.warn = warn;
    await webhook.close();
  }
});

// Captura as chamadas à API do Telegram sem usar a rede.
function recordApiCalls(bot) {
  const calls = [];
  bot.api.config.use((_prev, method, payload) => {
    calls.push({ method, payload });
    return Promise.resolve({ ok: true, result: true });
  });
  return calls;
}

const failingHandler = () => { throw new Error('Supabase sessions: Could not find the table'); };

test('a failing handler is logged without the bot token and the customer gets a reply', async () => {
  const bot = testBot();
  const logged = [];
  bot.use(catchHandlerErrors({ log: (...args) => logged.push(args) }));
  const calls = recordApiCalls(bot);
  bot.on('message', failingHandler);
  const webhook = await startWebhook(bot);
  try {
    assert.equal((await webhook.post(message(30))).status, 200);
    assert.deepEqual(calls.map((call) => [call.method, call.payload.text]), [['sendMessage', HANDLER_FAILURE_REPLY]]);
    const text = JSON.stringify(logged);
    assert.match(text, /Could not find the table/);
    assert.match(text, /"updateId":30/);
    assert.doesNotMatch(text, /123:test/, 'o token do bot não pode ir para o log');
  } finally {
    await webhook.close();
  }
});

test('an error after the webhook timeout is still caught and reported', async () => {
  const bot = testBot();
  const logged = [];
  bot.use(catchHandlerErrors({ log: (...args) => logged.push(args) }));
  const calls = recordApiCalls(bot);
  bot.on('message', async () => { await new Promise((resolve) => setTimeout(resolve, 80)); failingHandler(); });
  const webhook = await startWebhook(bot, { timeoutMilliseconds: 20 });
  try {
    assert.equal((await webhook.post(message(31))).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(calls.length, 1);
    assert.equal(logged.length, 1);
  } finally {
    await webhook.close();
  }
});

test('without the middleware, the HTTP handler answers 200 and logs only safe fields', async () => {
  const bot = testBot();
  bot.on('message', failingHandler);
  const logged = [];
  const handleUpdate = createTelegramWebhookHandler(bot, { secret: SECRET, log: (...args) => logged.push(args) });
  const server = createServer((req, res) => handleUpdate(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': SECRET },
      body: JSON.stringify(message(32)),
      signal: AbortSignal.timeout(2_000),
    });
    assert.equal(response.status, 200, 'o Telegram não deve reenviar uma atualização que falha sempre');
    const text = JSON.stringify(logged);
    assert.match(text, /Could not find the table/);
    assert.doesNotMatch(text, /123:test/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
