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

export const config = {
  geminiKey: env('GEMINI_API_KEY'),
  geminiModel: env('GEMINI_MODEL', 'gemini-flash-lite-latest'),
  geminiBaseUrl: env('GEMINI_BASE_URL'), // opcional: proxy/testes
  // Modelos reserva, usados quando o principal está sobrecarregado (503) ou não responde a tempo.
  geminiFallbackModels: env('GEMINI_FALLBACK_MODELS', 'gemini-3-flash-preview,gemini-flash-latest')
    .split(',').map((s) => s.trim()).filter(Boolean),
  // Tempo máximo de cada chamada ao Gemini antes de desistir e tentar de novo (ms).
  geminiTimeoutMs: Number(env('GEMINI_TIMEOUT_MS', '20000')),
  // Nível de raciocínio dos modelos Gemini 3 (minimal | low | medium | high). Menos = responde mais rápido.
  geminiThinking: env('GEMINI_THINKING', 'minimal'),
  // Por quanto tempo um modelo que falhou fica de castigo antes de tentarmos ele de novo (ms).
  geminiCooldownMs: Number(env('GEMINI_COOLDOWN_MS', '300000')),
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

export function assertConfig() {
  const errors = [];
  if (!config.geminiKey) errors.push('GEMINI_API_KEY não definido no .env');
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
