# Configuração

Tudo é configurado no arquivo `.env` (copie de [`.env.example`](../.env.example)). Só é obrigatório ter a chave de **um** provedor de IA; o resto tem valor padrão.

## Modelos de IA

O formato é `provedor:modelo`, com provedor `gemini`, `anthropic` ou `openai`. Sem prefixo, o provedor é deduzido pelo nome (`claude-…` → Anthropic, `gpt-…`/`o1…` → OpenAI, o resto → Gemini).

| Variável | Padrão | O que faz |
|---|---|---|
| `LLM_MODEL` | `gemini:gemini-flash-lite-latest` | Modelo principal da conversa |
| `LLM_FALLBACK_MODELS` | `gemini:gemini-3-flash-preview,gemini:gemini-flash-latest` | Reservas, em ordem, separados por vírgula. Podem ser de outros provedores |
| `LLM_TIMEOUT_MS` | `20000` | Tempo máximo de cada chamada antes de tentar o próximo modelo |
| `LLM_COOLDOWN_MS` | `300000` | Por quanto tempo um modelo que falhou fica fora da fila |

### Google Gemini

| Variável | Padrão | O que faz |
|---|---|---|
| `GEMINI_API_KEY` | | Chave em [aistudio.google.com/apikey](https://aistudio.google.com/apikey). Também liga áudio, voz, busca de memória e busca no Google |
| `GEMINI_MODEL` | `gemini-flash-lite-latest` | Modelo das tarefas auxiliares (transcrever áudio) |
| `GEMINI_FALLBACK_MODELS` | `gemini-3-flash-preview,gemini-flash-latest` | Reservas das tarefas auxiliares |
| `GEMINI_THINKING` | `minimal` | Raciocínio dos modelos Gemini 3 (`minimal`, `low`, `medium`, `high`). Menos = mais rápido |
| `GEMINI_BASE_URL` | | Endereço alternativo da API (proxy ou testes) |

### Anthropic (Claude)

| Variável | Padrão | O que faz |
|---|---|---|
| `ANTHROPIC_API_KEY` | | Chave em [console.anthropic.com](https://console.anthropic.com) |
| `ANTHROPIC_EFFORT` | `low` | Esforço de raciocínio (`low`, `medium`, `high`, `xhigh`, `max`). Conversa vai bem com `low` |
| `ANTHROPIC_MAX_TOKENS` | `16000` | Tamanho máximo de cada resposta |
| `ANTHROPIC_REFUSAL_FALLBACK` | `true` | Se o modelo recusar um pedido por política de segurança, a própria API refaz o pedido num modelo reserva (Opus 5.5, Opus 5, Sonnet 5.5, Fable) |
| `ANTHROPIC_BASE_URL` | | Endereço alternativo da API (proxy ou testes) |

### OpenAI (GPT) e APIs compatíveis

| Variável | Padrão | O que faz |
|---|---|---|
| `OPENAI_API_KEY` | | Chave em [platform.openai.com](https://platform.openai.com), ou do serviço compatível |
| `OPENAI_BASE_URL` | | Para OpenRouter, Groq, Ollama, LM Studio etc. Ex.: `https://openrouter.ai/api/v1` |
| `OPENAI_REASONING_EFFORT` | | Esforço de raciocínio, nos modelos que aceitam (`minimal`, `low`, `medium`, `high`) |
| `OPENAI_MAX_TOKENS` | `16000` | Tamanho máximo de cada resposta |

## Personalidade

| Variável | Padrão | O que faz |
|---|---|---|
| `BOT_NAME` | `Reflex` | Nome com que o agente se apresenta |
| `TIMEZONE` | `America/Sao_Paulo` | Fuso usado em lembretes e no "agora" |

## WhatsApp

| Variável | Padrão | O que faz |
|---|---|---|
| `WA_PROVIDER` | `baileys` | `baileys` (WhatsApp Web, não oficial) ou `cloud` (API oficial da Meta) |
| `PAIRING_NUMBER` | | Baileys: número do bot (só dígitos, com DDI) para entrar por código. Vazio = QR code |
| `CLOUD_TOKEN` | | Cloud API: token de acesso |
| `CLOUD_PHONE_NUMBER_ID` | | Cloud API: ID do número |
| `CLOUD_VERIFY_TOKEN` | | Cloud API: texto que você inventa para verificar o webhook |
| `CLOUD_APP_SECRET` | | Cloud API: valida a assinatura das mensagens recebidas (recomendado) |
| `CLOUD_API_VERSION` | `v23.0` | Versão da Graph API |
| `PORT` | `3000` | Porta do webhook (Cloud API) |

## Comportamento

| Variável | Padrão | O que faz |
|---|---|---|
| `ALLOWED_NUMBERS` | | Números que podem usar o bot (só dígitos, separados por vírgula). Vazio = qualquer um |
| `ALLOW_GROUPS` | `false` | Responder em grupos. Se ligado, responde **todas** as mensagens do grupo |
| `DEBOUNCE_MS` | `4000` | Quanto esperar por mais mensagens antes de responder |
| `HISTORY_LIMIT` | `40` | Mensagens no histórico antes de as antigas virarem resumo |
| `HISTORY_KEEP` | `16` | Mensagens recentes mantidas inteiras depois do resumo |
| `MAX_MEDIA_MB` | `15` | Mídia maior que isso não é baixada |

## Memória de longo prazo

| Variável | Padrão | O que faz |
|---|---|---|
| `MEMORY_ALL_MAX` | `20` | Até esse número de memórias, todas vão para o modelo |
| `MEMORY_TOP_K` | `8` | Acima disso, quantas das mais relevantes ao assunto vão |
| `MEMORY_RECENT` | `3` | Quantas das mais recentes vão sempre |
| `MEMORY_DUP_SCORE` | `0.85` | Similaridade a partir da qual uma memória nova é mostrada ao modelo como "parecida" com outra (ele decide se apaga a antiga) |
| `EMBEDDING_MODEL` | `gemini-embedding-001` | Modelo de embeddings (Gemini) |
| `EMBEDDING_DIM` | `768` | Dimensão dos vetores |

## Internet

| Variável | Padrão | O que faz |
|---|---|---|
| `WEB_SEARCH` | `true` | Liga a ferramenta de pesquisa |
| `WEB_MODELS` | `gemini-flash-lite-latest,gemini-3-flash-preview` | Modelos Gemini usados na busca do Google |
| `WEB_USER_AGENT` | `ReflexBot/0.1 (…)` | Como o bot se identifica ao abrir páginas |

A pesquisa tenta, em ordem: (1) busca do Google pelo Gemini, que exige cobrança ativada na API; (2) busca própria no DuckDuckGo com leitura das páginas, gratuita, mas costuma ser bloqueada em IPs de datacenter; (3) leitura de links pelo Google, quando você manda um link.

## Respostas em áudio

| Variável | Padrão | O que faz |
|---|---|---|
| `VOICE_REPLIES` | `auto` | `auto`: o agente decide (prefere áudio quando você manda áudio). `never`: desliga |
| `TTS_MODELS` | `gemini-3.8-flash-tts,…` | Modelos de voz do Gemini, em ordem |
| `TTS_VOICE` | `Puck` | Voz (Puck, Kore, Charon, Fenrir, Aoede, Leda, Orus, Zephyr…) |
| `TTS_STYLE` | | Estilo da fala, opcional. Deixe vazio: com instrução, o modelo de voz às vezes lê a instrução em voz alta |
| `FFMPEG_PATH` | `ffmpeg` | Caminho do ffmpeg, usado para converter o áudio |

## Outras

| Variável | O que faz |
|---|---|
| `LOG_LEVEL` | Nível de log (`debug`, `info`, `warn`, `error`, `silent`) |
| `HTTPS_PROXY` | Se definido, a conexão do WhatsApp (Baileys) passa por esse proxy |
