import { config } from './config.js';
import { generate, responseText } from './llm.js';
import { chat } from './models/index.js';
import { log } from './logger.js';

const URL_RE = /https?:\/\/[^\s<>"')]+/g;
const UA = () => config.webUserAgent;
const PAGE_CHARS = 6000;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
// &aacute; &ccedil; &atilde; ... → letra + acento combinado
const MARKS = { acute: '\u0301', grave: '\u0300', circ: '\u0302', tilde: '\u0303', uml: '\u0308', cedil: '\u0327' };
const decode = (s) => s
  .replace(/&([a-zA-Z])(acute|grave|circ|tilde|uml|cedil);/g, (_, l, m) => (l + MARKS[m]).normalize('NFC'))
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);

/** HTML → texto legível (sem scripts, menus nem tags). */
export function htmlToText(html) {
  return decode(String(html)
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function get(url, ms = 10_000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA(), 'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.6' },
    redirect: 'follow',
    signal: AbortSignal.timeout(ms),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

/** Baixa uma página e devolve só o texto (limitado). */
export async function fetchPage(url) {
  const res = await get(url);
  const type = res.headers.get('content-type') || '';
  if (!/text|html|json|xml/.test(type)) throw new Error(`conteúdo não suportado (${type})`);
  const body = (await res.text()).slice(0, 1_500_000);
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1]?.trim() || '');
  const text = /html/.test(type) ? htmlToText(body) : body;
  return { url: res.url || url, title, text: text.slice(0, PAGE_CHARS) };
}

