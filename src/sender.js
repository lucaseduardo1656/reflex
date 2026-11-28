import { sleep, typingDelay } from './util.js';
import { log } from './logger.js';

/** Envia balões um a um, com "digitando..." proporcional ao tamanho. */
export async function sendBubbles(provider, chatId, bubbles) {
  for (let i = 0; i < bubbles.length; i++) {
    const text = bubbles[i];
    await provider.typing(chatId, true);
    await sleep(typingDelay(text) * (i === 0 ? 0.6 : 1));
    try {
      await provider.sendText(chatId, text);
    } catch (err) {
      log.error({ err, chatId }, 'falha ao enviar mensagem');
      throw err;
    }
    if (i < bubbles.length - 1) await sleep(250 + Math.random() * 400);
  }
  await provider.typing(chatId, false);
}

/** Mantém o "digitando..." ligado enquanto o modelo pensa. */
export function keepTyping(provider, chatId) {
  let stopped = false;
  const tick = () => !stopped && provider.typing(chatId, true).catch(() => {});
  tick();
  const timer = setInterval(tick, 8000);
  return () => { stopped = true; clearInterval(timer); };
}
