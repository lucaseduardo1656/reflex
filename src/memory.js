import { config } from './config.js';
import { store } from './db.js';
import { geminiClient } from './models/gemini.js';
import { log } from './logger.js';

/**
 * Memória de longo prazo com busca por relevância.
 * Cada fato vira um vetor (embedding); a conversa atual também. Os fatos mais
 * parecidos com o assunto do momento são os que entram no prompt.
 */

const normalize = (values) => {
  const v = Float32Array.from(values);
  const n = Math.hypot(...v) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
};

/** Similaridade de cosseno entre vetores já normalizados (= produto escalar). */
export const cosine = (a, b) => {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i];
  return s;
};

const toBlob = (vec) => new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
const fromBlob = (blob) => (blob ? new Float32Array(new Uint8Array(blob).buffer.slice(0)) : null);

/** Gera embeddings (normalizados) para vários textos de uma vez. */
export async function embed(texts, taskType) {
  if (!texts.length) return [];
  if (!config.geminiKey) throw new Error('A busca de memória usa embeddings do Gemini: defina GEMINI_API_KEY.');
  const res = await geminiClient().models.embedContent({
    model: config.embeddingModel,
    contents: texts,
    config: { taskType, outputDimensionality: config.embeddingDim, abortSignal: AbortSignal.timeout(15_000) },
  });
  const out = res?.embeddings ?? [];
  if (out.length !== texts.length) throw new Error(`embeddings: esperava ${texts.length}, veio ${out.length}`);
  return out.map((e) => normalize(e.values));
}

/** Calcula e salva o embedding de uma memória (ex.: logo após save_memory). */
export async function indexMemory(id, fact) {
  const [vec] = await embed([fact], 'RETRIEVAL_DOCUMENT');
  store.setMemoryEmbedding(id, toBlob(vec), config.embeddingModel);
  return vec;
}

/** Memórias do chat com vetor; calcula os que faltam (memórias antigas ou modelo trocado). */
async function loadIndexed(chatId) {
  const rows = store.memoriesFull(chatId).map((r) => ({
    id: r.id, fact: r.fact, ts: r.ts,
    vec: r.emb_model === config.embeddingModel ? fromBlob(r.embedding) : null,
  }));
  const missing = rows.filter((r) => !r.vec);
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    const vecs = await embed(chunk.map((r) => r.fact), 'RETRIEVAL_DOCUMENT');
    chunk.forEach((r, j) => {
      r.vec = vecs[j];
      store.setMemoryEmbedding(r.id, toBlob(vecs[j]), config.embeddingModel);
    });
  }
  if (missing.length) log.info({ chatId, n: missing.length }, '🧠 memórias indexadas');
  return rows;
}

/** As memórias mais parecidas com um texto. */
export async function searchMemories(chatId, query, k = config.memoryTopK) {
  const rows = await loadIndexed(chatId);
  if (!rows.length) return [];
  const [q] = await embed([query], 'RETRIEVAL_QUERY');
  return rows
    .map((r) => ({ id: r.id, fact: r.fact, score: cosine(q, r.vec) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/**
 * Memórias que entram no prompt desta rodada.
 * @returns {Promise<{ memories: {id:number,fact:string}[], total: number, mode: 'all'|'relevant'|'recent' }>}
 */
export async function memoriesForPrompt(chatId, conversationText) {
  const total = store.countMemories(chatId);
  if (total <= config.memoryAllMax) return { memories: store.memories(chatId), total, mode: 'all' };

  const all = store.memories(chatId);
  // Sem Gemini não há embeddings: vão as mais recentes.
  if (!config.geminiKey) return { memories: all.slice(-(config.memoryTopK + config.memoryRecent)), total, mode: 'recent' };
  const recent = all.slice(-config.memoryRecent);
  try {
    const top = await searchMemories(chatId, conversationText.slice(-4000), config.memoryTopK);
    const picked = new Map([...top, ...recent].map((m) => [m.id, { id: m.id, fact: m.fact }]));
    return { memories: [...picked.values()].sort((a, b) => a.id - b.id), total, mode: 'relevant' };
  } catch (err) {
    // Sem embeddings (cota, rede): cai para as mais recentes, que é o melhor palpite sem busca.
    log.warn({ err: err?.message, chatId }, 'busca de memória falhou; usando as mais recentes');
    return { memories: all.slice(-(config.memoryTopK + config.memoryRecent)), total, mode: 'recent' };
  }
}

/** Memórias muito parecidas com um fato recém-salvo (provável repetição ou versão antiga). */
export async function similarMemories(chatId, id, vec) {
  const rows = await loadIndexed(chatId);
  return rows
    .filter((r) => r.id !== id)
    .map((r) => ({ id: r.id, fact: r.fact, score: Number(cosine(vec, r.vec).toFixed(3)) }))
    .filter((r) => r.score >= config.memoryDupScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}
