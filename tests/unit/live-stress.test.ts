import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON, type Feel } from '../../src/feel.js';
import { Friend } from '../../src/followups.js';
import { TELEGRAM_REACTIONS } from '../../src/channels/telegram.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { browserRenderer, findBrowser } from '../../src/picture.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import { FakeBrain } from './helpers.js';
import { LiveChannel, Timings, answersFor, changedAt, drawn, finalText, firstSign, hanging, inkOf, sleep, statusLines, until, type Shown } from '../real-ai/live-kit.js';

// M10 "live" (the owner's test of 16 Dec 2026): runs side by side, at most 3 at a time.
// Scripted brains only: a pre-check under load. The proof is tests/real-ai/live.test.ts on his PC.
//
// Rows LS-1 and LS-2 hold on any design (one at a time or side by side): nothing lost, nothing twice.
// Rows LS-3 to LS-7 need the M10 feature and FAIL on the code before it. Each row builds its own app.
//
// How a row knows which run answered which message, with no help from the app: every scripted run
// taps a reaction first, with an emoji of its own. The app puts it on the message that run is for,
// so the chat record ties the run to the message. The closing words of a run are "ans-<run number>".

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-15T18:30:00Z'); // 16 Dec 2026, 00:00 IST
const LIVE: Feel = { ...FEEL_ON, burstMs: 0, bubbleMs: 0 };
/** The same storm every run. Set LIVE_STRESS_SEED to try another one. */
const SEED = Number(process.env.LIVE_STRESS_SEED ?? 20261216);
/** At most this many runs at once (the brief: cap 3, beyond that wait). */
const CAP = 3;
// The app's own reactions (seen, the salute on /stop) are never given to a scripted run.
const POOL = [...TELEGRAM_REACTIONS].filter((e) => e !== '👀' && e !== '🫡');
const PNG = new Uint8Array(400).fill(7);

/** Rejected promises nobody listened to: since the last row looked, and over the whole file. */
const unhandled: string[] = [];
const everUnhandled: string[] = [];
process.on('unhandledRejection', (e) => {
  const what = e instanceof Error ? e.message : String(e);
  unhandled.push(what);
  everUnhandled.push(what);
});

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Opts = BrainOptions & { call: ToolCall; deep?: boolean };

interface Run {
  k: number;
  /** The mark in his message this run took as its own ("#J1", "#L07"). Only used to pick a long or a short run. */
  token: string | undefined;
  job: boolean;
  emoji: string | undefined;
  startedAt: number;
  endedAt: number | undefined;
  aborted: boolean;
  note: string | undefined;
  closing: string;
  /** The app gave this run a way to report its steps (M10: `onStep`). */
  canStep: boolean;
}

interface Tools {
  call: ToolCall;
  run: Run;
  opts: Opts;
  /** Waits, and fails with "stopped" when the app ends the run. */
  wait: (ms: number) => Promise<void>;
  /** Reports a step, as the real brain does from Claude Code's output. Nothing happens before M10. */
  step: (s: { kind: 'tool'; name: string } | { kind: 'text' }) => void;
}
type Custom = (t: Tools) => Promise<string | void>;

const tryCall = async (call: ToolCall, name: string, args: Record<string, unknown>): Promise<string> => {
  try {
    return await call(name, args);
  } catch (e) {
    return `REFUSED: ${e instanceof Error ? e.message : ''}`;
  }
};

/** Stands in for the agent runs under load: counts how many are going at once, and can be ended. */
class StormHands implements HandsRunner {
  runs: Run[] = [];
  active = 0;
  maxActive = 0;
  jobMs = 2500;
  lineMs: [number, number] = [15, 60];
  rand: () => number = rng(SEED);
  /** What the next run with no mark in its message does. */
  next: Custom[] = [];
  /** What the run for a marked message does, instead of the plain script. */
  on = new Map<string, Custom>();
  private claimed = new Set<string>();
  private reactors = 0;

  /** The oldest mark of his in the chat that no run took yet, looking only after the last "Stopped" note. */
  private claim(history: ChatTurn[]): string | undefined {
    let from = 0;
    history.forEach((t, i) => {
      if (t.role === 'assistant' && t.text.startsWith('Stopped')) from = i + 1;
    });
    for (const t of history.slice(from)) {
      const mark = t.role === 'user' ? /#[A-Z]\d+/.exec(t.text)?.[0] : undefined;
      if (mark && !this.claimed.has(mark)) return this.claimed.add(mark), mark;
    }
    return undefined;
  }

