import { log } from './logger.js';

/**
 * Buffer por conversa (debounce) + lock.
 * - Cada mensagem reinicia o timer da conversa.
 * - Quando o timer vence, o lote inteiro vai pro handler.
 * - Se chegar mensagem enquanto o handler roda, ela espera e vira o próximo lote.
 */
export function createInbox({ debounceMs, handler }) {
  const chats = new Map();

  const state = (chatId) => {
    let s = chats.get(chatId);
    if (!s) { s = { queue: [], timer: null, running: false }; chats.set(chatId, s); }
    return s;
  };

  const schedule = (chatId, ms) => {
    const s = state(chatId);
    clearTimeout(s.timer);
    s.timer = setTimeout(() => flush(chatId), ms);
  };

  async function flush(chatId) {
    const s = chats.get(chatId);
    if (!s) return;
    s.timer = null;
    if (s.running || s.queue.length === 0) return;

    s.running = true;
    const batch = s.queue.splice(0);
    try {
      await handler(chatId, batch);
    } catch (err) {
      log.error({ err, chatId }, 'erro processando lote');
    } finally {
      s.running = false;
      if (s.queue.length && !s.timer) schedule(chatId, Math.min(debounceMs, 1500));
      else if (!s.queue.length && !s.timer) chats.delete(chatId);
    }
  }

  return {
    push(msg) {
      state(msg.chatId).queue.push(msg);
      schedule(msg.chatId, debounceMs);
    },
    isBusy: (chatId) => Boolean(chats.get(chatId)?.running),
    size: () => chats.size,
  };
}
