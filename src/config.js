import fs from 'node:fs';
import path from 'node:path';

const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath)) process.loadEnvFile(envPath);

const env = (k, d = '') => (process.env[k] ?? d).toString().trim();
const int = (k, d) => {
  const n = Number.parseInt(env(k), 10);
  return Number.isFinite(n) ? n : d;
};
const list = (k) =>
  env(k)
    .split(',')
    .map((s) => s.replace(/\D/g, ''))
    .filter(Boolean);

const specs = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);

// Compatibilidade: antes só existia Gemini (GEMINI_MODEL / GEMINI_FALLBACK_MODELS).
const legacyModel = env('GEMINI_MODEL') ? `gemini:${env('GEMINI_MODEL')}` : '';
const legacyFallbacks = env('GEMINI_FALLBACK_MODELS')
  ? specs(env('GEMINI_FALLBACK_MODELS')).map((m) => (m.includes(':') ? m : `gemini:${m}`)).join(',')
  : '';

export const config = {
  // ===== Modelos de conversa (vários provedores) =====
  // Formato "provedor:modelo" (gemini | anthropic | openai). Sem prefixo, o provedor é deduzido pelo nome.
  llmModel: env('LLM_MODEL', legacyModel || 'gemini:gemini-flash-lite-latest'),
  llmFallbackModels: specs(env('LLM_FALLBACK_MODELS', legacyFallbacks || 'gemini:gemini-3-flash-preview,gemini:gemini-flash-latest')),
  // Tempo máximo de cada chamada antes de desistir e tentar o próximo (ms).
  llmTimeoutMs: Number(env('LLM_TIMEOUT_MS', env('GEMINI_TIMEOUT_MS', '20000'))),
  // Por quanto tempo um modelo que falhou fica de castigo antes de tentarmos ele de novo (ms).
  llmCooldownMs: Number(env('LLM_COOLDOWN_MS', env('GEMINI_COOLDOWN_MS', '300000'))),

  anthropic: {
    apiKey: env('ANTHROPIC_API_KEY'),
    authToken: env('ANTHROPIC_AUTH_TOKEN'),
    baseUrl: env('ANTHROPIC_BASE_URL'), // opcional: testes/proxy
    // Esforço de raciocínio (low | medium | high | xhigh | max). Conversa de WhatsApp vai bem com low.
    effort: env('ANTHROPIC_EFFORT', 'low'),
    maxTokens: int('ANTHROPIC_MAX_TOKENS', 16000),
    // Se o modelo recusar por política de segurança, a própria API refaz o pedido num modelo reserva.
    refusalFallback: env('ANTHROPIC_REFUSAL_FALLBACK', 'true') === 'true',
  },

  openai: {
    apiKey: env('OPENAI_API_KEY'),
    // Opcional: qualquer API compatível com OpenAI (OpenRouter, Groq, Ollama, LM Studio...).
    baseUrl: env('OPENAI_BASE_URL'),
    reasoningEffort: env('OPENAI_REASONING_EFFORT'), // opcional (minimal | low | medium | high)
    maxTokens: int('OPENAI_MAX_TOKENS', 16000),
  },

  // ===== Gemini (conversa + recursos que só ele faz aqui: áudio, voz, embeddings, busca Google) =====
  geminiKey: env('GEMINI_API_KEY'),
  geminiBaseUrl: env('GEMINI_BASE_URL'), // opcional: proxy/testes
  // Modelo Gemini das tarefas auxiliares (transcrever áudio) e seus reservas.
  geminiModel: env('GEMINI_MODEL', 'gemini-flash-lite-latest'),
  geminiFallbackModels: specs(env('GEMINI_FALLBACK_MODELS', 'gemini-3-flash-preview,gemini-flash-latest')).map((m) => m.replace(/^gemini:/, '')),
  // Nível de raciocínio dos modelos Gemini 3 (minimal | low | medium | high). Menos = responde mais rápido.
  geminiThinking: env('GEMINI_THINKING', 'minimal'),
  // Internet: busca no Google + leitura de links, via Gemini (grounding).
  webSearch: env('WEB_SEARCH', 'true') === 'true',
  // Como o bot se identifica ao abrir páginas.
  webUserAgent: env('WEB_USER_AGENT', 'AssistBot/0.1 (assistente pessoal de WhatsApp; https://github.com/lucaseduardo1656/Assist)'),
  webModels: env('WEB_MODELS', 'gemini-flash-lite-latest,gemini-3-flash-preview')
    .split(',').map((s) => s.trim()).filter(Boolean),

  // Respostas em áudio (nota de voz) via Gemini TTS + ffmpeg.
  // auto = o modelo decide (prefere áudio quando o usuário manda áudio) · never = desliga
  voiceReplies: env('VOICE_REPLIES', 'auto').toLowerCase(),
  ttsModels: env('TTS_MODELS', 'gemini-3.8-flash-tts,gemini-3.8-flash-lite-tts,gemini-3.1-flash-tts-preview')
    .split(',').map((s) => s.trim()).filter(Boolean),
  ttsVoice: env('TTS_VOICE', 'Puck'),
  // Opcional. Vazio = manda só o texto (mais seguro: o modelo de voz às vezes LÊ a instrução em voz alta).
  ttsStyle: env('TTS_STYLE', ''),
  ffmpegPath: env('FFMPEG_PATH', 'ffmpeg'),

  botName: env('BOT_NAME', 'Instinct'),
  timezone: env('TIMEZONE', 'America/Sao_Paulo'),

  provider: env('WA_PROVIDER', 'baileys').toLowerCase(),
  pairingNumber: env('PAIRING_NUMBER').replace(/\D/g, ''),

  cloud: {
    token: env('CLOUD_TOKEN'),
    phoneNumberId: env('CLOUD_PHONE_NUMBER_ID'),
    verifyToken: env('CLOUD_VERIFY_TOKEN'),
    appSecret: env('CLOUD_APP_SECRET'),
    apiVersion: env('CLOUD_API_VERSION', 'v23.0'),
    port: int('PORT', 3000),
  },

  allowedNumbers: list('ALLOWED_NUMBERS'),
  allowGroups: env('ALLOW_GROUPS', 'false') === 'true',
  debounceMs: int('DEBOUNCE_MS', 4000),
  historyLimit: int('HISTORY_LIMIT', 40),
  historyKeep: int('HISTORY_KEEP', 16),

  // Memória de longo prazo com busca por relevância (embeddings do Gemini).
  // Até MEMORY_ALL_MAX memórias, todas vão no prompt (sem custo extra). Acima disso, vão as
  // MEMORY_TOP_K mais parecidas com a conversa + as MEMORY_RECENT mais recentes.
  embeddingModel: env('EMBEDDING_MODEL', 'gemini-embedding-001'),
  embeddingDim: int('EMBEDDING_DIM', 768),
  memoryAllMax: int('MEMORY_ALL_MAX', 20),
  memoryTopK: int('MEMORY_TOP_K', 8),
  memoryRecent: int('MEMORY_RECENT', 3),
  // Similaridade a partir da qual uma memória nova é considerada repetida de outra.
  memoryDupScore: Number(env('MEMORY_DUP_SCORE', '0.85')),

  dataDir: path.resolve(process.cwd(), 'data'),
  maxMediaBytes: Number(env('MAX_MEDIA_MB', '15')) * 1024 * 1024, // mídia maior que isso não é baixada
};

