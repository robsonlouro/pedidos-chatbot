// O Telegram recebe as respostas sem parse_mode: Markdown aparece cru ("**Serviço:**").
// O prompt pede texto simples, mas o modelo nem sempre obedece; aqui a limpeza é garantida.
export function plainText(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/\*\*(.+?)\*\*/gs, '$1')
    .replace(/__(.+?)__/gs, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    // Sobras de marcação desemparelhada.
    .replace(/\*\*/g, '');
}
