// Identidade de uma conversa: negócio + canal + contato externo.
// A forma sem businessId continua aceita temporariamente para dados antigos.
export function businessIdentity(businessId, channel, externalId) {
  const normalizedBusinessId = String(businessId ?? '').trim();
  const normalizedChannel = String(channel ?? '').trim().toLowerCase();
  if (!normalizedBusinessId) throw new Error('Identificador do negócio ausente.');
  if (!normalizedChannel) throw new Error('Identificador do canal ausente.');
  if (externalId === undefined || externalId === null || String(externalId).trim().length === 0) {
    throw new Error('Identificador do contato ausente.');
  }
  return {
    businessId: normalizedBusinessId,
    channel: normalizedChannel,
    externalId: String(externalId).trim(),
  };
}

export function normalizeIdentity(value) {
  if (value && typeof value === 'object' && value.channel && value.externalId !== undefined) {
    const identity = {
      channel: String(value.channel).trim().toLowerCase(),
      externalId: String(value.externalId).trim(),
    };
    if (value.businessId !== undefined) {
      identity.businessId = String(value.businessId).trim();
      if (!identity.businessId) throw new Error('Identificador do negócio ausente.');
    }
    if (!identity.channel) throw new Error('Identificador do canal ausente.');
    if (!identity.externalId.trim()) throw new Error('Identificador do contato ausente.');
    return identity;
  }
  // Compatibilidade com chamadas antigas: IDs simples são IDs do Telegram.
  return telegramIdentity(value);
}

export function telegramIdentity(chatId) {
  if (chatId === undefined || chatId === null || String(chatId).length === 0) {
    throw new Error('Identificador do contato ausente.');
  }
  return { channel: 'telegram', externalId: String(chatId) };
}

export function identityKey(value) {
  const identity = normalizeIdentity(value);
  if (identity.businessId) {
    return `${identity.businessId}:${identity.channel}:${identity.externalId}`;
  }
  return `${identity.channel}:${identity.externalId}`;
}
