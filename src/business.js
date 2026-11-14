import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DateTime } from 'luxon';
import { createZoneBook, validateZones, zonesFromConfig } from './delivery-zones.js';

// Configuração do negócio: cardápio, horários, entrega e pagamento.
// Todo preço vira centavos aqui; nenhum cálculo de dinheiro usa ponto flutuante depois disso.

const CATEGORIES = ['pizza', 'bebida', 'sobremesa'];
const PAYMENT_METHODS = ['dinheiro', 'cartao', 'pix'];
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim().length > 0;
const isMoney = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && Math.abs(Math.round(value * 100) - value * 100) < 1e-6;

export const normalizeText = (value) => String(value ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

export function validateBusinessConfig(value) {
  const issues = [];
  if (!isRecord(value)) return ['A configuração do negócio deve ser um objeto.'];
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.id || '')) issues.push('id deve usar letras minúsculas, números e hífens.');
  if (!Number.isInteger(value.version) || value.version < 1) issues.push('version deve ser um inteiro maior que zero.');
  for (const key of ['displayName', 'locale', 'currency', 'timezone']) {
    if (!isText(value[key])) issues.push(`${key} deve ser um texto não vazio.`);
  }
  if (isText(value.timezone) && !DateTime.now().setZone(value.timezone).isValid) issues.push('timezone não é um fuso horário reconhecido.');

  if (!isRecord(value.assistant) || !isText(value.assistant.persona) ||
      !Array.isArray(value.assistant.instructions) || !value.assistant.instructions.every(isText)) {
    issues.push('assistant precisa de persona e de instructions com textos não vazios.');
  }

  const hours = value.hours;
  if (!isRecord(hours) || !TIME.test(hours.openingTime || '') || !TIME.test(hours.closingTime || '')) {
    issues.push('hours.openingTime e hours.closingTime devem usar HH:mm.');
  }
  if (!Array.isArray(hours?.closedWeekdays) || hours.closedWeekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
    issues.push('hours.closedWeekdays deve conter dias da semana entre 1 (segunda) e 7 (domingo).');
  }

  const menu = value.menu;
  const sizeIds = new Set();
  if (!isRecord(menu) || !Array.isArray(menu.pizzaSizes) || menu.pizzaSizes.length === 0) {
    issues.push('menu.pizzaSizes deve ter ao menos um tamanho.');
  } else {
    for (const [index, size] of menu.pizzaSizes.entries()) {
      if (!isText(size?.id) || !isText(size?.name)) issues.push(`menu.pizzaSizes[${index}] precisa de id e name.`);
      else if (sizeIds.has(size.id)) issues.push(`menu.pizzaSizes[${index}].id está duplicado.`);
      else sizeIds.add(size.id);
    }
  }
  if (!Number.isInteger(menu?.maxFlavorsPerPizza) || menu.maxFlavorsPerPizza < 1 || menu.maxFlavorsPerPizza > 4) {
    issues.push('menu.maxFlavorsPerPizza deve ser um inteiro entre 1 e 4.');
  }
  const itemIds = new Set();
  if (!Array.isArray(menu?.items) || menu.items.length === 0) {
    issues.push('menu.items deve ter ao menos um item.');
  } else {
    for (const [index, item] of menu.items.entries()) {
      const path = `menu.items[${index}]`;
      if (!isText(item?.id) || !isText(item?.name)) { issues.push(`${path} precisa de id e name.`); continue; }
      if (itemIds.has(item.id)) issues.push(`${path}.id está duplicado.`);
      itemIds.add(item.id);
      if (!CATEGORIES.includes(item.category)) issues.push(`${path}.category deve ser ${CATEGORIES.join(', ')}.`);
      if (item.category === 'pizza') {
        if (!isRecord(item.prices) || [...sizeIds].some((size) => !isMoney(item.prices[size]))) {
          issues.push(`${path}.prices precisa de um preço em reais para cada tamanho.`);
        }
      } else if (!isMoney(item.price)) {
        issues.push(`${path}.price deve ser um valor em reais com até dois decimais.`);
      }
      if (item.aliases !== undefined && (!Array.isArray(item.aliases) || !item.aliases.every(isText))) {
        issues.push(`${path}.aliases deve conter apenas textos.`);
      }
    }
  }

  const fulfillment = value.fulfillment;
  if (!isRecord(fulfillment) || !isRecord(fulfillment.delivery) || !isRecord(fulfillment.pickup)) {
    issues.push('fulfillment precisa de delivery e pickup.');
  } else {
    if (!fulfillment.delivery.enabled && !fulfillment.pickup.enabled) issues.push('Habilite entrega, retirada ou as duas.');
    const zones = fulfillment.delivery.zones;
    if (zones !== undefined) {
      if (!Array.isArray(zones) || zones.some((zone) => !isRecord(zone) || !isMoney(zone.fee))) issues.push('fulfillment.delivery.zones: cada bairro precisa de taxa (fee) em reais.');
      else issues.push(...validateZones(zonesFromConfig(zones)).map((issue) => `fulfillment.delivery.zones: ${issue}`));
    }
    // Com bairros, a taxa vem de cada bairro; sem eles, vale a taxa fixa.
    if (fulfillment.delivery.enabled && zones === undefined && !isMoney(fulfillment.delivery.fee)) issues.push('fulfillment.delivery.fee deve ser um valor em reais.');
    if (fulfillment.pickup.enabled && !isText(fulfillment.pickup.address)) issues.push('fulfillment.pickup.address é obrigatório com retirada.');
    if (!isMoney(fulfillment.minimumOrder ?? 0)) issues.push('fulfillment.minimumOrder deve ser um valor em reais.');
  }

  const payment = value.payment;
  if (!isRecord(payment) || !Array.isArray(payment.methods) || payment.methods.length === 0 ||
      payment.methods.some((method) => !PAYMENT_METHODS.includes(method))) {
    issues.push(`payment.methods deve conter ${PAYMENT_METHODS.join(', ')}.`);
  } else if (payment.methods.includes('pix') && !isText(payment.pixKey)) {
    issues.push('payment.pixKey é obrigatório quando o Pix está habilitado.');
  }
  if (!isRecord(value.messages) || !isText(value.messages.closed)) issues.push('messages.closed deve ser um texto não vazio.');
  return issues;
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

