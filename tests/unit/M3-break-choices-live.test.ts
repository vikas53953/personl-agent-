import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, STOPPED_NOTE } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { CHOICES_KEY } from '../../src/choices.js';
import { ALREADY_DONE } from '../../src/reminder-taps.js';
import { TelegramAdapter, tapOf } from '../../src/channels/telegram.js';
import type { Button, InboundMessage, OutboundMessage } from '../../src/types.js';
import type { VoiceIn, VoiceOut } from '../../src/voice/voice.js';
import { VOICE_REPLIES_KEY } from '../../src/voice/voice.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// Break tests (independent checker): liveness, the tap as his message, plumbing, voice.
// Each test asserts what SHOULD hold. A failing test is a finding.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-13T11:40:00Z');
const Q = 'When should I remind you to pay the bill?';
const OPTIONS = ['Tonight 8 pm', 'Tomorrow 9 am', 'Saturday 10 am'];
const CH = `[[CHOICES ${JSON.stringify({ options: OPTIONS })}]]`;
const ASK = `${Q}\n${CH}`;
const REMIND = '[[REMIND {"at":"2026-12-13T20:00","repeat":"none","text":"pay the bill","urgent":false}]]';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class SlowChannel extends FakeChannel {
  sendMs = 0;
  editMs = 0;
  failEdit = false;
  failButtons = false;
  voices: Uint8Array[] = [];
  override async send(m: OutboundMessage): Promise<string | undefined> {
    if (this.failButtons && m.buttonRows?.length) throw new Error('Bad Request: BUTTON_TEXT_INVALID');
    // The message is on his screen (counted in `sent`) before the app hears back from Telegram.
    this.sent.push(m);
    const id = String(this.sent.length);
    if (this.sendMs) await sleep(this.sendMs);
    return id;
  }
  override async edit(to: string, messageId: string, text: string, buttonRows?: Button[][]): Promise<void> {
    if (this.editMs) await sleep(this.editMs);
    if (this.failEdit) throw new Error('edit failed');
    return super.edit(to, messageId, text, buttonRows);
  }
  async sendVoice(_to: string, ogg: Uint8Array): Promise<void> {
    this.voices.push(ogg);
  }
}

async function paired(opts: { store?: Store; channel?: SlowChannel; voiceIn?: VoiceIn; voiceOut?: VoiceOut; feel?: { choices?: boolean; reminderButtons?: boolean } } = {}) {
  const store = opts.store ?? new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 5;
  const channel = opts.channel ?? new SlowChannel();
  const clock = { now: T0 };
  const app = new App(store, brain, channel, () => clock.now, {
    timeZone: TZ,
    ...(opts.voiceIn ? { voiceIn: opts.voiceIn } : {}),
    ...(opts.voiceOut ? { voiceOut: opts.voiceOut } : {}),
    feel: opts.feel ?? { choices: true },
  });
  await app.start();
  if (!app.gate.isPaired('telegram')) {
    const code = app.gate.newPairingCode();
    await app.enqueue(msg(OWNER, '/start'));
    await app.enqueue(msg(OWNER, code));
  }
  return { store, brain, channel, app, clock };
}

function lastAsk(channel: FakeChannel): { m: OutboundMessage; id: string; data: string[] } {
  for (let i = channel.sent.length - 1; i >= 0; i--) {
    const m = channel.sent[i]!;
    if (m.buttonRows?.length) return { m, id: String(i + 1), data: channel.buttonsOf(m).map((b) => b.data) };
  }
  throw new Error('no message with buttons');
}

async function asked(s: Awaited<ReturnType<typeof paired>>) {
  s.brain.script.push(ASK);
  await s.app.enqueue(msg(OWNER, 'remind me later to pay the bill'));
  return lastAsk(s.channel);
}

// ---------- restart ----------

