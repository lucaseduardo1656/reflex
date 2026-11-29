import { store } from './db.js';
import { config } from './config.js';
import { checklistPdf, slugify } from './pdf.js';
import { formatLocal } from './util.js';
import { log } from './logger.js';
import { searchWeb } from './web.js';
import { indexMemory, searchMemories, similarMemories } from './memory.js';
import { textToVoice } from './voice.js';

const webTools = [
  {
    name: 'search_web',
    description:
      'Pesquisa na internet e/ou lê páginas. Use para qualquer coisa atual ou que você não tem certeza: notícias, placares, cotações, clima, preços, horários, endereços, lançamentos, "o que é X", e para abrir links que o usuário mandar. Se você souber a página exata (ex.: um artigo da Wikipedia), passe em urls. Devolve um resumo com as fontes.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'O que pesquisar, bem específico (inclua cidade/data quando fizer diferença).' },
        urls: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Opcional: links para ler.' },
      },
      required: ['query'],
    },
  },
];

const voiceTools = [
  {
    name: 'send_voice_message',
    description:
      'Grava e envia uma nota de voz (áudio) com o texto informado, na sua voz. Escreva o texto do jeito que se fala: natural, sem emojis, sem formatação, sem listas e sem links.',
    parameters: {
      type: 'OBJECT',
      properties: { text: { type: 'STRING', description: 'O que falar no áudio (de preferência até ~40 segundos de fala).' } },
      required: ['text'],
    },
  },
];

/** Declarações que o Gemini enxerga. */
export const toolDeclarations = [
  {
    name: 'react_to_message',
    description:
      'Reage com um emoji a uma mensagem específica do usuário (como um humano faria). Use com moderação: agradecimentos, boas notícias, algo engraçado, ou para confirmar que entendeu sem precisar de texto.',
    parameters: {
      type: 'OBJECT',
      properties: {
        message_ref: { type: 'STRING', description: 'Referência da mensagem, ex.: "m1".' },
        emoji: { type: 'STRING', description: 'Um único emoji, ex.: "❤️", "😂", "👍", "🔥".' },
      },
      required: ['message_ref', 'emoji'],
    },
  },
  {
    name: 'save_memory',
    description:
      'Guarda um fato duradouro sobre o usuário para lembrar em conversas futuras (nome, preferências, rotina, metas, pessoas importantes, datas). Não guarde conversa passageira. Escreva o fato curto e em terceira pessoa.',
    parameters: {
      type: 'OBJECT',
      properties: { fact: { type: 'STRING', description: 'Ex.: "Prefere ser chamado de Lu", "Treina às 6h".' } },
      required: ['fact'],
    },
  },
  {
    name: 'search_memory',
    description:
      'Procura nas memórias salvas sobre o usuário as mais relacionadas a um assunto (busca por significado, não por palavra exata). Use quando precisar lembrar de algo que não aparece na lista de memórias do contexto.',
    parameters: {
      type: 'OBJECT',
      properties: { query: { type: 'STRING', description: 'O assunto, ex.: "família", "alergias", "trabalho".' } },
      required: ['query'],
    },
  },
  {
    name: 'forget_memory',
    description: 'Apaga uma memória salva, pelo id (quando ficou errada, desatualizada ou o usuário pediu).',
    parameters: {
      type: 'OBJECT',
      properties: { memory_id: { type: 'INTEGER' } },
      required: ['memory_id'],
    },
  },
  {
    name: 'create_reminder',
    description:
      'Agenda um lembrete que será enviado ao usuário no WhatsApp na hora marcada. Calcule a data/hora absoluta a partir do horário atual informado no contexto.',
    parameters: {
      type: 'OBJECT',
      properties: {
        text: { type: 'STRING', description: 'O que lembrar, escrito como a mensagem que será enviada.' },
        when_iso: { type: 'STRING', description: 'Data/hora ISO 8601 COM offset, ex.: "2026-11-29T09:00:00-03:00".' },
      },
      required: ['text', 'when_iso'],
    },
  },
  {
    name: 'list_reminders',
    description: 'Lista os lembretes pendentes do usuário.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'cancel_reminder',
    description: 'Cancela um lembrete pendente pelo id.',
    parameters: {
      type: 'OBJECT',
      properties: { reminder_id: { type: 'INTEGER' } },
      required: ['reminder_id'],
    },
  },
  {
    name: 'send_checklist_pdf',
    description: 'Gera um checklist bonito em PDF e envia como documento na conversa.',
    parameters: {
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING' },
        subtitle: { type: 'STRING', description: 'Opcional: contexto curto, ex.: "Viagem para Floripa - dez/2026".' },
        items: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Itens do checklist, um por entrada.' },
        notes: { type: 'STRING', description: 'Opcional: observações no rodapé.' },
        caption: { type: 'STRING', description: 'Opcional: legenda curta que acompanha o arquivo.' },
      },
      required: ['title', 'items'],
    },
  },
  ...(config.webSearch ? webTools : []),
  ...(config.voiceReplies !== 'never' ? voiceTools : []),
];

/**
 * Executa uma chamada de ferramenta.
 * ctx = { chatId, provider, refs: Map<ref, messageId>, actions: string[] }
 */
