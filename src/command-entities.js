// Comando colado em formato de código (por exemplo, copiado de uma instrução) chega ao bot sem a
// marca `bot_command` do Telegram, e o grammY ignora em silêncio. Aqui a marca é recolocada quando
// o texto começa com "/comando". Livro 6.13.
const COMMAND = /^\/[A-Za-z0-9_]{1,32}(?:@[A-Za-z0-9_]{1,64})?(?=\s|$)/;

export function ensureCommandEntity(message) {
  const text = message?.text;
  if (typeof text !== 'string') return message;
  const match = COMMAND.exec(text);
  if (!match) return message;
  const entities = Array.isArray(message.entities) ? message.entities : [];
  if (entities.some((entity) => entity.type === 'bot_command' && entity.offset === 0)) return message;
  message.entities = [{ type: 'bot_command', offset: 0, length: match[0].length }, ...entities];
  return message;
}

export const restoreCommandEntities = () => (ctx, next) => {
  ensureCommandEntity(ctx.message);
  return next();
};
