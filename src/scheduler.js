import { store } from './db.js';
import { log } from './logger.js';

/** Verifica lembretes vencidos a cada 20s e envia. */
export function startScheduler(provider) {
  const running = { busy: false };
  const tick = async () => {
    if (running.busy || !provider.isReady()) return;
    running.busy = true;
    try {
      for (const r of store.dueReminders(Date.now())) {
        const late = Date.now() - r.due_at > 10 * 60_000;
        const text = `⏰ *Lembrete*${late ? ' (atrasado, eu estava offline)' : ''}\n${r.text}`;
        try {
          await provider.sendText(r.chat_id, text);
          store.setReminderStatus(r.id, 'sent');
          store.addMessage(r.chat_id, 'model', `(enviei o lembrete #${r.id}) ${text}`);
          log.info({ id: r.id, chatId: r.chat_id }, 'lembrete enviado');
        } catch (err) {
          log.error({ err, id: r.id }, 'falha ao enviar lembrete');
          // Erro permanente (ex.: fora da janela de 24h na Cloud API) → não fica tentando para sempre.
          if (/24h|131047|not.*exist/i.test(err.message)) store.setReminderStatus(r.id, 'failed');
        }
      }
    } finally {
      running.busy = false;
    }
  };
  setInterval(tick, 20_000);
  setTimeout(tick, 3000);
}
