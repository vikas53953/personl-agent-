import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { oggCrc } from '../../src/voice/audio.js';
import { FfmpegConverter, PiperTts, WhisperCli } from '../../src/voice/engines.js';
import { VoiceIn, VoiceOut, tempWavPath } from '../../src/voice/voice.js';
import type { Schedule } from '../../src/voice/child.js';
import { unsharePath as sandboxCheck } from '../../src/voice/child.js';

// Where this machine cannot make a no-network namespace (some CI runners), the engine classes are
// still tested, without the wrapper. The refusal itself is tested by R6-1.
if (process.platform === 'linux' && !(await sandboxCheck())) process.env['VOICE_SANDBOX'] = 'off';

/**
 * Sprint 3 stand-ins, for unit tests only. The engines are tiny Node scripts run as real
 * children through this same Node (so spawn, arguments, timeout and kill are real), and the
 * audio is built here from code: no recording, no speech, no real engine, no network.
 */

// ---------- generated audio ----------

function page(type: number, granule: bigint, serial: number, seq: number, data: Uint8Array): Uint8Array {
  const lacing: number[] = [];
  let n = data.length;
  while (n >= 255) {
    lacing.push(255);
    n -= 255;
  }
  lacing.push(n);
  const p = new Uint8Array(27 + lacing.length + data.length);
  const v = new DataView(p.buffer);
  p.set([0x4f, 0x67, 0x67, 0x53], 0); // OggS
  p[4] = 0;
  p[5] = type;
  v.setBigInt64(6, granule, true);
  v.setUint32(14, serial, true);
  v.setUint32(18, seq, true);
  p[26] = lacing.length;
  p.set(lacing, 27);
  p.set(data, 27 + lacing.length);
  v.setUint32(22, oggCrc(p), true);
  return p;
}

const ascii = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));
const u32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
};

export interface OggOptions {
  /** What the Ogg stream says its length is. */
  seconds?: number;
  /** Picks the fake engine's behaviour: the fake decoder puts it in the first sample. */
  mark?: number;
  /** How many seconds the fake decoder puts out, when it should differ from `seconds`. */
  pcmSecs?: number;
  preSkip?: number;
  serial?: number;
}

/** A made-up Ogg Opus file: a real Ogg structure with checksums, an OpusHead and OpusTags, and dummy packets. */
export function oggOpus(o: OggOptions = {}): Uint8Array {
  const preSkip = o.preSkip ?? 312;
  const serial = o.serial ?? 0x5eed;
  const head = new Uint8Array([...ascii('OpusHead'), 1, 1, preSkip & 255, preSkip >> 8, ...u32(48000), 0, 0, 0]);
  const comments = [`MARK=${o.mark ?? 0}`, `PCMSECS=${o.pcmSecs ?? o.seconds ?? 2}`].map(ascii);
  const tags = cat(ascii('OpusTags'), new Uint8Array(u32(4)), ascii('fake'), new Uint8Array(u32(comments.length)), ...comments.flatMap((c) => [new Uint8Array(u32(c.length)), c]));
  const granule = BigInt(preSkip + Math.round((o.seconds ?? 2) * 48000));
  const half = BigInt(preSkip + Math.round(((o.seconds ?? 2) * 48000) / 2));
  return cat(
    page(0x02, 0n, serial, 0, head),
    page(0x00, 0n, serial, 1, tags),
    page(0x00, half, serial, 2, new Uint8Array(300).fill(0xf8)),
    page(0x04, granule, serial, 3, new Uint8Array(300).fill(0xf8)),
  );
}

/** Ogg, but Vorbis inside. */
export function vorbisOgg(): Uint8Array {
  const head = cat(new Uint8Array([1]), ascii('vorbis'), new Uint8Array(23));
  return cat(page(0x02, 0n, 7, 0, head), page(0x00, 0n, 7, 1, cat(new Uint8Array([3]), ascii('vorbis'))), page(0x04, 96000n, 7, 2, new Uint8Array(50)));
}

/** An Ogg page cut in half. */
export function truncatedOgg(): Uint8Array {
  const b = oggOpus();
  return b.slice(0, b.length - 200);
}

/** Two Opus streams in one file. */
export function twoStreams(): Uint8Array {
  return cat(oggOpus({ serial: 1 }), oggOpus({ serial: 2 }));
}

/** A PNG renamed to .ogg. */
export function pngBytes(): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...ascii('IHDR not audio at all')]);
}

export const pdfBytes = () => ascii('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n');

