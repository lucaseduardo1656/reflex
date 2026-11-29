import { GoogleGenAI } from '@google/genai';
import { config } from '../config.js';
import { LLMError, genId, unsupportedMedia } from './common.js';

let client;
export function geminiClient() {
  client ??= new GoogleGenAI({
    apiKey: config.geminiKey,
    ...(config.geminiBaseUrl ? { httpOptions: { baseUrl: config.geminiBaseUrl } } : {}),
  });
  return client;
}

export const geminiAvailable = () => Boolean(config.geminiKey);

const isGemini3 = (model) => /gemini-3/.test(model);

/** Gemini 3 aceita thinkingLevel (menos raciocínio = mais rápido); modelos de voz/áudio não. */
export const thinkingFor = (model) =>
  isGemini3(model) && !/tts|audio/.test(model) && config.geminiThinking
    ? { thinkingConfig: { thinkingLevel: config.geminiThinking } }
    : {};

const GEMINI_MEDIA = /^(image\/(png|jpeg|webp|heic|heif)|application\/pdf|text\/.+|video\/.+|audio\/.+)$/;

/** Formato neutro → contents do Gemini (papéis alternados, mesclando os repetidos). */
export function toGemini(messages, model) {
  const contents = [];
  for (const m of messages) {
    const role = m.role === 'assistant' ? 'model' : 'user';
    let parts;
    if (m.role === 'assistant' && m.raw?.provider === 'gemini') {
      parts = m.raw.content.parts; // intacto: preserva as assinaturas de raciocínio
    } else {
      parts = m.parts.map((p) => {
        switch (p.type) {
          case 'text': return { text: p.text };
          case 'media': return GEMINI_MEDIA.test(p.mimeType)
            ? { inlineData: { mimeType: p.mimeType, data: p.data } }
            : { text: unsupportedMedia(p.mimeType, 'gemini') };
          case 'tool_call': return {
            functionCall: { ...(p.id.startsWith('gen_') ? {} : { id: p.id }), name: p.name, args: p.args ?? {} },
            // Chamada que veio de outro provedor não tem assinatura de raciocínio, e o Gemini 3 exige uma.
            // Vai sempre: aliases como "gemini-flash-lite-latest" também são Gemini 3 sem dizer no nome.
            thoughtSignature: 'skip_thought_signature_validator',
          };
          case 'tool_result': return {
            functionResponse: { ...(p.id.startsWith('gen_') ? {} : { id: p.id }), name: p.name, response: p.result },
          };
          default: return null;
        }
      }).filter(Boolean);
    }
    if (!parts.length) continue;
    const last = contents.at(-1);
    if (last?.role === role) last.parts.push(...parts);
    else contents.push({ role, parts: [...parts] });
  }
  return contents;
}

function wrapError(err) {
  if (err instanceof LLMError) return err;
  const status = err?.status ?? (typeof err?.code === 'number' ? err.code : undefined);
  const timeout = err?.name === 'AbortError' || err?.name === 'TimeoutError' || /abort|timed? ?out/i.test(String(err?.message));
  const network = err instanceof TypeError && /fetch failed/i.test(String(err?.message));
  return new LLMError(String(err?.message || err).slice(0, 500), { status, timeout, network, provider: 'gemini', cause: err });
}

export async function geminiChat(model, { system, messages, tools, temperature = 0.8, timeoutMs }) {
  let res;
  try {
    res = await geminiClient().models.generateContent({
      model,
      contents: toGemini(messages, model),
      config: {
        ...(system ? { systemInstruction: system } : {}),
        temperature,
        abortSignal: AbortSignal.timeout(timeoutMs),
        ...thinkingFor(model),
        ...(tools?.length ? {
          tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }],
          toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
        } : {}),
      },
    });
  } catch (err) {
    throw wrapError(err);
  }

  const candidate = res?.candidates?.[0];
  const content = candidate?.content;
  const nativeParts = content?.parts ?? [];
  const text = nativeParts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('').trim();
  const toolCalls = nativeParts.filter((p) => p.functionCall).map((p) => ({
    id: p.functionCall.id || genId(), name: p.functionCall.name, args: p.functionCall.args ?? {},
  }));
  const parts = [
    ...(text ? [{ type: 'text', text }] : []),
    ...toolCalls.map((c) => ({ type: 'tool_call', ...c })),
  ];
  const reason = candidate?.finishReason;
  const finish = toolCalls.length ? 'tool'
    : reason === 'STOP' ? 'stop'
    : reason === 'MAX_TOKENS' ? 'length'
    : /SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION/.test(reason || '') || res?.promptFeedback?.blockReason ? 'refusal'
    : content ? 'stop' : 'other';
  return {
    text, toolCalls, finish,
    message: { role: 'assistant', parts, ...(content ? { raw: { provider: 'gemini', model, content } } : {}) },
  };
}
