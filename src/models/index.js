import { config, providerOf, modelOf } from '../config.js';
import { log } from '../logger.js';
import { sleep } from '../util.js';
import { toJsonSchema } from './common.js';
import { geminiChat, geminiAvailable } from './gemini.js';
import { anthropicChat, anthropicAvailable } from './anthropic.js';
import { openaiChat, openaiAvailable } from './openai.js';

const ADAPTERS = {
  gemini: { chat: geminiChat, available: geminiAvailable },
  anthropic: { chat: anthropicChat, available: anthropicAvailable },
  openai: { chat: openaiChat, available: openaiAvailable },
};

// 529 = Anthropic sobrecarregada.
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504, 529]);

// Modelos que falharam recentemente ficam "de castigo" e são pulados até o prazo acabar.
const cooldownUntil = new Map();
const warnedNoKey = new Set();

/** Normaliza "claude-opus-5-5" → "anthropic:claude-opus-5-5". */
export const normalizeSpec = (spec) => `${providerOf(spec)}:${modelOf(spec)}`;

/** Lista de modelos a tentar, sem repetidos e só com provedores que têm chave. */
function chain(model, fallbacks) {
  const out = [];
  for (const spec of [model, ...fallbacks].map(normalizeSpec)) {
    if (out.includes(spec)) continue;
    const provider = providerOf(spec);
    if (!ADAPTERS[provider]?.available()) {
      if (!warnedNoKey.has(spec)) {
        warnedNoKey.add(spec);
        log.warn({ model: spec }, `sem chave para ${provider}; pulando este modelo`);
      }
      continue;
    }
    out.push(spec);
  }
  return out;
}

/**
 * Conversa com o modelo configurado, no formato neutro (ver models/common.js).
 * Tenta o principal e cai para os reservas (de qualquer provedor) se ele falhar, travar ou estourar a cota.
 * @returns {Promise<{ text: string, toolCalls: {id,name,args}[], message: object, finish: string, model: string }>}
 */
export async function chat({
  system, messages, tools, temperature,
  model = config.llmModel, fallbacks = config.llmFallbackModels, scope = 'chat',
}) {
  const specs = chain(model, fallbacks);
  if (!specs.length) throw new Error('Nenhum modelo de conversa disponível (falta chave de API).');
  const key = (s) => `${scope}:${s}`;
  const healthy = specs.filter((s) => (cooldownUntil.get(key(s)) ?? 0) <= Date.now());
  const order = healthy.length ? healthy : specs;
  const jsonTools = tools?.map((t) => ({ name: t.name, description: t.description, parameters: toJsonSchema(t.parameters) }));

  let lastErr;
  for (const [i, spec] of order.entries()) {
    const provider = providerOf(spec);
    const name = modelOf(spec);
    const isLast = i === order.length - 1;
    // Com reserva disponível, uma tentativa basta; no último modelo insistimos um pouco mais.
    const maxAttempts = isLast ? 3 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await ADAPTERS[provider].chat(name, {
          system, messages, tools: jsonTools, temperature, timeoutMs: config.llmTimeoutMs,
        });
        cooldownUntil.delete(key(spec));
        return { ...res, model: spec };
      } catch (err) {
        lastErr = err;
        const retryable = RETRYABLE.has(err.status) || err.timeout || err.network;
        log.warn({ model: spec, status: err.status, timeout: err.timeout, attempt, err: err.message?.slice(0, 160) }, 'modelo indisponível/lento');
        // Erro de configuração (chave errada, modelo inexistente): outro provedor ainda pode funcionar.
        if (!retryable && isLast) throw err;
        if (!retryable || err.status === 429) break; // cota estourada não volta em segundos
        if (attempt < maxAttempts) await sleep(1000 * 2 ** (attempt - 1) + Math.random() * 500);
      }
    }
    if (!isLast) {
      cooldownUntil.set(key(spec), Date.now() + config.llmCooldownMs);
      log.warn({ from: spec, to: order[i + 1] }, 'trocando para modelo reserva');
    }
  }
  throw lastErr;
}
