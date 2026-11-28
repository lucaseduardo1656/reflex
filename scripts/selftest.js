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
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] }));
  });
});
await new Promise((r) => fake.listen(0, r));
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

fake.close();
console.log(`\n${passed} testes passaram ✅`);
process.exit(0);
