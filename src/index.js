import { Bot, InlineKeyboard } from 'grammy';
import { createServer } from 'node:http';
import { config } from './config.js';
import { defaultBusinessRuntime as runtime } from './business.js';
import { cartSummary, emptyCart, normalizeCart } from './cart.js';
import { supabase } from './db.js';
import { getSession, saveSession, clearSession } from './store.js';
import { businessIdentity } from './identity.js';
import { answerWithAI } from './ai.js';
import { createMemoryOrderRepository, createSupabaseOrderRepository } from './order-repository.js';
import { createOrderService, parseStatusCommand, STATUS_LABELS } from './order-service.js';
import { parseReplyCommand, parseResumeCommand } from './handoff.js';
import { createHandoffService, isHandoffActive } from './handoff-service.js';
import { validateWebhookSecret, ignoreRepeatedUpdates, createTelegramWebhookHandler, catchHandlerErrors } from './webhook-security.js';
import { safeError } from './log-safety.js';
import { clearReviewButtons, shouldClearReviewButtons } from './review-buttons.js';
import { refreshDeliveryZones } from './delivery-zones-repository.js';

const bot = new Bot(config.telegramToken);
// Antes de tudo: erro em handler vira log seguro e aviso ao cliente; reentregas não repetem ações.
bot.use(catchHandlerErrors());
bot.use(ignoreRepeatedUpdates());

const sessions = { getSession, saveSession, clearSession };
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
  notifyCustomer: async (order, message) => {
    if (order.channel !== 'telegram') throw new Error(`Canal sem envio configurado: ${order.channel}`);
    await bot.api.sendMessage(order.externalId, message);
  },
});

const handoffService = createHandoffService({
  getSession,
  saveSession,
  notifyAdmins: (message) => notifyStaff(message).catch(() => 0),
  sendMessage: (chatId, message) => bot.api.sendMessage(chatId, message),
});

const reviewKeyboard = (confirmationKey) => new InlineKeyboard()
  .text('Confirmar pedido', `order:confirm:${confirmationKey}`)
  .text('Alterar', 'order:edit');

function customerMenu() {
  const sections = [['pizza', '🍕 Pizzas'], ['bebida', '🥤 Bebidas'], ['sobremesa', '🍰 Sobremesas']];
  const lines = [`Cardápio da ${runtime.business.displayName}`];
  for (const [category, title] of sections) {
    const items = runtime.items.filter((item) => item.category === category);
    if (!items.length) continue;
    lines.push('', title);
    for (const item of items) {
      const price = item.category === 'pizza'
        ? runtime.sizes.map((size) => `${size.name.split(' ')[0]} ${runtime.formatMoney(Math.round(item.prices[size.id] * 100))}`).join(' · ')
        : runtime.formatMoney(Math.round(item.price * 100));
      lines.push(`• ${item.name}: ${price}`);
    }
  }
  lines.push('', `Meia a meia: até ${runtime.maxFlavors} sabores, cobrado pelo mais caro.`, 'É só me dizer o que você quer!');
  return lines.join('\n');
}

bot.command('start', async (ctx) => {
  const identity = identityFor(ctx);
  const session = await getSession(identity);
  if (isHandoffActive(session)) return ctx.reply('Seu atendimento está com uma pessoa da equipe. Ela responderá por aqui.');
  await saveSession(identity, { ...session, customerName: nameOf(ctx) });
  const status = runtime.isOpen() ? '' : `\n\n${runtime.business.messages.closed}`;
  return ctx.reply(`Olá! Eu sou o assistente da ${runtime.business.displayName}. 🍕\n\nMe diga o que você quer pedir, por exemplo "uma pizza grande meia calabresa meia mussarela e uma coca".\n\nComandos: /cardapio, /carrinho, /meuspedidos, /limpar e /humano.${status}`);
});

bot.command('cardapio', (ctx) => ctx.reply(customerMenu()));

bot.command('carrinho', async (ctx) => {
  const cart = normalizeCart((await getSession(identityFor(ctx))).cart);
  if (!cart.lines.length) return ctx.reply('Seu carrinho está vazio. Veja o /cardapio ou me diga o que deseja.');
  return ctx.reply(`Seu carrinho:\n\n${cartSummary(runtime, cart)}`);
});

async function clearCart(ctx) {
  const identity = identityFor(ctx);
  const session = await getSession(identity);
  await saveSession(identity, { ...session, cart: emptyCart(), pendingOrder: null, history: [] });
  return ctx.reply('Pronto, esvaziei o carrinho. Quando quiser, é só pedir de novo.');
}
bot.command('limpar', clearCart);
bot.command('cancelar', clearCart);

