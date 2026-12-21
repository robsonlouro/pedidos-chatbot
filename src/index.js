import { Bot, InlineKeyboard } from 'grammy';
import { createServer } from 'node:http';
import { config } from './config.js';
import { createDemoLimit } from './demo-limit.js';
import { defaultBusinessRuntime as runtime } from './business.js';
import { supabase } from './db.js';
import { getSession, saveSession, clearSession } from './store.js';
import { businessIdentity } from './identity.js';
import { answerWithAI } from './ai.js';
import { createMemoryOrderRepository, createSupabaseOrderRepository } from './order-repository.js';
import { createOrderService, parseStatusCommand, STATUS_LABELS } from './order-service.js';
import { parseReplyCommand, parseResumeCommand } from './handoff.js';
import { createHandoffService } from './handoff-service.js';
import { validateWebhookSecret, ignoreRepeatedUpdates, createTelegramWebhookHandler, catchHandlerErrors } from './webhook-security.js';
import { safeError } from './log-safety.js';
import { clearReviewButtons, shouldClearReviewButtons } from './review-buttons.js';
import { refreshDeliveryZones } from './delivery-zones-repository.js';
import { createConversation } from './conversation.js';
import { withIdleExpiry } from './session-expiry.js';
import { restoreCommandEntities } from './command-entities.js';
import { INSTAGRAM_PATH, createInstagramChannelHandler, createVitrineSender } from './instagram-channel.js';
import { officeError } from './office-telemetry.js';

const bot = new Bot(config.telegramToken);
// Antes de tudo: erro em handler vira log seguro e aviso ao cliente; reentregas não repetem ações.
const demoLimit = createDemoLimit({ exempt: config.staffIds });
if (demoLimit.limit > 0) console.log(`Demonstração: até ${demoLimit.limit} mensagens por pessoa por dia.`);

bot.use(catchHandlerErrors());
bot.use(ignoreRepeatedUpdates());
bot.use(restoreCommandEntities());

// Conversa parada há mais de 3 horas recomeça sem o carrinho e o histórico antigos.
const sessions = withIdleExpiry({ getSession, saveSession, clearSession });
const repository = supabase ? createSupabaseOrderRepository(supabase) : createMemoryOrderRepository();
if (!supabase) console.warn('Supabase não configurado: pedidos ficam só na memória e somem ao reiniciar.');
if (!config.staffIds.length) console.warn('TELEGRAM_STAFF_IDS vazio: ninguém recebe os pedidos novos.');

// Bairros e taxas: a lista do banco substitui a do arquivo e é relida a cada 5 minutos.
const ZONES_REFRESH_MS = 5 * 60 * 1000;
if (supabase && runtime.business.fulfillment.delivery.enabled) {
  const refresh = () => refreshDeliveryZones({ supabase, runtime }).then((result) => {
    if (result.status === 'loaded') console.log(`Bairros de entrega carregados do banco: ${result.count}.`);
  });
  refresh();
  setInterval(refresh, ZONES_REFRESH_MS).unref();
}

// Vitrine do Instagram: segredo compartilhado (24+ caracteres) e endereço para os avisos.
const vitrineSecret = process.env.VITRINE_AGENT_SECRET && process.env.VITRINE_AGENT_SECRET.length >= 24 ? process.env.VITRINE_AGENT_SECRET : null;
const sendInstagram = createVitrineSender({
  url: process.env.VITRINE_URL,
  secret: vitrineSecret,
  // A vitrine dorme no Render gratuito; o Supabase a acorda por fora (função wake_agent, linha 'vitrine').
  wake: supabase ? async () => { const { error } = await supabase.rpc('wake_agent', { p_agent: 'vitrine' }); if (error) throw new Error(error.message); } : null,
});
if (!process.env.VITRINE_URL) console.warn('VITRINE_URL ausente: avisos de status a clientes do Instagram não são enviados.');

