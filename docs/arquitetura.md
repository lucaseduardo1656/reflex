# Arquitetura

O Reflex é um **agente**: um loop que dá ao modelo de IA o contexto da conversa e um conjunto de ferramentas, executa as ferramentas que o modelo pedir e repete até ele terminar de responder.

## Caminho de uma mensagem

```
WhatsApp ──► provider (baileys.js | cloud.js)
               │  baixa mídia, normaliza a mensagem
               ▼
           index.js  onMessage: descarta duplicadas, filtra números, trata /reset e /esquecer
               ▼
           inbox.js  espera DEBOUNCE_MS sem mensagem nova; um lote por vez em cada conversa
               ▼
           index.js  handleBatch: marca como lida, transcreve áudio, liga o "digitando..."
               ▼
           agent.js  runAgent:
               │   1. escolhe as memórias relevantes (memory.js)
               │   2. monta o prompt de sistema (prompt.js)
               │   3. loop (até 6 passos):
               │        chat() ──► models/index.js ──► gemini | anthropic | openai
               │        texto  ──► sender.js (balões com "digitando...")
               │        ferramentas ──► tools.js ──► resultado volta para o modelo
               │   4. salva a rodada e resume o histórico se ficou longo
               ▼
           scheduler.js  a cada 20 s envia os lembretes vencidos
```

## Arquivos

```
src/
  index.js        liga tudo: filtros, comandos, preparo de mídia, lote → agente
  inbox.js        debounce + trava por conversa
  agent.js        loop do agente e resumo do histórico
  prompt.js       prompt de sistema: personalidade, regras, memórias, lembretes, resumo, horário
  tools.js        declaração e execução das ferramentas
  memory.js       memória de longo prazo com busca por relevância (embeddings)
  web.js          pesquisa: Google pelo Gemini → DuckDuckGo + leitura de páginas → leitura de links
  voice.js        texto → voz (Gemini TTS) → OGG/Opus (ffmpeg)
  llm.js          tarefas que só o Gemini faz aqui: transcrição, voz, busca Google; resumo do histórico
  sender.js       envio em balões com "digitando..." proporcional ao tamanho
  scheduler.js    envio dos lembretes
  pdf.js          gerador de checklist (pdfkit)
  db.js           SQLite: users, messages, memories, reminders
  config.js       leitura do .env
  models/
    index.js      roteador: modelo principal → reservas, castigo para quem falha, pula provedor sem chave
    common.js     formato neutro de conversa e erro normalizado
    gemini.js     adaptador Google Gemini
    anthropic.js  adaptador Anthropic (Claude)
    openai.js     adaptador OpenAI (Chat Completions; serve para APIs compatíveis)
  providers/
    baileys.js    WhatsApp Web (QR ou código de pareamento)
    cloud.js      WhatsApp Cloud API (webhook HTTP)
scripts/
  selftest.js     testes ponta a ponta com APIs falsas (Gemini, Anthropic e OpenAI)
```

## Memória

| Camada | Onde | Como funciona |
|---|---|---|
| Curto prazo | tabela `messages` | Mensagens recentes, enviadas inteiras ao modelo a cada rodada |
| Resumo | `users.summary` | Passando de `HISTORY_LIMIT` mensagens, as mais antigas viram um resumo e são apagadas |
| Longo prazo | tabela `memories` | Fatos duradouros que o **modelo** decide salvar (`save_memory`). Cada fato tem um embedding; com muitas memórias, só as mais parecidas com a conversa atual vão no prompt, e o modelo pode procurar as outras (`search_memory`) |

## Formato neutro de conversa

O agente não sabe qual provedor está respondendo. Ele conversa num formato neutro (`src/models/common.js`):

```js
{ role: 'user' | 'assistant', parts: [
  { type: 'text', text },
  { type: 'media', mimeType, data },           // base64
  { type: 'tool_call', id, name, args },
  { type: 'tool_result', id, name, result },
] }
```

Cada adaptador traduz esse formato para a API do seu provedor e de volta. A resposta original do provedor fica em `raw`, para ser reenviada intacta ao mesmo provedor dentro de um ciclo de ferramentas: o Gemini 3 exige as assinaturas de raciocínio e o Claude exige os blocos de thinking.

## Adicionando uma ferramenta

1. Declare-a em `toolDeclarations` (`src/tools.js`): nome, descrição clara de **quando** usar e parâmetros em JSON Schema.
2. Implemente o `case` em `runTool`. Devolva `{ ok: true, ... }` ou `{ ok: false, error }`; o modelo lê esse resultado.
3. Se precisar, explique o uso em `src/prompt.js`.
4. Cubra com um teste em `scripts/selftest.js`.

## Adicionando um provedor de IA

1. Crie `src/models/<provedor>.js` exportando `<provedor>Chat(model, { system, messages, tools, temperature, timeoutMs })` e `<provedor>Available()`.
2. Traduza o formato neutro para a API e devolva `{ text, toolCalls, finish, message }`, lançando `LLMError` (com `status`, `timeout` ou `network`) em caso de falha.
3. Registre-o em `ADAPTERS` (`src/models/index.js`) e em `PROVIDERS` (`src/config.js`).
4. Crie uma API falsa para ele em `scripts/selftest.js`.

## Testes

```bash
npm run check
```

Roda tudo offline, com servidores falsos no lugar do Gemini, da Anthropic e da OpenAI: não precisa de chave nem gasta cota.
