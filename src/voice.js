import { spawn } from 'node:child_process';
import { config } from './config.js';
import { generate } from './llm.js';

/** Remove o que não faz sentido falar: formatação do WhatsApp, emojis, separadores de balão. */
export function speakable(text) {
  return String(text || '')
    .replace(/\n-{3,}\n/g, '\n')
    .replace(/[*_~`]/g, '')
    .replace(/https?:\/\/\S+/g, 'o link que te mandei')
    .replace(/\p{Extended_Pictographic}(️|‍\p{Extended_Pictographic})*/gu, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** Converte qualquer áudio (wav ou PCM cru) em OGG/Opus mono, o formato de nota de voz do WhatsApp. */
export function toOggOpus(input, mimeType = 'audio/wav') {
  const rate = Number(/rate=(\d+)/.exec(mimeType)?.[1] || 24000);
  const raw = /l16|pcm/i.test(mimeType);
  const args = [
    '-loglevel', 'error',
    ...(raw ? ['-f', 's16le', '-ar', String(rate), '-ac', '1'] : []),
    '-i', 'pipe:0',
    '-c:a', 'libopus', '-b:a', '32k', '-ac', '1', '-ar', '48000', '-application', 'voip',
    '-f', 'ogg', 'pipe:1',
  ];
  return new Promise((resolve, reject) => {
    let proc;
    try {
      proc = spawn(config.ffmpegPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      reject(err);
      return;
    }
    const out = [];
    let errText = '';
    proc.stdout.on('data', (d) => out.push(d));
    proc.stderr.on('data', (d) => { errText += d; });
    proc.on('error', (err) => reject(err.code === 'ENOENT'
      ? new Error('ffmpeg não está instalado (no Termux: pkg install ffmpeg)')
      : err));
    proc.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg saiu com ${code}: ${errText.slice(0, 300)}`))));
    proc.stdin.on('error', () => {});
    proc.stdin.end(input);
  });
}

/** Duração aproximada (s) a partir do áudio original do TTS (wav ou PCM 16-bit mono). */
function durationSeconds(buffer, mimeType) {
  const rate = Number(/rate=(\d+)/.exec(mimeType)?.[1] || 24000);
  const bytes = /wav/i.test(mimeType) ? Math.max(0, buffer.length - 44) : buffer.length;
  return Math.max(1, Math.round(bytes / (rate * 2)));
}

/**
 * Monta o pedido para o modelo de voz. Sem estilo, vai só o texto (o sotaque sai do próprio texto).
 * Com estilo, usa o formato de notas de direção + transcrição, que separa o que é instrução do que é fala.
 */
export function ttsPrompt(spoken) {
  if (!config.ttsStyle) return spoken;
  return `### DIRECTOR'S NOTES (instructions only, never read aloud)\n${config.ttsStyle}\n\n### TRANSCRIPT (read exactly this)\n${spoken}`;
}

/**
 * Gera uma nota de voz a partir do texto.
 * @returns {Promise<{ audio: Buffer, seconds: number, spoken: string }>}
 */
export async function textToVoice(text) {
  const spoken = speakable(text);
  if (!spoken) throw new Error('Nada para falar.');
  const [model, ...fallbacks] = config.ttsModels;
  const res = await generate({
    model, fallbacks, temperature: 1, cooldownScope: 'voice',
    contents: [{ role: 'user', parts: [{ text: ttsPrompt(spoken) }] }],
    extraConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: config.ttsVoice } } },
    },
  });
  const part = res?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part) throw new Error('O modelo de voz não devolveu áudio.');
  const pcm = Buffer.from(part.inlineData.data, 'base64');
  const mimeType = part.inlineData.mimeType || 'audio/wav';
  const audio = await toOggOpus(pcm, mimeType);
  return { audio, seconds: durationSeconds(pcm, mimeType), spoken };
}
