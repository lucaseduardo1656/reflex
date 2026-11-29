import { GoogleGenAI } from '@google/genai';
import { config } from './config.js';
import { log } from './logger.js';
import { sleep } from './util.js';

export const ai = new GoogleGenAI({
  apiKey: config.geminiKey,
  ...(config.geminiBaseUrl ? { httpOptions: { baseUrl: config.geminiBaseUrl } } : {}),
});

const RETRYABLE = new Set([429, 500, 503, 504]);
const statusOf = (err) => err?.status ?? err?.code;
const isTimeout = (err) => err?.name === 'AbortError' || err?.name === 'TimeoutError' || /abort|timed? ?out/i.test(String(err?.message));
// Falhas de rede (ex.: "fetch failed: other side closed") também valem nova tentativa.
const isNetwork = (err) => err instanceof TypeError && /fetch failed/i.test(String(err?.message));

// Modelos que falharam recentemente ficam "de castigo" e são pulados até o prazo acabar,
// para não perder tempo batendo num modelo sobrecarregado a cada mensagem.
const cooldownUntil = new Map();
const isCooling = (m) => (cooldownUntil.get(m) ?? 0) > Date.now();

/** Gemini 3 aceita thinkingLevel; os outros modelos não. */
const thinkingFor = (model) =>
  /gemini-3/.test(model) && !/tts|audio/.test(model) && config.geminiThinking ? { thinkingConfig: { thinkingLevel: config.geminiThinking } } : {};

/**
 * generateContent com timeout, retry/backoff e modelos reserva.
 * Se um modelo estiver sobrecarregado ou travar, cai na hora para o próximo da lista
 * e deixa o que falhou de castigo por um tempo.
 */
export async function generate({
  contents, systemInstruction, tools, temperature = 0.8, model = config.geminiModel,
  fallbacks = config.geminiFallbackModels, extraConfig = {}, cooldownScope = 'chat',
}) {
  // O castigo é por uso (conversa, busca, voz): a busca falhar por cota não pode tirar o modelo da conversa.
  const key = (m) => `${cooldownScope}:${m}`;
  const all = [model, ...fallbacks.filter((m) => m !== model)];
  // functionCallingConfig só faz sentido quando há funções declaradas (não para googleSearch puro).
  const hasFunctions = tools?.some((t) => t.functionDeclarations?.length);
  const healthy = all.filter((m) => !isCooling(key(m)));
  const models = healthy.length ? healthy : all;
  let lastErr;
  for (const [i, current] of models.entries()) {
    const isLast = i === models.length - 1;
    // Com reserva disponível, uma tentativa basta; no último modelo insistimos um pouco mais.
    const maxAttempts = isLast ? 3 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await ai.models.generateContent({
          model: current,
          contents,
          config: {
            systemInstruction,
            temperature,
            abortSignal: AbortSignal.timeout(config.geminiTimeoutMs),
            ...thinkingFor(current),
            ...(tools ? { tools } : {}),
            ...(hasFunctions ? { toolConfig: { functionCallingConfig: { mode: 'AUTO' } } } : {}),
            ...extraConfig,
          },
        });
        cooldownUntil.delete(key(current));
        return res;
      } catch (err) {
        lastErr = err;
        const status = statusOf(err);
        const retryable = RETRYABLE.has(status) || isTimeout(err) || isNetwork(err);
        if (!retryable) throw err;
        log.warn({ model: current, status, timeout: isTimeout(err), attempt }, 'Gemini indisponível/lento');
        if (status === 429) break; // cota estourada não volta em segundos: vai direto pro próximo modelo
        if (attempt < maxAttempts) await sleep(1000 * 2 ** (attempt - 1) + Math.random() * 500);
      }
    }
    if (!isLast) {
      cooldownUntil.set(key(current), Date.now() + config.geminiCooldownMs);
      log.warn({ from: current, to: models[i + 1] }, 'trocando para modelo reserva');
    }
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
