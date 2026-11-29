/**
 * Autoteste offline: não usa WhatsApp nem a API real do Gemini.
 * Sobe um Gemini falso local e roda o agente de ponta a ponta com um provider falso.
 *   npm run check
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assist-test-'));
process.chdir(tmp);

// --- Gemini falso ---------------------------------------------------------
const calls = [];
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = JSON.parse(raw);
    res.setHeader('content-type', 'application/json');
    // Embeddings falsos: saco de palavras com hash, então textos com palavras em comum ficam parecidos.
    if (/embedContent/i.test(req.url)) {
      const reqs = body.requests ?? [body];
      const vec = (text) => {
        const v = new Array(64).fill(0);
        for (const w of String(text).toLowerCase().normalize('NFD').replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter((x) => x.length > 2)) {
          let h = 0;
          for (const c of w) h = (h * 31 + c.charCodeAt(0)) >>> 0;
          v[h % 64] += 1;
        }
        v[63] += 0.01; // evita vetor zero
        return v;
      };
      const embeddings = reqs.map((r) => ({ values: vec(r.content.parts.map((p) => p.text).join(' ')) }));
      res.end(JSON.stringify(body.requests ? { embeddings } : { embedding: embeddings[0] }));
      return;
    }
    calls.push(body);
    const last = body.contents.at(-1);
    const hasToolResult = last.parts.some((p) => p.functionResponse);
    const parts = hasToolResult
      ? [{ text: 'Prontinho, Lu!\n---\nTe lembro amanhã às 9h ⏰' }]
      : [
          { text: 'Opa!' },
          { functionCall: { name: 'react_to_message', args: { message_ref: 'm2', emoji: '❤️' } } },
          { functionCall: { name: 'save_memory', args: { fact: 'Prefere ser chamado de Lu' } } },
          { functionCall: { name: 'create_reminder', args: { text: 'Ligar pro dentista', when_iso: new Date(Date.now() + 864e5).toISOString() } } },
          { functionCall: { name: 'send_checklist_pdf', args: { title: 'Mudança', items: ['Caixas', 'Fita', 'Marcador ✨'] } } },
        ];
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] }));
  });
});
await new Promise((r) => fake.listen(0, r));

// --- Anthropic e OpenAI falsos ---------------------------------------------
const seen = { anthropic: [], openai: [] };
const fail = { anthropic: 0 }; // quantas próximas chamadas da Anthropic devem falhar com 529
const jsonServer = (handler) => http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const [status, body] = handler(req, JSON.parse(raw || '{}'));
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
});
const fakeAnthropic = jsonServer((req, body) => {
  seen.anthropic.push({ url: req.url, beta: req.headers['anthropic-beta'], body });
  if (fail.anthropic > 0) {
    fail.anthropic--;
    return [529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }];
  }
  const last = body.messages.at(-1);
  const answered = Array.isArray(last.content) && last.content.some((b) => b.type === 'tool_result');
  const content = answered
    ? [{ type: 'text', text: 'Anotado, Lu! ☕' }]
    : [
        { type: 'thinking', thinking: '', signature: 'sig-123' },
        { type: 'text', text: 'Opa!' },
        { type: 'tool_use', id: 'toolu_01', name: 'save_memory', input: { fact: 'Gosta de café' } },
      ];
  return [200, {
    id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content,
    stop_reason: answered ? 'end_turn' : 'tool_use', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
  }];
});
const fakeOpenAI = jsonServer((req, body) => {
  seen.openai.push({ url: req.url, body });
  const answered = body.messages.at(-1).role === 'tool';
  const message = answered
    ? { role: 'assistant', content: 'Anotado! 🏖️', refusal: null }
    : { role: 'assistant', content: null, refusal: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'save_memory', arguments: '{"fact":"Mora em Recife"}' } }] };
  return [200, {
    id: 'chatcmpl-1', object: 'chat.completion', created: 1, model: body.model,
    choices: [{ index: 0, message, finish_reason: answered ? 'stop' : 'tool_calls' }],
  }];
});
await new Promise((r) => fakeAnthropic.listen(0, r));
await new Promise((r) => fakeOpenAI.listen(0, r));
process.env.ANTHROPIC_API_KEY = 'test';
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${fakeAnthropic.address().port}`;
process.env.OPENAI_API_KEY = 'test';
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${fakeOpenAI.address().port}/v1`;
process.env.GEMINI_API_KEY = 'test';
process.env.GEMINI_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
process.env.LOG_LEVEL = 'silent';

const { splitBubbles, toWhatsAppFormat, nowInfo } = await import('../src/util.js');
const { createInbox } = await import('../src/inbox.js');
const { checklistPdf } = await import('../src/pdf.js');
const { store } = await import('../src/db.js');
const { runAgent } = await import('../src/agent.js');

let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };

// --- util -----------------------------------------------------------------
assert.deepEqual(splitBubbles('Oi!\n---\nTudo bem?\n\n---\n**Bora**'), ['Oi!', 'Tudo bem?', '*Bora*']);
assert.deepEqual(splitBubbles('[m1] só um'), ['só um']);
assert.equal(splitBubbles('x'.repeat(9000)).length, 3);
ok('splitBubbles');
assert.equal(toWhatsAppFormat('## Título\n- item\n~~x~~'), '*Título*\n• item\n~x~');
ok('toWhatsAppFormat');
assert.match(nowInfo('America/Sao_Paulo').iso, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
ok('nowInfo');

// --- debounce -------------------------------------------------------------
{
  const batches = [];
  const inbox = createInbox({ debounceMs: 80, handler: async (chat, b) => { batches.push(b.map((m) => m.text)); await new Promise((r) => setTimeout(r, 120)); } });
  inbox.push({ chatId: 'a', text: '1' });
  await new Promise((r) => setTimeout(r, 30));
  inbox.push({ chatId: 'a', text: '2' });
  await new Promise((r) => setTimeout(r, 130)); // primeiro lote rodando
  inbox.push({ chatId: 'a', text: '3' });
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(batches, [['1', '2'], ['3']]);
  ok('debounce agrupa mensagens e respeita o lock');
}

// --- pdf ------------------------------------------------------------------
{
  const buf = await checklistPdf({ title: 'Viagem ✈️', items: ['Passaporte', { text: 'Carregador', done: true }], notes: 'Não esquecer!' });
  assert.equal(buf.subarray(0, 4).toString(), '%PDF');
  ok(`checklistPdf (${buf.length} bytes)`);
}

// --- agente ponta a ponta -------------------------------------------------
{
  const sent = [];
  const provider = {
    name: 'fake',
    isReady: () => true,
    sendText: async (c, t) => sent.push(['text', t]),
    sendDocument: async (c, b, f) => sent.push(['doc', f, b.length]),
    react: async (c, id, e) => sent.push(['react', id, e]),
    typing: async () => {},
    markRead: async () => {},
  };
  const chatId = '5511999999999@s.whatsapp.net';
  store.touchUser(chatId, 'Lucas');
  const { said, actions } = await runAgent({
    chatId,
    provider,
    items: [
      { ref: 'm1', id: 'ID1', text: 'me chama de Lu' },
      { ref: 'm2', id: 'ID2', text: 'e me lembra do dentista amanhã 9h, valeu!' },
    ],
    say: async (b) => b.forEach((t) => sent.push(['text', t])),
  });
  assert.deepEqual(said, ['Opa!', 'Prontinho, Lu!', 'Te lembro amanhã às 9h ⏰']);
  assert.ok(sent.some((s) => s[0] === 'react' && s[1] === 'ID2' && s[2] === '❤️'));
  assert.ok(sent.some((s) => s[0] === 'doc' && s[1] === 'mudanca.pdf'));
  assert.equal(store.memories(chatId)[0].fact, 'Prefere ser chamado de Lu');
  assert.equal(store.pendingReminders(chatId).length, 1);
  assert.equal(actions.length, 3);
  assert.equal(store.history(chatId).length, 2);
  // 2ª chamada deve conter o functionResponse e o system prompt com contexto
  assert.ok(calls[1].contents.at(-1).parts.every((p) => p.functionResponse));
  assert.match(calls[0].systemInstruction.parts[0].text, /Lucas/);
  ok('agente: texto + reação + memória + lembrete + PDF');
}

// --- memória por relevância -----------------------------------------------
{
  const { memoriesForPrompt, searchMemories } = await import('../src/memory.js');
  const { config } = await import('../src/config.js');
  const chatId = 'mem@test';
  const facts = [
    'Mora em Goiânia', 'Torce para o Flamengo', 'Tem um cachorro chamado Thor', 'É alérgico a camarão',
    'Trabalha como desenvolvedor backend', 'Treina na academia às 6h', 'A mãe se chama Ana',
    'Gosta de café sem açúcar', 'Estuda inglês à noite', 'Tem uma moto vermelha',
  ];
  facts.forEach((f) => store.addMemory(chatId, f)); // sem embedding: serão indexadas na primeira busca

  // Poucas memórias: todas vão, sem chamar a API.
  config.memoryAllMax = 50;
  let r = await memoriesForPrompt(chatId, 'qualquer coisa');
  assert.equal(r.mode, 'all');
  assert.equal(r.memories.length, facts.length);

  // Muitas memórias: só as relevantes + as mais recentes.
  config.memoryAllMax = 5; config.memoryTopK = 2; config.memoryRecent = 1;
  r = await memoriesForPrompt(chatId, 'o cachorro Thor está doente, onde compro ração?');
  assert.equal(r.mode, 'relevant');
  assert.equal(r.total, facts.length);
  assert.ok(r.memories.some((m) => m.fact.includes('cachorro')), 'deveria trazer a memória do cachorro');
  assert.ok(r.memories.some((m) => m.fact === 'Tem uma moto vermelha'), 'deveria trazer a mais recente');
  assert.ok(r.memories.length <= 3);
  assert.equal(store.memoriesFull(chatId).filter((m) => !m.embedding).length, 0, 'todas indexadas');

  const top = await searchMemories(chatId, 'alergia a camarão', 1);
  assert.equal(top[0].fact, 'É alérgico a camarão');
  ok('memória: todas quando poucas, relevantes quando muitas, busca por assunto');
}

// --- vários provedores ------------------------------------------------------
{
  const { config } = await import('../src/config.js');
  const fakeProvider = () => {
    const sent = [];
    return {
      sent,
      p: { name: 'fake', isReady: () => true, sendText: async () => {}, sendDocument: async () => {}, react: async () => {}, typing: async () => {}, markRead: async () => {} },
    };
  };
  const run = async (chatId, text, media) => runAgent({
    chatId, provider: fakeProvider().p,
    items: [{ ref: 'm1', id: `ID-${chatId}`, text, ...(media ? { media } : {}) }],
    say: async () => {},
  });

  // Claude: ferramenta + thinking reenviado intacto + esforço + fallback de recusa no servidor.
  config.llmModel = 'anthropic:claude-opus-5-5';
  config.llmFallbackModels = [];
  const png = { mimeType: 'image/png', data: Buffer.from('fake-png') };
  let r = await run('claude@test', 'eu gosto de café', png);
  assert.deepEqual(r.said, ['Opa!', 'Anotado, Lu! ☕']);
  assert.equal(r.model, 'anthropic:claude-opus-5-5');
  assert.equal(store.memories('claude@test')[0].fact, 'Gosta de café');
  const [a1, a2] = seen.anthropic;
  assert.match(a1.url, /\/v1\/messages/);
  assert.equal(a1.beta, 'server-side-fallback-2026-07-01');
  assert.equal(a1.body.fallbacks, 'default');
  assert.deepEqual(a1.body.output_config, { effort: 'low' });
  assert.equal(a1.body.temperature, undefined, 'não manda temperature para o Claude');
  assert.equal(typeof a1.body.system, 'string');
  const saveTool = a1.body.tools.find((t) => t.name === 'save_memory');
  assert.equal(saveTool.input_schema.type, 'object');
  assert.equal(saveTool.input_schema.properties.fact.type, 'string');
  assert.ok(a1.body.messages.at(-1).content.some((b) => b.type === 'image' && b.source.media_type === 'image/png'));
  const replay = a2.body.messages.at(-2);
  assert.equal(replay.role, 'assistant');
  assert.deepEqual(replay.content[0], { type: 'thinking', thinking: '', signature: 'sig-123' }, 'thinking reenviado intacto');
  const result = a2.body.messages.at(-1).content[0];
  assert.equal(result.type, 'tool_result');
  assert.equal(result.tool_use_id, 'toolu_01');
  ok('Claude: ferramentas, imagem, thinking preservado, esforço e fallback de recusa');

  // GPT: tool_calls → mensagens role "tool".
  config.llmModel = 'openai:gpt-5-mini';
  r = await run('gpt@test', 'moro em Recife');
  assert.deepEqual(r.said, ['Anotado! 🏖️']);
  assert.equal(r.model, 'openai:gpt-5-mini');
  assert.equal(store.memories('gpt@test')[0].fact, 'Mora em Recife');
  const [o1, o2] = seen.openai;
  assert.match(o1.url, /\/v1\/chat\/completions/);
  assert.equal(o1.body.messages[0].role, 'system');
  assert.equal(o1.body.temperature, undefined, 'não manda temperature para a OpenAI');
  assert.equal(o1.body.tools.find((t) => t.function.name === 'save_memory').function.parameters.type, 'object');
  assert.equal(o2.body.messages.at(-2).tool_calls[0].id, 'call_1');
  assert.deepEqual(o2.body.messages.at(-1), { role: 'tool', tool_call_id: 'call_1', content: JSON.stringify({ ok: true, memory_id: store.memories('gpt@test')[0].id }) });
  ok('GPT: tool_calls, mensagens role "tool" e esquema das ferramentas');

  // Reserva entre provedores: Claude sobrecarregado (529) → GPT assume.
  config.llmModel = 'anthropic:claude-opus-5-5';
  config.llmFallbackModels = ['openai:gpt-5-mini'];
  fail.anthropic = 1;
  seen.openai.length = 0;
  r = await run('fallback@test', 'moro em Recife');
  assert.equal(r.model, 'openai:gpt-5-mini');
  assert.deepEqual(r.said, ['Anotado! 🏖️']);
  ok('reserva entre provedores: Claude 529 → GPT responde');

  // Provedor sem chave é pulado.
  const { chat } = await import('../src/models/index.js');
  config.openai.apiKey = '';
  config.llmModel = 'openai:gpt-5-mini';
  config.llmFallbackModels = ['gemini:gemini-flash-lite-latest'];
  const g = await chat({ messages: [{ role: 'user', parts: [{ type: 'text', text: 'oi' }] }], scope: 'nokey' });
  assert.equal(g.model, 'gemini:gemini-flash-lite-latest');
  ok('provedor sem chave é pulado');
}

// --- tradução de formatos (sem rede) ----------------------------------------
{
  const { toAnthropic } = await import('../src/models/anthropic.js');
  const { toOpenAI } = await import('../src/models/openai.js');
  const { toGemini } = await import('../src/models/gemini.js');
  const { providerOf, modelOf } = await import('../src/config.js');
  const b64 = (s) => Buffer.from(s).toString('base64');
  const msgs = [
    { role: 'user', parts: [
      { type: 'text', text: 'olha isso' },
      { type: 'media', mimeType: 'application/pdf', data: b64('%PDF') },
      { type: 'media', mimeType: 'text/plain', data: b64('lista de compras') },
      { type: 'media', mimeType: 'video/mp4', data: b64('mp4') },
    ] },
  ];
  const a = toAnthropic(msgs, 'claude-opus-5-5')[0].content;
  assert.equal(a[1].type, 'document');
  assert.equal(a[2].source.data, 'lista de compras');
  assert.match(a[3].text, /não pode ser aberto/);
  const o = toOpenAI('sys', msgs);
  assert.equal(o[1].content[1].type, 'file');
  assert.match(o[1].content[3].text, /não pode ser aberto/);
  const gm = toGemini(msgs, 'gemini-flash-lite-latest')[0].parts;
  assert.equal(gm[3].inlineData.mimeType, 'video/mp4');
  assert.equal(providerOf('claude-sonnet-5-5'), 'anthropic');
  assert.equal(providerOf('gpt-5-mini'), 'openai');
  assert.equal(providerOf('openai:meta-llama/llama-3.3-70b'), 'openai');
  assert.equal(modelOf('openai:meta-llama/llama-3.3-70b'), 'meta-llama/llama-3.3-70b');
  assert.equal(providerOf('gemini-flash-latest'), 'gemini');
  ok('tradução de mídia e nomes de modelo por provedor');
}

fakeAnthropic.close();
fakeOpenAI.close();
fake.close();
console.log(`\n${passed} testes passaram ✅`);
process.exit(0);
