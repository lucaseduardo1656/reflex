import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { LLMError, decodeText, unsupportedMedia } from './common.js';

let client;
function anthropicClient() {
  client ??= new Anthropic({
    ...(config.anthropic.apiKey ? { apiKey: config.anthropic.apiKey } : {}),
    ...(config.anthropic.authToken ? { authToken: config.anthropic.authToken } : {}),
    ...(config.anthropic.baseUrl ? { baseURL: config.anthropic.baseUrl } : {}),
    maxRetries: 0, // quem tenta de novo / troca de modelo é o nosso roteador
  });
  return client;
}

export const anthropicAvailable = () => Boolean(config.anthropic.apiKey || config.anthropic.authToken);

const IMAGE = /^image\/(png|jpeg|gif|webp)$/;
// Modelos com fallback de recusa no servidor (parâmetro `fallbacks`).
const SERVER_FALLBACK = /^claude-(fable-5|mythos-5|opus-5|sonnet-5-5)/;
// Modelos antigos que não aceitam output_config.effort.
const NO_EFFORT = /^claude-(haiku-4|sonnet-4-5|3)/;

/** Formato neutro → messages da API da Anthropic. */
export function toAnthropic(messages, model) {
  const out = [];
  for (const m of messages) {
    let content;
    if (m.role === 'assistant' && m.raw?.provider === 'anthropic' && m.raw.model === model) {
      content = m.raw.content; // intacto: preserva blocos de thinking no meio do loop de ferramentas
    } else {
      content = m.parts.map((p) => {
        switch (p.type) {
          case 'text': return p.text ? { type: 'text', text: p.text } : null;
          case 'tool_call': return { type: 'tool_use', id: p.id, name: p.name, input: p.args ?? {} };
          case 'tool_result': return {
            type: 'tool_result', tool_use_id: p.id,
            content: JSON.stringify(p.result ?? {}),
            ...(p.result?.ok === false ? { is_error: true } : {}),
          };
          case 'media':
            if (IMAGE.test(p.mimeType)) return { type: 'image', source: { type: 'base64', media_type: p.mimeType, data: p.data } };
            if (p.mimeType === 'application/pdf') return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: p.data } };
            if (p.mimeType.startsWith('text/')) return { type: 'document', source: { type: 'text', media_type: 'text/plain', data: decodeText(p.data) } };
            return { type: 'text', text: unsupportedMedia(p.mimeType, 'anthropic') };
          default: return null;
        }
      }).filter(Boolean);
      // Numa mensagem de resultados, os tool_result vêm primeiro.
      content.sort((a, b) => (b.type === 'tool_result') - (a.type === 'tool_result'));
    }
    if (!content.length) continue;
    out.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content });
  }
  return out;
}

function wrapError(err) {
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new LLMError(err.message, { timeout: true, provider: 'anthropic', cause: err });
  if (err instanceof Anthropic.APIConnectionError) return new LLMError(err.message, { network: true, provider: 'anthropic', cause: err });
  if (err instanceof Anthropic.APIError) return new LLMError(err.message, { status: err.status, provider: 'anthropic', cause: err });
  return new LLMError(String(err?.message || err), { provider: 'anthropic', cause: err });
}

export async function anthropicChat(model, { system, messages, tools, timeoutMs }) {
  const params = {
    model,
    max_tokens: config.anthropic.maxTokens,
    ...(system ? { system } : {}),
    messages: toAnthropic(messages, model),
    ...(tools?.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
    // Sem temperature: os modelos atuais recusam parâmetros de amostragem. O controle é o esforço.
    ...(config.anthropic.effort && !NO_EFFORT.test(model) ? { output_config: { effort: config.anthropic.effort } } : {}),
  };
  const options = { timeout: timeoutMs, maxRetries: 0 };
  let res;
  try {
    res = config.anthropic.refusalFallback && SERVER_FALLBACK.test(model)
      ? await anthropicClient().beta.messages.create(
        { ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, options)
      : await anthropicClient().messages.create(params, options);
  } catch (err) {
    throw wrapError(err);
  }

  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  const toolCalls = res.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input ?? {} }));
  const finish = res.stop_reason === 'refusal' ? 'refusal'
    : res.stop_reason === 'tool_use' ? 'tool'
    : res.stop_reason === 'max_tokens' ? 'length'
    : 'stop';
  const parts = [
    ...(text ? [{ type: 'text', text }] : []),
    ...toolCalls.map((c) => ({ type: 'tool_call', ...c })),
  ];
  return {
    text: finish === 'refusal' ? '' : text,
    toolCalls: finish === 'refusal' ? [] : toolCalls,
    finish,
    refusal: finish === 'refusal' ? (res.stop_details?.category || 'refusal') : undefined,
    // raw.model = o modelo PEDIDO, para reenviar a resposta (com thinking) no mesmo loop.
    message: { role: 'assistant', parts, raw: { provider: 'anthropic', model, content: res.content } },
  };
}