export const toCents = (reais) => Math.round(reais * 100);

export function createBusinessRuntime(definition) {
  const issues = validateBusinessConfig(definition);
  if (issues.length) throw new Error('Configuração do negócio inválida:\n- ' + issues.join('\n- '));
  const business = deepFreeze(structuredClone(definition));
  const { menu, hours, fulfillment, payment } = business;

  const matchByAlias = (text, entries) => {
    const value = normalizeText(text);
    if (!value) return null;
    const exact = entries.find((entry) => normalizeText(entry.id) === value || normalizeText(entry.name) === value);
    if (exact) return exact;
    return entries
      .map((entry) => ({ entry, length: Math.max(0, ...(entry.aliases || []).map(normalizeText).filter((alias) => value.includes(alias)).map((alias) => alias.length)) }))
      .filter((candidate) => candidate.length > 0)
      .sort((a, b) => b.length - a.length)[0]?.entry || null;
  };

  const zones = createZoneBook(zonesFromConfig(fulfillment.delivery.zones));
  const money = new Intl.NumberFormat(business.locale, { style: 'currency', currency: business.currency });

  function minutesOf(time) {
    const [hour, minute] = time.split(':').map(Number);
    return hour * 60 + minute;
  }

  // Aceita horário que atravessa a meia-noite (ex.: 18:00 às 01:00).
  // Abertura igual ao fechamento (ex.: 00:00 às 00:00) significa aberto 24 horas.
  function isOpen(now = DateTime.now()) {
    const local = now.setZone(business.timezone);
    const minute = local.hour * 60 + local.minute;
    const open = minutesOf(hours.openingTime);
    const close = minutesOf(hours.closingTime);
    if (open === close) return !hours.closedWeekdays.includes(local.weekday);
    if (open < close) return !hours.closedWeekdays.includes(local.weekday) && minute >= open && minute < close;
    if (minute >= open) return !hours.closedWeekdays.includes(local.weekday);
    const yesterday = local.minus({ days: 1 }).weekday;
    return minute < close && !hours.closedWeekdays.includes(yesterday);
  }

  return Object.freeze({
    business,
    businessId: business.id,
    configVersion: business.version,
    timezone: business.timezone,
    sizes: menu.pizzaSizes,
    items: menu.items,
    maxFlavors: menu.maxFlavorsPerPizza,
    fulfillment,
    payment,
    findItemById: (id) => menu.items.find((item) => item.id === id) || null,
    findItem: (text) => matchByAlias(text, menu.items),
    findSize: (text) => matchByAlias(text, menu.pizzaSizes),
    // Meia a meia cobra o sabor mais caro, regra comum nas pizzarias.
    pizzaUnitCents(sizeId, flavorIds) {
      const prices = flavorIds.map((id) => menu.items.find((item) => item.id === id && item.category === 'pizza')?.prices?.[sizeId]);
      if (!prices.length || prices.some((price) => price === undefined)) return null;
      return Math.max(...prices.map(toCents));
    },
    itemUnitCents(itemId) {
      const item = menu.items.find((entry) => entry.id === itemId && entry.category !== 'pizza');
      return item ? toCents(item.price) : null;
    },
    // Taxa fixa, usada só quando o negócio não tem lista de bairros.
    deliveryFeeCents: () => (fulfillment.delivery.enabled && fulfillment.delivery.fee !== undefined ? toCents(fulfillment.delivery.fee) : 0),
    // Bairros atendidos. Começa com a lista do arquivo; o servidor troca pela do banco (index.js).
    zones,
    usesZones: () => zones.size > 0,
    minimumOrderCents: () => toCents(fulfillment.minimumOrder ?? 0),
    formatMoney: (cents) => money.format(cents / 100),
    isOpen,
  });
}

export function loadBusinessRuntime(filePath) {
  let definition;
  try {
    definition = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Não foi possível ler a configuração do negócio: ${error.message}`, { cause: error });
  }
  return createBusinessRuntime(definition);
}

export const DEFAULT_CONFIG_PATH = fileURLToPath(new URL('../businesses/pizzaria-bella.v1.json', import.meta.url));
export const defaultBusinessRuntime = loadBusinessRuntime(process.env.BUSINESS_CONFIG_PATH || DEFAULT_CONFIG_PATH);