  async run(history: ChatTurn[], opts: Opts): Promise<BrainReply> {
    const token = this.claim(history);
    const k = this.runs.length;
    // ASSUMPTION (M10 brief): the app passes `onStep` in the options of run(). Read loosely so this builds before it exists.
    const onStep = (opts as { onStep?: unknown }).onStep;
    const run: Run = { k, token, job: token?.startsWith('#J') === true, emoji: undefined, startedAt: Date.now(), endedAt: undefined, aborted: false, note: opts.note, closing: `ans-${k}`, canStep: typeof onStep === 'function' };
    this.runs.push(run);
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    const wait = (ms: number) =>
      new Promise<void>((resolve, reject) => {
        if (opts.signal?.aborted) return reject(new Error('stopped'));
        const t = setTimeout(resolve, ms);
        opts.signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('stopped'))), { once: true });
      });
    const step: Tools['step'] = (s) => {
      if (typeof onStep === 'function') (onStep as (s: unknown) => void)(s);
    };
    const reply = (text: string): BrainReply => ({ text, model: 'storm-hands', inputTokens: 1, outputTokens: 1 });
    try {
      if (token) {
        run.emoji = POOL[this.reactors++ % POOL.length]!;
        // A run the app has already ended is refused: then no reaction of it is in the record.
        if ((await tryCall(opts.call, 'react', { emoji: run.emoji })).startsWith('REFUSED')) run.emoji = undefined;
      }
      const custom = token ? this.on.get(token) : this.next.shift();
      if (custom) return reply((await custom({ call: opts.call, run, opts, wait, step })) ?? run.closing);
      if (run.job) {
        step({ kind: 'tool', name: 'web_search' });
        await wait(this.jobMs / 2);
        step({ kind: 'tool', name: 'send_file' });
        await wait(this.jobMs / 2);
        await opts.call('send_file', { name: `${token!.slice(1)}.html`, content: `<html><body>${token}</body></html>` });
      } else {
        await wait(this.lineMs[0] + this.rand() * (this.lineMs[1] - this.lineMs[0]));
      }
      step({ kind: 'text' });
      return reply(run.closing);
    } catch (e) {
      if (opts.signal?.aborted) run.aborted = true;
      throw e;
    } finally {
      this.active--;
      run.endedAt = Date.now();
    }
  }
}

interface Fired {
  seq: number;
  id: string;
  kind: 'job' | 'line' | 'forward' | 'stop' | 'tap';
  text: string;
  token: string | undefined;
  at: number;
  done: Promise<void>;
}

async function rig() {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const hands = new StormHands();
  const channel = new LiveChannel();
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, feel: LIVE, hands, friend: new Friend(store, TZ, () => T0), picture: async () => PNG });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue({ channel: 'telegram', senderId: OWNER, text: '/start', at: new Date() });
  await app.enqueue({ channel: 'telegram', senderId: OWNER, text: code, at: new Date() });
  // The record is read by the millisecond: what a row sends is strictly later than the pairing lines.
  await sleep(3);
  const fired: Fired[] = [];
  let ids = 5000;
  const fire = (kind: Fired['kind'], text: string, more: Partial<InboundMessage> = {}): Fired => {
    const id = String(++ids);
    const f: Fired = { seq: fired.length, id, kind, text, token: /#[A-Z]\d+/.exec(text)?.[0], at: Date.now(), done: Promise.resolve() };
    fired.push(f);
    f.done = app.enqueue({ channel: 'telegram', senderId: OWNER, text, at: new Date(), messageId: id, ...more });
    return f;
  };
  /** His tap on a card, as the chat app passes it on. */
  const tap = (cardId: string): Fired => {
    const f: Fired = { seq: fired.length, id: `tap-${fired.length}`, kind: 'tap', text: '', token: undefined, at: Date.now(), done: Promise.resolve() };
    fired.push(f);
    f.done = channel.tap(cardId, 'cancel', OWNER);
    return f;
  };
  /** Everything taken is handled and nothing is still running. False when that did not happen in time. */
  const settle = async (maxMs = 30_000): Promise<boolean> => {
    const end = Date.now() + maxMs;
    const all = Promise.allSettled(fired.map((f) => f.done)).then(() => app.idle());
    // The timer is cleared, so a row that finished does not keep the test process alive.
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), maxMs)));
    const inTime = await Promise.race([all.then(() => true), late]);
    clearTimeout(timer);
    if (!inTime) return false;
    // A design that answers in the background may be idle before its runs are over: wait for a quiet moment too.
    let quietSince = Date.now();
    while (Date.now() - quietSince < 150) {
      if (hands.active > 0) quietSince = Date.now();
      if (Date.now() > end) return false;
      await sleep(10);
    }
    await app.idle();
    return true;
  };
  return { store, brain, hands, channel, app, fired, fire, tap, settle };
}
type Rig = Awaited<ReturnType<typeof rig>>;