fs.mkdirSync(config.dataDir, { recursive: true });

export const PROVIDERS = ['gemini', 'anthropic', 'openai'];

/** "anthropic:claude-opus-5-5" → "anthropic". Sem prefixo, deduz pelo nome do modelo. */
export function providerOf(spec) {
  const [prefix, rest] = String(spec).split(/:(.*)/s);
  if (rest !== undefined && /^[a-z]+$/.test(prefix)) return prefix;
  if (/^claude/i.test(spec)) return 'anthropic';
  if (/^(gpt|o\d|chatgpt)/i.test(spec)) return 'openai';
  return 'gemini';
}

/** "anthropic:claude-opus-5-5" → "claude-opus-5-5". */
export const modelOf = (spec) => (/^[a-z]+:/.test(spec) ? spec.slice(spec.indexOf(':') + 1) : spec);

export function assertConfig() {
  const errors = [];
  const keys = { gemini: config.geminiKey, anthropic: config.anthropic.apiKey || config.anthropic.authToken, openai: config.openai.apiKey };
  const usable = [config.llmModel, ...config.llmFallbackModels].filter((spec) => keys[providerOf(spec)]);
  if (!usable.length) {
    errors.push(`Nenhum modelo de conversa tem chave configurada (LLM_MODEL=${config.llmModel}). Defina GEMINI_API_KEY, ANTHROPIC_API_KEY ou OPENAI_API_KEY.`);
  }
  for (const spec of [config.llmModel, ...config.llmFallbackModels]) {
    if (!PROVIDERS.includes(providerOf(spec))) errors.push(`Provedor desconhecido em "${spec}" (use gemini:, anthropic: ou openai:)`);
  }
  if (!['baileys', 'cloud'].includes(config.provider)) errors.push('WA_PROVIDER deve ser "baileys" ou "cloud"');
  if (config.provider === 'cloud') {
    if (!config.cloud.token) errors.push('CLOUD_TOKEN não definido');
    if (!config.cloud.phoneNumberId) errors.push('CLOUD_PHONE_NUMBER_ID não definido');
    if (!config.cloud.verifyToken) errors.push('CLOUD_VERIFY_TOKEN não definido');
  }
  if (errors.length) {
    console.error('\n❌ Configuração inválida:\n  - ' + errors.join('\n  - ') + '\n\nCopie .env.example para .env e preencha.\n');
    process.exit(1);
  }
}
