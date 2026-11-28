/** Utilidades puras (sem rede) — testadas em scripts/selftest.js */

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Data/hora local legível + ISO com offset, no fuso configurado. */
export function nowInfo(timezone, date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23', timeZoneName: 'longOffset',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const offset = (parts.timeZoneName || 'GMT').replace('GMT', '') || '+00:00';
  const iso = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
  const human = new Intl.DateTimeFormat('pt-BR', {
    timeZone: timezone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  }).format(date);
  return { iso, human, offset };
}

export function formatLocal(ts, timezone) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: timezone, weekday: 'short', day: '2-digit', month: '2-digit',
    hour: '2-digit', minute: '2-digit',
  }).format(new Date(ts));
}

/** Markdown comum → formatação do WhatsApp. */
export function toWhatsAppFormat(text) {
  return text
    .replace(/```[a-z]*\n([\s\S]*?)```/gi, '```$1```')
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/__(.+?)__/g, '_$1_')
    .replace(/~~(.+?)~~/g, '~$1~')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1: $2');
}

const MAX_BUBBLE = 3800;

/** Quebra a resposta do modelo em "balões" separados por linhas com `---`. */
export function splitBubbles(text) {
  if (!text) return [];
  const bubbles = text
    .split(/\n[ \t]*-{3,}[ \t]*(?:\n|$)|^[ \t]*-{3,}[ \t]*\n/)
    .map((b) => b.replace(/^\s*\[m\d+\]\s*/i, '').trim())
    .filter(Boolean)
    .map(toWhatsAppFormat);

  // WhatsApp aceita ~4096 chars; corta balões gigantes em parágrafos.
  const out = [];
  for (const b of bubbles) {
    if (b.length <= MAX_BUBBLE) { out.push(b); continue; }
    let chunk = '';
    for (const para of b.split(/\n{2,}/)) {
      if ((chunk + '\n\n' + para).length > MAX_BUBBLE && chunk) { out.push(chunk); chunk = ''; }
      chunk = chunk ? chunk + '\n\n' + para : para;
      while (chunk.length > MAX_BUBBLE) { out.push(chunk.slice(0, MAX_BUBBLE)); chunk = chunk.slice(MAX_BUBBLE); }
    }
    if (chunk) out.push(chunk);
  }
  return out;
}

/** Tempo de "digitação" proporcional ao tamanho, com variação humana. */
export function typingDelay(text) {
  const base = 600 + text.length * 28;
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.round(Math.min(Math.max(base * jitter, 900), 6500));
}

/** Map com tamanho máximo (descarta os mais antigos). */
export class BoundedMap extends Map {
  constructor(max = 2000) { super(); this.max = max; }
  set(k, v) {
    if (this.has(k)) this.delete(k);
    super.set(k, v);
    while (this.size > this.max) this.delete(this.keys().next().value);
    return this;
  }
}

export function digits(s) {
  return (s || '').toString().replace(/\D/g, '');
}
