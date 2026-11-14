import { safeError } from './log-safety.js';

// Depois destes resultados, os botões da revisão não servem mais: o pedido foi gravado,
// não há revisão pendente, a revisão é antiga ou o carrinho deixou de fechar.
// "busy" mantém os botões (o registro ainda está em andamento), assim como uma falha
// ao gravar, para a pessoa poder tentar de novo depois de conferir /meuspedidos.
const CLEAR_AFTER = new Set(['placed', 'no_pending', 'stale', 'missing']);

export const shouldClearReviewButtons = (status) => CLEAR_AFTER.has(status);

// Tira os botões da mensagem tocada. Falha aqui (mensagem antiga demais, já sem botões)
// nunca pode atrapalhar a resposta ao cliente.
export async function clearReviewButtons(ctx) {
  try {
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } });
    return true;
  } catch (error) {
    if (!/message is not modified/i.test(String(error?.description || error?.message))) {
      console.warn('Não foi possível remover os botões da revisão:', safeError(error));
    }
    return false;
  }
}