// ---------- fake engines ----------

/** One behaviour of the fake whisper-cli, picked by the marker sample. */
export interface EngineAct {
  mode?: 'text' | 'hang' | 'crash' | 'nothing' | 'garbage' | 'secret' | 'env' | 'tcp' | 'slow';
  text?: string;
  p?: number;
  ms?: number;
}

const WHISPER = (log: string, table: Record<string, EngineAct>) => `
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { connect } from 'node:net';
const LOG = ${JSON.stringify(log)};
const T = ${JSON.stringify(table)};
const a = process.argv.slice(2);
const get = (f) => a[a.indexOf(f) + 1];
const wav = readFileSync(get('-f'));
const ok = wav.length >= 44 && wav.toString('latin1', 0, 4) === 'RIFF' && wav.toString('latin1', 8, 12) === 'WAVE'
  && wav.readUInt16LE(20) === 1 && wav.readUInt16LE(22) === 1 && wav.readUInt32LE(24) === 16000 && wav.readUInt16LE(34) === 16;
if (!ok) process.exit(3);
const mark = wav.length >= 46 ? wav.readInt16LE(44) : 0;
const b = T[String(mark)] ?? T.default ?? { text: 'hello' };
appendFileSync(LOG, JSON.stringify({ tool: 'whisper', mark, at: Date.now(), pid: process.pid, args: a }) + '\\n');
const end = () => appendFileSync(LOG, JSON.stringify({ tool: 'whisper-end', mark, at: Date.now() }) + '\\n');
const out = (text, p) => {
  const tokens = [{ text: '[_BEG_]', p: 0.01 }, ...text.split(' ').filter(Boolean).map((w) => ({ text: ' ' + w, p }))];
  writeFileSync(get('-of') + '.json', JSON.stringify({ result: { language: 'hi' }, transcription: [{ text: ' ' + text, tokens }] }));
};
switch (b.mode ?? 'text') {
  case 'hang': setInterval(() => {}, 1000); break;
  case 'crash': process.exit(1);
  case 'nothing': end(); break;
  case 'garbage': process.stdout.write('\\u0000\\u0001 garbage ' + 'x'.repeat(5000)); writeFileSync(get('-of') + '.json', '<<< not json at all'); end(); break;
  case 'secret': process.stderr.write(b.text); process.stdout.write(b.text); process.exit(1);
  case 'env': out(Object.keys(process.env).join(' '), 0.9); end(); break;
  case 'tcp': { const s = connect(9, '127.0.0.1'); s.on('error', (e) => { out('tcp ' + e.code, 0.9); end(); }); s.on('connect', () => { out('tcp connected', 0.9); s.destroy(); end(); }); break; }
  case 'slow': setTimeout(() => { out(b.text ?? 'slow', b.p ?? 0.9); end(); }, b.ms ?? 200); break;
  default: out(b.text ?? '', b.p ?? 0.9); end();
}
`;

const FFMPEG = (log: string) => `
import { appendFileSync } from 'node:fs';
const LOG = ${JSON.stringify(log)};
const args = process.argv.slice(2);
const parts = [];
process.stdin.on('data', (c) => parts.push(c));
process.stdin.on('end', () => {
  const input = Buffer.concat(parts);
  appendFileSync(LOG, JSON.stringify({ tool: 'ffmpeg', args, encode: args.includes('libopus') }) + '\\n');
  if (args.includes('libopus')) {
    if (input.toString('latin1', 0, 4) !== 'RIFF') process.exit(1);
    const head = Buffer.alloc(27 + 1 + 19);
    head.write('OggS', 0, 'latin1'); head[26] = 1; head[27] = 19; head.write('OpusHead', 28, 'latin1');
    process.stdout.write(Buffer.concat([head, Buffer.from('fake opus audio')]));
    return;
  }
  const s = input.toString('latin1');
  if (!s.includes('OpusHead')) process.exit(1);
  const mark = Number(/MARK=(\\d+)/.exec(s)?.[1] ?? 0);
  const secs = Number(/PCMSECS=([\\d.]+)/.exec(s)?.[1] ?? 2);
  const pcm = Buffer.alloc(Math.round(secs * 16000) * 2);
  if (pcm.length >= 2) pcm.writeInt16LE(mark, 0);
  process.stdout.write(pcm);
});
`;

