# Reflex

**Um agente pessoal de IA que vive no seu WhatsApp.** Ele conversa como gente, lembra do que você conta, agenda lembretes, pesquisa na internet, entende fotos, áudios e PDFs, e responde por voz quando faz sentido.

Você escolhe o "cérebro": **Google Gemini**, **Anthropic Claude** ou **OpenAI GPT** (ou qualquer API compatível, como OpenRouter e Ollama). Se um modelo cair, o Reflex troca para outro sozinho, sem perder a conversa.

Roda num celular Android velho (Termux) ou num servidor. Não precisa de Docker, Redis nem Postgres: só Node.js.

> ⚠️ **Projeto independente e experimental.** O modo padrão de conexão (Baileys) usa o WhatsApp Web de forma **não oficial**: use um número secundário, porque o WhatsApp pode banir números que usam automação. Para uso sério, use a [Cloud API oficial da Meta](#whatsapp-cloud-api-oficial).

---

## O que ele faz

| | |
|---|---|
| 💬 **Conversa natural** | Espera você terminar de digitar (junta mensagens seguidas), responde em vários balões e mostra "digitando..." no ritmo de uma pessoa. Reage com emoji quando cabe. |
| 🧠 **Memória** | Guarda fatos duradouros sobre você ("é alérgico a camarão", "a mãe se chama Ana") e usa no momento certo. Com muitas memórias, busca só as relevantes ao assunto (embeddings). O histórico longo vira um resumo automático. |
| ⏰ **Lembretes** | "Me lembra de ligar pro dentista amanhã às 9h": ele agenda e manda a mensagem na hora. |
| 🎤 **Áudio, nos dois sentidos** | Entende notas de voz e, quando você manda áudio, responde em áudio. |
| 👀 **Fotos, figurinhas, PDFs e vídeos** | Enxerga o que você manda. |
| 🌐 **Internet** | Pesquisa e lê links que você mandar. |
| 📄 **PDFs** | Gera checklists bonitos em PDF e manda na conversa. |
| 🔀 **Vários modelos de IA** | Gemini, Claude ou GPT, com modelos reserva de qualquer provedor. |

### Por que "agente"?

Os modelos (Gemini, Claude, GPT) são a IA. O Reflex é o **agente** em volta deles: decide sozinho quando salvar uma memória, pesquisar, agendar, reagir ou responder por voz; guarda o estado entre conversas; e escolhe qual modelo usar quando um falha.

---

## Começando

Você vai precisar de:
- **Node.js 22.13 ou mais novo** (`node -v`)
- **ffmpeg**, para responder em áudio (opcional)
- **Uma chave de API** de pelo menos um provedor. A do Gemini tem plano gratuito e liga todos os recursos: [aistudio.google.com/apikey](https://aistudio.google.com/apikey)
- **Um número de WhatsApp** para o bot (de preferência secundário)

### No celular (Termux)

```bash
pkg update && pkg upgrade -y
pkg install -y nodejs git ffmpeg

git clone https://github.com/lucaseduardo1656/reflex.git
cd reflex
npm install
cp .env.example .env
nano .env              # coloque GEMINI_API_KEY e PAIRING_NUMBER
npm run check          # autoteste offline (não gasta API)
npm start
```

Para deixar rodando com a tela desligada:
```bash
termux-wake-lock
pkg install -y tmux && tmux new -s reflex 'npm start'
# sair sem parar: Ctrl+B, depois D  ·  voltar: tmux attach -t reflex
```
Desative também a otimização de bateria do Termux nas configurações do Android.

### Num servidor (Linux, macOS, Windows)

Mesmos passos, instalando Node.js e ffmpeg pelo gerenciador de pacotes do sistema. Para manter no ar, use `pm2`, `systemd` ou `tmux`.

### Conectando o WhatsApp

- **Código de pareamento (melhor no celular):** em `.env`, `PAIRING_NUMBER=5511999999999` (número do bot, só dígitos, com DDI). Ao rodar, aparece um código `ABCD-EFGH`. No celular do bot: **WhatsApp → Aparelhos conectados → Conectar aparelho → Conectar com número de telefone**.
- **QR code:** deixe `PAIRING_NUMBER` vazio e escaneie o QR que aparece no terminal.

A sessão fica em `data/baileys-auth/`. Para trocar de número, apague essa pasta.

---

## Escolhendo o modelo de IA

No `.env`, use o formato `provedor:modelo`:

```bash
LLM_MODEL=gemini:gemini-flash-lite-latest
LLM_FALLBACK_MODELS=anthropic:claude-haiku-5-5,openai:gpt-5-mini

GEMINI_API_KEY=...
ANTHROPIC_API_KEY=...
OPENAI_API_KEY=...
```

- Se o principal falhar (fora do ar, lento ou sem cota), o Reflex tenta os reservas em ordem, mesmo que sejam de outro provedor.
- Modelos de um provedor sem chave são pulados.
- Para OpenRouter, Groq, Ollama ou LM Studio, aponte `OPENAI_BASE_URL` para a API deles e use `openai:<modelo>`.

**Alguns recursos usam o Gemini** mesmo que a conversa seja com outro provedor: transcrição de áudio, respostas em voz, busca de memória por relevância e busca no Google. Sem `GEMINI_API_KEY`, eles se desligam e o resto funciona normalmente.

Todas as opções estão em [docs/configuracao.md](docs/configuracao.md) e comentadas no [`.env.example`](.env.example).

### Custos e limites (para não ter surpresa)

- **Gemini grátis:** tem limites diários por modelo. O Flash-Lite aguenta bem um uso pessoal; o Flash tem poucos pedidos por dia. Cada resposta do Reflex usa de 1 a 3 pedidos. A voz tem limite de poucos áudios por minuto.
- **Busca no Google:** exige a API do Gemini com cobrança ativada. Sem ela, o Reflex tenta uma busca própria (DuckDuckGo), que funciona na maioria das redes domésticas e móveis, mas costuma ser bloqueada em servidores na nuvem.
- **Claude e GPT:** são pagos por uso. Confira os preços atuais nos sites da Anthropic e da OpenAI.

Os limites mudam com frequência; confira na documentação de cada provedor.

---

## Usando

Converse normalmente. Alguns exemplos:

- "me chama de Lu" → ele guarda e passa a te chamar assim
- "me lembra de tomar o remédio às 22h" → lembrete agendado
- "quais são as notícias de hoje?" → pesquisa
- 🎤 um áudio perguntando algo → resposta em áudio
- 📷 foto de um cardápio: "o que eu peço?" → ele lê a foto e lembra das suas alergias
- "faz um checklist em PDF pra minha mudança" → PDF na conversa

| Comando | Efeito |
|---|---|
| `/reset` | apaga o histórico da conversa (mantém as memórias) |
| `/esquecer` | apaga o histórico **e** tudo que ele sabe sobre você |

### Quem pode usar

Por padrão, ele responde **qualquer pessoa** que mandar mensagem, gastando a sua cota de API. Para restringir:
```bash
ALLOWED_NUMBERS=5511999999999,5521988888888
```
Em grupos, ele fica desligado por padrão (`ALLOW_GROUPS=false`). Se ligar, ele responde **todas** as mensagens do grupo.

---

## WhatsApp Cloud API (oficial)

Para produção, use a API oficial da Meta em vez do Baileys:

1. Crie um app em [developers.facebook.com](https://developers.facebook.com) → WhatsApp e pegue o **token** e o **Phone number ID**.
2. No `.env`: `WA_PROVIDER=cloud`, `CLOUD_TOKEN`, `CLOUD_PHONE_NUMBER_ID`, `CLOUD_VERIFY_TOKEN` (você inventa) e `CLOUD_APP_SECRET` (valida a assinatura do webhook).
3. Exponha a porta com HTTPS, por exemplo: `cloudflared tunnel --url http://localhost:3000`.
4. Na Meta, configure o webhook `https://SEU-ENDERECO/webhook` com o mesmo verify token e assine o campo `messages`.

> Fora da janela de 24h desde a última mensagem do usuário, a Meta só permite enviar templates aprovados. Lembretes nessa situação falham e ficam marcados como `failed`.

---

## Privacidade

- Histórico, memórias e lembretes ficam **só na sua máquina**, num banco SQLite em `data/`.
- O conteúdo das conversas (texto, fotos, áudios) é enviado ao **provedor de IA que você configurou**, sujeito à política de privacidade dele.
- As páginas que o Reflex abre na busca própria veem o acesso vindo da sua máquina, identificado como `ReflexBot`.
- Nunca faça commit do `.env` nem da pasta `data/` (já estão no `.gitignore`).

---

## Documentação

- [Configuração completa](docs/configuracao.md): todas as variáveis do `.env`
- [Arquitetura](docs/arquitetura.md): como o agente funciona por dentro e como adicionar ferramentas ou provedores
- [Contribuindo](CONTRIBUTING.md)
- [Segurança](SECURITY.md): como reportar vulnerabilidades

## Licença

[MIT](LICENSE). Use, modifique e distribua à vontade.

Reflex não é afiliado ao WhatsApp, à Meta, ao Google, à Anthropic nem à OpenAI. Os nomes são marcas dos respectivos donos.
