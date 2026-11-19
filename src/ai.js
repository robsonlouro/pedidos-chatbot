import OpenAI from 'openai';
import { DateTime } from 'luxon';
import { config } from './config.js';
import { addItem, addPizza, cartFingerprint, cartSummary, findDeliveryZone, normalizeCart, setFulfillment, setPayment, setQuantity } from './cart.js';
import { appendTurn, sanitizeHistory } from './conversation-history.js';
import { safeError } from './log-safety.js';
import { officeBusy, officeUsage } from './office-telemetry.js';
import { plainText } from './plain-text.js';
import { STATUS_LABELS } from './order-service.js';

// O bot só fala quando a pessoa escreve: "um momento" deixa o cliente esperando
// uma mensagem que nunca chega (lição do agente de agendamento, 12/11/2026).
export const TOOL_FAILURE_MESSAGE = 'Falha técnica. Peça desculpas e peça para a pessoa tentar de novo em alguns minutos. Não diga "um momento" nem que vai tentar de novo: você só volta a falar quando a pessoa escrever.';
export const REVIEW_MESSAGE = 'Nada foi pedido ainda. Mostre este resumo e pergunte se a pessoa confirma. A mensagem vai com os botões "Confirmar pedido" e "Alterar"; ela também pode responder "sim" por escrito. Não diga que o pedido foi feito, enviado ou confirmado.';

// Texto do modelo pedindo confirmação. Sem revisão não há botões nem "sim" válido, então esse
// texto nunca chega ao cliente: o código revisa ou diz o que falta (incidente de 14/11, 11:27).
const ASKS_CONFIRMATION = /confirmar (o )?pedido|responda\s+"?sim|confere\?|(posso|deseja|quer|pode) confirmar|confirma o pedido/i;
export const MISSING_PREFIX = 'Ainda falta para fechar o pedido:';

// Rodapé do resumo oficial. O texto do modelo não acompanha os botões: na primeira
// conversa real (14/11/2026) ele escreveu um resumo com 1 pizza enquanto o carrinho tinha 2.
export const REVIEW_FOOTER = 'Confere? Toque em "Confirmar pedido" ou responda "sim". Para mudar algo, toque em "Alterar" ou me diga o que trocar.';
export const DUPLICATE_MESSAGE = 'Este item já foi adicionado nesta mesma mensagem; nada mudou. Não adicione de novo. Se a pessoa quiser mais de um, use alterar_quantidade.';

// Um pedido completo numa mensagem pede até 5 ferramentas em sequência; sobra folga.
const MAX_ROUNDS = 8;

export function createTools(runtime) {
  const sizeIds = runtime.sizes.map((size) => size.id);
  const fn = (name, description, properties = {}, required = []) => ({
    type: 'function',
    function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
  });
  return [
    fn('ver_cardapio', 'Lista itens e preços do cardápio. Use antes de afirmar preços ou sabores.', {
      categoria: { type: 'string', enum: ['pizza', 'bebida', 'sobremesa'] },
    }),
    fn('adicionar_pizza', 'Adiciona pizza ao carrinho. Um sabor, ou dois para meia a meia (cobra o sabor mais caro).', {
      tamanho: { type: 'string', enum: sizeIds },
      sabores: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: runtime.maxFlavors, description: 'IDs ou nomes dos sabores do cardápio.' },
      quantidade: { type: 'integer', minimum: 1, maximum: 20 },
      observacao: { type: 'string', description: 'Pedido especial do cliente, como "sem cebola".' },
    }, ['tamanho', 'sabores']),
    fn('adicionar_item', 'Adiciona bebida ou sobremesa ao carrinho.', {
      produto: { type: 'string', description: 'ID ou nome do item do cardápio.' },
      quantidade: { type: 'integer', minimum: 1, maximum: 20 },
      observacao: { type: 'string' },
    }, ['produto']),
    fn('alterar_quantidade', 'Muda a quantidade de um item do carrinho; 0 remove.', {
      item_id: { type: 'string', description: 'ID da linha do carrinho, como L1.' },
      quantidade: { type: 'integer', minimum: 0, maximum: 20 },
    }, ['item_id', 'quantidade']),
    fn('ver_carrinho', 'Mostra itens, valores e total atuais do carrinho.'),
    fn('definir_entrega', 'Define entrega (com endereço e bairro) ou retirada no balcão. A taxa de entrega depende do bairro e é calculada pelo sistema.', {
      tipo: { type: 'string', enum: ['entrega', 'retirada'] },
      endereco: { type: 'string', description: 'Rua e número, exatamente como o cliente disse.' },
      bairro: { type: 'string', description: 'Bairro da entrega, como o cliente disse (ex.: Gonzaga, Morro da Nova Cintra).' },
      referencia: { type: 'string', description: 'Complemento ou ponto de referência.' },
    }, ['tipo']),
    fn('consultar_taxa_entrega', 'Informa se entregamos num bairro e qual a taxa, sem mudar o pedido.', {
      bairro: { type: 'string' },
    }, ['bairro']),
    fn('definir_pagamento', 'Define a forma de pagamento.', {
      forma: { type: 'string', enum: runtime.payment.methods },
      troco_para: { type: 'number', description: 'Só para dinheiro: valor da nota para o troco, em reais. Omita (ou use 0) se a pessoa não precisa de troco.' },
    }, ['forma']),
    fn('revisar_pedido', 'Valida o carrinho e prepara o resumo para o cliente confirmar. Não faz o pedido.'),
    fn('consultar_meus_pedidos', 'Lista os últimos pedidos do cliente com o status.'),
  ];
}

