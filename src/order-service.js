import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { normalizeText } from './business.js';
import { cartFingerprint, cartSummary, emptyCart, fulfillmentLabel, missingForCheckout, normalizeCart, paymentLabel, priceCart } from './cart.js';
import { isExplicitConfirmation } from './confirmation.js';
import { ORDER_STATUSES } from './order-repository.js';

// Do carrinho ao pedido gravado. O modelo de IA nunca grava pedidos: a confirmação
// vem do botão ou de um "sim" digitado, decididos aqui antes de qualquer IA.

const STATUS_ALIASES = {
  recebido: 'recebido',
  preparo: 'em_preparo', 'em preparo': 'em_preparo', em_preparo: 'em_preparo', forno: 'em_preparo',
  saiu: 'saiu_para_entrega', entrega: 'saiu_para_entrega', saiu_para_entrega: 'saiu_para_entrega', 'saiu para entrega': 'saiu_para_entrega',
  pronto: 'pronto_para_retirada', retirada: 'pronto_para_retirada', pronto_para_retirada: 'pronto_para_retirada',
  entregue: 'entregue', finalizado: 'entregue', concluido: 'entregue',
  cancelado: 'cancelado', cancelar: 'cancelado', cancela: 'cancelado',
};

export const STATUS_LABELS = {
  recebido: 'Recebido',
  em_preparo: 'Em preparo',
  saiu_para_entrega: 'Saiu para entrega',
  pronto_para_retirada: 'Pronto para retirada',
  entregue: 'Entregue',
  cancelado: 'Cancelado',
};

const CUSTOMER_STATUS_MESSAGES = {
  em_preparo: (n) => `Seu pedido #${n} está em preparo! 🍕`,
  saiu_para_entrega: (n) => `Seu pedido #${n} saiu para entrega! 🛵`,
  pronto_para_retirada: (n) => `Seu pedido #${n} está pronto para retirada no balcão.`,
  entregue: (n) => `Pedido #${n} entregue. Bom apetite e obrigado pela preferência!`,
  cancelado: (n) => `Seu pedido #${n} foi cancelado pela pizzaria. Se tiver dúvidas, envie /humano.`,
};

