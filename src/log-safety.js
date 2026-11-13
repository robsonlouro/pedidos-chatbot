// Erros do grammY carregam o payload da chamada (texto de clientes, chat IDs e o
// secret_token do setWebhook); BotError carrega a atualização inteira. Nos logs,
// registre somente campos que descrevem a falha.
const SAFE_FIELDS = ['name', 'message', 'method', 'error_code', 'description', 'status', 'code', 'type'];

export function safeError(error) {
  if (!(error instanceof Error) && (typeof error !== 'object' || error === null)) {
    return { message: String(error) };
  }
  const summary = {};
  for (const field of SAFE_FIELDS) {
    const value = error[field];
    if (['string', 'number', 'boolean'].includes(typeof value)) summary[field] = value;
  }
  if (typeof error.stack === 'string') summary.stack = error.stack;
  // BotError embrulha o erro original junto do contexto da atualização.
  if (error.error && error.error !== error) summary.cause = safeError(error.error);
  if (Number.isInteger(error.ctx?.update?.update_id)) summary.updateId = error.ctx.update.update_id;
  return summary;
}
