import http from 'node:http';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { log } from '../logger.js';
import { BoundedMap } from '../util.js';

/**
 * Conector oficial: WhatsApp Cloud API (Meta).
 * Expõe GET/POST /webhook. Precisa de URL pública HTTPS (ex.: cloudflared tunnel).
 */
export function createCloudProvider() {
  const { token, phoneNumberId, verifyToken, appSecret, apiVersion, port } = config.cloud;
  const graph = `https://graph.facebook.com/${apiVersion}`;
  const lastInbound = new BoundedMap(5000); // chatId -> último message_id (indicador de digitação)
  let onMessage = () => {};

  async function api(pathname, body) {
    const res = await fetch(`${graph}/${pathname}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = json?.error;
      throw new Error(`Cloud API ${res.status}: ${e?.message || 'erro'}${e?.code === 131047 ? ' (fora da janela de 24h: só template)' : ''}`);
    }
    return json;
  }

  const sendMessage = (to, payload) => api(`${phoneNumberId}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', to, ...payload });

  async function downloadMedia(mediaId) {
    const meta = await fetch(`${graph}/${mediaId}`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
    if (!meta?.url) throw new Error('mídia sem URL');
    if (Number(meta.file_size) > config.maxMediaBytes) return { tooLarge: true, mimeType: meta.mime_type };
    const res = await fetch(meta.url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`download de mídia falhou: ${res.status}`);
    return { data: Buffer.from(await res.arrayBuffer()), mimeType: (meta.mime_type || '').split(';')[0] };
  }

  function validSignature(raw, header) {
    if (!appSecret) return true;
    if (!header?.startsWith('sha256=')) return false;
    const expected = crypto.createHmac('sha256', appSecret).update(raw).digest('hex');
    const got = header.slice(7);
    return got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  }

  async function parse(m, contacts) {
    const name = contacts.find((c) => c.wa_id === m.from)?.profile?.name || '';
    let text = '';
    let media = null;
    let mediaKind = null;

    switch (m.type) {
      case 'text': text = m.text?.body || ''; break;
      case 'image': case 'audio': case 'video': case 'document': case 'sticker': {
        const b = m[m.type];
        mediaKind = m.type;
        text = b.caption || '';
        try {
          media = { ...(await downloadMedia(b.id)), fileName: b.filename, ptt: Boolean(b.voice) };
        } catch (err) {
          log.warn({ err }, 'falha baixando mídia');
          text = `${text}\n[não consegui baixar o ${m.type}]`.trim();
        }
        break;
      }
      case 'location': {
        const l = m.location;
        text = `[localização] ${l.name || ''} ${l.address || ''} (${l.latitude}, ${l.longitude})`.trim();
        break;
      }
      case 'interactive':
        text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
        break;
      case 'button': text = m.button?.text || ''; break;
      case 'contacts': text = `[contato] ${m.contacts?.map((c) => `${c.name?.formatted_name} ${c.phones?.map((p) => p.phone).join(', ')}`).join('; ')}`; break;
      default: return null; // reaction, system, unsupported...
    }
    if (!text && !media) return null;
    lastInbound.set(m.from, m.id);
    return {
      id: m.id,
      chatId: m.from,
      phone: m.from,
      name,
      text,
      mediaKind,
      media,
      isGroup: false,
      timestamp: Number(m.timestamp) * 1000 || Date.now(),
    };
  }

  function handleWebhook(body) {
    for (const entry of body?.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const v = change.value;
        if (!v?.messages) continue;
        for (const m of v.messages) {
          parse(m, v.contacts ?? [])
            .then((msg) => msg && onMessage(msg))
            .catch((err) => log.error({ err }, 'falha ao ler mensagem'));
        }
      }
    }
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/' && req.method === 'GET') {
      res.end('ok');
      return;
    }
    if (url.pathname !== '/webhook') {
      res.writeHead(404).end();
      return;
    }
    if (req.method === 'GET') {
      const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === verifyToken;
      res.writeHead(ok ? 200 : 403).end(ok ? url.searchParams.get('hub.challenge') : 'forbidden');
      return;
    }
    if (req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks);
        if (!validSignature(raw, req.headers['x-hub-signature-256'])) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200).end(); // responde rápido; a Meta reenvia se demorar
        try { handleWebhook(JSON.parse(raw.toString('utf8'))); } catch (err) { log.warn({ err }, 'webhook inválido'); }
      });
      return;
    }
    res.writeHead(405).end();
  });

  async function uploadMedia(buffer, fileName, mimetype) {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimetype);
    form.append('file', new Blob([buffer], { type: mimetype }), fileName);
    const res = await fetch(`${graph}/${phoneNumberId}/media`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
    const json = await res.json();
    if (!res.ok || !json.id) throw new Error(`upload falhou: ${json?.error?.message || res.status}`);
    return json.id;
  }

  return {
    name: 'cloud',
    async start(handler) {
      onMessage = handler;
      await new Promise((r) => server.listen(port, r));
      log.info({ port }, `✅ Webhook ouvindo em http://localhost:${port}/webhook`);
    },
    isReady: () => true,
    sendText: (chatId, text) => sendMessage(chatId, { type: 'text', text: { body: text, preview_url: false } }),
    async sendDocument(chatId, buffer, fileName, mimetype, caption) {
      const id = await uploadMedia(buffer, fileName, mimetype);
      return sendMessage(chatId, { type: 'document', document: { id, filename: fileName, caption: caption || undefined } });
    },
    async sendVoice(chatId, audio) {
      const id = await uploadMedia(audio, 'voz.ogg', 'audio/ogg');
      return sendMessage(chatId, { type: 'audio', audio: { id, voice: true } });
    },
    recording: async () => {}, // a Cloud API não tem indicador de "gravando áudio"
    react: (chatId, messageId, emoji) => sendMessage(chatId, { type: 'reaction', reaction: { message_id: messageId, emoji } }),
    async typing(chatId, on = true) {
      const id = lastInbound.get(chatId);
      if (!on || !id) return; // some sozinho ao enviar a resposta (ou após 25s)
      await api(`${phoneNumberId}/messages`, {
        messaging_product: 'whatsapp', status: 'read', message_id: id, typing_indicator: { type: 'text' },
      }).catch(() => {});
    },
    async markRead(chatId, messageIds) {
      const id = messageIds.at(-1);
      if (id) await api(`${phoneNumberId}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: id }).catch(() => {});
    },
  };
}