function menuText(runtime, category) {
  const items = runtime.items.filter((item) => !category || item.category === category);
  return items.map((item) => {
    const price = item.category === 'pizza'
      ? runtime.sizes.map((size) => `${size.name} ${runtime.formatMoney(Math.round(item.prices[size.id] * 100))}`).join(', ')
      : runtime.formatMoney(Math.round(item.price * 100));
    const description = item.description ? ` (${item.description})` : '';
    return `${item.id} | ${item.name}${description}: ${price}`;
  }).join('\n');
}

async function updateCart(business, sessions, identity, change) {
  const session = await sessions.getSession(identity);
  const result = change(normalizeCart(session.cart));
  if (!result.ok) return { ok: false, message: result.error };
  // Qualquer mudança derruba uma revisão anterior: o "sim" passa a não valer até nova revisão.
  await sessions.saveSession(identity, { ...session, cart: result.cart, pendingOrder: null });
  return { ok: true, carrinho: cartSummary(business, result.cart) };
}

const CART_TOOLS = new Set(['adicionar_pizza', 'adicionar_item', 'alterar_quantidade', 'definir_entrega', 'definir_pagamento']);
const ADD_TOOLS = new Set(['adicionar_pizza', 'adicionar_item']);

async function executeTool(name, args, context) {
  const { identity, sessions, effects } = context;
  // O modelo às vezes repete a mesma inclusão na mesma mensagem e dobra o carrinho.
  const addKey = ADD_TOOLS.has(name) ? `${name}:${JSON.stringify(args)}` : null;
  if (addKey && effects.added?.has(addKey)) {
    const cart = normalizeCart((await sessions.getSession(identity)).cart);
    return { ok: true, duplicate: true, message: DUPLICATE_MESSAGE, carrinho: cartSummary(context.runtime, cart) };
  }
  const result = await runTool(name, args, context);
  if (CART_TOOLS.has(name) && result.ok) {
    // Mudar o carrinho depois de revisar, no mesmo turno, tira os botões da revisão antiga.
    delete effects.review;
    effects.cartChanged = true;
    if (addKey) (effects.added ||= new Set()).add(addKey);
  }
  return result;
}

