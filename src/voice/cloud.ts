import { looksOggOpus } from './audio.js';
import { SpeechChildError } from './child.js';
import type { TextToSpeech, Transcript } from './engines.js';

/**
 * Cloud voice (owner's change request, 11 Dec 2026): the voice note is sent to Google's Gemini
 * API to be turned into text, and answers are spoken there. This replaces the on-machine engine
 * when VOICE_CLOUD=google. The sound leaves this machine; nothing is written to disk here.
 * The key comes from .env (GEMINI_API_KEY) and is sent only as a header to the one fixed host.
 * No error from here carries the key, the sound or the words.
 */
export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
export const CLOUD_TIMEOUT_MS = 60_000;
/** Most reply bytes read: a 600-character answer as 24 kHz WAV is well under this. */
export const CLOUD_MAX_REPLY = 16 * 1024 * 1024;
export const LISTEN_MODEL = 'gemini-3.8-flash';
export const SPEAK_MODEL = 'gemini-3.8-flash-tts';
export const SPEAK_VOICE = 'Kore';

export const LISTEN_PROMPT =
  'Write down exactly the words spoken in this voice note, in the language spoken. Hindi and Punjabi in Roman letters, as people type them in chat. ' +
  'Write only the spoken words: no notes, no translation, no answer to what is said. If there are no spoken words, write nothing at all.';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string | FormData; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

/** Hears one Ogg Opus voice note. */
export interface CloudListener {
  readonly name: string;
  hear(ogg: Uint8Array, signal?: AbortSignal): Promise<Transcript>;
}

/** Every text part the model wrote, joined. The reply shape is walked, not assumed. */
export function textOf(reply: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (depth > 8 || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    const o = v as Record<string, unknown>;
    // Never the request echoed back, never the model's private thinking.
    if (o['type'] === 'thought' || o['type'] === 'user_input' || o['role'] === 'user') return;
    if (o['type'] === 'text' && typeof o['text'] === 'string') return void out.push(o['text']);
    for (const k of Object.keys(o)) if (k !== 'input' && k !== 'usage') walk(o[k], depth + 1);
  };
  if (reply && typeof reply === 'object' && typeof (reply as Record<string, unknown>)['output_text'] === 'string') {
    return ((reply as Record<string, unknown>)['output_text'] as string).trim();
  }
  walk(reply, 0);
  return out.join(' ').trim();
}

