// O histórico persistido guarda somente o diálogo em linguagem natural.
// Prompts de sistema, chamadas e resultados de ferramentas pertencem a um único
// turno: dados que precisam sobreviver ao turno ficam no estado estruturado da sessão.
export const HISTORY_LIMIT = 12;

function isDialogueMessage(message) {
  return (message?.role === 'user' || message?.role === 'assistant') &&
    typeof message.content === 'string' &&
    message.content.trim() !== '' &&
    !message.tool_calls?.length;
}

export function sanitizeHistory(history, limit = HISTORY_LIMIT) {
  if (!Array.isArray(history)) return [];
  const dialogue = history
    .filter(isDialogueMessage)
    .map(({ role, content }) => ({ role, content }));
  const recent = dialogue.slice(-limit);
  // Começar pelo cliente evita uma resposta do assistente sem a pergunta que a originou.
  const firstUser = recent.findIndex((message) => message.role === 'user');
  return firstUser === -1 ? [] : recent.slice(firstUser);
}

export function appendTurn(history, { user, assistant }, limit = HISTORY_LIMIT) {
  return sanitizeHistory([
    ...sanitizeHistory(history, limit),
    { role: 'user', content: user },
    { role: 'assistant', content: assistant },
  ], limit);
}