/** Which runs the app made for which of his messages, read from the reactions in the chat record. */
function runsByMessage(r: Rig): Map<string, Run[]> {
  const out = new Map<string, Run[]>();
  for (const emoji of new Set(r.hands.runs.flatMap((x) => (x.emoji ? [x.emoji] : [])))) {
    const runs = r.hands.runs.filter((x) => x.emoji === emoji);
    const landed = r.channel.reactions.filter((x) => x.emoji === emoji);
    assert.equal(landed.length, runs.length, `reaction ${emoji}: ${runs.length} run(s) tapped it, ${landed.length} landed. If the app itself puts this emoji, take it out of POOL in this test.`);
    runs.forEach((run, i) => {
      const id = landed[i]!.messageId;
      out.set(id, [...(out.get(id) ?? []), run]);
    });
  }
  return out;
}

/** In how many messages of the chat the closing words of a run were shown, at any time. */
function shownTimes(r: Rig, closing: string): Shown[] {
  return r.channel.textsShown().filter((s) => s.texts.some((t) => t.text.split('\n').includes(closing)));
}

/** A reminder card waiting for his tap, made the way H-35 makes one. Its id. */
async function openCard(r: Rig): Promise<string> {
  r.hands.next.push(async ({ call }) => {
    await call('set_reminder', { at: '2026-12-16T09:00', text: 'pay the electricity bill' });
    return 'card is up';
  });
  await r.fire('line', 'hello there').done;
  await r.app.idle();
  const card = r.channel.lastCard();
  assert.ok(card, 'setup: no reminder card was shown');
  return card.id;
}

const CHAT = ['kya scene hai', 'still there?', 'bata na', 'one more thing', 'acha sun', 'and this too', 'haan to', 'what about this', 'theek', 'chal dekh'];

/** 30 messages over 2 seconds, in an order and at moments picked from the seed: plain lines, one forwarded message, one tap, and one /stop when asked. */
function storm(seed: number, withStop: boolean): { atMs: number; kind: 'line' | 'forward' | 'tap' | 'stop' }[] {
  const rand = rng(seed);
  const n = 30;
  const at = Array.from({ length: n }, () => Math.floor(rand() * 2000)).sort((a, b) => a - b);
  const kinds: ('line' | 'forward' | 'tap' | 'stop')[] = Array.from({ length: n }, () => 'line');
  const free = () => {
    for (;;) {
      const i = Math.floor(rand() * n);
      if (kinds[i] === 'line') return i;
    }
  };
  if (withStop) kinds[10 + Math.floor(rand() * 10)] = 'stop';
  kinds[free()] = 'forward';
  kinds[free()] = 'tap';
  return at.map((atMs, i) => ({ atMs, kind: kinds[i]! }));
}

/** Two long jobs, then the storm on top of them. */
async function runStorm(r: Rig, seed: number, withStop: boolean): Promise<{ jobs: Fired[]; cardId: string; stop: Fired | undefined; finished: boolean }> {
  const cardId = await openCard(r);
  r.hands.rand = rng(seed + 1);
  const jobs = [r.fire('job', 'make a web page about the harbour bridge opening #J1'), r.fire('job', 'and an infographic about the night ferry timetable #J2')];
  await until(() => r.hands.runs.some((x) => x.job), 500);
  const plan = storm(seed, withStop);
  const t0 = Date.now();
  let n = 0;
  let stop: Fired | undefined;
  for (const p of plan) {
    const waitMs = p.atMs - (Date.now() - t0);
    if (waitMs > 0) await sleep(waitMs);
    n++;
    const mark = String(n).padStart(2, '0');
    if (p.kind === 'tap') r.tap(cardId);
    else if (p.kind === 'stop') stop = r.fire('stop', '/stop');
    else if (p.kind === 'forward') r.fire('forward', `Dear customer, your parcel is held. Pay 49 to release it #F${mark}`, { forwarded: true });
    else r.fire('line', `${CHAT[n % CHAT.length]} #L${mark}`);
  }
  const fireMs = Date.now() - t0;
  assert.ok(fireMs < 2600, `the storm itself took ${fireMs} ms to fire: the machine is too slow for this row to mean anything`);
  const finished = await r.settle();
  return { jobs, cardId, stop, finished };
}

