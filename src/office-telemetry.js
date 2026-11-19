// Telemetria opcional para o Escritório de IA: o produto avisa quando está atendendo, quanto
// gastou de tokens e quando deu erro. Sem OFFICE_URL, OFFICE_EVENTS_SECRET e OFFICE_AGENT_ID, não
// faz nada. Nunca envia conteúdo de conversa nem dados do cliente, e nunca atrasa o atendimento:
// o envio é em segundo plano, com tempo limite, e falhas são ignoradas.

const IDLE_AFTER_MS = 90_000; // sem mensagens por 90 s, volta a "aguardando"
const ERROR_EVERY_MS = 60_000; // no máximo um aviso de erro por minuto

let idleTimer = null;
let lastError = 0;

function settings(env = process.env) {
  const url = env.OFFICE_URL?.replace(/\/$/, '');
  const secret = env.OFFICE_EVENTS_SECRET;
  const agent = env.OFFICE_AGENT_ID;
  return url && secret && agent ? { url, secret, agent } : null;
}

export function reportOffice(event, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const cfg = settings(env);
  if (!cfg) return Promise.resolve(false);
  return fetchImpl(`${cfg.url}/api/external/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-office-secret': cfg.secret },
    body: JSON.stringify({ agent: cfg.agent, ...event }),
    signal: AbortSignal.timeout(4000),
  }).then((r) => r.ok, () => false);
}

// Chamado a cada mensagem atendida: "trabalhando" agora, "aguardando" depois de um tempo parado.
export function officeBusy(activity = 'Atendendo um cliente') {
  if (!idleTimer) reportOffice({ kind: 'status', status: 'working', activity });
  else clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    reportOffice({ kind: 'status', status: 'idle' });
  }, IDLE_AFTER_MS);
  idleTimer.unref?.();
}

export function officeUsage(model, usage) {
  if (!usage) return;
  reportOffice({ kind: 'usage', provider: 'openai', model, input_tokens: usage.prompt_tokens || 0, output_tokens: usage.completion_tokens || 0 });
}

// Só a mensagem genérica: o detalhe do erro fica no log do próprio produto.
export function officeError(message = 'Erro ao atender uma mensagem') {
  const now = Date.now();
  if (now - lastError < ERROR_EVERY_MS) return;
  lastError = now;
  reportOffice({ kind: 'error', message });
}
