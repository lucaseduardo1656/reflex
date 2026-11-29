import { assertConfig, config } from './config.js';
assertConfig();

const { log } = await import('./logger.js');
const { store } = await import('./db.js');
const { createInbox } = await import('./inbox.js');
const { runAgent } = await import('./agent.js');
const { transcribeAudio } = await import('./llm.js');
const { sendBubbles, keepTyping } = await import('./sender.js');
const { startScheduler } = await import('./scheduler.js');
const { BoundedMap, digits } = await import('./util.js');

const provider = config.provider === 'cloud'
  ? (await import('./providers/cloud.js')).createCloudProvider()
  : (await import('./providers/baileys.js')).createBaileysProvider();

const GEMINI_INLINE = /^(image\/(png|jpeg|webp|heic|heif)|application\/pdf|text\/.+|video\/.+)$/;
const seen = new BoundedMap(5000);

/** Converte mídia em algo que o modelo entende (áudio vira texto). */
async function prepare(msg, ref) {
  const item = { ref, id: msg.id, text: msg.text || '' };
  const m = msg.media;
  if (!m) return item;

  if (m.failed) {
    const label = { image: 'uma imagem', sticker: 'uma figurinha', video: 'um vídeo', audio: 'um áudio', document: 'um documento' }[msg.mediaKind] || 'uma mídia';
    item.text = `${item.text}\n[enviou ${label}, mas não consegui baixar o arquivo]`.trim();
    return item;
  }

  if (m.tooLarge) {
    item.text = `${item.text}\n[enviou um ${msg.mediaKind} grande demais para eu abrir]`.trim();
    return item;
  }

  if (msg.mediaKind === 'audio') {
    try {
      const transcript = await transcribeAudio(m.data, m.mimeType);
      item.text = `🎤 (áudio transcrito): ${transcript}${item.text ? `\n${item.text}` : ''}`;
    } catch (err) {
      log.warn({ err }, 'falha na transcrição');
      item.text = '[mandou um áudio que não consegui ouvir]';
    }
    return item;
  }

  const mime = msg.mediaKind === 'sticker' ? 'image/webp' : m.mimeType;
  if (GEMINI_INLINE.test(mime)) {
    item.media = { mimeType: mime, data: m.data };
    const label = { image: 'imagem', sticker: 'figurinha', video: 'vídeo', document: `documento "${m.fileName || ''}"` }[msg.mediaKind] || msg.mediaKind;
    item.text = `[enviou ${label}]${item.text ? ` ${item.text}` : ''}`;
    item.historyText = `[enviou ${label} — já analisado]${msg.text ? ` ${msg.text}` : ''}`;
  } else {
    item.text = `[enviou um arquivo ${m.fileName || ''} (${mime}) que eu não consigo abrir]${item.text ? ` ${item.text}` : ''}`;
  }
  return item;
}

async function handleBatch(chatId, batch) {
  const name = batch.at(-1).name;
  store.touchUser(chatId, name);
  provider.markRead(chatId, batch.map((m) => m.id)).catch(() => {});

  const stopTyping = keepTyping(provider, chatId);
  try {
    const items = [];
    for (let i = 0; i < batch.length; i++) items.push(await prepare(batch[i], `m${i + 1}`));
    log.info({ chatId, n: items.length, preview: items.map((i) => i.text.slice(0, 60)) }, '📩 lote');

    let firstSay = true;
    const { said, actions, model } = await runAgent({
      chatId,
      items,
      provider,
      say: async (bubbles) => {
        if (firstSay) { stopTyping(); firstSay = false; }
        await sendBubbles(provider, chatId, bubbles);
      },
    });
    log.info({ chatId, bubbles: said.length, actions, model }, '📤 respondido');
  } catch (err) {
    log.error({ err, chatId }, 'falha no agente');
    await provider.sendText(chatId, 'Eita, deu um curto aqui do meu lado 😵‍💫 Tenta de novo daqui a pouquinho?').catch(() => {});
  } finally {
    stopTyping();
    provider.typing(chatId, false).catch(() => {});
  }
}

const inbox = createInbox({ debounceMs: config.debounceMs, handler: handleBatch });

async function onMessage(msg) {
  if (seen.has(msg.id)) return; // a Meta e o WhatsApp Web às vezes entregam em dobro
  seen.set(msg.id, true);

  if (config.allowedNumbers.length && !config.allowedNumbers.includes(digits(msg.phone))) {
    log.debug({ phone: msg.phone }, 'número fora da lista, ignorando');
    return;
  }

  const cmd = msg.text?.trim().toLowerCase();
  if (cmd === '/reset' || cmd === '/esquecer') {
    store.touchUser(msg.chatId, msg.name);
    store.resetChat(msg.chatId, { memories: cmd === '/esquecer' });
    await provider.sendText(msg.chatId, cmd === '/esquecer'
      ? '🧹 Apaguei nosso histórico e tudo que eu sabia sobre você.'
      : '🧹 Histórico da conversa limpo. Minhas memórias sobre você continuam.');
    return;
  }

  inbox.push(msg);
}

await provider.start(onMessage);
startScheduler(provider);
log.info({ provider: provider.name, model: config.llmModel, fallbacks: config.llmFallbackModels, debounceMs: config.debounceMs }, `🤖 ${config.botName} no ar`);

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { log.info('encerrando'); process.exit(0); });
process.on('unhandledRejection', (err) => log.error({ err }, 'unhandledRejection'));
