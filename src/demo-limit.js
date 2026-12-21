// Limite da demonstração: cada pessoa conversa com o agente até N mensagens por dia (padrão 10).
// Passou disso, a IA não é chamada e a pessoa recebe o contato para continuar. Assim, uma demo aberta
// não vira um jeito de gastar a chave da OpenAI de quem a publicou.
// DEMO_MESSAGE_LIMIT=0 desliga o limite (uso real). A equipe (IDs de staff/admin) nunca é limitada.

export const DEMO_CONTACT = 'contato@robsonlouro.com.br';
const DAY_MS = 24 * 60 * 60 * 1000;

export function demoLimitMessage(limit, contact = DEMO_CONTACT) {
  return `Esta é uma demonstração, e o limite de ${limit} mensagens por dia foi atingido. 🙂\n\n`
    + `Quer um agente como este no seu negócio, ou continuar a conversa? Entre em contato: ${contact}`;
}

export function createDemoLimit({
  limit = Number(process.env.DEMO_MESSAGE_LIMIT ?? 10),
  contact = process.env.DEMO_CONTACT || DEMO_CONTACT,
  exempt = [],
  now = () => Date.now(),
  maxKeys = 10_000,
} = {}) {
  const counts = new Map(); // pessoa -> { start, n }
  const ativo = Number.isFinite(limit) && limit > 0;
  return {
    limit,
    message: demoLimitMessage(limit, contact),
    // Conta a mensagem e diz se a IA pode responder.
    allow(key, id = null) {
      if (!ativo || (id !== null && exempt.includes(String(id)))) return true;
      const t = now();
      let c = counts.get(key);
      if (!c || t - c.start >= DAY_MS) {
        c = { start: t, n: 0 };
        counts.delete(key);
        counts.set(key, c);
        if (counts.size > maxKeys) counts.delete(counts.keys().next().value);
      }
      c.n += 1;
      return c.n <= limit;
    },
  };
}
