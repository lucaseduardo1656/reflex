# Assist: assistente pessoal no WhatsApp (Gemini, Claude ou GPT)

Um agente de IA que conversa pelo WhatsApp de um jeito parecido com uma pessoa:

- **Junta mensagens seguidas (debounce):** espera alguns segundos depois da última mensagem e responde tudo de uma vez. Um lock por conversa impede duas respostas ao mesmo tempo.
- **Responde em vários balões**, com "digitando..." proporcional ao tamanho de cada um.
- **Reage com emoji** às mensagens (ferramenta `react_to_message`).
- **Memória por usuário** (fatos duradouros) com **busca por relevância**: quando há muitas memórias, só as relacionadas ao assunto entram no prompt (embeddings do Gemini). Mais **histórico com resumo automático** quando a conversa fica longa.
- **Áudio** é transcrito pelo próprio Gemini. **Imagens, figurinhas e PDFs** vão direto para o modelo, que enxerga o conteúdo.
- **Lembretes** agendados, que são enviados na hora marcada.
- **Checklist em PDF**, gerado e enviado como documento.
- **Internet:** pesquisa no Google e lê links que você mandar (via Gemini). A busca no Google exige a API do Gemini com cobrança ativada; a leitura de links funciona no plano gratuito.
- **Responde em áudio:** grava notas de voz com o Gemini TTS (prefere áudio quando você manda áudio). Precisa do `ffmpeg`.
- **Vários provedores de IA:** Google Gemini, Anthropic (Claude) e OpenAI (GPT, ou qualquer API compatível como OpenRouter e Ollama). Escolha o modelo principal e os reservas no `.env` (`LLM_MODEL`, `LLM_FALLBACK_MODELS`); se um falhar, o bot troca de modelo, até de provedor, sem perder a conversa. Transcrição de áudio, voz, busca de memória e busca no Google usam o Gemini.
- Dois conectores: **Baileys** (WhatsApp Web, ótimo para testar no Termux) e **Cloud API oficial da Meta**.

Não precisa de Redis, Postgres nem Docker. Usa o SQLite embutido no Node (`node:sqlite`) e não tem dependência nativa, então roda direto no Termux.

---

## Rodando no Termux

```bash
pkg update && pkg upgrade -y
pkg install -y nodejs git ffmpeg # Node 22.13+ (confira com: node -v); ffmpeg é para responder em áudio

git clone https://github.com/lucaseduardo1656/Assist.git
cd Assist
npm install
cp .env.example .env
nano .env                        # cole sua GEMINI_API_KEY e o PAIRING_NUMBER
npm run check                    # autoteste offline (não gasta API)
npm start
```

### Chave do Google AI Studio
Pegue em https://aistudio.google.com/apikey e coloque **só no arquivo `.env` do seu celular**:
```
GEMINI_API_KEY=AIza...
```
Não mande a chave em chat nenhum nem faça commit dela. O `.env` já está no `.gitignore`.

### Conectando o WhatsApp (Baileys)
Use um **número secundário/descartável**. O Baileys não é oficial e o número pode ser banido.

- **Código de pareamento (recomendado no celular):** coloque `PAIRING_NUMBER=5511999999999` (o número do bot, só dígitos, com DDI). Ao rodar, aparece um código `ABCD-EFGH`. No celular do bot, abra **WhatsApp → Aparelhos conectados → Conectar aparelho → Conectar com número de telefone** e digite o código.
- **QR code:** deixe `PAIRING_NUMBER` vazio e escaneie o QR que aparece no terminal (de outro aparelho).

A sessão fica salva em `data/baileys-auth/`. Para trocar de número, apague essa pasta.

### Deixar rodando com a tela desligada
```bash
termux-wake-lock                 # impede o Android de pausar o Termux
pkg install -y tmux && tmux new -s bot 'npm start'
# sair sem matar: Ctrl+B depois D   ·   voltar: tmux attach -t bot
```
Desative também a otimização de bateria do Termux nas configurações do Android.

### Restringir quem pode usar
Para não gastar cota da API com qualquer pessoa que mandar mensagem:
```
ALLOWED_NUMBERS=5511999999999,5521988888888
```

---

## Comandos no chat
| Comando | Efeito |
|---|---|
| `/reset` | apaga o histórico da conversa e mantém as memórias |
| `/esquecer` | apaga o histórico **e** as memórias |

---

## Cloud API oficial (produção)
1. Crie um app em developers.facebook.com → WhatsApp → pegue o **token** e o **Phone number ID**.
2. No `.env`: `WA_PROVIDER=cloud`, `CLOUD_TOKEN`, `CLOUD_PHONE_NUMBER_ID`, `CLOUD_VERIFY_TOKEN` (você inventa) e, de preferência, `CLOUD_APP_SECRET` (valida a assinatura do webhook).
3. Exponha a porta com HTTPS, por exemplo: `pkg install cloudflared && cloudflared tunnel --url http://localhost:3000`.
4. Na Meta, configure o webhook `https://SEU-TUNEL/webhook` com o mesmo verify token e assine o campo `messages`.

> Fora da janela de 24h desde a última mensagem do usuário, a Meta só deixa enviar **templates aprovados**. Lembretes nessa situação falham e são marcados como `failed`.

---

## Arquitetura
```
src/
  index.js          liga tudo: filtro, comandos, preparo de mídia, lote → agente
  inbox.js          debounce + lock por conversa
  agent.js          loop do agente (Gemini + function calling) e compactação do histórico
  prompt.js         system prompt (persona, regras, memórias, lembretes, resumo, horário)
  tools.js          ferramentas: reagir, memória, lembretes, PDF
  llm.js            cliente Gemini com retry, transcrição e resumo
  sender.js         envio em balões com digitação
  scheduler.js      disparo dos lembretes
  pdf.js            gerador de checklist (pdfkit)
  db.js             SQLite: users, messages, memories, reminders
  providers/
    baileys.js      WhatsApp Web (QR ou código de pareamento)
    cloud.js        WhatsApp Cloud API (webhook HTTP)
scripts/selftest.js teste ponta a ponta com um Gemini falso
```

Fluxo: mensagem → `onMessage` (deduplica, filtra, comandos) → `inbox` (espera `DEBOUNCE_MS`) → `handleBatch` (marca como lida, transcreve áudio, anexa mídia, liga o "digitando") → `runAgent` (até 6 passos de ferramenta; cada texto vira balões enviados na hora) → salva a rodada → resume o histórico se passou de `HISTORY_LIMIT`.

### Adicionando uma ferramenta
1. Declare-a em `toolDeclarations` (`src/tools.js`).
2. Implemente o `case` em `runTool`.
3. Explique ao modelo quando usar, em `src/prompt.js`.

## Próximos passos sugeridos
- OAuth do Google (Gmail/Calendar) com o token salvo por `chat_id`.
- Lembretes recorrentes (diário/semanal).
- Busca na web (Gemini grounding) como ferramenta separada.
