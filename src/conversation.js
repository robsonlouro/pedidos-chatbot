import { cartSummary, emptyCart, normalizeCart } from './cart.js';
import { isHandoffActive } from './handoff-service.js';
import { safeError } from './log-safety.js';

// Conversa do cliente, sem nada de Telegram ou Instagram: recebe identidade e texto e devolve
// respostas no formato { text, buttons: [{ title, payload }] }. Cada canal só traduz a entrada e
// desenha os botões do seu jeito. As regras (confirmação pelo código, "sim" antes da IA) ficam aqui.

export const CONFIRM_PREFIX = 'order:confirm:';
export const EDIT_PAYLOAD = 'order:edit';
export const REGISTER_FAILURE = 'Tive um problema ao registrar o pedido. Ele não foi confirmado; confira em /meuspedidos antes de tentar de novo.';

export const reviewButtons = (confirmationKey) => [
  { title: 'Confirmar pedido', payload: `${CONFIRM_PREFIX}${confirmationKey}` },
  { title: 'Alterar', payload: EDIT_PAYLOAD },
];

const say = (text, buttons = []) => ({ text, buttons });

const normalize = (text) => String(text ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');

// Canais sem comandos de barra (Instagram): a mensagem inteira igual ao comando, com ou sem "/".
const TEXT_COMMANDS = new Map([
  ['cardapio', 'menu'], ['menu da pizzaria', 'menu'],
  ['carrinho', 'cart'], ['meu carrinho', 'cart'],
  ['meuspedidos', 'orders'], ['meus pedidos', 'orders'],
  ['limpar', 'clear'], ['limpar carrinho', 'clear'], ['cancelar', 'clear'],
  ['humano', 'human'], ['atendente', 'human'],
  ['start', 'start'], ['comecar', 'start'],
]);

export function parseTextCommand(text) {
  const value = normalize(text).replace(/^\//, '');
  return TEXT_COMMANDS.get(value) || null;
}

export function createConversation({ runtime, sessions, repository, orderService, answer, aiAvailable = () => true, log = console }) {
  const { getSession, saveSession } = sessions;

  function welcome(commands) {
    const status = runtime.isOpen() ? '' : `\n\n${runtime.business.messages.closed}`;
    return say(`Olá! Eu sou o assistente da ${runtime.business.displayName}. 🍕\n\nMe diga o que você quer pedir, por exemplo "uma pizza grande meia calabresa meia mussarela e uma coca".\n\n${commands}${status}`);
  }

  async function start(identity, customerName, commands) {
    const session = await getSession(identity);
    if (isHandoffActive(session)) return say('Seu atendimento está com uma pessoa da equipe. Ela responderá por aqui.');
    await saveSession(identity, { ...session, customerName });
    return welcome(commands);
  }

  function menu() {
    const sections = [['pizza', '🍕 Pizzas'], ['bebida', '🥤 Bebidas'], ['sobremesa', '🍰 Sobremesas']];
    const lines = [`Cardápio da ${runtime.business.displayName}`];
    for (const [category, title] of sections) {
      const items = runtime.items.filter((item) => item.category === category);
      if (!items.length) continue;
      lines.push('', title);
      for (const item of items) {
        const price = item.category === 'pizza'
          ? runtime.sizes.map((size) => `${size.name.split(' ')[0]} ${runtime.formatMoney(Math.round(item.prices[size.id] * 100))}`).join(' · ')
          : runtime.formatMoney(Math.round(item.price * 100));
        lines.push(`• ${item.name}: ${price}`);
      }
    }
    lines.push('', `Meia a meia: até ${runtime.maxFlavors} sabores, cobrado pelo mais caro.`, 'É só me dizer o que você quer!');
    return say(lines.join('\n'));
  }

  async function cart(identity) {
    const current = normalizeCart((await getSession(identity)).cart);
    if (!current.lines.length) return say('Seu carrinho está vazio. Veja o cardápio ou me diga o que deseja.');
    return say(`Seu carrinho:\n\n${cartSummary(runtime, current)}`);
  }

  async function clear(identity) {
    const session = await getSession(identity);
    await saveSession(identity, { ...session, cart: emptyCart(), pendingOrder: null, history: [] });
    return say('Pronto, esvaziei o carrinho. Quando quiser, é só pedir de novo.');
  }

  async function myOrders(identity) {
    try {
      const orders = await repository.listByCustomer(identity, 5);
      if (!orders.length) return say('Você ainda não tem pedidos. Veja o cardápio!');
      return say(['Seus últimos pedidos:', '', ...orders.map((order) => orderService.orderLine(order))].join('\n'));
    } catch (error) {
      log.error('Falha ao listar pedidos do cliente:', safeError(error));
      return say('Não consegui consultar seus pedidos agora. Tente de novo em alguns minutos.');
    }
  }

  // Botão "Confirmar pedido". status vai junto para o canal decidir se tira os botões.
  async function confirm(identity, confirmationKey, customerName) {
    if (isHandoffActive(await getSession(identity))) return { status: 'handoff', reply: say('Seu atendimento está com a equipe.') };
    try {
      const result = await orderService.confirm({ identity, confirmationKey, customerName });
      if (result.staffError) log.error('Pedido gravado, mas a equipe não foi avisada:', safeError(result.staffError));
      return { status: result.status, reply: say(result.reply) };
    } catch (error) {
      log.error('Falha ao registrar pedido:', safeError(error));
      return { status: 'error', reply: say(REGISTER_FAILURE) };
    }
  }

  async function edit(identity) {
    const session = await getSession(identity);
    await saveSession(identity, { ...session, pendingOrder: null });
    return say('Claro! O que você quer mudar?');
  }

  // Mensagem de texto livre. { handoff: true } quando uma pessoa da equipe está atendendo:
  // o canal decide o que fazer (o Telegram repassa à equipe).
  async function message(identity, customerName, text) {
    const session = await getSession(identity);
    if (isHandoffActive(session)) return { handoff: true, replies: [] };
    // "Sim" a uma revisão é decidido aqui, pelo mesmo caminho do botão; não passa pela IA.
    if (orderService.pendingOrder(session)) {
      try {
        const typed = await orderService.answerTyped({ identity, text, session, customerName });
        if (typed) return { replies: [say(typed)] };
      } catch (error) {
        log.error('Falha ao registrar pedido:', safeError(error));
        return { replies: [say(REGISTER_FAILURE)] };
      }
    }
    if (!aiAvailable()) return { replies: [say('O assistente está indisponível agora. Peça o cardápio ou fale com a equipe.')] };
    try {
      const effects = {};
      const reply = await answer({ identity, text, customerName, session, effects });
      return { replies: [say(reply, effects.review ? reviewButtons(effects.review.confirmationKey) : [])] };
    } catch (error) {
      log.error('OpenAI error:', safeError(error));
      return { replies: [say('Tive uma instabilidade agora. Tente de novo em alguns minutos.')] };
    }
  }

  return Object.freeze({ start, menu, cart, clear, myOrders, confirm, edit, message });
}