/** His lines are stored once each, in the order he sent them; every answer is stored once, after the line it answers. */
function checkRows(r: Rig, by: Map<string, Run[]>, mustBeStored: Fired[], mayBeStored: Fired[]): void {
  const rows = r.store.recentMessages(1000);
  const marks = rows.flatMap((t, i) => {
    const mark = t.role === 'user' ? /#[A-Z]\d+/.exec(t.text)?.[0] : undefined;
    return mark ? [{ mark, i }] : [];
  });
  const stored = marks.map((m) => m.mark);
  assert.equal(new Set(stored).size, stored.length, `a line of his is stored twice: ${stored.join(' ')}`);
  for (const f of mustBeStored) assert.ok(stored.includes(f.token!), `his line ${f.token} is not in the stored chat`);
  const known = [...mustBeStored, ...mayBeStored].sort((a, b) => a.seq - b.seq).map((f) => f.token!);
  assert.deepEqual(stored, known.filter((t) => stored.includes(t)), 'his lines are not stored in the order he sent them');
  for (const f of [...mustBeStored, ...mayBeStored]) {
    for (const run of by.get(f.id) ?? []) {
      const at = rows.flatMap((t, i) => (t.role === 'assistant' && t.text.split('\n').includes(run.closing) ? [i] : []));
      assert.ok(at.length <= 1, `the answer to ${f.token} is stored ${at.length} times`);
      if (mustBeStored.includes(f)) assert.equal(at.length, 1, `the answer to ${f.token} reached him but is not in the stored chat`);
      const asked = marks.find((m) => m.mark === f.token)?.i;
      if (at.length === 1) assert.ok(asked !== undefined && asked < at[0]!, `the answer to ${f.token} is stored before the line it answers`);
    }
  }
}

const noErrors = (r: Rig): void => {
  const errors = r.store.auditRows().filter((x) => x.kind === 'error').map((x) => x.detail);
  assert.deepEqual(errors, [], 'the app logged errors');
  assert.deepEqual(unhandled.splice(0), [], 'a promise was rejected with nobody listening');
};

// ---- LS-0: the measuring kit itself ----

/** A small PNG written by hand, one row filter after the other, so the reader is tried on all five. */
function makePng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number], alpha = true): Uint8Array {
  const bpp = alpha ? 4 : 3;
  const stride = width * bpp;
  const plain = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [red, green, blue] = pixel(x, y);
      plain.set(alpha ? [red, green, blue, 255] : [red, green, blue], y * stride + x * bpp);
    }
  }
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const filter = y % 5;
    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? plain[y * stride + x - bpp]! : 0;
      const b = y > 0 ? plain[(y - 1) * stride + x]! : 0;
      const c = x >= bpp && y > 0 ? plain[(y - 1) * stride + x - bpp]! : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      const guess = [0, a, b, (a + b) >> 1, paeth][filter]!;
      raw[y * (stride + 1) + 1 + x] = (plain[y * stride + x]! - guess) & 255;
    }
  }
  const be32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const chunk = (type: string, data: Uint8Array | number[]) => [...be32(data.length), ...Buffer.from(type, 'latin1'), ...data, 0, 0, 0, 0];
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', [...be32(width), ...be32(height), 8, alpha ? 6 : 2, 0, 0, 0]), ...chunk('IDAT', deflateSync(raw)), ...chunk('IEND', [])]);
}

test('LS-0a: the picture check tells a blank page from a drawn one (PNG read with zlib, all five row filters)', () => {
  const white = makePng(64, 40, () => [255, 255, 255]);
  const navy = makePng(64, 40, () => [11, 30, 63], false);
  // Left half blue, a few rows of "text" stripes on the right half.
  const page = makePng(64, 40, (x, y) => (x < 32 ? [20, 60, 200] : y % 4 === 0 && x % 2 === 0 ? [0, 0, 0] : [255, 255, 255]));
  const shade = makePng(64, 40, (x) => [x * 2, x * 2, x * 2]);
  assert.deepEqual({ ...inkOf(white) }, { width: 64, height: 40, ink: 0, edges: 0 });
  assert.equal(drawn(white), false, 'a white page is blank');
  assert.equal(drawn(navy), false, 'a page of one dark colour is blank too');
  assert.equal(drawn(shade), false, 'a smooth shade with nothing on it is blank');
  const k = inkOf(page);
  assert.ok(k.ink > 0.4 && k.edges > 0.05, JSON.stringify(k));
  assert.equal(drawn(page), true);
  assert.equal(drawn(new Uint8Array(400).fill(7)), false, 'bytes that are no PNG are not a picture');
});