export async function runTool(name, args = {}, ctx) {
  try {
    switch (name) {
      case 'react_to_message': {
        const messageId = ctx.refs.get(String(args.message_ref).trim());
        if (!messageId) return { ok: false, error: `Referência ${args.message_ref} não existe nesta rodada.` };
        const emoji = [...new Intl.Segmenter().segment(String(args.emoji || '👍'))][0]?.segment || '👍';
        await ctx.provider.react(ctx.chatId, messageId, emoji);
        ctx.actions.push(`reagi com ${emoji} à mensagem ${args.message_ref}`);
        return { ok: true };
      }

      case 'save_memory': {
        const fact = String(args.fact || '').trim().slice(0, 300);
        if (!fact) return { ok: false, error: 'Fato vazio.' };
        const id = store.addMemory(ctx.chatId, fact);
        try {
          const vec = await indexMemory(id, fact);
          const similar = await similarMemories(ctx.chatId, id, vec);
          if (similar.length) {
            return {
              ok: true, memory_id: id, similar_existing: similar,
              note: 'Há memórias parecidas. Se alguma for a mesma informação (repetida ou desatualizada), apague-a com forget_memory. Se for algo diferente, ignore.',
            };
          }
        } catch (err) {
          // Sem embedding agora: a memória fica salva e é indexada depois, na próxima busca.
          log.warn({ err: err?.message }, 'não indexei a memória agora');
        }
        return { ok: true, memory_id: id };
      }

      case 'search_memory': {
        const query = String(args.query || '').trim();
        if (!query) return { ok: false, error: 'Busca vazia.' };
        const found = await searchMemories(ctx.chatId, query, 8);
        return { ok: true, memories: found.map((m) => ({ id: m.id, fact: m.fact, relevance: Number(m.score.toFixed(2)) })) };
      }

      case 'forget_memory': {
        const ok = store.deleteMemory(ctx.chatId, Number(args.memory_id));
        return ok ? { ok: true } : { ok: false, error: 'Memória não encontrada.' };
      }

      case 'create_reminder': {
        const due = Date.parse(args.when_iso);
        if (!Number.isFinite(due)) return { ok: false, error: 'Data inválida. Use ISO 8601 com offset.' };
        if (due < Date.now() - 60_000) return { ok: false, error: 'Esse horário já passou.' };
        const text = String(args.text || '').trim().slice(0, 1000);
        if (!text) return { ok: false, error: 'Texto vazio.' };
        const id = store.addReminder(ctx.chatId, text, due);
        const when = formatLocal(due, config.timezone);
        ctx.actions.push(`agendei lembrete #${id} para ${when}`);
        return { ok: true, reminder_id: id, scheduled_for: when };
      }

      case 'list_reminders': {
        const rows = store.pendingReminders(ctx.chatId).map((r) => ({
          id: r.id, text: r.text, when: formatLocal(r.due_at, config.timezone),
        }));
        return { ok: true, reminders: rows };
      }

      case 'cancel_reminder': {
        const ok = store.cancelReminder(ctx.chatId, Number(args.reminder_id));
        if (ok) ctx.actions.push(`cancelei lembrete #${args.reminder_id}`);
        return ok ? { ok: true } : { ok: false, error: 'Lembrete não encontrado ou já enviado.' };
      }

      case 'send_checklist_pdf': {
        const items = (Array.isArray(args.items) ? args.items : []).map(String).filter(Boolean);
        if (!items.length) return { ok: false, error: 'Checklist sem itens.' };
        const buffer = await checklistPdf({ title: args.title, subtitle: args.subtitle, items, notes: args.notes });
        const fileName = `${slugify(args.title)}.pdf`;
        await ctx.provider.sendDocument(ctx.chatId, buffer, fileName, 'application/pdf', args.caption);
        ctx.actions.push(`enviei o PDF "${fileName}" com ${items.length} itens`);
        return { ok: true, file: fileName };
      }

      case 'search_web': {
        const query = String(args.query || '').trim();
        if (!query) return { ok: false, error: 'Pesquisa vazia.' };
        const result = await searchWeb(query, Array.isArray(args.urls) ? args.urls.map(String) : []);
        if (result.ok) ctx.actions.push(`pesquisei na internet: "${query.slice(0, 80)}"`);
        return result;
      }

      case 'send_voice_message': {
        const text = String(args.text || '').trim().slice(0, 2000);
        if (!text) return { ok: false, error: 'Texto vazio.' };
        await ctx.provider.recording?.(ctx.chatId, true);
        try {
          const { audio, seconds, spoken } = await textToVoice(text);
          await ctx.provider.sendVoice(ctx.chatId, audio, seconds);
          ctx.actions.push(`mandei um áudio de ${seconds}s dizendo: "${spoken}"`);
          return { ok: true, seconds, note: 'Áudio enviado. Não repita o mesmo conteúdo em texto.' };
        } finally {
          await ctx.provider.recording?.(ctx.chatId, false);
        }
      }

      default:
        return { ok: false, error: `Ferramenta desconhecida: ${name}` };
    }
  } catch (err) {
    log.error({ err, tool: name }, 'falha na ferramenta');
    return { ok: false, error: err?.message || String(err) };
  }
}
