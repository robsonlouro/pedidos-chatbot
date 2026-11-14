import { normalizeText } from './business.js';

// Carrinho do cliente: funções puras sobre o estado salvo na sessão.
// O modelo de IA só escolhe itens; preço, total, taxa e validações ficam aqui.

export const MAX_QUANTITY = 20;
const MAX_NOTES = 140;

export function emptyCart() {
  return { lines: [], nextLineId: 1, fulfillment: null, payment: null };
}

export function normalizeCart(value) {
  if (!value || !Array.isArray(value.lines)) return emptyCart();
  return {
    lines: value.lines,
    nextLineId: Number.isInteger(value.nextLineId) ? value.nextLineId : value.lines.length + 1,
    fulfillment: value.fulfillment || null,
    payment: value.payment || null,
  };
}

const fail = (error) => ({ ok: false, error });

function cleanQuantity(value) {
  const quantity = value === undefined || value === null ? 1 : Number(value);
  return Number.isInteger(quantity) && quantity >= 1 && quantity <= MAX_QUANTITY ? quantity : null;
}

function cleanNotes(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  return String(value).trim().slice(0, MAX_NOTES);
}

function withLine(cart, line) {
  const id = `L${cart.nextLineId}`;
  const added = { id, ...line };
  return { cart: { ...cart, lines: [...cart.lines, added], nextLineId: cart.nextLineId + 1 }, line: added };
}

export function addPizza(runtime, value, { size, flavors, quantity, notes } = {}) {
  const cart = normalizeCart(value);
  const sizeEntry = runtime.findSize(size);
  if (!sizeEntry) return fail(`Tamanho não encontrado. Opções: ${runtime.sizes.map((entry) => entry.name).join(', ')}.`);
  const names = Array.isArray(flavors) ? flavors : [flavors];
  if (!names.length || names.some((name) => !String(name ?? '').trim())) return fail('Informe pelo menos um sabor.');
  const flavorIds = [];
  for (const name of names) {
    const item = runtime.findItemById(name) || runtime.findItem(name);
    if (!item || item.category !== 'pizza') return fail(`Sabor não encontrado no cardápio: ${name}.`);
    if (!flavorIds.includes(item.id)) flavorIds.push(item.id);
  }
  if (flavorIds.length > runtime.maxFlavors) return fail(`Cada pizza pode ter até ${runtime.maxFlavors} sabores.`);
  const amount = cleanQuantity(quantity);
  if (!amount) return fail(`A quantidade deve ser um número inteiro entre 1 e ${MAX_QUANTITY}.`);
  const { cart: next, line } = withLine(cart, { kind: 'pizza', size: sizeEntry.id, flavors: flavorIds, quantity: amount, notes: cleanNotes(notes) });
  return { ok: true, cart: next, line };
}

export function addItem(runtime, value, { product, quantity, notes } = {}) {
  const cart = normalizeCart(value);
  const item = runtime.findItemById(product) || runtime.findItem(product);
  if (!item) return fail(`Item não encontrado no cardápio: ${product}.`);
  if (item.category === 'pizza') return fail(`${item.name} é uma pizza: use adicionar_pizza com tamanho e sabores.`);
  const amount = cleanQuantity(quantity);
  if (!amount) return fail(`A quantidade deve ser um número inteiro entre 1 e ${MAX_QUANTITY}.`);
  const { cart: next, line } = withLine(cart, { kind: 'item', productId: item.id, quantity: amount, notes: cleanNotes(notes) });
  return { ok: true, cart: next, line };
}

export function removeLine(value, lineId) {
  const cart = normalizeCart(value);
  if (!cart.lines.some((line) => line.id === lineId)) return fail(`Item ${lineId} não está no carrinho.`);
  return { ok: true, cart: { ...cart, lines: cart.lines.filter((line) => line.id !== lineId) } };
}

export function setQuantity(value, lineId, quantity) {
  const cart = normalizeCart(value);
  if (!cart.lines.some((line) => line.id === lineId)) return fail(`Item ${lineId} não está no carrinho.`);
  if (Number(quantity) === 0) return removeLine(cart, lineId);
  const amount = cleanQuantity(quantity);
  if (!amount) return fail(`A quantidade deve ser um número inteiro entre 0 e ${MAX_QUANTITY}.`);
  return { ok: true, cart: { ...cart, lines: cart.lines.map((line) => (line.id === lineId ? { ...line, quantity: amount } : line)) } };
}

const FULFILLMENT_TYPES = { entrega: 'delivery', delivery: 'delivery', retirada: 'pickup', retirar: 'pickup', pickup: 'pickup', balcao: 'pickup' };

export function setFulfillment(runtime, value, { type, address, reference } = {}) {
  const cart = normalizeCart(value);
  const kind = FULFILLMENT_TYPES[normalizeText(type)];
  if (!kind) return fail('Escolha entrega ou retirada.');
  if (!runtime.fulfillment[kind].enabled) return fail(kind === 'delivery' ? 'Esta pizzaria não faz entrega.' : 'Esta pizzaria não aceita retirada.');
  if (kind === 'pickup') return { ok: true, cart: { ...cart, fulfillment: { type: 'pickup' } } };
  const street = String(address ?? '').trim();
  if (street.length < 8) return fail('Para entrega, informe o endereço completo (rua, número e bairro).');
  const fulfillment = { type: 'delivery', address: street.slice(0, 200) };
  const note = cleanNotes(reference);
  if (note) fulfillment.reference = note;
  return { ok: true, cart: { ...cart, fulfillment } };
}

const PAYMENT_ALIASES = { dinheiro: 'dinheiro', especie: 'dinheiro', cartao: 'cartao', credito: 'cartao', debito: 'cartao', maquininha: 'cartao', pix: 'pix' };

