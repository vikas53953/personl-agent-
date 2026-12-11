import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GEMINI_URL,
  GeminiListener,
  GeminiSpeaker,
  OPENAI_LISTEN_URL,
  OPENAI_SPEAK_URL,
  OpenAiListener,
  OpenAiSpeaker,
  audioOf,
  textOf,
  type FetchLike,
} from '../../src/voice/cloud.js';
import { VOICE_TEXT, VoiceIn, VoiceOut, voiceFromSettings, voiceSettings } from '../../src/voice/voice.js';
import { wavOf } from '../../src/voice/audio.js';
import { oggOpus } from './voice-fake.js';

// Cloud voice (owner's change request, 11 Dec): OpenAI or Google hears and speaks; Claude stays
// the brain. Pre-checks against a stand-in for the network. The proof is a run with a real key.
const KEY = 'SECRET-KEY-123';
type Call = { url: string; headers: Record<string, string>; body: string | FormData };
const fake = (reply: unknown, status = 200) => {
  const calls: Call[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    return { ok: status === 200, status, text: async () => (typeof reply === 'string' ? reply : JSON.stringify(reply)) };
  };
  return { f, calls };
};
const hang: FetchLike = (_u, init) =>
  new Promise((_r, reject) => {
    // The timeout signal's own timer does not keep Node alive; this one does, for the test.
    const keep = setTimeout(() => undefined, 5000);
    init.signal.addEventListener('abort', () => {
      clearTimeout(keep);
      reject(Object.assign(new Error(`aborted ${KEY}`), { name: 'TimeoutError' }));
    });
  });

test('cloud, OpenAI listening: the clip goes as a file to the one fixed address with the key in the header only', async () => {
  const { f, calls } = fake({ text: ' kal subah 7 baje gym ' });
  const t = await new OpenAiListener(KEY, undefined, f).hear(oggOpus({ seconds: 2 }));
  assert.equal(t.text, 'kal subah 7 baje gym');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, OPENAI_LISTEN_URL);
  assert.equal(calls[0]!.headers['Authorization'], `Bearer ${KEY}`);
  const form = calls[0]!.body as FormData;
  assert.equal(form.get('model'), 'gpt-transcribe');
  assert.ok(form.get('file') instanceof Blob);
  assert.ok(!JSON.stringify([...form.entries()].filter(([, v]) => typeof v === 'string')).includes(KEY));
});

test('cloud, Google listening: one JSON request with the clip inline; the text parts of the answer are the transcript', async () => {
  const { f, calls } = fake({ steps: [{ type: 'thought', text: 'hidden' }, { type: 'model_output', content: [{ type: 'text', text: 'aaj ka mausam' }] }] });
  const t = await new GeminiListener(KEY, undefined, f).hear(oggOpus({ seconds: 2 }));
  assert.equal(t.text, 'aaj ka mausam');
  assert.equal(calls[0]!.url, GEMINI_URL);
  assert.equal(calls[0]!.headers['x-goog-api-key'], KEY);
  const body = JSON.parse(calls[0]!.body as string) as { input: { type: string; mime_type?: string }[] };
  assert.deepEqual(body.input.map((p) => p.type), ['text', 'audio']);
  assert.equal(body.input[1]!.mime_type, 'audio/ogg');
  assert.ok(!(calls[0]!.body as string).includes(KEY));
  assert.equal(textOf({ output_text: ' direct ' }), 'direct');
  assert.equal(textOf({ input: [{ type: 'text', text: 'the prompt' }] }), '', 'the request echoed back is never the transcript');
});

test('cloud: a refusal, garbage, a hang and a stop never leak the key and map to fixed failures', async () => {
  for (const mk of [(f: FetchLike) => new OpenAiListener(KEY, undefined, f, 30), (f: FetchLike) => new GeminiListener(KEY, undefined, f, 30)]) {
    for (const f of [fake(`error ${KEY}`, 401).f, fake('not json').f, hang]) {
      await assert.rejects(mk(f).hear(oggOpus({ seconds: 1 })), (e: Error) => /^speech engine (exit|timeout|start)$/.test(e.message) && !e.message.includes(KEY));
    }
    const ctl = new AbortController();
    ctl.abort();
    await assert.rejects(mk(fake({ text: 'x' }).f).hear(oggOpus({ seconds: 1 }), ctl.signal), /speech engine stopped/);
  }
});

