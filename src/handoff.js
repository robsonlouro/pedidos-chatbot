export function parseReplyCommand(value) {
  const match = String(value || '').trim().match(/^(-?\d+)\s+([\s\S]+)$/);
  return match ? { chatId: match[1], message: match[2] } : null;
}

export function parseResumeCommand(value) {
  return String(value || '').trim().match(/^(-?\d+)$/)?.[1] || null;
}