test('LS-0b: the picture check on real browser output: an empty page is blank, an infographic is not', { skip: findBrowser() ? false : 'no browser on this machine', timeout: 120_000 }, async () => {
  const draw = browserRenderer(findBrowser()!);
  // This row is about the check, not the renderer. Two things the renderer may do are both fine here:
  // refuse an empty page itself (then there is no picture to judge), and, on a busy machine before M10,
  // hand back a white picture for a real page now and then (seen here: 3 of 8 drawn at once), so that one is drawn again.
  const empty = async (html: string): Promise<Uint8Array | undefined> => draw(html, 1080, 1350).catch(() => undefined);
  const full = async (html: string): Promise<Uint8Array> => {
    let png = await draw(html, 1080, 1350);
    for (let i = 0; i < 4 && inkOf(png).ink === 0; i++) png = await draw(html, 1080, 1350);
    return png;
  };
  const blank = await empty('<body style="margin:0;background:#fff"></body>');
  const dark = await empty('<body style="margin:0;background:#0b1e3f"></body>');
  const info = await full(
    '<body style="margin:0;background:#0b1e3f;color:#fff;font:44px Arial;padding:60px"><h1 style="font-size:96px;color:#ffd23f">How it works</h1>' +
      ['It hears you while you talk', 'A planner splits the work', 'Three workers run side by side', 'The answer streams back'].map((t, i) => `<div style="background:#16335f;border-radius:24px;padding:36px;margin:28px 0"><b style="color:#ffd23f">${i + 1}</b> ${t}</div>`).join('') +
      '</body>',
  );
  if (blank) assert.equal(drawn(blank), false, `a blank white page passed as a picture: ${JSON.stringify(inkOf(blank))}`);
  if (dark) assert.equal(drawn(dark), false, `a blank dark page passed as a picture: ${JSON.stringify(inkOf(dark))}`);
  assert.equal(drawn(info), true, `a real infographic was called blank: ${JSON.stringify(inkOf(info))}`);
  assert.ok(inkOf(info).width >= 1080, 'the picture is at least as wide as the canvas asked for');
});

test('LS-0c: the chat record ties each answer to its line, finds status lines, and spots one left hanging', async () => {
  const ch = new LiveChannel();
  let now = 1000;
  ch.clock = () => now;
  const out = (text: string, replyTo?: string) => ch.send({ channel: 'telegram', to: OWNER, text, ...(replyTo ? { replyTo } : {}) });
  // t=1000 he asks for a job (message 900). t=1500 a status line. Lines 901 at 3000, 902 at 4000, 903 at 5000.
  const status = (await out('looking it up'))!;
  now = 1500;
  await ch.edit(OWNER, status, 'drawing');
  now = 3400;
  await ch.react(OWNER, '901', '👌');
  now = 3500;
  await out('still on it, two minutes');
  now = 4600;
  await out('answer to 903, quoted', '903');
  now = 5200;
  await out('answer to 902');
  now = 9000;
  await ch.sendFile(OWNER, 'page.html', new TextEncoder().encode('<html></html>'));
  const lines = [{ id: '901', at: 3000 }, { id: '902', at: 4000 }, { id: '903', at: 5000 }];
  assert.equal(firstSign(ch, 1000), 0);
  assert.equal(firstSign(ch, 3000), 400, 'the reaction is the first sign of life after his line');
  // 903's quoted answer was sent before 903 itself: it cannot be its answer, and it quotes, so it is nobody else's.
  assert.deepEqual(answersFor(ch, lines).map((a) => a?.ms), [500, 1200, undefined]);
  assert.deepEqual(answersFor(ch, lines, { reactions: true }).map((a) => a?.how), ['reaction', 'text', undefined]);
  assert.deepEqual(statusLines(ch).map((s) => s.id), [status]);
  assert.deepEqual(hanging(statusLines(ch), ch.resultAt()!).map((s) => s.id), [status], 'the line still says "drawing" after the file landed');
  now = 9100;
  await ch.edit(OWNER, status, 'done');
  assert.deepEqual(hanging(statusLines(ch), ch.resultAt()!), []);
  assert.equal(changedAt(ch.shown.get(status)!), 9100);
  now = 9200;
  await ch.remove(OWNER, status);
  assert.equal(finalText(ch.shown.get(status)!), undefined);
  const t = new Timings();
  t.add('LS-0c', 400, [500, 1200, undefined], 8000, 'self-check');
  assert.match(t.table(), /LS-0c\s+first sign\s+0\.4s \| answers 0\.5s, 1\.2s, -\s+\| total\s+8\.0s \| self-check/);
});