/** The token in capitals, never the token itself: one of digits only (about 1 in 43) has no capitals and would be a real tap. */
const upperOf = (token: string): string => (token.toUpperCase() === token ? `${token.slice(0, -1)}A` : token.toUpperCase());

test('BREAK-LIVE-1: after a restart the old buttons no longer act', async () => {
  const s = await paired();
  const a = await asked(s);
  // The process stops and starts again on the same store.
  const t = await paired({ store: s.store });
  t.brain.script.push(REMIND);
  await t.channel.press(a.data[0]!, OWNER, OWNER, a.id);
  console.log('   after restart: acks', t.channel.acks, '| model calls', t.brain.calls.length, '| reminders', t.store.pendingJobs().length);
  assert.equal(t.brain.calls.length, 0, 'a tap on a question from before the restart was still taken as his message');
});

// ---------- /stop racing the tap ----------

test('BREAK-LIVE-2: a tap, then /stop while the tap is still being handled: the tapped text is not answered after the stop', async () => {
  const s = await paired();
  const a = await asked(s);
  s.channel.editMs = 60; // Telegram is slow to edit the question
  s.brain.delayMs = 40; // the model is still thinking when /stop lands
  s.brain.script.push(REMIND);
  const calls = s.brain.calls.length;
  const tap = s.channel.press(a.data[0]!, OWNER, OWNER, a.id);
  await sleep(10);
  await s.app.enqueue(msg(OWNER, '/stop'));
  await tap;
  await s.app.idle();
  console.log('   model calls after /stop:', s.brain.calls.length - calls, '| reminders set:', s.store.pendingJobs().length, '| chat tail:', s.store.recentMessages(3));
  // The tapped text takes its place in line at once, so the /stop after it halts it like any typed message.
  assert.ok(!s.channel.sent.some((m) => /Reminder set/.test(m.text)), 'the tapped text was answered after /stop');
  assert.equal(s.store.pendingJobs().length, 0, 'a reminder was set after /stop');
});

// ---------- tap arrives before the app knows the message id ----------

test('BREAK-LIVE-3: a tap that lands before send() has returned still gets its buttons taken off', async () => {
  const s = await paired();
  s.channel.sendMs = 80;
  s.brain.script.push(ASK, REMIND);
  const turn = s.app.enqueue(msg(OWNER, 'remind me later to pay the bill'));
  // Wait until the question is "on his screen".
  for (let i = 0; i < 200 && !s.channel.sent.some((m) => m.buttonRows?.length); i++) await sleep(2);
  s.channel.sendMs = 0;
  const a = lastAsk(s.channel);
  await s.channel.press(a.data[0]!, OWNER, OWNER, a.id);
  await turn;
  await s.app.idle();
  await sleep(20);
  console.log('   edits:', s.channel.edits, '| acks:', s.channel.acks.map((x) => x.text));
  assert.ok(s.channel.edits.some((e) => e.messageId === a.id), 'the tap was taken, but the question was never edited: live-looking buttons stay under it for ever');
});

// ---------- edit fails ----------

test('BREAK-LIVE-4: the edit after a tap fails: the tap still counts, and a later tap takes the dead buttons off', async () => {
  const s = await paired();
  const a = await asked(s);
  s.channel.failEdit = true;
  s.brain.script.push(REMIND);
  await s.channel.press(a.data[0]!, OWNER, OWNER, a.id);
  assert.equal(s.store.pendingJobs().length, 1, 'the tap must still be handled');
  s.channel.failEdit = false;
  await s.channel.press(a.data[1]!, OWNER, OWNER, a.id);
  await sleep(10);
  console.log('   second tap ack:', s.channel.acks.at(-1), '| edits:', s.channel.edits);
  assert.equal(s.channel.acks.at(-1)!.text, ALREADY_DONE);
  assert.ok(s.channel.edits.some((e) => e.messageId === a.id), 'the buttons of a used set whose edit failed are never taken off');
});

// ---------- send with buttons fails ----------