async function runTool(name, args, { identity, runtime: business, sessions, orderService, repository, effects }) {
  switch (name) {
    case 'ver_cardapio':
      return { ok: true, cardapio: menuText(business, args.categoria) };
    case 'adicionar_pizza':
      return updateCart(business, sessions, identity, (cart) => addPizza(business, cart, { size: args.tamanho, flavors: args.sabores, quantity: args.quantidade, notes: args.observacao }));
    case 'adicionar_item':
      return updateCart(business, sessions, identity, (cart) => addItem(business, cart, { product: args.produto, quantity: args.quantidade, notes: args.observacao }));
    case 'alterar_quantidade':
      return updateCart(business, sessions, identity, (cart) => setQuantity(cart, args.item_id, args.quantidade));
    case 'definir_entrega':
      return updateCart(business, sessions, identity, (cart) => setFulfillment(business, cart, { type: args.tipo, address: args.endereco, neighborhood: args.bairro, reference: args.referencia }));
    case 'consultar_taxa_entrega': {
      if (!business.usesZones()) return { ok: true, taxa: business.formatMoney(business.deliveryFeeCents()), observacao: 'taxa única para toda a área de entrega' };
      const found = findDeliveryZone(business, args.bairro);
      return found.ok ? { ok: true, bairro: found.zone.name, taxa: business.formatMoney(found.zone.feeCents) } : { ok: false, message: found.error };
    }
    case 'definir_pagamento':
      return updateCart(business, sessions, identity, (cart) => setPayment(business, cart, { method: args.forma, changeFor: args.troco_para }));
    case 'ver_carrinho': {
      const cart = normalizeCart((await sessions.getSession(identity)).cart);
      if (!cart.lines.length) return { ok: true, carrinho: 'vazio' };
      return { ok: true, itens: cart.lines.map((line) => ({ item_id: line.id })), carrinho: cartSummary(business, cart) };
    }
    case 'revisar_pedido': {
      const review = await orderService.review(identity);
      if (!review.ok) return { ok: false, falta: review.missing, message: 'Explique o que falta e ajude a completar. Nada foi pedido.' };
      effects.review = { confirmationKey: review.confirmationKey, summary: review.summary };
      effects.cartChanged = false;
      return { ok: true, resumo: review.summary, message: REVIEW_MESSAGE };
    }
    case 'consultar_meus_pedidos': {
      const orders = await repository.listByCustomer(identity, 5);
      if (!orders.length) return { ok: true, pedidos: [], message: 'A pessoa ainda não tem pedidos.' };
      return { ok: true, pedidos: orders.map((order) => ({ numero: order.orderNumber, status: STATUS_LABELS[order.status] || order.status, total: business.formatMoney(order.totalCents) })) };
    }
    default:
      return { ok: false, message: 'Ferramenta desconhecida.' };
  }
}

function systemPrompt(business, session, now) {
  const { fulfillment, payment } = business;
  const cart = normalizeCart(session.cart);
  let cartState = 'vazio';
  if (cart.lines.length) {
    try { cartState = cartSummary(business, cart); } catch { cartState = 'contém item que saiu do cardápio; peça para remover'; }
  }
  const range = business.zones.feeRange();
  const fee = range
    ? `taxa conforme o bairro, de ${business.formatMoney(range.minCents)} a ${business.formatMoney(range.maxCents)}; só entregamos nos bairros cadastrados, então pergunte o bairro`
    : `taxa ${business.formatMoney(business.deliveryFeeCents())}`;
  const options = [
    fulfillment.delivery.enabled ? `entrega (${fee}; ${fulfillment.delivery.estimate})` : null,
    fulfillment.pickup.enabled ? `retirada em ${fulfillment.pickup.address} (${fulfillment.pickup.estimate})` : null,
  ].filter(Boolean).join('; ');
  return `Você é ${business.business.assistant.persona} da ${business.business.displayName}. Responda em português do Brasil, em texto simples (sem Markdown), com frases curtas.

Agora: ${now.setZone(business.timezone).setLocale('pt-BR').toFormat("cccc, dd/LL/yyyy HH:mm")}. ${business.isOpen(now) ? 'A pizzaria está aberta.' : business.business.messages.closed}

Cardápio (id | nome: preço):
${menuText(business)}

Entrega ou retirada: ${options}. Pedido mínimo: ${business.formatMoney(business.minimumOrderCents())} sem a taxa. Pagamento: ${payment.methods.join(', ')} (dinheiro e cartão na entrega ou retirada; Pix com chave enviada depois da confirmação).

Instruções da casa:
${business.business.assistant.instructions.map((line) => `- ${line}`).join('\n')}

Regras do sistema:
- Use as ferramentas para mexer no carrinho; nunca calcule preços ou totais de cabeça.
- Antes de fechar, chame revisar_pedido. Ela não faz o pedido: o pedido só é registrado quando a pessoa toca em "Confirmar pedido" ou responde "sim" à revisão, e quem responde nesse momento é o sistema, não você.
- Nunca diga que o pedido foi feito, enviado à cozinha ou confirmado.
- Não escreva você mesmo o resumo do pedido nem pergunte se a pessoa confirma: depois de revisar_pedido, o sistema mostra o resumo oficial com os botões.
- Só diga que algo mudou no pedido (itens, entrega, pagamento) depois que a ferramenta correspondente der ok nesta mensagem.
- Não repita uma ferramenta que já deu ok nesta mensagem; cada chamada de adicionar soma itens ao carrinho.
- Se a pessoa mudar algo depois da revisão, ajuste o carrinho e revise de novo.
- Você só fala quando a pessoa escreve: nunca diga "um momento", "vou verificar" ou "vou adicionar". Se já tem o que precisa, chame as ferramentas agora, nesta mesma resposta, em vez de anunciar que vai fazer. Se uma ferramenta falhar, peça desculpas e peça para tentar de novo em alguns minutos.
- Taxa de entrega: nunca diga um valor de cabeça; use consultar_taxa_entrega ou definir_entrega. Se o bairro não for encontrado, repasse as sugestões ou diga que não entregamos lá.
- Para falar com uma pessoa da equipe, oriente a enviar /humano.

Carrinho atual:
${cartState}`;
}

