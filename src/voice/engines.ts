import { availableParallelism } from 'node:os';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { runChild, type Schedule, SpeechChildError, oneAtATime } from './child.js';
import { pcmBytes } from './audio.js';

/**
 * The three kinds of speech child (S3 law 14), each behind a small interface so the app and
 * the tests never depend on a real engine: speech to text (whisper.cpp), the audio converter
 * (FFmpeg: Ogg Opus in, Ogg Opus out) and text to speech (Piper).
 */

export interface Transcript {
  text: string;
  /** Mean probability of the spoken tokens, when the engine gives one. */
  meanP: number | undefined;
}

export interface SpeechToText {
  /** The model file's name, for /voice test. Never a full path. */
  readonly name: string;
  /** Reads one 16 kHz mono WAV file. Throws SpeechChildError on any failure. */
  transcribe(wavPath: string, signal?: AbortSignal): Promise<Transcript>;
}

/** Spec V: engine timeout 120 s, then the child is killed. */
export const ENGINE_TIMEOUT_MS = 120_000;
/** The engine's JSON is small; anything bigger is garbage. */
const MAX_JSON = 2 * 1024 * 1024;

export interface WhisperOptions {
  /** VOICE_ENGINE: the whisper-cli program. */
  bin: string;
  /** Arguments before the engine's own, for a test that runs a fake through node. */
  pre?: string[];
  /** VOICE_MODEL and VOICE_VAD_MODEL: file paths. */
  model: string;
  vadModel: string;
  /** VOICE_LANG, default auto. */
  lang: string;
  threads?: number;
  timeoutMs?: number;
  schedule?: Schedule;
  onSpawn?: (bin: string, args: readonly string[], opts: { shell: false; env: NodeJS.ProcessEnv }) => void;
}

/** The engine's own arguments, exactly as the spec gives them. */
export function whisperArgs(o: { model: string; vadModel: string; lang: string; threads: number }, wav: string): string[] {
  const stem = wav.replace(/\.wav$/i, '');
  return ['-m', o.model, '-f', wav, '-l', o.lang, '-t', String(o.threads), '-bs', '5', '--vad', '-vm', o.vadModel, '-sns', '-nt', '-np', '-ojf', '-of', stem];
}

/**
 * whisper-cli's full JSON (`-ojf`): `transcription[].text` and `transcription[].tokens[].{text,p}`
 * [unverified: field names from the whisper.cpp source; the spike checks one real file].
 * Special tokens (`[_BEG_]`, `[_TT_150]`, `<|en|>`) do not count for the mean. Throws on garbage.
 */
