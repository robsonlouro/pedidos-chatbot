// Erros do grammY carregam o payload da chamada (texto de clientes, chat IDs e o
// secret_token do setWebhook); BotError carrega a atualização inteira. Nos logs,
// registre somente campos que descrevem a falha.
const SAFE_FIELDS = ['name', 'message', 'method', 'error_code', 'description', 'status', 'code', 'type'];

// Erros de rede trazem a URL da chamada, e a URL da API do Telegram contém o token do bot
// (api.telegram.org/bot<token>/setWebhook). Incidente de 14/11/2026: um ETIMEDOUT no
// setWebhook gravou o token no log do Render. Todo texto registrado passa por aqui.
const TELEGRAM_TOKEN = /bot\d+:[A-Za-z0-9_-]+/g;
export const redactSecrets = (text) => text.replace(TELEGRAM_TOKEN, 'bot<token>');

export function safeError(error, depth = 0) {
  if (!(error instanceof Error) && (typeof error !== 'object' || error === null)) {
    return { message: redactSecrets(String(error)) };
  }
  const summary = {};
  for (const field of SAFE_FIELDS) {
    const value = error[field];
    if (typeof value === 'string') summary[field] = redactSecrets(value);
    else if (['number', 'boolean'].includes(typeof value)) summary[field] = value;
  }
  if (typeof error.stack === 'string') summary.stack = redactSecrets(error.stack);
  // BotError e HttpError embrulham o erro original em `error`; erros comuns usam `cause`.
  const inner = error.error ?? error.cause;
  if (inner && inner !== error && depth < 3) summary.cause = safeError(inner, depth + 1);
  if (Number.isInteger(error.ctx?.update?.update_id)) summary.updateId = error.ctx.update.update_id;
  return summary;
}
