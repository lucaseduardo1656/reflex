import { config } from './config.js';
import { generate, responseText } from './llm.js';
import { log } from './logger.js';

const URL_RE = /https?:\/\/[^\s<>"')]+/g;

/**
 * Pesquisa na internet usando o Google Search do próprio Gemini (grounding)
 * e/ou lê links informados (urlContext). Roda numa chamada separada do agente,
 * porque nem todo modelo aceita ferramentas nativas junto com funções.
 * @returns {{ ok: boolean, answer?: string, sources?: {title:string,url:string}[], error?: string }}
 */
export async function searchWeb(query, urls = []) {
  const links = [...new Set([...(urls || []), ...(String(query).match(URL_RE) || [])])].slice(0, 20);
  const prompt =
`Pesquise e responda em português do Brasil, de forma objetiva e factual, com números, datas e nomes quando houver.
Hoje é ${new Date().toLocaleString('pt-BR', { timeZone: config.timezone })} (${config.timezone}).
${links.length ? `Leia também estes links:\n${links.join('\n')}\n` : ''}
Pergunta: ${query}`;

  // Com links, tenta busca + leitura; se a busca estiver indisponível (cota/plano), tenta só a leitura.
  const attempts = links.length
    ? [[{ googleSearch: {} }, { urlContext: {} }], [{ urlContext: {} }]]
    : [[{ googleSearch: {} }]];

  let lastErr;
  for (const tools of attempts) {
    try {
      const [model, ...fallbacks] = config.webModels;
      const res = await generate({
        model, fallbacks, tools, temperature: 0.2, cooldownScope: 'web',
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
      });
      const answer = responseText(res);
      const meta = res?.candidates?.[0]?.groundingMetadata;
      const sources = (meta?.groundingChunks ?? [])
        .map((c) => c.web).filter(Boolean)
        .map((w) => ({ title: w.title, url: w.uri }))
        .slice(0, 5);
      if (answer) return { ok: true, answer, sources, searched: meta?.webSearchQueries ?? [] };
    } catch (err) {
      lastErr = err;
      log.warn({ status: err?.status, tools: tools.map((t) => Object.keys(t)[0]) }, 'busca na internet falhou');
    }
  }
  const status = lastErr?.status;
  return {
    ok: false,
    error: status === 429 || status === 403
      ? 'A busca na internet está indisponível agora (limite/plano da API do Gemini). Avise o usuário e responda com o que você já sabe, deixando claro que pode estar desatualizado.'
      : `Falha na busca: ${lastErr?.message || 'sem resposta'}`,
  };
}