export function parseStatusCommand(value) {
  const match = String(value || '').trim().match(/^#?(\d+)\s+(.+)$/);
  if (!match) return null;
  const status = STATUS_ALIASES[normalizeText(match[2]).replace(/\s+/g, ' ')];
  return status ? { orderNumber: Number(match[1]), status } : { orderNumber: Number(match[1]), status: null };
}

export function createOrderService({ runtime, repository, sessions, notifyStaff, notifyCustomer, now = () => DateTime.now() }) {
  for (const [name, dependency] of Object.entries({ create: repository?.create, getSession: sessions?.getSession, saveSession: sessions?.saveSession, notifyStaff, notifyCustomer })) {
    if (typeof dependency !== 'function') throw new Error(`Dependência do serviço de pedidos inválida: ${name}`);
  }
  const confirming = new Set();

  function pendingOrder(session) {
    return session?.pendingOrder?.confirmationKey ? session.pendingOrder : null;
  }

  // Mostra o resumo e guarda uma chave: só essa revisão, deste carrinho, pode ser confirmada.
  async function review(identity) {
    const session = await sessions.getSession(identity);
    const cart = normalizeCart(session.cart);
    const missing = missingForCheckout(runtime, cart, now());
    if (missing.length) {
      await sessions.saveSession(identity, { ...session, pendingOrder: null });
      return { ok: false, missing };
    }
    const confirmationKey = randomUUID();
    const totals = priceCart(runtime, cart);
    await sessions.saveSession(identity, { ...session, pendingOrder: { confirmationKey, fingerprint: cartFingerprint(cart), totalCents: totals.totalCents } });
    return { ok: true, confirmationKey, summary: cartSummary(runtime, cart), totalCents: totals.totalCents };
  }

  function placedText(order) {
    const lines = [`Pedido #${order.orderNumber} recebido! ✅`, '', ...order.items.map((item) => `${item.description} - ${runtime.formatMoney(item.totalCents)}`), ''];
    if (order.deliveryFeeCents) lines.push(`Taxa de entrega: ${runtime.formatMoney(order.deliveryFeeCents)}`);
    lines.push(`Total: ${runtime.formatMoney(order.totalCents)}`, `Pagamento: ${paymentLabel(runtime, order.payment, order.fulfillment)}`, fulfillmentLabel(runtime, order.fulfillment));
    if (order.payment.method === 'pix') lines.push('', `Chave Pix: ${runtime.payment.pixKey}`, runtime.payment.pixInstructions || '');
    lines.push('', 'Avisaremos por aqui quando o pedido mudar de status. Para acompanhar, use /meuspedidos.');
    return lines.filter((line, index, all) => !(line === '' && all[index - 1] === '')).join('\n').trim();
  }

  function staffText(order) {
    const contact = `${order.customerName || 'Cliente'} (${order.channel} ${order.externalId})`;
    return [
      `🍕 Novo pedido #${order.orderNumber}`,
      contact,
      '',
      ...order.items.map((item) => item.description),
      '',
      `Total: ${runtime.formatMoney(order.totalCents)} · ${paymentLabel(runtime, order.payment, order.fulfillment)}`,
      fulfillmentLabel(runtime, order.fulfillment),
      '',
      `Atualizar: /status ${order.orderNumber} preparo | saiu | pronto | entregue | cancelado`,
    ].join('\n');
  }

  // statuses: placed, no_pending, stale, missing, busy.
  async function confirm({ identity, confirmationKey = null, customerName }) {
    const session = await sessions.getSession(identity);
    const pending = pendingOrder(session);
    if (!pending) return { status: 'no_pending', reply: 'Não há pedido aguardando confirmação. Peça para revisar o pedido quando estiver pronto.' };
    const cart = normalizeCart(session.cart);
    if ((confirmationKey && confirmationKey !== pending.confirmationKey) || pending.fingerprint !== cartFingerprint(cart)) {
      return { status: 'stale', reply: 'O pedido mudou depois da revisão. Vou precisar revisar de novo antes de confirmar.' };
    }
    const missing = missingForCheckout(runtime, cart, now());
    if (missing.length) {
      await sessions.saveSession(identity, { ...session, pendingOrder: null });
      return { status: 'missing', reply: `Ainda não dá para fechar o pedido:\n- ${missing.join('\n- ')}` };
    }
    const lockKey = `${identity.businessId}:${pending.confirmationKey}`;
    if (confirming.has(lockKey)) return { status: 'busy', reply: 'Já estou registrando este pedido, um instante.' };
    confirming.add(lockKey);
    try {
      const totals = priceCart(runtime, cart);
      const { order, created } = await repository.create({
        businessId: identity.businessId,
        channel: identity.channel,
        externalId: identity.externalId,
        customerName: customerName || session.customerName || 'Cliente',
        items: totals.lines,
        subtotalCents: totals.subtotalCents,
        deliveryFeeCents: totals.deliveryFeeCents,
        totalCents: totals.totalCents,
        fulfillment: cart.fulfillment,
        payment: cart.payment,
        idempotencyKey: pending.confirmationKey,
      });
      const latest = await sessions.getSession(identity);
      await sessions.saveSession(identity, { ...latest, cart: emptyCart(), pendingOrder: null, lastOrderNumber: order.orderNumber });
      let staffError = null;
      if (created) {
        // O pedido já está gravado; se o aviso falhar, a equipe ainda o vê em /pedidos.
        try { await notifyStaff(staffText(order)); } catch (error) { staffError = error; }
      }
      return { status: 'placed', order, created, staffError, reply: placedText(order) };
    } finally {
      confirming.delete(lockKey);
    }
  }

  async function answerTyped({ identity, text, session, customerName }) {
    if (!pendingOrder(session) || !isExplicitConfirmation(text)) return null;
    return (await confirm({ identity, customerName })).reply;
  }

  async function updateStatus({ businessId, orderNumber, status }) {
    if (!ORDER_STATUSES.includes(status)) return { status: 'invalid' };
    const order = await repository.updateStatus(businessId, orderNumber, status);
    if (!order) return { status: 'not_found' };
    const message = CUSTOMER_STATUS_MESSAGES[status]?.(order.orderNumber);
    if (!message) return { status: 'updated', order, notified: false };
    try {
      await notifyCustomer(order, message);
      return { status: 'updated', order, notified: true };
    } catch (error) {
      return { status: 'updated', order, notified: false, error };
    }
  }

  function orderLine(order) {
    return `#${order.orderNumber} · ${STATUS_LABELS[order.status] || order.status} · ${runtime.formatMoney(order.totalCents)}`;
  }

  return Object.freeze({ review, confirm, answerTyped, updateStatus, placedText, staffText, orderLine, pendingOrder });
}