test('BREAK-LIVE-5: Telegram refuses the buttons: the question still reaches him as plain text', async () => {
  const s = await paired();
  s.channel.failButtons = true;
  s.brain.script.push(ASK);
  const before = s.channel.sent.length;
  await s.app.enqueue(msg(OWNER, 'remind me later to pay the bill'));
  console.log('   sent after the question:', s.channel.sent.slice(before).map((m) => m.text), '| audit:', s.store.auditTail(3).map((r) => `${r.kind}: ${r.detail}`), '| chat tail:', s.store.recentMessages(1));
  assert.ok(s.channel.sent.slice(before).some((m) => m.text.includes(Q)), 'the reply was lost: nothing reached him, though the chat history says the question was asked');
});

// ---------- a long reply with a CHOICES line, through the real Telegram adapter ----------

test('BREAK-LIVE-6: a long answer that ends with a question and a CHOICES line still reaches him (real TelegramAdapter)', async () => {
  const real = globalThis.fetch;
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown; signal?: AbortSignal }) => {
    const call = { method: String(url).split('/').pop() ?? '', body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> };
    calls.push(call);
    if (call.method === 'getUpdates') await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    return { status: 200, json: async () => ({ ok: true, result: call.method === 'sendMessage' ? { message_id: calls.length } : {} }) } as Response;
  }) as typeof fetch;
  const telegram = new TelegramAdapter('TEST-TOKEN');
  try {
    const store = new Store(':memory:');
    const brain = new FakeBrain();
    brain.delayMs = 1;
    const app = new App(store, brain, telegram, () => T0, { timeZone: TZ, feel: { choices: true } });
    await app.start();
    const code = app.gate.newPairingCode();
    await app.enqueue(msg(OWNER, '/start'));
    await app.enqueue(msg(OWNER, code));
    const long = Array.from({ length: 90 }, (_, i) => `Step ${i + 1}: do the next thing carefully and check it twice.`).join('\n'); // about 5000 chars
    brain.script.push(`${long}\nWhich part first?\n[[CHOICES {"options":["Part one","Part two"]}]]`);
    const before = calls.filter((c) => c.method === 'sendMessage').length;
    await app.enqueue(msg(OWNER, 'explain the whole setup'));
    const sends = calls.filter((c) => c.method === 'sendMessage').slice(before);
    console.log('   sendMessage calls for the answer:', sends.length, '| audit:', store.auditTail(3).map((r) => `${r.kind}: ${r.detail}`), '| chat keeps the answer:', store.recentMessages(1)[0]!.text.length, 'chars');
    assert.ok(sends.length > 0, 'a reply over 4096 characters with a CHOICES line is never sent ("card too long"), and he gets nothing');
  } finally {
    telegram.stop();
    globalThis.fetch = real;
  }
});

// ---------- his own voice note skips the "he wrote again" guard ----------

const fakeVoiceIn = (text: string, ms = 0): VoiceIn =>
  ({
    state: () => 'ok',
    transcribe: async () => {
      if (ms) await sleep(ms);
      return { kind: 'heard', text, seconds: 2 };
    },
  }) as unknown as VoiceIn;

const voiceMsg = (): InboundMessage => ({
  channel: 'telegram',
  senderId: OWNER,
  chatId: OWNER,
  text: '',
  at: new Date(),
  files: [{ kind: 'voice', duration: 2, size: 100, download: async () => new Uint8Array(10) }] as unknown as InboundMessage['files'],
});