const PIPER = (log: string, mode: string) => `
import { appendFileSync, writeFileSync } from 'node:fs';
const LOG = ${JSON.stringify(log)};
const MODE = ${JSON.stringify(mode)};
const a = process.argv.slice(2);
const model = a[a.indexOf('--model') + 1];
const out = a[a.indexOf('--output_file') + 1];
const parts = [];
process.stdin.on('data', (c) => parts.push(c));
process.stdin.on('end', () => {
  const text = Buffer.concat(parts).toString('utf8');
  appendFileSync(LOG, JSON.stringify({ tool: 'piper', model, text, keys: Object.keys(process.env) }) + '\\n');
  if (MODE === 'crash') process.exit(1);
  if (MODE === 'hang') { setInterval(() => {}, 1000); return; }
  if (MODE === 'empty') { writeFileSync(out, ''); return; }
  const wav = Buffer.alloc(44 + 3200);
  wav.write('RIFF', 0, 'latin1'); wav.write('WAVE', 8, 'latin1');
  writeFileSync(out, wav);
});
`;

export interface LogEntry {
  tool: string;
  mark?: number;
  at?: number;
  pid?: number;
  args?: string[];
  encode?: boolean;
  model?: string;
  text?: string;
  keys?: string[];
}

export interface FakeVoiceOptions {
  engine?: Record<string, EngineAct>;
  piper?: 'ok' | 'crash' | 'hang' | 'empty';
  /** Leave the converter out (VOICE_FFMPEG not set). */
  noFfmpeg?: boolean;
  enabled?: boolean;
  minP?: number;
  lang?: string;
  sttTimeoutMs?: number;
  ttsTimeoutMs?: number;
  schedule?: Schedule;
  /** Extra files that must exist (a missing engine path). */
  needs?: string[];
  onSpawn?: (bin: string, args: readonly string[], opts: { shell: false; env: NodeJS.ProcessEnv }) => void;
}

/** Voice in and out with fake engines, a fresh data folder, and the log every fake writes to. */
export function fakeVoice(o: FakeVoiceOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'voice-'));
  const log = join(dir, 'engines.log');
  writeFileSync(log, '');
  const whisper = join(dir, 'whisper.mjs');
  const ffmpeg = join(dir, 'ffmpeg.mjs');
  const piper = join(dir, 'piper.mjs');
  writeFileSync(whisper, WHISPER(log, o.engine ?? { default: { text: 'kal subah 7 baje yaad dilana gym jaana hai' } }));
  writeFileSync(ffmpeg, FFMPEG(log));
  writeFileSync(piper, PIPER(log, o.piper ?? 'ok'));
  const model = join(dir, 'ggml-large-v3-turbo-q8_0.bin');
  const vad = join(dir, 'ggml-silero-v6.2.0.bin');
  const hi = join(dir, 'hi_IN-priyamvada-medium.onnx');
  const en = join(dir, 'en_US-lessac-medium.onnx');
  for (const f of [model, vad, hi, en]) writeFileSync(f, 'fake model');
  const tmp = join(dir, 'data', 'tmp');
  const stt = new WhisperCli({
    bin: process.execPath,
    pre: [whisper],
    model,
    vadModel: vad,
    lang: o.lang ?? 'auto',
    threads: 3,
    ...(o.sttTimeoutMs ? { timeoutMs: o.sttTimeoutMs } : {}),
    ...(o.schedule ? { schedule: o.schedule } : {}),
    ...(o.onSpawn ? { onSpawn: o.onSpawn } : {}),
  });
  const converter = o.noFfmpeg ? undefined : new FfmpegConverter(process.execPath, [ffmpeg]);
  const voiceIn = new VoiceIn({
    enabled: o.enabled ?? true,
    stt,
    converter,
    needs: [process.execPath, model, vad, ...(o.needs ?? [])],
    tmpDir: tmp,
    minP: o.minP ?? 0.5,
  });
  const tts = new PiperTts(
    { bin: process.execPath, pre: [piper], voiceHi: hi, voiceEn: en, tmpDir: tmp, ...(o.ttsTimeoutMs ? { timeoutMs: o.ttsTimeoutMs } : {}), ...(o.onSpawn ? { onSpawn: o.onSpawn } : {}) },
    () => tempWavPath(tmp),
  );
  const voiceOut = new VoiceOut({ tts, converter, needs: [process.execPath, en, hi] });
  const entries = (): LogEntry[] =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as LogEntry);
  const runs = (tool: string) => entries().filter((e) => e.tool === tool);
  return { dir, tmp, model, vad, hi, en, stt, converter, voiceIn, voiceOut, entries, runs, exists: existsSync };
}