// ---- LS-1, LS-2: the storm. These hold with or without side-by-side runs. ----

test('LS-1: 30 messages in 2 seconds on top of two long jobs: nothing is lost, nothing is answered twice, never more than 3 runs at once', { timeout: 60_000 }, async () => {
  const r = await rig();
  const { jobs, finished } = await runStorm(r, SEED, false);
  assert.ok(finished, `seed ${SEED}: it did not finish (runs going: ${r.hands.active})`);
  const by = runsByMessage(r);
  const asked = r.fired.filter((f) => f.token);
  assert.equal(asked.length, 31, 'the two jobs, and from the storm of 30: 28 plain lines and one forwarded message (the 30th is the tap)');
  for (const f of asked) {
    const runs = by.get(f.id) ?? [];
    assert.equal(runs.length, 1, `seed ${SEED}: ${f.token} "${f.text}" got ${runs.length} runs`);
    const shown = shownTimes(r, runs[0]!.closing);
    assert.equal(shown.length, 1, `seed ${SEED}: the answer to ${f.token} reached him ${shown.length} times`);
    // An answer that quotes a message quotes the one it is for.
    if (shown[0]!.replyTo !== undefined) assert.equal(shown[0]!.replyTo, f.id, `the answer to ${f.token} quotes another message`);
  }
  assert.equal(r.hands.runs.length, 32, 'one run per message that needs the brain (31 and the setup hello), none started twice');
  assert.deepEqual(r.channel.files.map((f) => f.name).sort(), ['J1.html', 'J2.html'], 'each job delivers its file once');
  assert.ok(jobs.every((j) => (by.get(j.id) ?? []).length === 1));
  assert.ok(r.hands.maxActive <= CAP, `${r.hands.maxActive} runs at once`);
  // The tap was taken once, while all this went on: the card is closed.
  assert.equal(r.app.approvals.open().length, 0, 'his tap on the card was lost');
  assert.equal(r.channel.acks.length, 1);
  checkRows(r, by, asked, []);
  noErrors(r);
});

test('LS-2: the same storm with a /stop in the middle: one "Stopped", nothing from before it speaks afterwards, everything after it is answered once', { timeout: 60_000 }, async () => {
  const r = await rig();
  const { stop, finished } = await runStorm(r, SEED + 7, true);
  assert.ok(finished, `it did not finish (runs going: ${r.hands.active})`);
  assert.ok(stop);
  const by = runsByMessage(r);
  const stopped = r.channel.textsShown().filter((s) => s.texts[0]!.text.startsWith('Stopped'));
  assert.equal(stopped.length, 1, `"Stopped" lines: ${stopped.map((s) => s.texts[0]!.text).join(' | ')}`);
  const stoppedAt = stopped[0]!.sentAt;
  const asked = r.fired.filter((f) => f.token);
  const before = asked.filter((f) => f.seq < stop.seq);
  const after = asked.filter((f) => f.seq > stop.seq);
  assert.ok(before.length >= 9 && after.length >= 9, 'the /stop is in the middle of the storm');
  for (const f of after) {
    const runs = by.get(f.id) ?? [];
    assert.equal(runs.length, 1, `${f.token}, sent after /stop, got ${runs.length} runs`);
    assert.equal(shownTimes(r, runs[0]!.closing).length, 1, `the answer to ${f.token}, sent after /stop, reached him ${shownTimes(r, runs[0]!.closing).length} times`);
  }
  for (const f of before) {
    const runs = by.get(f.id) ?? [];
    assert.ok(runs.length <= 1, `${f.token} got ${runs.length} runs`);
    for (const run of runs) {
      const shown = shownTimes(r, run.closing);
      assert.ok(shown.length <= 1, `the answer to ${f.token} reached him ${shown.length} times`);
      for (const s of shown) assert.ok(changedAt(s) <= stoppedAt, `the answer to ${f.token}, sent before /stop, landed after "Stopped"`);
      assert.ok(run.aborted || (run.endedAt !== undefined && run.endedAt <= stoppedAt + 50), `the run for ${f.token} went on after /stop`);
    }
  }
  // Both jobs need 2.5 seconds and the /stop came inside 2: neither may deliver.
  assert.deepEqual(r.channel.files.map((f) => f.name), [], 'a stopped job still sent its file');
  assert.ok(r.hands.maxActive <= CAP, `${r.hands.maxActive} runs at once`);
  assert.equal(r.app.approvals.open().length, 0, 'a card was still open after /stop and his tap');
  checkRows(r, by, after, before);
  noErrors(r);
});

