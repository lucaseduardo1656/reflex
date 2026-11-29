/**
 * Formato neutro de conversa, igual para todos os provedores.
 *
 * Mensagem: { role: 'user' | 'assistant', parts: Part[], raw?: { provider, model, content } }
 * Part:
 *   { type: 'text', text }
 *   { type: 'media', mimeType, data }                 // data em base64
 *   { type: 'tool_call', id, name, args }             // o modelo pediu uma ferramenta
 *   { type: 'tool_result', id, name, result }         // nossa resposta à ferramenta
 *
 * `raw` guarda a resposta original do provedor para reenviar intacta ao MESMO provedor
 * (assinaturas de raciocínio do Gemini 3, blocos de thinking do Claude).
 *
 * Resposta de um chat: { text, toolCalls: [{id,name,args}], message, finish, model }
 *   finish: 'stop' | 'tool' | 'length' | 'refusal' | 'other'
 */

/** Erro normalizado: o roteador decide tentar de novo / trocar de modelo só olhando isto. */
export class LLMError extends Error {
  constructor(message, { status, timeout = false, network = false, provider, cause } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.timeout = timeout;
    this.network = network;
    this.provider = provider;
    if (cause) this.cause = cause;
  }
}

let seq = 0;
/** Id para chamadas de ferramenta que vieram sem id (o Gemini às vezes não manda). */
export const genId = () => `gen_${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Esquema no estilo Gemini antigo (type: 'OBJECT') → JSON Schema padrão (type: 'object'). */
export function toJsonSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toJsonSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'type' && typeof v === 'string') out.type = v.toLowerCase();
    else if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toJsonSchema(pv)]));
    else if (k === 'items') out.items = toJsonSchema(v);
    else out[k] = v;
  }
  return out;
}

export const textOf = (parts) => parts.filter((p) => p.type === 'text').map((p) => p.text).join('').trim();

/** Mídia que o provedor não sabe abrir vira um aviso em texto, para o modelo saber que existiu. */
export const unsupportedMedia = (mimeType, provider) =>
  `[anexo ${mimeType} não pode ser aberto pelo modelo atual (${provider})]`;

/** Conteúdo text/* em base64 → string. */
export const decodeText = (data) => Buffer.from(data, 'base64').toString('utf8');