export async function answerWithAI({ identity, text, customerName, session, runtime: business, sessions, orderService, repository, modelClient = null, effects = {}, now = DateTime.now() }) {
  if (!modelClient && !config.openaiApiKey) throw new Error('OPENAI_API_KEY não configurada.');
  const client = modelClient || new OpenAI({ apiKey: config.openaiApiKey });
  const history = sanitizeHistory(session.history);
  const tools = createTools(business);
  const messages = [{ role: 'system', content: systemPrompt(business, session, now) }, ...history, { role: 'user', content: text }];

  // Com o pedido completo, a resposta é o resumo oficial, calculado pelo código, e os botões
  // confirmam exatamente o que foi mostrado. Se o carrinho mudou e o modelo não revisou, o código revisa.
  async function finalReply(modelReply) {
    const asksConfirmation = ASKS_CONFIRMATION.test(modelReply);
    let missing = null;
    if (asksConfirmation && !effects.cartChanged && !effects.review) {
      // Revisão de uma mensagem anterior ainda válida: mostra de novo com a mesma chave,
      // para os botões antigos continuarem valendo.
      const latest = await sessions.getSession(identity);
      const cart = normalizeCart(latest.cart);
      const pending = latest.pendingOrder;
      if (pending?.confirmationKey && pending.fingerprint === cartFingerprint(cart)) {
        effects.review = { confirmationKey: pending.confirmationKey, summary: cartSummary(business, cart) };
      }
    }
    if ((effects.cartChanged || asksConfirmation) && !effects.review) {
      const review = await orderService.review(identity);
      if (review.ok) effects.review = { confirmationKey: review.confirmationKey, summary: review.summary };
      else missing = review.missing;
    }
    if (effects.review) return `${effects.review.summary}\n\n${REVIEW_FOOTER}`;
    // O modelo pediu confirmação de um pedido que ainda não fecha: diz o que falta, sem botões.
    if (asksConfirmation && missing?.length) return `${MISSING_PREFIX}\n- ${missing.join('\n- ')}`;
    return modelReply;
  }

  async function saveTurn(reply) {
    const latest = await sessions.getSession(identity);
    await sessions.saveSession(identity, { ...latest, customerName: customerName || latest.customerName, history: appendTurn(history, { user: text, assistant: reply }) });
  }

  officeBusy();
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const response = await client.chat.completions.create({ model: config.openaiModel, messages, tools, tool_choice: 'auto', temperature: 0.2, max_tokens: 450 });
    officeUsage(config.openaiModel, response.usage);
    const message = response.choices[0].message;
    messages.push(message);
    if (!message.tool_calls?.length) {
      const reply = await finalReply(plainText(message.content) || 'O que você gostaria de pedir?');
      await saveTurn(reply);
      return reply;
    }
    for (const call of message.tool_calls) {
      let args;
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { args = {}; }
      let result;
      try {
        result = await executeTool(call.function.name, args, { identity, runtime: business, sessions, orderService, repository, effects });
      } catch (error) {
        console.error(`Falha na ferramenta ${call.function.name}:`, safeError(error));
        result = { ok: false, systemFailure: true, message: TOOL_FAILURE_MESSAGE };
      }
      // Só nome e resultado; sem argumentos, que podem ter endereço.
      console.log(`Ferramenta ${call.function.name}: ${result.duplicate ? 'repetida, ignorada' : result.ok ? 'ok' : `falhou (${result.falta ? 'falta: ' + result.falta.length + ' item(ns)' : result.message})`}`);
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  const reply = 'Desculpe, me enrolei aqui. Pode repetir o que você gostaria?';
  await saveTurn(reply);
  return reply;
}