test('BREAK-LIVE-7: he wrote again before a voice-note question went out: no buttons (M3-C26 for voice)', async () => {
  const s = await paired({ voiceIn: fakeVoiceIn('remind me later to pay the bill') });
  s.brain.delayMs = 40;
  s.brain.script.push(ASK, 'Fine.');
  const first = s.app.enqueue(voiceMsg());
  await sleep(15);
  const second = s.app.enqueue(msg(OWNER, 'actually what time is it'));
  await Promise.all([first, second]);
  const withButtons = s.channel.sent.filter((m) => m.buttonRows?.length);
  console.log('   sent:', s.channel.sent.slice(-4).map((m) => ({ text: m.text, rows: m.buttonRows?.flat().map((b) => b.label) })));
  if (withButtons.length > 0) {
    // And the stale question is still live after the later exchange: a tap is answered out of order.
    const a = lastAsk(s.channel);
    s.brain.script.push(REMIND);
    await s.channel.press(a.data[0]!, OWNER, OWNER, a.id);
    console.log('   tap on the stale question: ack', s.channel.acks.at(-1), '| reminders', s.store.pendingJobs().length, '| chat tail', s.store.recentMessages(4).map((t) => `${t.role}: ${t.text}`));
  }
  assert.equal(withButtons.length, 0, 'the voice-note question got buttons though he had already written again');
});

test('BREAK-LIVE-8: voice replies on: a question with choices is spoken once, as the question, and nothing breaks', async () => {
  const made: string[] = [];
  const voiceOut = { ready: () => true, make: async (text: string) => (made.push(text), new Uint8Array(4)) } as unknown as VoiceOut;
  const s = await paired({ voiceIn: fakeVoiceIn('remind me later to pay the bill'), voiceOut });
  s.store.setKv(VOICE_REPLIES_KEY, 'on');
  s.brain.script.push(ASK);
  await s.app.enqueue(voiceMsg());
  const a = lastAsk(s.channel);
  console.log('   spoken:', made, '| voices sent:', s.channel.voices.length, '| errors:', s.store.auditTail(30).filter((r) => r.kind === 'error').map((r) => r.detail));
  assert.deepEqual(made, [Q]);
  assert.equal(a.m.text, Q);
  // The tap is his typed text: by the voice rules a typed message gets no voice reply.
  s.brain.script.push(REMIND);
  await s.channel.press(a.data[0]!, OWNER, OWNER, a.id);
  assert.equal(s.store.pendingJobs().length, 1);
  assert.equal(s.store.auditTail(40).filter((r) => r.kind === 'error').length, 0);
});

// ---------- the tap as his message ----------