// ---- LS-3 to LS-7: these need M10 and fail on the code before it. ----

test('LS-3 (M10): lines he sends during a long job are answered before the job delivers, and the job is not done twice', { timeout: 30_000 }, async () => {
  const r = await rig();
  r.hands.jobMs = 800;
  const job = r.fire('job', 'make a web page about the harbour bridge opening #J1');
  await until(() => r.hands.runs.length >= 1, 500);
  const lines: Fired[] = [];
  for (const t of ['stil on it ? #L01', 'what is going on with you #L02', 'its been 5 mins i am sitting here #L03']) {
    lines.push(r.fire('line', t));
    await sleep(40);
  }
  assert.ok(await r.settle(), 'it did not finish');
  const by = runsByMessage(r);
  const fileAt = r.channel.files[0]?.at;
  assert.ok(fileAt !== undefined, 'the job delivered nothing');
  assert.equal(r.channel.files.length, 1, 'the job was done more than once');
  assert.equal(r.hands.runs.length, 4, 'one run for the job and one for each line');
  for (const f of lines) {
    const run = (by.get(f.id) ?? [])[0];
    assert.ok(run, `${f.token} got no run`);
    const shown = shownTimes(r, run.closing);
    assert.equal(shown.length, 1, `the answer to ${f.token} reached him ${shown.length} times`);
    assert.ok(changedAt(shown[0]!) < fileAt, `${f.token} waited for the job: answered ${changedAt(shown[0]!) - f.at} ms after it was sent, ${changedAt(shown[0]!) - fileAt} ms after the file`);
  }
  assert.ok(r.hands.maxActive >= 2, 'no two runs were ever going at the same time');
  assert.equal(shownTimes(r, (by.get(job.id) ?? [])[0]!.closing).length, 1, 'the job\'s own closing words reached him once');
  noErrors(r);
});

test('LS-4 (M10): with two jobs and six lines at the same moment, three runs go at once and never four', { timeout: 30_000 }, async () => {
  const r = await rig();
  r.hands.jobMs = 600;
  r.hands.lineMs = [80, 120];
  r.fire('job', 'make a web page about the harbour bridge opening #J1');
  r.fire('job', 'and an infographic about the night ferry timetable #J2');
  for (let i = 1; i <= 6; i++) r.fire('line', `${CHAT[i]} #L0${i}`);
  assert.ok(await r.settle(), 'it did not finish');
  assert.equal(r.hands.maxActive, CAP, `${r.hands.maxActive} runs at once at the busiest moment`);
  assert.equal(r.hands.runs.length, 8);
  const by = runsByMessage(r);
  for (const f of r.fired.filter((x) => x.token)) assert.equal(shownTimes(r, (by.get(f.id) ?? [])[0]?.closing ?? 'none').length, 1, `${f.token} was not answered once`);
  noErrors(r);
});

test('LS-5 (M10): the run for a line sent during a job is told what is still being worked on', { timeout: 30_000 }, async () => {
  const r = await rig();
  r.hands.jobMs = 600;
  r.fire('job', 'make a web page about the harbour bridge opening #J1');
  await until(() => r.hands.runs.length >= 1, 500);
  await sleep(50);
  const line = r.fire('line', 'still there? #L01');
  assert.ok(await r.settle(), 'it did not finish');
  const run = (runsByMessage(r).get(line.id) ?? [])[0];
  assert.ok(run, 'the line got no run');
  // ASSUMPTION (M10 brief): the <context> note of the new run carries the text of his request that is in flight.
  assert.match(run.note ?? '', /harbour bridge opening/, 'the note of the new run does not name the job that is still running');
  assert.equal(r.channel.files.length, 1);
  noErrors(r);
});

