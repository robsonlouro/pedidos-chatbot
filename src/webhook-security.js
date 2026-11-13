import { webhookCallback } from 'grammy';
import { safeError } from './log-safety.js';

export const HANDLER_FAILURE_REPLY = 'Tive um problema para responder agora. Tente de novo em instantes.';

// Em modo webhook, o grammY não usa bot.catch: o erro de um handler sobe até o
// servidor HTTP. Sem esta barreira, o Node imprimia o BotError inteiro (com o
// token do bot) e encerrava o processo, deixando todos os clientes sem resposta.
// Instale como primeiro middleware.
export function catchHandlerErrors({ log = console.error, reply = HANDLER_FAILURE_REPLY } = {}) {
  return async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      log('Falha ao processar atualização:', { ...safeError(error), updateId: ctx.update?.update_id });
      if (!ctx.chat?.id) return;
      try {
        await ctx.reply(reply);
      } catch (replyError) {
        log('Falha ao avisar o cliente sobre o erro:', safeError(replyError));
      }
    }
  };
}

// O Telegram aceita de 1 a 256 caracteres A-Z, a-z, 0-9, _ e - no secret_token.
// Exigimos um mínimo maior porque este segredo é a única prova de que a
// atualização veio do Telegram; comandos administrativos confiam em from.id.
export const MIN_WEBHOOK_SECRET_LENGTH = 24;
const KNOWN_PLACEHOLDERS = new Set(['gere-um-segredo-longo']);

export function validateWebhookSecret(value) {
  const secret = typeof value === 'string' ? value.trim() : '';
  if (!secret) {
    throw new Error('TELEGRAM_WEBHOOK_SECRET é obrigatório em modo webhook.');
  }
  if (KNOWN_PLACEHOLDERS.has(secret)) {
    throw new Error('TELEGRAM_WEBHOOK_SECRET ainda usa o valor de exemplo; gere um segredo aleatório.');
  }
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
    throw new Error('TELEGRAM_WEBHOOK_SECRET aceita somente letras, números, _ e -, com até 256 caracteres.');
  }
  if (secret.length < MIN_WEBHOOK_SECRET_LENGTH) {
    throw new Error(`TELEGRAM_WEBHOOK_SECRET deve ter pelo menos ${MIN_WEBHOOK_SECRET_LENGTH} caracteres.`);
  }
  return secret;
}

// Guarda os update_id mais recentes para ignorar reentregas do Telegram.
// A memória é por processo: não cobre reinício nem múltiplas instâncias.
export function createUpdateDeduplicator({ maxSize = 1000 } = {}) {
  if (!Number.isInteger(maxSize) || maxSize < 1) throw new Error('maxSize deve ser um inteiro positivo.');
  const seen = new Set();

  function isDuplicate(updateId) {
    if (!Number.isInteger(updateId)) return false;
    if (seen.has(updateId)) return true;
    seen.add(updateId);
    // Set preserva a ordem de inserção; o primeiro item é o mais antigo.
    if (seen.size > maxSize) seen.delete(seen.values().next().value);
    return false;
  }

  return Object.freeze({ isDuplicate });
}

export function ignoreRepeatedUpdates(deduplicator = createUpdateDeduplicator()) {
  return (ctx, next) => {
    if (deduplicator.isDuplicate(ctx.update.update_id)) {
      console.warn('Atualização repetida ignorada:', ctx.update.update_id);
      return undefined;
    }
    return next();
  };
}

// Após o limite, responde 200 ao Telegram e continua processando em segundo plano;
// com o padrão "throw" do grammY, o Telegram reenviaria a mesma atualização.
export function createTelegramWebhookHandler(bot, { secret, timeoutMilliseconds = 10_000, log = console.error }) {
  const callback = webhookCallback(bot, 'http', {
    onTimeout: 'return',
    timeoutMilliseconds,
    secretToken: validateWebhookSecret(secret),
  });
  // Última barreira: nenhum erro chega ao Node sem tratamento nem com o token.
  // Responde 200 para o Telegram não reenviar uma atualização que vai falhar de novo.
  return async (req, res) => {
    try {
      await callback(req, res);
    } catch (error) {
      log('Falha no webhook:', safeError(error));
      if (!res.headersSent) res.writeHead(200);
      if (!res.writableEnded) res.end();
    }
  };
}
