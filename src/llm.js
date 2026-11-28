import { GoogleGenAI } from '@google/genai';
import { config } from './config.js';
import { log } from './logger.js';
import { sleep } from './util.js';

const ai = new GoogleGenAI({
  apiKey: config.geminiKey,
  ...(config.geminiBaseUrl ? { httpOptions: { baseUrl: config.geminiBaseUrl } } : {}),
});

const RETRYABLE = new Set([429, 500, 503, 504]);

/** generateContent com retry/backoff para limite de taxa e instabilidade. */
export async function generate({ contents, systemInstruction, tools, temperature = 0.8, model = config.geminiModel }) {
  let attempt = 0;
  for (;;) {
    try {
      return await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction,
          temperature,
          ...(tools ? { tools, toolConfig: { functionCallingConfig: { mode: 'AUTO' } } } : {}),
        },
      });
    } catch (err) {
      const status = err?.status ?? err?.code;
      attempt += 1;
      if (!RETRYABLE.has(status) || attempt >= 4) throw err;
      const wait = 1500 * 2 ** (attempt - 1) + Math.random() * 500;
      log.warn({ status, attempt, wait }, 'Gemini indisponível/limite, tentando de novo');
      await sleep(wait);
    }
  }
}

export const responseText = (res) =>
  (res?.candidates?.[0]?.content?.parts ?? [])
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();

/** Transcreve áudio (nota de voz) em texto. */
export async function transcribeAudio(buffer, mimeType) {
  const res = await generate({
    temperature: 0,
    contents: [{
      role: 'user',
      parts: [
        { inlineData: { mimeType: normalizeAudioMime(mimeType), data: buffer.toString('base64') } },
        { text: 'Transcreva este áudio fielmente, no idioma falado. Responda só com a transcrição, sem comentários. Se não houver fala, responda exatamente: [sem fala]' },
      ],
    }],
  });
  return responseText(res);
}

function normalizeAudioMime(m = '') {
  const base = m.split(';')[0].trim();
  return base || 'audio/ogg';
}

/** Junta o resumo antigo com mensagens antigas num resumo novo e compacto. */
export async function summarize(previousSummary, transcript) {
  const res = await generate({
    temperature: 0.2,
    contents: [{
      role: 'user',
      parts: [{
        text:
`Você mantém o resumo de longo prazo de uma conversa de WhatsApp entre um usuário e um assistente.

RESUMO ATUAL:
${previousSummary || '(vazio)'}

MENSAGENS NOVAS A INCORPORAR:
${transcript}

Escreva o novo resumo em português, em tópicos curtos, com no máximo ~200 palavras. Preserve: fatos sobre o usuário, pedidos em aberto, combinados, decisões e o tom da relação. Descarte conversa fiada. Responda só com o resumo.`,
      }],
    }],
  });
  return responseText(res);
}