test('LS-6 (M10): "stop that" during a job: the brain ends the job with stop_job, no file arrives, and the line gets its answer', { timeout: 30_000 }, async () => {
  // ASSUMPTION (M10 brief): a tool named stop_job, callable with no arguments, ends the job that is running.
  assert.ok(handTools(['👍']).some((t) => t.name === 'stop_job'), 'there is no stop_job tool in hands-tools.ts yet');
  const r = await rig();
  r.hands.jobMs = 1500;
  let told = '';
  r.hands.on.set('#L01', async ({ call }) => {
    told = await tryCall(call, 'stop_job', {});
    return 'ok dropped. one line it is';
  });
  const job = r.fire('job', 'make a big web page about the harbour bridge opening #J1');
  await until(() => r.hands.runs.length >= 1, 500);
  await sleep(100);
  const line = r.fire('line', 'stop that, forget the page, just tell me in one line #L01');
  assert.ok(await r.settle(), 'it did not finish');
  assert.ok(!told.startsWith('REFUSED'), `stop_job was refused: ${told}`);
  const by = runsByMessage(r);
  assert.deepEqual(r.channel.files, [], 'the page still arrived after he said to forget it');
  const jobRun = (by.get(job.id) ?? [])[0];
  assert.ok(jobRun?.aborted, 'the job\'s run was not ended');
  assert.equal(shownTimes(r, jobRun.closing).length, 0, 'the stopped job still spoke');
  assert.equal(r.channel.textsShown().filter((s) => finalText(s) === 'ok dropped. one line it is').length, 1);
  assert.equal((by.get(line.id) ?? []).length, 1);
  assert.equal(r.hands.runs.length, 2, 'nothing was started again');
  noErrors(r);
});

test('LS-7 (M10): a job shows a status line from its steps, and none is left hanging once the result is in', { timeout: 30_000 }, async () => {
  const r = await rig();
  r.hands.on.set('#J1', async ({ call, wait, step }) => {
    step({ kind: 'tool', name: 'web_search' });
    await wait(1500);
    step({ kind: 'tool', name: 'send_picture' });
    await wait(1500);
    step({ kind: 'tool', name: 'send_file' });
    await wait(1500);
    await call('send_file', { name: 'J1.html', content: '<html><body>J1</body></html>' });
    step({ kind: 'text' });
  });
  const job = r.fire('job', 'make a web page and a picture about the harbour bridge opening #J1');
  assert.ok(await r.settle(), 'it did not finish');
  const run = (runsByMessage(r).get(job.id) ?? [])[0];
  assert.ok(run, 'the job got no run');
  // ASSUMPTION (M10 brief): steps reach the app through `onStep` in the options of HandsRunner.run().
  assert.ok(run.canStep, 'the app gave the run no onStep');
  const fileAt = r.channel.files[0]?.at;
  assert.ok(fileAt !== undefined, 'the job delivered nothing');
  // With a scripted brain every text that is not the closing words is the app's own: here, the status line.
  const beside = r.channel.textsShown().filter((s) => s.sentAt >= job.at && s.sentAt < fileAt && !s.texts[0]!.text.startsWith('ans-'));
  assert.ok(beside.length >= 1, 'nothing was shown while the job worked');
  // One line that is edited as the steps go, not a new message per step. (A line taken away and shown again lower down is still one.)
  assert.ok(beside.filter((s) => s.deletedAt === undefined || s.deletedAt >= fileAt).length <= 1, `more than one status line was on show: ${beside.map((s) => s.texts[0]!.text).join(' | ')}`);
  const texts = beside.flatMap((s) => s.texts.map((t) => t.text));
  assert.ok(texts.every((t) => !/mcp__|send_file|send_picture|web_search|[{}]/.test(t)), `tool talk in the status line: ${texts.join(' | ')}`);
  assert.deepEqual(hanging(beside, fileAt).map((s) => finalText(s)), [], 'a status line was left in the chat as it was before the result');
  assert.equal(shownTimes(r, run.closing).length, 1, 'the closing words reached him once');
  noErrors(r);
});

test('LS-9: nothing in this file left a rejected promise behind', async () => {
  await sleep(50);
  assert.deepEqual(everUnhandled, []);
});
