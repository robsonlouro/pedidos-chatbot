// A mensagem inteira precisa ser uma confirmação: "sim mas prefiro às 15h"
// começa com "sim", mas não autoriza a ação proposta.
// Herdado do agente de agendamento, com frases de pedido ("pode mandar", "fecha").
const CONFIRMATION_PHRASES = [
  'sim', 's', 'confirmo', 'confirmar', 'confirmado', 'confirma', 'pode mandar', 'pode enviar', 'pode fechar', 'fecha', 'manda', 'pode pedir',
  'pode confirmar', 'pode sim', 'pode', 'esta certo', 'ta certo', 'tudo certo', 'certo', 'ok', 'okay',
  'pode ser', 'claro', 'claro que sim', 'com certeza', 'isso', 'isso mesmo', 'perfeito', 'fechado',
  'beleza', 'combinado',
];
// Cortesias aceitas junto da confirmação, nunca sozinhas.
const COURTESY_PHRASES = ['por favor', 'obrigado', 'obrigada'];

const phrasePattern = (phrases) => phrases.map((phrase) => phrase.replace(/ /g, '\\s+')).join('|');
const CONFIRMATION_PATTERN = new RegExp(
  `^(?:(?:${phrasePattern(COURTESY_PHRASES)})\\s+)*(?:${phrasePattern(CONFIRMATION_PHRASES)})` +
  `(?:\\s+(?:${phrasePattern([...CONFIRMATION_PHRASES, ...COURTESY_PHRASES])}))*$`,
);

function normalizeAnswer(text) {
  if (typeof text !== 'string') return null;
  // "Pode ser às 17?" ou "está certo?" são perguntas, não autorização.
  if (text.includes('?')) return null;
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    // Pontuação e emojis não mudam o sentido; letras e números continuam valendo.
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isExplicitConfirmation(text) {
  const value = normalizeAnswer(text);
  return value !== null && CONFIRMATION_PATTERN.test(value);
}

