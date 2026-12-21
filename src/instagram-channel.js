import { timingSafeEqual } from 'node:crypto';
import { businessIdentity } from './identity.js';
import { CONFIRM_PREFIX, EDIT_PAYLOAD, parseTextCommand } from './conversation.js';
import { safeError } from './log-safety.js';

// Porta interna para a vitrine do Instagram (repositório vitrine-instagram).
// POST /channels/instagram/messages com o cabeçalho x-vitrine-secret.
// Entrada: { userId, name, text, payload, messageId }. Saída: { replies: [{ text, buttons }] }.

export const INSTAGRAM_PATH = '/channels/instagram/messages';
const MAX_BODY_BYTES = 64 * 1024;
const SEEN_LIMIT = 2000;
const COMMANDS_HINT = 'Você pode pedir "cardápio", "carrinho", "meus pedidos" ou "limpar" a qualquer momento.';
const HUMAN_HINT = 'Para falar com uma pessoa da equipe, toque em "Trocar agente" e escolha "Falar conosco".';

// Textos do núcleo citam comandos de barra do Telegram; no Instagram eles são digitados sem barra.
export function forInstagram(text) {
  return String(text ?? '').replaceAll('/meuspedidos', '"meus pedidos"').replaceAll('envie /humano', 'escreva "humano"').replaceAll('/humano', '"humano"');
}
const adapt = (reply) => ({ ...reply, text: forInstagram(reply.text) });

export function sameSecret(received, expected) {
  if (!expected || typeof received !== 'string') return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('Corpo grande demais.'), { status: 413 })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(Object.assign(new Error('JSON inválido.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

// Decide a resposta a uma mensagem do Instagram, já validada.
export function createInstagramResponder({ conversation, runtime }) {
  const seen = new Set();

  return async function respond(input) {
    const result = await answer(input);
    return { replies: result.replies.map(adapt) };
  };

  async function answer({ userId, name, text, payload, messageId }) {
    // A vitrine já barra reenvios do Meta; aqui é a segunda trava, pelo mesmo ID.
    if (messageId) {
      if (seen.has(messageId)) return { replies: [] };
      seen.add(messageId);
      if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value);
    }
    const identity = businessIdentity(runtime.businessId, 'instagram', userId);
    const customerName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : 'Cliente Instagram';

    if (typeof payload === 'string' && payload.startsWith(CONFIRM_PREFIX)) {
      return { replies: [(await conversation.confirm(identity, payload.slice(CONFIRM_PREFIX.length), customerName)).reply] };
    }
    if (payload === EDIT_PAYLOAD) return { replies: [await conversation.edit(identity)] };

    const command = parseTextCommand(text);
    if (command === 'start') return { replies: [await conversation.start(identity, customerName, COMMANDS_HINT)] };
    if (command === 'menu') return { replies: [conversation.menu()] };
    if (command === 'cart') return { replies: [await conversation.cart(identity)] };
    if (command === 'orders') return { replies: [await conversation.myOrders(identity)] };
    if (command === 'clear') return { replies: [await conversation.clear(identity)] };
    if (command === 'human') return { replies: [{ text: HUMAN_HINT, buttons: [] }] };

    if (typeof text !== 'string' || !text.trim()) return { replies: [{ text: 'Pode escrever o que você gostaria de pedir?', buttons: [] }] };
    const result = await conversation.message(identity, customerName, text.trim().slice(0, 1000));
    // Atendimento humano não existe pelo Instagram (a vitrine tem "Falar conosco"); se a sessão
    // estiver marcada, orienta em vez de ficar em silêncio.
    if (result.handoff) return { replies: [{ text: HUMAN_HINT, buttons: [] }] };
    return { replies: result.replies };
  }
}

export function createInstagramChannelHandler({ conversation, runtime, secret, limit = null, log = console }) {
  const respond = createInstagramResponder({ conversation, runtime });
  return async function handle(req, res) {
    // Qualquer erro inesperado vira 500: a vitrine nunca fica esperando sem resposta.
    try {
      if (!sameSecret(req.headers['x-vitrine-secret'], secret)) return send(res, 401, { error: 'não autorizado' });
      let body;
      try { body = await readJson(req); } catch (error) { return send(res, error.status || 400, { error: error.message }); }
      if (typeof body?.userId !== 'string' || !body.userId.trim()) return send(res, 400, { error: 'userId é obrigatório' });
      // Demonstração: texto livre conta no limite diário; botões não (demo-limit.js).
      if (limit && typeof body.text === 'string' && body.text.trim() && !limit.allow(`instagram:${body.userId}`)) {
        return send(res, 200, { replies: [{ text: limit.message, buttons: [] }] });
      }
      return send(res, 200, await respond(body));
    } catch (error) {
      log.error('Falha ao atender mensagem do Instagram:', safeError(error));
      if (!res.headersSent) return send(res, 500, { error: 'falha interna' });
      return res.end();
    }
  };
}

// Avisos ao cliente do Instagram (ex.: status do pedido) pela vitrine: POST <vitrine>/send.
// No plano gratuito do Render, chamar a vitrine dormindo a partir de outro serviço do Render dá 502
// e não a acorda; wake (Supabase, função wake_agent) a acorda por fora, e o envio é repetido.
const RETRYABLE = new Set([502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createVitrineSender({
  url, secret, fetchImpl = fetch, wake = null, totalMs = 75_000, retryDelayMs = 4_000, now = () => Date.now(), log = console,
}) {
  return async function sendInstagram(userId, text) {
    if (!url || !secret) throw new Error('VITRINE_URL ou VITRINE_AGENT_SECRET não configurados.');
    const deadline = now() + totalMs;
    let woke = false;
    for (;;) {
      let response = null;
      let failure = null;
      try {
        response = await fetchImpl(`${url.replace(/\/$/, '')}/send`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-vitrine-secret': secret },
          body: JSON.stringify({ userId, text: forInstagram(text) }),
          signal: AbortSignal.timeout(Math.max(1, Math.min(15_000, deadline - now()))),
        });
      } catch (error) {
        failure = error;
      }
      if (response?.ok) return;
      // A própria vitrine responde 502 com JSON ({ error }) quando o Instagram recusa o envio:
      // isso é definitivo. O 502 do Render (vitrine dormindo) não traz esse JSON.
      const detail = response ? await response.json().catch(() => null) : null;
      const retry = failure || (RETRYABLE.has(response.status) && !detail?.error);
      if (!retry) throw new Error(`Vitrine recusou o aviso (${response.status}${detail?.error ? `: ${detail.error}` : ''}).`);
      if (deadline - now() <= retryDelayMs) throw failure || new Error(`Vitrine indisponível (${response.status}).`);
      if (!woke && wake) {
        woke = true;
        Promise.resolve().then(wake).catch((error) => log.warn?.(`Não consegui acordar a vitrine: ${error?.message || error}`));
      }
      await sleep(retryDelayMs);
    }
  };
}