export function setPayment(runtime, value, { method, changeFor } = {}) {
  const cart = normalizeCart(value);
  const chosen = PAYMENT_ALIASES[normalizeText(method)];
  if (!chosen || !runtime.payment.methods.includes(chosen)) {
    return fail(`Forma de pagamento indisponível. Opções: ${runtime.payment.methods.join(', ')}.`);
  }
  const payment = { method: chosen };
  if (chosen === 'dinheiro' && changeFor !== undefined && changeFor !== null && changeFor !== '') {
    const reais = Number(String(changeFor).replace(',', '.'));
    if (!Number.isFinite(reais) || reais < 0) return fail('Informe o valor para troco em reais, por exemplo 100.');
    // 0 vale como "sem troco" (valor exato), igual a não informar.
    if (reais > 0) payment.changeForCents = Math.round(reais * 100);
  }
  return { ok: true, cart: { ...cart, payment } };
}

export function describeLine(runtime, line) {
  const notes = line.notes ? ` (${line.notes})` : '';
  if (line.kind === 'pizza') {
    const size = runtime.sizes.find((entry) => entry.id === line.size)?.name || line.size;
    const names = line.flavors.map((id) => runtime.findItemById(id)?.name || id);
    const flavors = names.length === 1 ? names[0] : names.map((name) => `meia ${name}`).join(' / ');
    return `${line.quantity}x Pizza ${size} - ${flavors}${notes}`;
  }
  return `${line.quantity}x ${runtime.findItemById(line.productId)?.name || line.productId}${notes}`;
}

export function priceCart(runtime, value) {
  const cart = normalizeCart(value);
  const lines = cart.lines.map((line) => {
    const unitCents = line.kind === 'pizza' ? runtime.pizzaUnitCents(line.size, line.flavors) : runtime.itemUnitCents(line.productId);
    if (unitCents === null) throw new Error(`Item ${line.id} não existe mais no cardápio.`);
    return { id: line.id, description: describeLine(runtime, line), quantity: line.quantity, unitCents, totalCents: unitCents * line.quantity };
  });
  const subtotalCents = lines.reduce((sum, line) => sum + line.totalCents, 0);
  const deliveryFeeCents = cart.fulfillment?.type === 'delivery' ? runtime.deliveryFeeCents() : 0;
  return { lines, subtotalCents, deliveryFeeCents, totalCents: subtotalCents + deliveryFeeCents };
}

// O que ainda falta para fechar o pedido, em linguagem que o modelo repassa ao cliente.
export function missingForCheckout(runtime, value, now) {
  const cart = normalizeCart(value);
  const missing = [];
  if (!runtime.isOpen(now)) missing.push(runtime.business.messages.closed);
  if (!cart.lines.length) {
    missing.push('O carrinho está vazio.');
    return missing;
  }
  let totals;
  try {
    totals = priceCart(runtime, cart);
  } catch (error) {
    missing.push(`${error.message} Remova o item e escolha outro.`);
    return missing;
  }
  if (totals.subtotalCents < runtime.minimumOrderCents()) {
    missing.push(`O pedido mínimo é ${runtime.formatMoney(runtime.minimumOrderCents())} (sem a taxa de entrega).`);
  }
  if (!cart.fulfillment) missing.push('Falta escolher entrega ou retirada.');
  if (!cart.payment) missing.push('Falta escolher a forma de pagamento.');
  if (cart.payment?.changeForCents !== undefined && cart.payment.changeForCents < totals.totalCents) {
    missing.push(`O troco precisa ser para um valor maior que o total (${runtime.formatMoney(totals.totalCents)}).`);
  }
  return missing;
}

const PAYMENT_LABELS = { dinheiro: 'Dinheiro na entrega', cartao: 'Cartão na entrega', pix: 'Pix' };

export function paymentLabel(runtime, payment) {
  if (!payment) return 'a definir';
  const label = payment.method === 'dinheiro' && payment.changeForCents
    ? `${PAYMENT_LABELS.dinheiro} (troco para ${runtime.formatMoney(payment.changeForCents)})`
    : PAYMENT_LABELS[payment.method];
  return label;
}

export function fulfillmentLabel(runtime, fulfillment) {
  if (!fulfillment) return 'a definir';
  if (fulfillment.type === 'pickup') return `Retirada no balcão (${runtime.fulfillment.pickup.address}), em cerca de ${runtime.fulfillment.pickup.estimate}`;
  const reference = fulfillment.reference ? ` - ${fulfillment.reference}` : '';
  return `Entrega em ${fulfillment.address}${reference} (cerca de ${runtime.fulfillment.delivery.estimate})`;
}

export function cartSummary(runtime, value) {
  const cart = normalizeCart(value);
  const totals = priceCart(runtime, cart);
  const lines = totals.lines.map((line) => `${line.description} - ${runtime.formatMoney(line.totalCents)}`);
  const fee = cart.fulfillment?.type === 'delivery' ? [`Taxa de entrega: ${runtime.formatMoney(totals.deliveryFeeCents)}`] : [];
  return [
    ...lines,
    '',
    `Subtotal: ${runtime.formatMoney(totals.subtotalCents)}`,
    ...fee,
    `Total: ${runtime.formatMoney(totals.totalCents)}`,
    '',
    fulfillmentLabel(runtime, cart.fulfillment),
    `Pagamento: ${paymentLabel(runtime, cart.payment)}`,
  ].join('\n');
}

// Impressão digital do carrinho: a confirmação só vale para o carrinho revisado.
export function cartFingerprint(value) {
  const cart = normalizeCart(value);
  return JSON.stringify({ lines: cart.lines, fulfillment: cart.fulfillment, payment: cart.payment });
}