/** Busca no DuckDuckGo (versão HTML, sem chave de API). */
export async function duckSearch(query, max = 6) {
  const res = await get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=br-pt`);
  const html = await res.text();
  // 202 + página "anomaly" = o DuckDuckGo recusou a busca automatizada (comum em IP de datacenter).
  if (res.status === 202 || /anomaly-modal|challenge-form/.test(html)) {
    throw new Error('o DuckDuckGo recusou a busca automatizada deste IP');
  }
  const results = [];
  // Cada resultado começa no link de título (class="result__a"); o resumo vem logo depois.
  for (const chunk of html.split(/(?=<a[^>]*class="result__a")/).slice(1)) {
    const a = /<a([^>]*)>([\s\S]*?)<\/a>/.exec(chunk);
    let href = decode(/href="([^"]+)"/.exec(a?.[1] || '')?.[1] || '');
    const uddg = /[?&]uddg=([^&]+)/.exec(href)?.[1];
    if (uddg) href = decodeURIComponent(uddg);
    if (href.startsWith('//')) href = `https:${href}`;
    if (!/^https?:/.test(href) || /duckduckgo\.com\/y\.js|ad_domain|ad_provider/.test(href)) continue; // pula anúncios
    const snippet = /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/.exec(chunk)?.[1] || '';
    results.push({ title: htmlToText(a[2]), url: href, snippet: htmlToText(snippet) });
    if (results.length >= max) break;
  }
  if (!results.length) throw new Error('nenhum resultado (a busca pode ter sido bloqueada)');
  return results;
}

const nowLine = () => `Hoje é ${new Date().toLocaleString('pt-BR', { timeZone: config.timezone })} (${config.timezone}).`;

/** 1) Google Search do próprio Gemini (precisa da API com cobrança ativada). */
async function viaGrounding(query, links) {
  const [model, ...fallbacks] = config.webModels;
  const tools = links.length ? [{ googleSearch: {} }, { urlContext: {} }] : [{ googleSearch: {} }];
  const res = await generate({
    model, fallbacks, tools, temperature: 0.2, cooldownScope: 'web',
    contents: [{ role: 'user', parts: [{ text:
`Pesquise e responda em português do Brasil, de forma objetiva e factual, com números, datas e nomes quando houver.
${nowLine()}
${links.length ? `Leia também estes links:\n${links.join('\n')}\n` : ''}
Pergunta: ${query}` }] }],
  });
  const answer = responseText(res);
  if (!answer) throw new Error('resposta vazia');
  const sources = (res?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [])
    .map((c) => c.web).filter(Boolean).map((w) => ({ title: w.title, url: w.uri })).slice(0, 5);
  return { ok: true, via: 'google', answer, sources };
}

/** 2) O próprio bot busca (DuckDuckGo) e lê as páginas; o Gemini só resume. */
async function viaLocal(query, links) {
  let results = [];
  if (!links.length || query.replace(URL_RE, '').trim().length > 15) {
    results = await duckSearch(query).catch((err) => {
      if (!links.length) throw err;
      return [];
    });
  }
  const toRead = [...links, ...results.map((r) => r.url).filter((u) => !links.includes(u))].slice(0, links.length + 3);
  const pages = (await Promise.allSettled(toRead.map(fetchPage)))
    .filter((p) => p.status === 'fulfilled' && p.value.text.length > 200).map((p) => p.value);
  if (!pages.length && !results.length) throw new Error('não consegui abrir nenhuma página');

  const material = [
    results.length ? `RESULTADOS DA BUSCA:\n${results.map((r, i) => `${i + 1}. ${r.title} — ${r.url}\n   ${r.snippet}`).join('\n')}` : '',
    ...pages.map((p) => `PÁGINA: ${p.title || p.url}\nURL: ${p.url}\n${p.text}`),
  ].filter(Boolean).join('\n\n---\n\n');

  const res = await chat({
    temperature: 0.2, scope: 'web-local',
    messages: [{ role: 'user', parts: [{ type: 'text', text:
`Com base SOMENTE no material abaixo (buscado agora na internet), responda à pergunta em português do Brasil, de forma objetiva, com números/datas quando houver. Se o material não responder, diga isso claramente. Não invente.
${nowLine()}
Pergunta: ${query}

${material}` }] }],
  });
  const answer = res.text;
  if (!answer) throw new Error('resposta vazia');
  const sources = (pages.length ? pages : results).slice(0, 4).map((p) => ({ title: p.title, url: p.url }));
  return { ok: true, via: 'busca própria', answer, sources };
}

/** 3) Último recurso para links: o Google lê a página (urlContext). Nem todo site deixa. */
async function viaUrlContext(query, links) {
  const [model, ...fallbacks] = config.webModels;
  const res = await generate({
    model, fallbacks, tools: [{ urlContext: {} }], temperature: 0.2, cooldownScope: 'web-url',
    contents: [{ role: 'user', parts: [{ text: `Leia os links e responda em português do Brasil.\n${nowLine()}\n${links.join('\n')}\n\nPergunta: ${query}` }] }],
  });
  const statuses = res?.candidates?.[0]?.urlContextMetadata?.urlMetadata ?? [];
  if (statuses.length && statuses.every((s) => !/SUCCESS/.test(s.urlRetrievalStatus))) throw new Error('o Google não conseguiu abrir os links');
  const answer = responseText(res);
  if (!answer) throw new Error('resposta vazia');
  return { ok: true, via: 'leitura de link', answer, sources: links.map((url) => ({ url })) };
}

/**
 * Pesquisa na internet e/ou lê links, tentando o melhor caminho disponível.
 * @returns {{ ok: boolean, answer?: string, sources?: {title?:string,url:string}[], error?: string }}
 */
export async function searchWeb(query, urls = []) {
  const links = [...new Set([...(urls || []), ...(String(query).match(URL_RE) || [])])].slice(0, 5);
  const steps = [['google', viaGrounding], ['local', viaLocal], ...(links.length ? [['urlContext', viaUrlContext]] : [])];
  const errors = [];
  for (const [name, step] of steps) {
    try {
      const result = await step(query, links);
      log.info({ via: name, query: query.slice(0, 80) }, '🌐 pesquisa ok');
      return result;
    } catch (err) {
      errors.push(`${name}: ${err?.status || err?.cause?.code || err?.message}`);
      log.warn({ via: name, err: err?.message?.slice(0, 200), status: err?.status }, 'caminho de pesquisa falhou');
    }
  }
  return {
    ok: false,
    error: `Não consegui acessar a internet agora (${errors.join('; ')}). Avise o usuário de forma breve e responda com o que você já sabe, deixando claro que pode estar desatualizado.`,
  };
}