bot.command('meuspedidos', async (ctx) => {
  try {
    const orders = await repository.listByCustomer(identityFor(ctx), 5);
    if (!orders.length) return ctx.reply('Você ainda não tem pedidos. Veja o /cardapio!');
    return ctx.reply(['Seus últimos pedidos:', '', ...orders.map((order) => orderService.orderLine(order))].join('\n'));
  } catch (error) {
    console.error('Falha ao listar pedidos do cliente:', safeError(error));
    return ctx.reply('Não consegui consultar seus pedidos agora. Tente de novo em alguns minutos.');
  }
});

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

async function replyPlaced(ctx, result) {
  if (result.staffError) console.error('Pedido gravado, mas a equipe não foi avisada:', safeError(result.staffError));
  return ctx.reply(result.reply);
}

bot.callbackQuery(/^order:confirm:(.+)$/, async (ctx) => {
  const identity = identityFor(ctx);
  if (isHandoffActive(await getSession(identity))) return ctx.answerCallbackQuery({ text: 'Seu atendimento está com a equipe.' });
  try {
    const result = await orderService.confirm({ identity, confirmationKey: ctx.match[1], customerName: nameOf(ctx) });
    await ctx.answerCallbackQuery(result.status === 'placed' ? { text: 'Pedido enviado!' } : undefined);
    if (shouldClearReviewButtons(result.status)) await clearReviewButtons(ctx);
    return result.status === 'placed' ? replyPlaced(ctx, result) : ctx.reply(result.reply);
  } catch (error) {
    console.error('Falha ao registrar pedido:', safeError(error));
    await ctx.answerCallbackQuery({ text: 'Não foi possível registrar agora.' });
    return ctx.reply('Tive um problema ao registrar o pedido. Ele não foi confirmado; confira em /meuspedidos antes de tentar de novo.');
  }
});

bot.callbackQuery('order:edit', async (ctx) => {
  const identity = identityFor(ctx);
  const session = await getSession(identity);
  await saveSession(identity, { ...session, pendingOrder: null });
  await ctx.answerCallbackQuery();
  await clearReviewButtons(ctx);
  return ctx.reply('Claro! O que você quer mudar?');
});

bot.on('message:text', async (ctx) => {
  const text = ctx.message.text.trim();
  if (text.startsWith('/')) return;
  const identity = identityFor(ctx);
  const session = await getSession(identity);
  if (isHandoffActive(session)) {
    await notifyStaff(`💬 Mensagem durante atendimento humano\nCliente: ${nameOf(ctx)}\nChat ID: ${ctx.chat.id}\nMensagem: ${text}\n\nResponder: /responder ${ctx.chat.id} sua mensagem`).catch((error) => console.error('Falha ao repassar mensagem à equipe:', safeError(error)));
    return;
  }
  // "Sim" a uma revisão é decidido aqui, pelo mesmo caminho do botão; não passa pela IA.
  if (orderService.pendingOrder(session)) {
    try {
      const result = await orderService.answerTyped({ identity, text, session, customerName: nameOf(ctx) });
      if (result) return ctx.reply(result);
    } catch (error) {
      console.error('Falha ao registrar pedido:', safeError(error));
      return ctx.reply('Tive um problema ao registrar o pedido. Ele não foi confirmado; confira em /meuspedidos antes de tentar de novo.');
    }
  }
  if (!config.openaiApiKey) return ctx.reply('O assistente está indisponível agora. Use /cardapio ou /humano.');
  try {
    const effects = {};
    const reply = await answerWithAI({ identity, text, customerName: nameOf(ctx), session, runtime, sessions, orderService, repository, effects });
    return ctx.reply(reply, effects.review ? { reply_markup: reviewKeyboard(effects.review.confirmationKey) } : undefined);
  } catch (error) {
    console.error('OpenAI error:', safeError(error));
    return ctx.reply('Tive uma instabilidade agora. Tente de novo em alguns minutos ou use /humano.');
  }
});

bot.catch((error) => console.error('Bot error:', safeError(error)));

if (process.env.POLLING === 'true') {
  bot.start({ onStart: () => console.log(`${runtime.business.displayName}: bot de pedidos em modo polling.`) });
} else {
  const port = Number(process.env.PORT || 3000);
  const webhookPath = '/telegram/webhook';
  // Falha fechada: sem segredo real, qualquer um poderia forjar atualizações.
  const webhookSecret = validateWebhookSecret(process.env.TELEGRAM_WEBHOOK_SECRET);
  const handleUpdate = createTelegramWebhookHandler(bot, { secret: webhookSecret });
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Pedidos chatbot online');
    }
    if (req.method === 'POST' && req.url === webhookPath) return handleUpdate(req, res);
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
