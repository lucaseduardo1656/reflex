import { GoogleGenAI } from '@google/genai';
import { config } from './config.js';
import { log } from './logger.js';
import { sleep } from './util.js';

const ai = new GoogleGenAI({
  apiKey: config.geminiKey,
  ...(config.geminiBaseUrl ? { httpOptions: { baseUrl: config.geminiBaseUrl } } : {}),
});

const RETRYABLE = new Set([429, 500, 503, 504]);
const statusOf = (err) => err?.status ?? err?.code;
const isTimeout = (err) => err?.name === 'AbortError' || err?.name === 'TimeoutError' || /abort|timed? ?out/i.test(String(err?.message));
// Falhas de rede (ex.: "fetch failed: other side closed") também valem nova tentativa.
const isNetwork = (err) => err instanceof TypeError && /fetch failed/i.test(String(err?.message));

/**
 * generateContent com timeout, retry/backoff e modelos reserva.
 * Se o modelo principal estiver sobrecarregado ou travar, cai para o próximo da lista
 * em vez de deixar o usuário vendo "digitando..." por minutos.
 */
export async function generate({ contents, systemInstruction, tools, temperature = 0.8, model = config.geminiModel }) {
  const models = [model, ...config.geminiFallbackModels.filter((m) => m !== model)];
  let lastErr;
  for (const [i, current] of models.entries()) {
    const isLast = i === models.length - 1;
    const maxAttempts = isLast ? 3 : 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await ai.models.generateContent({
          model: current,
          contents,
          config: {
            systemInstruction,
            temperature,
            abortSignal: AbortSignal.timeout(config.geminiTimeoutMs),
            ...(tools ? { tools, toolConfig: { functionCallingConfig: { mode: 'AUTO' } } } : {}),
          },
        });
      } catch (err) {
        lastErr = err;
        const status = statusOf(err);
        const retryable = RETRYABLE.has(status) || isTimeout(err) || isNetwork(err);
        if (!retryable) throw err;
        log.warn({ model: current, status, timeout: isTimeout(err), attempt }, 'Gemini indisponível/lento');
        if (attempt < maxAttempts) await sleep(1000 * 2 ** (attempt - 1) + Math.random() * 500);
      }
    }
    if (!isLast) log.warn({ from: current, to: models[i + 1] }, 'trocando para modelo reserva');
  }
  throw lastErr;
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