const identityFor = (ctx) => businessIdentity(runtime.businessId, 'telegram', ctx.chat.id);
const nameOf = (ctx) => [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(' ') || 'Cliente';
const isStaff = (ctx) => config.staffIds.includes(String(ctx.from?.id));

async function notifyStaff(message) {
  const results = await Promise.allSettled(config.staffIds.map((id) => bot.api.sendMessage(id, message)));
  const delivered = results.filter((result) => result.status === 'fulfilled').length;
  if (!delivered) throw new Error('Nenhum atendente recebeu a mensagem.');
  return delivered;
}

const orderService = createOrderService({
  runtime,
  repository,
  sessions,
  notifyStaff,
  // O aviso de status sai pelo canal em que o pedido foi feito.
  notifyCustomer: async (order, message) => {
    if (order.channel === 'telegram') return bot.api.sendMessage(order.externalId, message);
    if (order.channel === 'instagram') return sendInstagram(order.externalId, message);
    throw new Error(`Canal sem envio configurado: ${order.channel}`);
  },
});

const handoffService = createHandoffService({
  getSession: sessions.getSession,
  saveSession,
  notifyAdmins: (message) => notifyStaff(message).catch(() => 0),
  sendMessage: (chatId, message) => bot.api.sendMessage(chatId, message),
});

const conversation = createConversation({
  runtime,
  sessions,
  repository,
  orderService,
  aiAvailable: () => Boolean(config.openaiApiKey),
  answer: ({ identity, text, customerName, session, effects }) => answerWithAI({ identity, text, customerName, session, runtime, sessions, orderService, repository, effects }),
});

// Botões neutros ({ title, payload }) viram teclado do Telegram.
const keyboard = (buttons) => {
  if (!buttons?.length) return undefined;
  const board = new InlineKeyboard();
  for (const button of buttons) board.text(button.title, button.payload);
  return { reply_markup: board };
};
const send = (ctx, reply) => ctx.reply(reply.text, keyboard(reply.buttons));

const TELEGRAM_COMMANDS = 'Comandos: /cardapio, /carrinho, /meuspedidos, /limpar e /humano.';

bot.command('start', async (ctx) => send(ctx, await conversation.start(identityFor(ctx), nameOf(ctx), TELEGRAM_COMMANDS)));
bot.command('cardapio', (ctx) => send(ctx, conversation.menu()));
bot.command('carrinho', async (ctx) => send(ctx, await conversation.cart(identityFor(ctx))));
bot.command('limpar', async (ctx) => send(ctx, await conversation.clear(identityFor(ctx))));
bot.command('cancelar', async (ctx) => send(ctx, await conversation.clear(identityFor(ctx))));
bot.command('meuspedidos', async (ctx) => send(ctx, await conversation.myOrders(identityFor(ctx))));

bot.command('humano', async (ctx) => {
  if (!config.staffIds.length) return ctx.reply('O atendimento humano ainda não está configurado. Tente mais tarde.');
  const result = await handoffService.request({
    identity: identityFor(ctx),
    notification: `🙋 Pedido de atendimento humano\nCliente: ${nameOf(ctx)}\nChat ID: ${ctx.chat.id}\n\nResponder: /responder ${ctx.chat.id} sua mensagem\nDevolver ao bot: /retomar ${ctx.chat.id}`,
  });
  if (result.status === 'already_active') return ctx.reply('Seu atendimento já está com a equipe. Ela responderá por aqui.');
  if (result.status === 'notification_failed') return ctx.reply('Não consegui avisar a equipe agora. Tente de novo em alguns minutos.');
  return ctx.reply('Chamei uma pessoa da equipe. Enquanto isso, o assistente automático fica em pausa.');
});

// Comandos da equipe (TELEGRAM_STAFF_IDS).
bot.command('pedidos', async (ctx) => {
  if (!isStaff(ctx)) return ctx.reply('Você não tem permissão para usar esse comando.');
  const orders = await repository.listOpen(runtime.businessId);
  if (!orders.length) return ctx.reply('Nenhum pedido em aberto.');
  return ctx.reply(['Pedidos em aberto:', '', ...orders.map((order) => `${orderService.orderLine(order)} · ${order.customerName}`)].join('\n'));
});

bot.command('status', async (ctx) => {
  if (!isStaff(ctx)) return ctx.reply('Você não tem permissão para usar esse comando.');
  const parsed = parseStatusCommand(ctx.match);
  if (!parsed?.status) return ctx.reply('Uso: /status NÚMERO preparo | saiu | pronto | entregue | cancelado');
  const result = await orderService.updateStatus({ businessId: runtime.businessId, ...parsed });
  if (result.status === 'not_found') return ctx.reply(`Pedido #${parsed.orderNumber} não encontrado.`);
  const label = STATUS_LABELS[parsed.status];
  if (result.error) console.error('Falha ao avisar cliente sobre status:', safeError(result.error));
  return ctx.reply(`Pedido #${parsed.orderNumber}: ${label}.${result.notified ? ' Cliente avisado.' : result.error ? ' Não consegui avisar o cliente.' : ''}`);
});

bot.command('responder', async (ctx) => {
  if (!isStaff(ctx)) return ctx.reply('Você não tem permissão para usar esse comando.');
  const parsed = parseReplyCommand(ctx.match);
  if (!parsed) return ctx.reply('Uso: /responder CHAT_ID mensagem');
  try {
    const result = await handoffService.reply({ identity: businessIdentity(runtime.businessId, 'telegram', parsed.chatId), chatId: parsed.chatId, message: parsed.message });
    if (result.status === 'inactive') return ctx.reply('Esse chat não está em atendimento humano.');
    return ctx.reply(`Mensagem enviada para o chat ${parsed.chatId}.`);
  } catch (error) {
    console.error('Falha ao encaminhar resposta humana:', safeError(error));
    return ctx.reply('Não consegui enviar a mensagem. Confira o Chat ID.');
  }
});

bot.command('retomar', async (ctx) => {
  if (!isStaff(ctx)) return ctx.reply('Você não tem permissão para usar esse comando.');
  const chatId = parseResumeCommand(ctx.match);
  if (!chatId) return ctx.reply('Uso: /retomar CHAT_ID');
  const result = await handoffService.resume({
    identity: businessIdentity(runtime.businessId, 'telegram', chatId),
    chatId,
    notification: 'O atendimento automático voltou. Pode continuar seu pedido por aqui.',
  });
  if (result.status === 'inactive') return ctx.reply('Esse chat não está em atendimento humano.');
  if (result.status === 'resumed_not_notified') console.error('Falha ao avisar cliente sobre retomada:', safeError(result.error));
  return ctx.reply(`Atendimento automático retomado no chat ${chatId}.`);
});

bot.callbackQuery(/^order:confirm:(.+)$/, async (ctx) => {
  const { status, reply } = await conversation.confirm(identityFor(ctx), ctx.match[1], nameOf(ctx));
  const notice = { placed: { text: 'Pedido enviado!' }, handoff: { text: 'Seu atendimento está com a equipe.' }, error: { text: 'Não foi possível registrar agora.' } }[status];
  await ctx.answerCallbackQuery(notice);
  if (status === 'handoff') return undefined;
  if (shouldClearReviewButtons(status)) await clearReviewButtons(ctx);
  return send(ctx, reply);
});

bot.callbackQuery('order:edit', async (ctx) => {
  const reply = await conversation.edit(identityFor(ctx));
  await ctx.answerCallbackQuery();
  await clearReviewButtons(ctx);
  return send(ctx, reply);
});

bot.on('message:text', async (ctx) => {
  const text = ctx.message.text.trim();
  if (text.startsWith('/')) return;
  // Demonstração: até DEMO_MESSAGE_LIMIT mensagens por pessoa por dia; depois, o contato (sem chamar a IA).
  if (!demoLimit.allow(`telegram:${ctx.from?.id}`, ctx.from?.id)) return ctx.reply(demoLimit.message);
  const result = await conversation.message(identityFor(ctx), nameOf(ctx), text);
  if (result.handoff) {
    await notifyStaff(`💬 Mensagem durante atendimento humano\nCliente: ${nameOf(ctx)}\nChat ID: ${ctx.chat.id}\nMensagem: ${text}\n\nResponder: /responder ${ctx.chat.id} sua mensagem`).catch((error) => console.error('Falha ao repassar mensagem à equipe:', safeError(error)));
    return;
  }
  for (const reply of result.replies) await send(ctx, reply);
});

bot.catch((error) => { console.error('Bot error:', safeError(error)); officeError(); });

if (process.env.POLLING === 'true') {
  bot.start({ onStart: () => console.log(`${runtime.business.displayName}: bot de pedidos em modo polling.`) });
} else {
  const port = Number(process.env.PORT || 3000);
  const webhookPath = '/telegram/webhook';
  // Falha fechada: sem segredo real, qualquer um poderia forjar atualizações.
  const webhookSecret = validateWebhookSecret(process.env.TELEGRAM_WEBHOOK_SECRET);
  const handleUpdate = createTelegramWebhookHandler(bot, { secret: webhookSecret });
  const handleInstagram = createInstagramChannelHandler({ conversation, runtime, secret: vitrineSecret, limit: demoLimit });
  if (!vitrineSecret) console.warn('VITRINE_AGENT_SECRET ausente ou curto: a porta do Instagram recusa tudo.');
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Pedidos chatbot online');
    }
    if (req.method === 'POST' && req.url === webhookPath) return handleUpdate(req, res);
    if (req.method === 'POST' && req.url === INSTAGRAM_PATH) return handleInstagram(req, res);
    res.writeHead(404);
    return res.end('not found');
  });
  server.listen(port, '0.0.0.0', async () => {
    console.log(`${runtime.business.displayName}: bot de pedidos ouvindo na porta ${port} em modo webhook.`);
    const baseUrl = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
    if (!baseUrl) return console.warn('PUBLIC_URL/RENDER_EXTERNAL_URL ausente; webhook não registrado.');
    try {
      await bot.api.setWebhook(`${baseUrl}${webhookPath}`, { secret_token: webhookSecret });
      console.log(`Webhook registrado em ${baseUrl}${webhookPath}`);
    } catch (error) {
      console.error('Falha ao registrar webhook:', safeError(error));
    }
  });
}