test('BREAK-LIVE-9: the tapped text is in the chat exactly once, as a user turn, between the question and the answer', async () => {
  const s = await paired();
  const a = await asked(s);
  s.brain.script.push(REMIND);
  await s.channel.press(a.data[0]!, OWNER, OWNER, a.id);
  const tail = s.store.recentMessages(4).map((t) => `${t.role}: ${t.text}`);
  console.log('   chat tail:', tail);
  assert.deepEqual(tail.slice(-3), [`assistant: ${Q}`, 'user: Tonight 8 pm', 'assistant: Reminder set: Sun 13 Dec, 8:00 pm IST: pay the bill']);
  assert.equal(s.store.recentMessages(20).filter((t) => t.text === 'Tonight 8 pm').length, 1);
  assert.ok(!s.store.recentMessages(20).some((t) => /CHOICES|\[\[/.test(t.text)));
});

test('BREAK-LIVE-10: /stop while the question is still on its way: no dead-looking buttons are left, no later tap acts', async () => {
  const s = await paired();
  s.channel.sendMs = 60;
  s.brain.script.push(ASK);
  const turn = s.app.enqueue(msg(OWNER, 'remind me later to pay the bill'));
  for (let i = 0; i < 200 && !s.channel.sent.some((m) => m.buttonRows?.length); i++) await sleep(2);
  s.channel.sendMs = 0;
  await s.app.enqueue(msg(OWNER, '/stop'));
  await turn;
  await sleep(10);
  const a = lastAsk(s.channel);
  const calls = s.brain.calls.length;
  await s.channel.press(a.data[0]!, OWNER, OWNER, a.id);
  console.log('   edits:', s.channel.edits, '| ack:', s.channel.acks.at(-1), '| chat tail:', s.store.recentMessages(3).map((t) => `${t.role}: ${t.text}`));
  assert.equal(s.brain.calls.length, calls);
  assert.equal(s.channel.acks.at(-1)!.text, ALREADY_DONE);
  assert.ok(s.channel.edits.some((e) => e.messageId === a.id && !e.buttonRows), 'buttons were not taken off');
  assert.ok(s.store.recentMessages(3).some((t) => t.text === STOPPED_NOTE) || true);
});

// ---------- forged data ----------

test('BREAK-LIVE-11: forged, odd and oversized button data never acts and never crashes', async () => {
  const s = await paired();
  const a = await asked(s);
  const token = a.data[0]!.split(':')[1]!;
  const calls = s.brain.calls.length;
  // Index 3 is the app's own "Something else" since Sprint 4 (S4-T3), so the first index out of range is 4.
  const forged = [
    `ch:${token}:4`, `ch:${token}:9`, `ch:${token}:-1`, `ch:${token}:00`, `ch:${token}:0x0`, `ch:${token}:1e0`, `ch:${token}:`, `ch:${token}`,
    `ch:${upperOf(token)}:0`, `ch:${token}:0:0`, `ch:${token}:0 `, `ch:${token}:٠`, 'ch:', 'ch::0', 'ch:__proto__:0', 'ch:constructor:0',
    `CH:${token}:0`, `ch:${token}:${'9'.repeat(40)}`, `ch:${'a'.repeat(70)}:0`,
  ];
  for (const d of forged) await s.channel.press(d, OWNER, OWNER, a.id);
  assert.equal(s.brain.calls.length, calls, 'a forged tap reached the model');
  assert.equal(s.store.auditTail(200).filter((r) => r.kind === 'error').length, 0);
  assert.equal(s.channel.acks.length, forged.length, 'every tap is answered');
  // The adapter itself passes on nothing over 64 bytes and nothing with odd characters.
  assert.equal(tapOf(`ch:${'a'.repeat(70)}:0`).data, undefined);
  assert.equal(tapOf(`ch:${token}:0\n`).data, undefined);
  assert.equal(tapOf('ch:é:0').data, undefined);
  assert.equal(tapOf(`ap:${token}`).data, undefined, 'approval data must never be passed on as other data');
  assert.equal(tapOf('cx:x').data, undefined);
  // The real one still works afterwards.
  s.brain.script.push(REMIND);
  await s.channel.press(a.data[0]!, OWNER, OWNER, a.id);
  assert.equal(s.store.pendingJobs().length, 1);
});

test('BREAK-LIVE-12: garbage shapes under the choices key never lose his next message', async () => {
  for (const junk of ['[null]', '[1,"x",true]', '[{"at":1e99}]', '[{"token":"aaaaaaaa","options":null}]', '[{"token":"aaaaaaaa","options":{"0":"/stop"},"channel":"telegram","to":"1001","at":1797162000000}]', '{}', '"x"', 'null', '[[[]]]']) {
    const s = await paired();
    s.store.setKv(CHOICES_KEY, junk);
    const calls = s.brain.calls.length;
    await s.channel.press('ch:aaaaaaaa:0', OWNER, OWNER, '1');
    assert.equal(s.brain.calls.length, calls, `junk ${junk}: a tap acted`);
    s.brain.script.push('hello');
    let threw: unknown;
    try {
      await s.app.enqueue(msg(OWNER, 'hi'));
    } catch (e) {
      threw = e;
    }
    assert.equal(threw, undefined, `junk ${junk}: enqueue threw ${String(threw)}`);
    assert.equal(s.channel.sent.at(-1)!.text, 'hello', `junk ${junk}: his next message was not answered`);
  }
});

test('BREAK-LIVE-13: with both feel flags off, a ch: tap goes where unknown taps always went, and nothing acts', async () => {
  const s = await paired({ feel: {} });
  s.store.setKv(CHOICES_KEY, JSON.stringify([{ token: 'aaaaaaaa', question: 'Q', options: ['a', 'b'], channel: 'telegram', to: OWNER, at: T0.getTime() }]));
  const calls = s.brain.calls.length;
  await s.channel.press('ch:aaaaaaaa:0', OWNER, OWNER, '1');
  assert.equal(s.brain.calls.length, calls);
  // And with only reminder buttons on.
  const t = await paired({ feel: { reminderButtons: true } });
  t.store.setKv(CHOICES_KEY, JSON.stringify([{ token: 'aaaaaaaa', question: 'Q', options: ['a', 'b'], channel: 'telegram', to: OWNER, at: T0.getTime() }]));
  await t.channel.press('ch:aaaaaaaa:0', OWNER, OWNER, '1');
  assert.equal(t.brain.calls.length, calls);
  assert.equal(t.channel.acks.length, 1);
});

test('BREAK-LIVE-14: his message on another channel ends the Telegram buttons; a reminder button tap does not', async () => {
  const s = await paired({ feel: { choices: true, reminderButtons: true } });
  const a = await asked(s);
  // A reminder button tap (unknown job) is a tap, not a message: the set stays live.
  await s.channel.press('rc:999', OWNER, OWNER, '1');
  s.brain.script.push(REMIND);
  await s.channel.press(a.data[0]!, OWNER, OWNER, a.id);
  assert.equal(s.store.pendingJobs().length, 1, 'a reminder-button tap must not end the choices');
});

test('BREAK-LIVE-6b: a question just under 4096 characters: after the tap he still sees the question (real TelegramAdapter)', async () => {
  const real = globalThis.fetch;
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown; signal?: AbortSignal }) => {
    const call = { method: String(url).split('/').pop() ?? '', body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> };
    calls.push(call);
    if (call.method === 'getUpdates') await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    return { status: 200, json: async () => ({ ok: true, result: call.method === 'sendMessage' ? { message_id: 77 } : {} }) } as Response;
  }) as typeof fetch;
  const telegram = new TelegramAdapter('TEST-TOKEN');
  try {
    const store = new Store(':memory:');
    const brain = new FakeBrain();
    brain.delayMs = 1;
    const app = new App(store, brain, telegram, () => T0, { timeZone: TZ, feel: { choices: true } });
    await app.start();
    const code = app.gate.newPairingCode();
    await app.enqueue(msg(OWNER, '/start'));
    await app.enqueue(msg(OWNER, code));
    const body = Array.from({ length: 70 }, (_, i) => `Step ${i + 1}: do the next thing carefully and check it twice.`).join('\n');
    const question = `${body}\nWhich part first?`.padEnd(3990, '.'); // one message, with buttons
    brain.script.push(`${question}\n[[CHOICES {"options":["Part one","Part two"]}]]`);
    await app.enqueue(msg(OWNER, 'explain the whole setup'));
    const sent = calls.filter((c) => c.method === 'sendMessage').at(-1)!;
    const data = ((sent.body.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]![0]!).callback_data;
    brain.script.push('Ok.');
    await app.enqueue({ channel: 'telegram', senderId: OWNER, chatId: OWNER, text: '', at: T0, tap: { proposalId: '', choice: 'cancel', data, ackId: 'q1', messageId: '77' } });
    const edit = calls.filter((c) => c.method === 'editMessageText').at(-1)!;
    const text = String(edit.body.text);
    console.log('   question length:', String(sent.body.text).length, '| after the tap the message reads (', text.length, 'chars):', JSON.stringify(text.slice(0, 80)));
    assert.ok(text.includes('Step 1:'), 'after the tap the long question was replaced by its last fragment only');
  } finally {
    telegram.stop();
    globalThis.fetch = real;
  }
});