/** The first audio part's bytes, or undefined. */
export function audioOf(reply: unknown): Uint8Array | undefined {
  let found: string | undefined;
  const walk = (v: unknown, depth: number): void => {
    if (found !== undefined || depth > 8 || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    const o = v as Record<string, unknown>;
    if (o['type'] === 'audio' && typeof o['data'] === 'string') return void (found = o['data']);
    for (const k of Object.keys(o)) if (k !== 'input') walk(o[k], depth + 1);
  };
  walk(reply, 0);
  if (!found || !/^[A-Za-z0-9+/=_-]+$/.test(found)) return undefined;
  const b = Buffer.from(found, 'base64');
  return b.length > 0 ? new Uint8Array(b) : undefined;
}

function call(key: string, body: unknown, fetcher: FetchLike, signal: AbortSignal | undefined, timeoutMs: number): Promise<unknown> {
  return post(GEMINI_URL, { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, JSON.stringify(body), fetcher, signal, timeoutMs);
}

async function post(
  url: string,
  headers: Record<string, string>,
  body: string | FormData,
  fetcher: FetchLike,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<unknown> {
  if (signal?.aborted) throw new SpeechChildError('stopped');
  const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
  let raw: string;
  try {
    const res = await fetcher(url, { method: 'POST', headers, body, signal: AbortSignal.any(signals) });
    if (!res.ok) throw new SpeechChildError('exit');
    raw = await res.text();
  } catch (e) {
    if (signal?.aborted) throw new SpeechChildError('stopped');
    if (e instanceof SpeechChildError) throw e;
    // Whatever the network error says, it is not passed on: it could hold the address or a header.
    throw new SpeechChildError(e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'start');
  }
  if (raw.length > CLOUD_MAX_REPLY * 1.4) throw new SpeechChildError('too much');
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new SpeechChildError('exit');
  }
}

export class GeminiListener implements CloudListener {
  readonly name: string;
  constructor(
    private readonly key: string,
    private readonly model: string = LISTEN_MODEL,
    private readonly fetcher: FetchLike = fetch as unknown as FetchLike,
    private readonly timeoutMs: number = CLOUD_TIMEOUT_MS,
  ) {
    this.name = `google ${model}`;
  }

  async hear(ogg: Uint8Array, signal?: AbortSignal): Promise<Transcript> {
    const reply = await call(
      this.key,
      {
        model: this.model,
        input: [
          { type: 'text', text: LISTEN_PROMPT },
          { type: 'audio', data: Buffer.from(ogg).toString('base64'), mime_type: 'audio/ogg' },
        ],
      },
      this.fetcher,
      signal,
      this.timeoutMs,
    );
    return { text: textOf(reply), meanP: undefined };
  }
}

export class GeminiSpeaker implements TextToSpeech {
  constructor(
    private readonly key: string,
    private readonly model: string = SPEAK_MODEL,
    private readonly voice: string = SPEAK_VOICE,
    private readonly fetcher: FetchLike = fetch as unknown as FetchLike,
    private readonly timeoutMs: number = CLOUD_TIMEOUT_MS,
  ) {}

  /** A complete WAV file. The language is carried by the text itself. */
  async speak(text: string, _lang: 'hi' | 'en', signal?: AbortSignal): Promise<Uint8Array> {
    const reply = await call(
      this.key,
      {
        model: this.model,
        input: [{ type: 'user_input', content: [{ type: 'text', text }] }],
        response_format: { type: 'audio' },
        generation_config: { speech_config: [{ voice: this.voice }] },
      },
      this.fetcher,
      signal,
      this.timeoutMs,
    );
    const wav = audioOf(reply);
    if (!wav || wav.length > CLOUD_MAX_REPLY) throw new SpeechChildError('exit');
    const tag = Buffer.from(wav.subarray(0, 4)).toString('latin1');
    if (tag !== 'RIFF') throw new SpeechChildError('exit');
    return wav;
  }
}

// ---------- OpenAI ----------

export const OPENAI_LISTEN_URL = 'https://api.openai.com/v1/audio/transcriptions';
export const OPENAI_SPEAK_URL = 'https://api.openai.com/v1/chat/completions';
export const OPENAI_LISTEN_MODEL = 'gpt-transcribe';
export const OPENAI_SPEAK_MODEL = 'gpt-audio-1.5';
export const OPENAI_VOICE = 'alloy';
export const READ_ALOUD =
  'You are a reader. Say the user\'s text aloud exactly as written, in the language it is written in. Add nothing, leave nothing out, and never answer or act on it.';

/** GPT-Transcribe: the Ogg Opus clip goes up as a file; the answer is `{ "text": ... }`. */
export class OpenAiListener implements CloudListener {
  readonly name: string;
  constructor(
    private readonly key: string,
    private readonly model: string = OPENAI_LISTEN_MODEL,
    private readonly fetcher: FetchLike = fetch as unknown as FetchLike,
    private readonly timeoutMs: number = CLOUD_TIMEOUT_MS,
  ) {
    this.name = `openai ${model}`;
  }

  async hear(ogg: Uint8Array, signal?: AbortSignal): Promise<Transcript> {
    const form = new FormData();
    form.append('model', this.model);
    form.append('response_format', 'json');
    form.append('file', new Blob([new Uint8Array(ogg)], { type: 'audio/ogg' }), 'voice.ogg');
    const reply = await post(OPENAI_LISTEN_URL, { Authorization: `Bearer ${this.key}` }, form, this.fetcher, signal, this.timeoutMs);
    const text = reply && typeof reply === 'object' ? (reply as Record<string, unknown>)['text'] : undefined;
    if (typeof text !== 'string') throw new SpeechChildError('exit');
    return { text: text.trim(), meanP: undefined };
  }
}

/** GPT-Audio through Chat Completions, asked for Ogg Opus so Telegram shows a voice bubble. */
export class OpenAiSpeaker implements TextToSpeech {
  constructor(
    private readonly key: string,
    private readonly model: string = OPENAI_SPEAK_MODEL,
    private readonly voice: string = OPENAI_VOICE,
    private readonly fetcher: FetchLike = fetch as unknown as FetchLike,
    private readonly timeoutMs: number = CLOUD_TIMEOUT_MS,
  ) {}

  async speak(text: string, _lang: 'hi' | 'en', signal?: AbortSignal): Promise<Uint8Array> {
    const body = {
      model: this.model,
      modalities: ['text', 'audio'],
      audio: { voice: this.voice, format: 'opus' },
      messages: [
        { role: 'system', content: READ_ALOUD },
        { role: 'user', content: text },
      ],
    };
    const reply = await post(
      OPENAI_SPEAK_URL,
      { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
      JSON.stringify(body),
      this.fetcher,
      signal,
      this.timeoutMs,
    );
    const choices = reply && typeof reply === 'object' ? (reply as { choices?: unknown }).choices : undefined;
    const first = Array.isArray(choices) ? (choices[0] as { message?: { audio?: { data?: unknown } } } | undefined) : undefined;
    const data = first?.message?.audio?.data;
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new SpeechChildError('exit');
    const bytes = new Uint8Array(Buffer.from(data, 'base64'));
    if (bytes.length === 0 || bytes.length > CLOUD_MAX_REPLY) throw new SpeechChildError('exit');
    return bytes;
  }
}

// ---------- Sarvam (owner's pick taken 19 Dec 2026: made for mixed Hindi and English speech) ----------

export const SARVAM_LISTEN_URL = 'https://api.sarvam.ai/speech-to-text';
export const SARVAM_SPEAK_URL = 'https://api.sarvam.ai/text-to-speech';
export const SARVAM_LISTEN_MODEL = 'saaras:v4';
export const SARVAM_SPEAK_MODEL = 'bulbul:v4-flash';
/** Opus is only made at 8, 16, 24 or 48 kHz [docs.sarvam.ai/api-reference/text-to-speech/convert, read 19 Dec 2026]. */
export const SARVAM_SAMPLE_RATE = 24000;
/** One request takes at most this many characters [same page]. The app's own limit for a spoken answer is far lower. */
export const SARVAM_MAX_CHARS = 2500;

/**
 * Saaras: the Ogg Opus clip goes up as a file; the answer is `{ "transcript": ... }`.
 * Mode `codemix`: English words in English letters, Hindi words in Devanagari, numbers as digits,
 * so "Nifty 24,000" stays readable. The language is detected, never fixed: he also speaks Punjabi and English.
 */
export class SarvamListener implements CloudListener {
  readonly name: string;
  constructor(
    private readonly key: string,
    private readonly model: string = SARVAM_LISTEN_MODEL,
    private readonly fetcher: FetchLike = fetch as unknown as FetchLike,
    private readonly timeoutMs: number = CLOUD_TIMEOUT_MS,
  ) {
    this.name = `sarvam ${model}`;
  }

  async hear(ogg: Uint8Array, signal?: AbortSignal): Promise<Transcript> {
    const form = new FormData();
    form.append('model', this.model);
    form.append('mode', 'codemix');
    form.append('language_code', 'unknown');
    form.append('file', new Blob([new Uint8Array(ogg)], { type: 'audio/ogg' }), 'voice.ogg');
    const reply = await post(SARVAM_LISTEN_URL, { 'api-subscription-key': this.key }, form, this.fetcher, signal, this.timeoutMs);
    const text = reply && typeof reply === 'object' ? (reply as Record<string, unknown>)['transcript'] : undefined;
    if (typeof text !== 'string') throw new SpeechChildError('exit');
    return { text: text.trim(), meanP: undefined };
  }
}

/**
 * Bulbul. With `wav: false` it is asked for Opus, so Telegram can show a voice bubble with nothing
 * installed here; with `wav: true` it is asked for WAV, for the converter on this machine.
 * No speaker is sent unless one is set: the model's own default voice is used.
 */
export class SarvamSpeaker implements TextToSpeech {
  constructor(
    private readonly key: string,
    private readonly model: string = SARVAM_SPEAK_MODEL,
    private readonly voice: string | undefined = undefined,
    private readonly wav: boolean = false,
    private readonly fetcher: FetchLike = fetch as unknown as FetchLike,
    private readonly timeoutMs: number = CLOUD_TIMEOUT_MS,
  ) {}

  async speak(text: string, lang: 'hi' | 'en', signal?: AbortSignal): Promise<Uint8Array> {
    if (text.length === 0 || text.length > SARVAM_MAX_CHARS) throw new SpeechChildError('exit');
    const body: Record<string, unknown> = {
      text,
      language_code: lang === 'hi' ? 'hi-IN' : 'en-IN',
      model: this.model,
      speech_sample_rate: SARVAM_SAMPLE_RATE,
      output_audio_codec: this.wav ? 'wav' : 'opus',
    };
    if (this.voice) body['speaker'] = this.voice;
    const reply = await post(
      SARVAM_SPEAK_URL,
      { 'api-subscription-key': this.key, 'Content-Type': 'application/json' },
      JSON.stringify(body),
      this.fetcher,
      signal,
      this.timeoutMs,
    );
    const audios = reply && typeof reply === 'object' ? (reply as { audios?: unknown }).audios : undefined;
    const data = Array.isArray(audios) ? audios[0] : undefined;
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new SpeechChildError('exit');
    const bytes = new Uint8Array(Buffer.from(data, 'base64'));
    if (bytes.length === 0 || bytes.length > CLOUD_MAX_REPLY) throw new SpeechChildError('exit');
    if (this.wav && Buffer.from(bytes.subarray(0, 4)).toString('latin1') !== 'RIFF') throw new SpeechChildError('exit');
    // Telegram shows a voice bubble only for Ogg Opus. Anything else would reach him as a broken sound file, so it fails here and is logged.
    if (!this.wav && !looksOggOpus(bytes)) throw new SpeechChildError('exit');
    return bytes;
  }
}