export function readWhisperJson(raw: string): Transcript {
  const j = JSON.parse(raw) as { transcription?: unknown };
  if (!j || typeof j !== 'object' || !Array.isArray(j.transcription)) throw new Error('not whisper json');
  const texts: string[] = [];
  const ps: number[] = [];
  for (const seg of j.transcription as { text?: unknown; tokens?: unknown }[]) {
    if (typeof seg?.text === 'string') texts.push(seg.text);
    if (!Array.isArray(seg?.tokens)) continue;
    for (const t of seg.tokens as { text?: unknown; p?: unknown }[]) {
      const tt = typeof t?.text === 'string' ? t.text : '';
      if (/^\s*(\[_|<\|)/.test(tt) || typeof t?.p !== 'number' || !Number.isFinite(t.p)) continue;
      ps.push(t.p);
    }
  }
  const meanP = ps.length > 0 ? ps.reduce((a, b) => a + b, 0) / ps.length : undefined;
  return { text: texts.join('').trim(), meanP };
}

/** whisper.cpp's `whisper-cli`, run as an offline child. The one real SpeechToText. */
export class WhisperCli implements SpeechToText {
  readonly name: string;
  private threads: number;

  constructor(private o: WhisperOptions) {
    this.name = o.model.split(/[\\/]/).at(-1) ?? 'model';
    this.threads = o.threads ?? Math.max(1, availableParallelism() - 1);
  }

  /** The exact argument list for one WAV file, after any test prefix. */
  args(wav: string): string[] {
    return whisperArgs({ model: this.o.model, vadModel: this.o.vadModel, lang: this.o.lang, threads: this.threads }, wav);
  }

  transcribe(wav: string, signal?: AbortSignal): Promise<Transcript> {
    return oneAtATime(async () => {
      const json = `${wav.replace(/\.wav$/i, '')}.json`;
      try {
        await runChild(this.o.bin, [...(this.o.pre ?? []), ...this.args(wav)], {
          maxOut: 0,
          timeoutMs: this.o.timeoutMs ?? ENGINE_TIMEOUT_MS,
          signal,
          schedule: this.o.schedule,
          noNetwork: true,
          onSpawn: this.o.onSpawn,
        });
        let raw: string;
        try {
          if (statSync(json).size > MAX_JSON) throw new Error('too big');
          raw = readFileSync(json, 'utf8');
          return readWhisperJson(raw);
        } catch {
          throw new SpeechChildError('exit'); // printed nothing usable: the same as a failed run
        }
      } finally {
        rmSync(json, { force: true });
      }
    });
  }
}

/** Ogg Opus in, raw samples out, and WAV in, Ogg Opus out. */
export interface AudioConverter {
  /** Decodes Ogg Opus to raw 16 kHz mono 16-bit samples. Fails with 'too much' past maxBytes. */
  toPcm16k(ogg: Uint8Array, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array>;
  /** Encodes a WAV file to Ogg Opus for sendVoice. */
  toOggOpus(wav: Uint8Array, signal?: AbortSignal): Promise<Uint8Array>;
}

export const CONVERT_TIMEOUT_MS = 30_000;

/**
 * FFmpeg (VOICE_FFMPEG) as the converter, through stdin and stdout, so it writes no file.
 * Chosen over the spec's in-process WASM packages (`ogg-opus-decoder`, `@audio/encode-opus`)
 * so the agent keeps one runtime dependency; see the spec gaps in the hand-back.
 */
export class FfmpegConverter implements AudioConverter {
  constructor(
    private bin: string,
    private pre: string[] = [],
    private timeoutMs = CONVERT_TIMEOUT_MS,
    private onSpawn?: (bin: string, args: readonly string[]) => void,
  ) {}

  static decodeArgs(): string[] {
    return ['-hide_banner', '-loglevel', 'quiet', '-nostdin', '-f', 'ogg', '-i', 'pipe:0', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1'];
  }

  static encodeArgs(): string[] {
    return ['-hide_banner', '-loglevel', 'quiet', '-nostdin', '-f', 'wav', '-i', 'pipe:0', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip', '-f', 'ogg', 'pipe:1'];
  }

  toPcm16k(ogg: Uint8Array, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
    return oneAtATime(() =>
      runChild(this.bin, [...this.pre, ...FfmpegConverter.decodeArgs()], { stdin: ogg, maxOut: maxBytes, timeoutMs: this.timeoutMs, signal, noNetwork: true, onSpawn: this.onSpawn }),
    );
  }

  toOggOpus(wav: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
    return oneAtATime(() =>
      runChild(this.bin, [...this.pre, ...FfmpegConverter.encodeArgs()], {
        stdin: wav,
        maxOut: 20 * 1024 * 1024,
        timeoutMs: this.timeoutMs,
        signal,
        noNetwork: true,
        onSpawn: this.onSpawn,
      }),
    );
  }
}

export interface TextToSpeech {
  /** Speaks the text with the voice for the language. Resolves to a WAV file's bytes. Throws SpeechChildError. */
  speak(text: string, lang: 'hi' | 'en', signal?: AbortSignal): Promise<Uint8Array>;
}

export const TTS_TIMEOUT_MS = 60_000;

export interface PiperOptions {
  /** VOICE_TTS: the piper program. */
  bin: string;
  pre?: string[];
  /** VOICE_TTS_HI and VOICE_TTS_EN: the .onnx voice files. English is the fallback for both. */
  voiceHi?: string | undefined;
  voiceEn: string;
  /** Where the WAV is written for the send only: `{data}/tmp`. */
  tmpDir: string;
  timeoutMs?: number;
  schedule?: Schedule;
  onSpawn?: (bin: string, args: readonly string[], opts: { shell: false; env: NodeJS.ProcessEnv }) => void;
}

/**
 * Piper as a separate program (GPL stays with it). Text on stdin, one WAV file out
 * [unverified: `--model` and `--output_file` as in the piper 2023.11.14-2 Windows binary;
 * the spike checks the current release].
 */
export class PiperTts implements TextToSpeech {
  constructor(
    private o: PiperOptions,
    private tempPath: () => string,
  ) {}

  speak(text: string, lang: 'hi' | 'en', signal?: AbortSignal): Promise<Uint8Array> {
    return oneAtATime(async () => {
      const out = this.tempPath();
      try {
        const model = lang === 'hi' && this.o.voiceHi ? this.o.voiceHi : this.o.voiceEn;
        await runChild(this.o.bin, [...(this.o.pre ?? []), '--model', model, '--output_file', out], {
          stdin: new TextEncoder().encode(text),
          maxOut: 0,
          timeoutMs: this.o.timeoutMs ?? TTS_TIMEOUT_MS,
          signal,
          schedule: this.o.schedule,
          noNetwork: true,
          onSpawn: this.o.onSpawn,
        });
        let wav: Uint8Array;
        try {
          if (statSync(out).size > 50 * 1024 * 1024) throw new Error('too big');
          wav = new Uint8Array(readFileSync(out));
        } catch {
          throw new SpeechChildError('exit');
        }
        if (wav.length <= 44) throw new SpeechChildError('exit');
        return wav;
      } finally {
        rmSync(out, { force: true });
      }
    });
  }
}

/** Raw sample bytes for a duration limit, plus one sample so "just over" is seen. */
export function pcmLimit(seconds: number): number {
  return pcmBytes(seconds) + 2;
}
