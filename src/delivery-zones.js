// Sem importar business.js: ele cria o runtime padrão ao carregar e usa este módulo.
const normalizeText = (value) => String(value ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

// Taxa de entrega por bairro. A lista vem do banco (tabela delivery_zones) e, sem banco,
// do arquivo do negócio. Quem calcula a taxa é o código; o modelo só repassa o bairro.

const STOPWORDS = new Set(['do', 'da', 'de', 'dos', 'das', 'bairro']);
// Palavras comuns demais para sugerir bairro parecido ("Vila Matia" não deve sugerir toda Vila).
const GENERIC = new Set(['vila', 'morro', 'jardim', 'santa', 'santo', 'sao', 'rua', 'avenida']);

// "Morro da Nova Cintra" e "morro nova cintra" viram a mesma chave.
export function zoneKey(text) {
  return normalizeText(text)
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word && !STOPWORDS.has(word))
    .join(' ');
}

const containsWords = (haystack, needle) => ` ${haystack} `.includes(` ${needle} `);

export function validateZones(list) {
  const issues = [];
  if (!Array.isArray(list)) return ['A lista de bairros deve ser uma lista.'];
  const ids = new Set();
  const keys = new Map();
  list.forEach((zone, index) => {
    const label = `bairro ${index + 1}`;
    if (!zone || typeof zone !== 'object') { issues.push(`${label}: formato inválido.`); return; }
    if (typeof zone.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(zone.id)) issues.push(`${label}: id inválido.`);
    else if (ids.has(zone.id)) issues.push(`${label}: id repetido (${zone.id}).`);
    else ids.add(zone.id);
    if (typeof zone.name !== 'string' || !zone.name.trim()) issues.push(`${label}: nome obrigatório.`);
    if (!Number.isInteger(zone.feeCents) || zone.feeCents < 0) issues.push(`${label} (${zone.name}): taxa inválida.`);
    if (zone.aliases !== undefined && (!Array.isArray(zone.aliases) || zone.aliases.some((alias) => typeof alias !== 'string'))) {
      issues.push(`${label} (${zone.name}): apelidos devem ser textos.`);
    }
    for (const name of [zone.name, ...(zone.aliases || [])]) {
      const key = zoneKey(name);
      if (!key) continue;
      if (keys.has(key) && keys.get(key) !== zone.id) issues.push(`"${name}" aparece em dois bairros.`);
      keys.set(key, zone.id);
    }
  });
  return issues;
}

// Lista do arquivo do negócio: taxa em reais, como o resto da configuração.
export const zonesFromConfig = (zones = []) => zones.map((zone) => ({
  id: zone.id, name: zone.name, region: zone.region || null, aliases: zone.aliases || [], feeCents: Math.round(zone.fee * 100),
}));

export function createZoneBook(initial = []) {
  let zones = [];
  let entries = [];

  function replace(list) {
    const issues = validateZones(list);
    if (issues.length) throw new Error('Lista de bairros inválida:\n- ' + issues.join('\n- '));
    zones = list.map((zone) => Object.freeze({ ...zone, aliases: Object.freeze([...(zone.aliases || [])]) }));
    entries = zones.flatMap((zone) => [zone.name, ...zone.aliases].map((name) => ({ key: zoneKey(name), zone })))
      .filter((entry) => entry.key)
      .sort((a, b) => b.key.length - a.key.length);
  }

  // Nome exato, ou o nome mais longo contido no texto ("Rua X, 45 - Gonzaga" acha Gonzaga;
  // "morro do Saboó" acha Morro Saboó, não Saboó). Sem acerto, sugere bairros com palavras em comum.
  function find(text) {
    const key = zoneKey(text);
    if (!key) return { zone: null, suggestions: [] };
    const exact = entries.find((entry) => entry.key === key);
    if (exact) return { zone: exact.zone, suggestions: [] };
    const contained = entries.find((entry) => containsWords(key, entry.key));
    if (contained) return { zone: contained.zone, suggestions: [] };
    const words = key.split(' ').filter((word) => word.length >= 4);
    const suggestions = [...new Set(entries
      .filter((entry) => words.some((word) => entry.key.split(' ').some((part) => !GENERIC.has(part) && part.startsWith(word.slice(0, 3)))))
      .map((entry) => entry.zone.name))].slice(0, 5);
    return { zone: null, suggestions };
  }

  function feeRange() {
    if (!zones.length) return null;
    const fees = zones.map((zone) => zone.feeCents);
    return { minCents: Math.min(...fees), maxCents: Math.max(...fees) };
  }

  replace(initial);
  return Object.freeze({ replace, find, feeRange, list: () => zones, get size() { return zones.length; } });
}
