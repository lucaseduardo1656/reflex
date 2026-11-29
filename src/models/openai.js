import OpenAI from 'openai';
import { config } from '../config.js';
import { LLMError, decodeText, genId, unsupportedMedia } from './common.js';

let client;
function openaiClient() {
  client ??= new OpenAI({
    apiKey: config.openai.apiKey,
    ...(config.openai.baseUrl ? { baseURL: config.openai.baseUrl } : {}),
    maxRetries: 0, // quem tenta de novo / troca de modelo é o nosso roteador
  });
  return client;
}

export const openaiAvailable = () => Boolean(config.openai.apiKey);

const IMAGE = /^image\/(png|jpeg|gif|webp)$/;

/** Formato neutro → messages da Chat Completions API. */
export function toOpenAI(system, messages) {
  const out = system ? [{ role: 'system', content: system }] : [];
  for (const m of messages) {
    if (m.role === 'assistant') {
      const text = m.parts.filter((p) => p.type === 'text').map((p) => p.text).join('');
      const calls = m.parts.filter((p) => p.type === 'tool_call');
      if (!text && !calls.length) continue;
      out.push({
        role: 'assistant',
        content: text || null,
        ...(calls.length ? {
          tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })),
        } : {}),
      });
      continue;
    }
    // Resultados de ferramenta viram mensagens role "tool", logo depois da chamada.
    for (const p of m.parts.filter((x) => x.type === 'tool_result')) {
      out.push({ role: 'tool', tool_call_id: p.id, content: JSON.stringify(p.result ?? {}) });
    }
    const content = m.parts.map((p) => {
      switch (p.type) {
        case 'text': return p.text ? { type: 'text', text: p.text } : null;
        case 'media':
          if (IMAGE.test(p.mimeType)) return { type: 'image_url', image_url: { url: `data:${p.mimeType};base64,${p.data}` } };
          if (p.mimeType === 'application/pdf') return { type: 'file', file: { filename: 'documento.pdf', file_data: `data:application/pdf;base64,${p.data}` } };
          if (p.mimeType.startsWith('text/')) return { type: 'text', text: decodeText(p.data) };
          return { type: 'text', text: unsupportedMedia(p.mimeType, 'openai') };
        default: return null;
      }
    }).filter(Boolean);
    if (content.length) out.push({ role: 'user', content });
  }
  return out;
}

function wrapError(err) {
  if (err instanceof OpenAI.APIConnectionTimeoutError) return new LLMError(err.message, { timeout: true, provider: 'openai', cause: err });
  if (err instanceof OpenAI.APIConnectionError) return new LLMError(err.message, { network: true, provider: 'openai', cause: err });
  if (err instanceof OpenAI.APIError) return new LLMError(err.message, { status: err.status, provider: 'openai', cause: err });
  return new LLMError(String(err?.message || err), { provider: 'openai', cause: err });
}

const parseArgs = (s) => {
  try { return JSON.parse(s || '{}'); } catch { return {}; }
};

export async function openaiChat(model, { system, messages, tools, timeoutMs }) {
  let res;
  try {
    res = await openaiClient().chat.completions.create({
      model,
      messages: toOpenAI(system, messages),
      ...(tools?.length ? {
        tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
      } : {}),
      // Sem temperature: modelos de raciocínio da OpenAI só aceitam o padrão.
      max_completion_tokens: config.openai.maxTokens,
      ...(config.openai.reasoningEffort ? { reasoning_effort: config.openai.reasoningEffort } : {}),
    }, { timeout: timeoutMs, maxRetries: 0 });
  } catch (err) {
    throw wrapError(err);
  }

  const choice = res.choices?.[0];
  const msg = choice?.message ?? {};
  if (msg.refusal) {
    return { text: '', toolCalls: [], finish: 'refusal', refusal: msg.refusal, message: { role: 'assistant', parts: [] } };
  }
  const text = (msg.content || '').trim();
  const toolCalls = (msg.tool_calls ?? []).filter((c) => c.type === 'function').map((c) => ({
    id: c.id || genId(), name: c.function.name, args: parseArgs(c.function.arguments),
  }));
  const finish = toolCalls.length ? 'tool'
    : choice?.finish_reason === 'length' ? 'length'
    : choice?.finish_reason === 'content_filter' ? 'refusal'
    : 'stop';
  return {
    text, toolCalls, finish,
    message: { role: 'assistant', parts: [...(text ? [{ type: 'text', text }] : []), ...toolCalls.map((c) => ({ type: 'tool_call', ...c }))] },
  };
}
