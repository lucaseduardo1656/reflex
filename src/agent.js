import { config } from './config.js';
import { store } from './db.js';
import { summarize } from './llm.js';
import { chat } from './models/index.js';
import { buildSystemPrompt } from './prompt.js';
import { runTool, toolDeclarations } from './tools.js';
import { splitBubbles } from './util.js';
import { log } from './logger.js';
import { memoriesForPrompt } from './memory.js';

const MAX_STEPS = 6;
const BUBBLE_SEP = '\n---\n';

/**
 * Uma rodada do agente.
 * @param {object} p
 * @param {string} p.chatId
 * @param {Array<{ref:string,id:string,text:string,media?:{mimeType:string,data:Buffer}}>} p.items  mensagens do lote
 * @param {object} p.provider
 * @param {(bubbles:string[]) => Promise<void>} p.say  envia balões (com digitação)
 */
export async function runAgent({ chatId, items, provider, say }) {
  const user = store.getUser(chatId);
  const refs = new Map(items.map((i) => [i.ref, i.id]));
  const ctx = { chatId, provider, refs, actions: [] };

  // Memórias relevantes para o assunto atual: o que chegou agora + o fim da conversa (dá contexto a "e ela?").
  const history = store.history(chatId);
  const conversationText = [
    ...history.slice(-4).map((m) => m.content),
    ...items.map((i) => i.text),
  ].join('\n');
  const mem = await memoriesForPrompt(chatId, conversationText);
  if (mem.mode !== 'all') log.debug({ chatId, mode: mem.mode, shown: mem.memories.length, total: mem.total }, 'memórias selecionadas');

  const systemInstruction = buildSystemPrompt({
    user,
    memories: mem.memories,
    memoryTotal: mem.total,
    reminders: store.pendingReminders(chatId),
    refs,
  });

  // Histórico persistido → formato neutro (cada provedor traduz para o seu).
  const messages = [];
  for (const m of history) {
    const role = m.role === 'model' ? 'assistant' : 'user';
    const last = messages.at(-1);
    if (last?.role === role) last.parts.push({ type: 'text', text: m.content });
    else messages.push({ role, parts: [{ type: 'text', text: m.content }] });
  }
  if (messages[0]?.role === 'assistant') messages.unshift({ role: 'user', parts: [{ type: 'text', text: '(início)' }] });

  // Rodada atual: texto com referências + mídia.
  const userParts = [];
  for (const it of items) {
    userParts.push({ type: 'text', text: `[${it.ref}] ${it.text || '(sem texto)'}` });
    if (it.media) userParts.push({ type: 'media', mimeType: it.media.mimeType, data: it.media.data.toString('base64') });
  }
  if (messages.at(-1)?.role === 'user') messages.at(-1).parts.push(...userParts);
  else messages.push({ role: 'user', parts: userParts });

  const said = [];
  let servedBy = null;

  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await chat({ system: systemInstruction, messages, tools: toolDeclarations });
    servedBy = res.model;
    if (res.finish === 'refusal') {
      log.warn({ chatId, model: res.model, reason: res.refusal }, 'o modelo recusou responder');
      break;
    }
    if (!res.message.parts.length) {
      log.warn({ chatId, model: res.model, finish: res.finish }, 'resposta vazia do modelo');
      break;
    }
    messages.push(res.message);

    const { text } = res;
    if (text) {
      const bubbles = splitBubbles(text);
      if (bubbles.length) {
        await say(bubbles);
        said.push(...bubbles);
      }
    }

    const calls = res.toolCalls;
    if (!calls.length) break;

    const results = [];
    for (const call of calls) {
      log.info({ chatId, tool: call.name, args: call.args }, 'ferramenta');
      const result = await runTool(call.name, call.args, ctx);
      results.push({ type: 'tool_result', id: call.id, name: call.name, result });
    }
    messages.push({ role: 'user', parts: results });

    // Só reagiu e já escreveu o texto: não precisa de outra ida ao modelo.
    if (text && calls.every((c) => c.name === 'react_to_message')) break;
  }

  // Persiste a rodada em texto (mídia vira descrição).
  store.addMessage(chatId, 'user', items.map((i) => i.historyText ?? i.text).join('\n'));
  const modelLog = [said.join(BUBBLE_SEP), ...ctx.actions.map((a) => `(${a})`)].filter(Boolean).join('\n');
  store.addMessage(chatId, 'model', modelLog || '(reagi sem texto)');

  compactHistory(chatId).catch((err) => log.warn({ err }, 'falha ao resumir histórico'));
  return { said, actions: ctx.actions, model: servedBy };
}

/** Quando o histórico passa do limite, as mensagens mais antigas viram resumo. */
const compacting = new Set();
async function compactHistory(chatId) {
  if (compacting.has(chatId)) return;
  if (store.countMessages(chatId) <= config.historyLimit) return;
  compacting.add(chatId);
  try {
    const all = store.history(chatId);
    let old = all.slice(0, Math.max(0, all.length - config.historyKeep));
    // corta num "model" para o histórico restante começar no usuário
    while (old.length && old.at(-1).role !== 'model') old = old.slice(0, -1);
    if (!old.length) return;
    const transcript = old.map((m) => `${m.role === 'user' ? 'Usuário' : config.botName}: ${m.content}`).join('\n');
    const summary = await summarize(store.getUser(chatId)?.summary, transcript);
    if (!summary) return;
    store.setSummary(chatId, summary);
    store.deleteMessagesUpTo(chatId, old.at(-1).id);
    log.info({ chatId, removed: old.length }, 'histórico resumido');
  } finally {
    compacting.delete(chatId);
  }
}
