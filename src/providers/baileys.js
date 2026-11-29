import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { HttpsProxyAgent } from 'https-proxy-agent';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  getContentType,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isJidStatusBroadcast,
  isPnUser,
  jidDecode,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import { config } from '../config.js';
import { log } from '../logger.js';
import { BoundedMap, sleep } from '../util.js';

/**
 * Conector via WhatsApp Web (Baileys). Não oficial: use um número de teste.
 * Interface comum dos providers:
 *   start(onMessage) · sendText · sendDocument · sendVoice · react · typing · recording · markRead · isReady
 */
export function createBaileysProvider() {
  const authDir = path.join(config.dataDir, 'baileys-auth');
  const waLogger = pino({ level: process.env.LOG_LEVEL === 'debug' ? 'debug' : 'silent' });

  const inboundKeys = new BoundedMap(3000); // messageId -> key (para reagir / marcar lido)
  const sentCache = new BoundedMap(1000); // messageId -> conteúdo (retries de criptografia)
  let sock = null;
  let ready = false;
  let pairingRequested = false;
  let onMessage = () => {};

  // Se houver proxy HTTPS no ambiente (ex.: nuvem), o WebSocket passa por ele. No Termux normalmente não há.
  const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy;
  const caFile = process.env.NODE_EXTRA_CA_CERTS;
  const agent = proxyUrl
    ? new HttpsProxyAgent(proxyUrl, caFile && fs.existsSync(caFile) ? { ca: fs.readFileSync(caFile) } : {})
    : undefined;

  async function connect() {
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

    sock = makeWASocket({
      version,
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, waLogger) },
      logger: waLogger,
      agent,
      // Atrás de proxy, os hosts media-*.cdn.whatsapp.net mudam e costumam estar bloqueados;
      // mmg.whatsapp.net é fixo, então tentamos ele primeiro no upload.
      ...(proxyUrl ? { customUploadHosts: [{ hostname: 'mmg.whatsapp.net' }] } : {}),
      browser: Browsers.macOS('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      getMessage: async (key) => sentCache.get(key.id),
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (qr && !sock.authState.creds.registered) {
        if (config.pairingNumber) {
          if (!pairingRequested) {
            pairingRequested = true;
            try {
              const code = await sock.requestPairingCode(config.pairingNumber);
              const pretty = code.match(/.{1,4}/g).join('-');
              console.log(`\n📱 Código de pareamento: ${pretty}\n   No WhatsApp do número ${config.pairingNumber}: Aparelhos conectados → Conectar aparelho → Conectar com número de telefone.\n`);
            } catch (err) {
              pairingRequested = false;
              log.error({ err }, 'falha ao pedir código de pareamento');
            }
          }
        } else {
          console.log('\n📷 Escaneie o QR em: WhatsApp → Aparelhos conectados → Conectar aparelho\n');
          qrcode.generate(qr, { small: true });
        }
      }

      if (connection === 'open') {
        ready = true;
        log.info({ me: sock.user?.id }, '✅ WhatsApp conectado');
        // Mostra os servidores de upload de mídia (útil para liberar no firewall/proxy).
        sock.refreshMediaConn?.(true)
          .then((mc) => log.info({ uploadHosts: mc.hosts.map((h) => h.hostname), downloadHost: 'mmg.whatsapp.net' }, 'servidores de mídia'))
          .catch(() => {});
      }

      if (connection === 'close') {
        ready = false;
        const code = lastDisconnect?.error?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          log.error('Sessão desconectada pelo celular. Apagando credenciais; rode de novo para parear.');
          fs.rmSync(authDir, { recursive: true, force: true });
          process.exit(1);
        }
        // 515 (restartRequired) é normal logo após parear.
        log.warn({ code }, 'conexão fechada, reconectando...');
        pairingRequested = false;
        await sleep(code === DisconnectReason.restartRequired ? 500 : 3000);
        connect().catch((err) => log.error({ err }, 'falha ao reconectar'));
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        try {
          const parsed = await parse(msg);
          if (parsed) onMessage(parsed);
        } catch (err) {
          log.error({ err }, 'falha ao ler mensagem');
        }
      }
    });
  }

  async function parse(msg) {
    const jid = msg.key?.remoteJid;
    if (!jid || msg.key.fromMe) return null;
    if (isJidStatusBroadcast(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)) return null;
    const group = isJidGroup(jid);
    if (group && !config.allowGroups) return null;

    const content = normalizeMessageContent(msg.message);
    if (!content) return null;
    const type = getContentType(content);
    if (!type || ['protocolMessage', 'senderKeyDistributionMessage', 'reactionMessage', 'pollUpdateMessage'].includes(type)) return null;

    const sender = group ? msg.key.participant : jid;
    const senderAlt = group ? msg.key.participantAlt : msg.key.remoteJidAlt;
    const pn = [sender, senderAlt].find((j) => j && isPnUser(j));
    const phone = pn ? jidDecode(pn)?.user : '';

    const body = content[type];
    let text =
      content.conversation ||
      content.extendedTextMessage?.text ||
      body?.caption ||
      '';

    if (type === 'locationMessage') {
      text = `[localização] ${body.name || ''} ${body.address || ''} (${body.degreesLatitude}, ${body.degreesLongitude})`.trim();
    } else if (type === 'contactMessage') {
      text = `[contato compartilhado] ${body.displayName}\n${body.vcard || ''}`;
    } else if (type === 'buttonsResponseMessage' || type === 'listResponseMessage' || type === 'templateButtonReplyMessage') {
      text = body.selectedDisplayText || body.title || body.selectedButtonId || text;
    }

    const quoted = content.extendedTextMessage?.contextInfo?.quotedMessage
      || body?.contextInfo?.quotedMessage;
    if (quoted) {
      const qt = quoted.conversation || quoted.extendedTextMessage?.text || quoted.imageMessage?.caption || '';
      if (qt) text = `(respondendo a: "${qt.slice(0, 200)}")\n${text}`;
    }

    let media = null;
    let mediaKind = null;
    const kinds = { imageMessage: 'image', audioMessage: 'audio', documentMessage: 'document', videoMessage: 'video', stickerMessage: 'sticker' };
    if (kinds[type]) {
      mediaKind = kinds[type];
      const size = Number(body.fileLength || 0);
      if (size > config.maxMediaBytes) {
        media = { tooLarge: true, mimeType: body.mimetype, fileName: body.fileName };
      } else {
        try {
          const data = await downloadMediaMessage(msg, 'buffer', {}, { logger: waLogger, reuploadRequest: sock.updateMediaMessage });
          media = { data, mimeType: (body.mimetype || '').split(';')[0], fileName: body.fileName, ptt: Boolean(body.ptt) };
        } catch (err) {
          // Sem a mídia, a mensagem ainda chega ao agente (ele avisa que não conseguiu abrir).
          log.warn({ err: err?.message, mediaKind }, 'falha ao baixar mídia');
          media = { failed: true, mimeType: body.mimetype, fileName: body.fileName };
        }
      }
    }

    if (!text && !media) return null;
    inboundKeys.set(msg.key.id, msg.key);

    return {
      id: msg.key.id,
      chatId: jid,
      phone,
      name: msg.pushName || '',
      text,
      mediaKind,
      media,
      isGroup: group,
      timestamp: Number(msg.messageTimestamp) * 1000 || Date.now(),
    };
  }

  const recordingChats = new Set();

  async function send(chatId, content) {
    if (!sock) throw new Error('WhatsApp não conectado');
    const sent = await sock.sendMessage(chatId, content);
    if (sent?.key?.id && sent.message) sentCache.set(sent.key.id, sent.message);
    return sent;
  }

  return {
    name: 'baileys',
    async start(handler) {
      onMessage = handler;
      fs.mkdirSync(authDir, { recursive: true });
      await connect();
    },
    isReady: () => ready,
    sendText: (chatId, text) => send(chatId, { text }),
    sendDocument: (chatId, buffer, fileName, mimetype, caption) =>
      send(chatId, { document: buffer, fileName, mimetype, caption: caption || undefined }),
    sendVoice: (chatId, audio, seconds) =>
      send(chatId, { audio, mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds }),
    async recording(chatId, on = true) {
      if (on) recordingChats.add(chatId); else recordingChats.delete(chatId);
      if (!sock || !ready) return;
      await sock.sendPresenceUpdate(on ? 'recording' : 'paused', chatId).catch(() => {});
    },
    async react(chatId, messageId, emoji) {
      const key = inboundKeys.get(messageId);
      if (!key) throw new Error('mensagem não encontrada para reagir');
      await send(chatId, { react: { text: emoji, key } });
    },
    async typing(chatId, on = true) {
      if (!sock || !ready || recordingChats.has(chatId)) return; // "gravando áudio" tem prioridade
      await sock.sendPresenceUpdate(on ? 'composing' : 'paused', chatId).catch(() => {});
    },
    async markRead(chatId, messageIds) {
      const keys = messageIds.map((id) => inboundKeys.get(id)).filter(Boolean);
      if (keys.length && sock) await sock.readMessages(keys).catch(() => {});
    },
  };
}