test('cloud voice in: checks first, nothing on disk, failure and silence get the fixed texts', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'cloud-'));
  const mk = (f: FetchLike) => new VoiceIn({ enabled: true, stt: undefined, converter: undefined, needs: [], tmpDir, minP: 0.5, cloud: new OpenAiListener(KEY, undefined, f, 30) });
  const ok = fake({ text: 'hello there' });
  assert.equal(mk(ok.f).state(), 'ok');
  assert.deepEqual(await mk(ok.f).transcribe(oggOpus({ seconds: 3 })), { kind: 'heard', text: 'hello there', seconds: 3 });
  // Not audio and too long: the cloud is never called.
  const none = fake({ text: 'x' });
  assert.equal((await mk(none.f).transcribe(new Uint8Array([1, 2, 3]))).kind, 'refuse');
  const long = await mk(none.f).transcribe(oggOpus({ seconds: 301 }));
  assert.equal(long.kind === 'refuse' && long.text, VOICE_TEXT.tooLong);
  assert.equal(none.calls.length, 0);
  const silent = await mk(fake({ text: '' }).f).transcribe(oggOpus({ seconds: 2 }));
  assert.equal(silent.kind === 'refuse' && silent.text, VOICE_TEXT.noWords);
  const down = await mk(fake('x', 500).f).transcribe(oggOpus({ seconds: 2 }));
  assert.equal(down.kind === 'refuse' && down.text, VOICE_TEXT.failed);
  assert.deepEqual(readdirSync(tmpDir), [], 'no sound file is written on this machine');
});

test('cloud speaking: OpenAI gives Ogg Opus bytes as they are; Google gives a WAV; anything else is a failure', async () => {
  const ogg = oggOpus({ seconds: 1 });
  const o = fake({ choices: [{ message: { audio: { data: Buffer.from(ogg).toString('base64') } } }] });
  const out = new VoiceOut({ tts: new OpenAiSpeaker(KEY, undefined, undefined, o.f), converter: undefined, needs: [], plainWav: true });
  assert.equal(out.ready(), true);
  assert.deepEqual(await out.make('Namaste', 'en'), ogg);
  assert.equal(o.calls[0]!.url, OPENAI_SPEAK_URL);
  const body = JSON.parse(o.calls[0]!.body as string) as { model: string; audio: { format: string }; messages: { role: string; content: string }[] };
  assert.equal(body.model, 'gpt-audio-1.5');
  assert.equal(body.audio.format, 'opus');
  assert.equal(body.messages.at(-1)!.content, 'Namaste');
  await assert.rejects(new OpenAiSpeaker(KEY, undefined, undefined, fake({ choices: [] }).f).speak('x', 'en'), /speech engine exit/);

  const wav = wavOf(new Uint8Array(3200));
  const g = fake({ steps: [{ type: 'model_output', content: [{ type: 'audio', mime_type: 'audio/wav', data: Buffer.from(wav).toString('base64') }] }] });
  assert.deepEqual(await new GeminiSpeaker(KEY, undefined, undefined, g.f).speak('Namaste', 'hi'), wav);
  assert.equal(audioOf({ input: [{ type: 'audio', data: 'AAAA' }] }), undefined);
  await assert.rejects(new GeminiSpeaker(KEY, undefined, undefined, fake({ steps: [] }).f).speak('x', 'en'), /speech engine exit/);
});

test('cloud settings: VOICE_CLOUD picks the company and its key; without a key or the switch it stays as before', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'cloud-'));
  const a = voiceSettings({ VOICE_ENABLED: '1', VOICE_CLOUD: 'OpenAI', OPENAI_API_KEY: KEY, GEMINI_API_KEY: 'other', VOICE_CLOUD_MODEL: 'bad name; rm' });
  assert.equal(a.cloud, 'openai');
  assert.equal(a.cloudKey, KEY);
  assert.equal(a.cloudModel, undefined, 'a model name that is not plain is dropped');
  const va = voiceFromSettings(a, tmp);
  assert.equal(va.voiceIn.state(), 'ok');
  assert.equal(va.voiceIn.engineName, 'openai gpt-transcribe');
  assert.equal(va.voiceOut.ready(), true);
  const g = voiceFromSettings(voiceSettings({ VOICE_ENABLED: '1', VOICE_CLOUD: 'google', GEMINI_API_KEY: KEY }), tmp);
  assert.equal(g.voiceIn.engineName, 'google gemini-3.8-flash');
  assert.equal(voiceFromSettings(voiceSettings({ VOICE_ENABLED: '1', VOICE_CLOUD: 'openai' }), tmp).voiceIn.state(), 'off', 'no key: off');
  assert.equal(voiceFromSettings(voiceSettings({ VOICE_CLOUD: 'openai', OPENAI_API_KEY: KEY }), tmp).voiceIn.state(), 'off', 'VOICE_ENABLED still decides');
  assert.equal(voiceSettings({ VOICE_CLOUD: 'someone-else' }).cloud, undefined);
});
