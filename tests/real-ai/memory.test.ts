import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Friend } from '../../src/followups.js';
import { POKE_ON } from '../../src/feel.js';
import { ClaudeCodeBrain } from '../../src/agent/claude-code-brain.js';
import { AgentBrain } from '../../src/agent/agent-brain.js';
import type { ChannelAdapter, OutboundMessage } from '../../src/types.js';
import { barFor, memoryReport, scoreFix, scoreWeek, FIX_BAR, WEEK_BAR } from '../golden/memory-judge.js';
import { FIX_CHAT, MATTERS, MATTERS_CHAT, WEEK_CHAT, fixScript, mattersScript, weekScript, type Step } from '../golden/memory-script.js';
import type { Event, Transcript } from '../golden/transcript.js';

// Real Claude through the owner's sign-in, on the bot's own brain and database file (goal page v10: G11, G17).
// This is the quick loop before the golden chats: it drives the App directly, NOT the real Telegram path, so a
// pass here never counts as done (D1). The same scripts are recorded on the live Telegram bot for that, and
// scored by tests/golden/memory-run.ts.
//
// A "week": the bot's clock moves on 100 minutes with every message he sends, and the bot is restarted (new
// processes, same database file) before the questions.

const TZ = 'Asia/Kolkata';
const T0 = Date.parse('2026-12-07T03:30:00Z'); // Mon 7 Dec 2026, 9:00 am IST
const STEP_MS = 100 * 60_000;
const SKIP = process.env.AGENT_BRAIN === 'api' ? "runs on the owner's Claude Code only" : false;
const OUT = join(process.cwd(), 'data', 'test-output', 'memory');

class Recorder implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  events: Event[] = [];
  t0 = Date.now();
  private n = 0;
  private texts = new Map<string, Event>();
  owners = -1;
  private add(e: Omit<Event, 't'>): Event {
    const ev = { t: Date.now() - this.t0, ...e };
    this.events.push(ev);
    return ev;
  }
  owner(text: string, kind: Event['kind'] = 'text'): void {
    if (kind === 'text') this.owners++;
    this.add({ who: 'owner', kind, text });
  }
  async start(): Promise<void> {}
  async send(m: OutboundMessage): Promise<string> {
    const id = String(++this.n);
    this.texts.set(id, this.add({ who: 'agent', kind: (m as { silent?: boolean }).silent ? 'status' : 'text', text: m.text }));
    return id;
  }
  async edit(_to: string, id: string, text: string): Promise<void> {
    const e = this.texts.get(id);
    if (e) e.text = text;
  }
  async remove(_to: string, id: string): Promise<void> {
    const e = this.texts.get(id);
    if (e) e.removed = true;
  }
  async typing(): Promise<void> {}
  async react(_to: string, _id: string, emoji: string): Promise<void> {
    this.add({ who: 'agent', kind: 'reaction', text: emoji, on: Math.max(0, this.owners) });
  }
  async sendPhoto(_to: string, _image: Uint8Array, caption?: string): Promise<string> {
    this.add({ who: 'agent', kind: 'picture', text: caption ?? '' });
    return `p${++this.n}`;
  }
  async sendFile(_to: string, name: string, _bytes: Uint8Array, caption?: string): Promise<string> {
    this.add({ who: 'agent', kind: 'file', text: `${name} ${caption ?? ''}`.trim() });
    return `f${++this.n}`;
  }
  stop(): void {}
}

async function play(name: string, chat: number, steps: Step[]): Promise<Transcript> {
  mkdirSync(OUT, { recursive: true });
  const db = join(OUT, `${name}.db`);
  for (const f of [db, `${db}-wal`, `${db}-shm`]) rmSync(f, { force: true });
  const rec = new Recorder();
  let now = T0;
  let id = 5000;
  const model = process.env.AGENT_MODEL || undefined;
  const boot = async () => {
    const store = new Store(db);
    const brain = new ClaudeCodeBrain(model);
    const hands = new AgentBrain(model);
    // As src/main.ts sets the live bot up: the Poke look, and the brain told so.
    hands.poke = true;
    await hands.start();
    const clock = () => new Date(now);
    const app = new App(store, brain, rec, clock, { timeZone: TZ, feel: { ...POKE_ON, burstMs: 0, bubbleMs: 0 }, friend: new Friend(store, TZ, clock, hands), hands });
    const say = async (text: string) => {
      await app.enqueue({ channel: 'telegram', senderId: 'owner', text, at: new Date(now), messageId: String(++id) });
      await app.idle();
    };
    const close = () => {
      hands.close();
      brain.close();
      (store as { close?: () => void }).close?.();
    };
    return { app, say, close };
  };
  let bot = await boot();
  try {
    // Pairing is not part of the chat he sees.
    const code = bot.app.gate.newPairingCode();
    await bot.say('/start');
    await bot.say(code);
    rec.events = [];
    rec.owners = -1;
    rec.t0 = Date.now();
    for (const [i, s] of steps.entries()) {
      if (s.do === 'restart') {
        bot.close();
        rec.events.push({ t: Date.now() - rec.t0, who: 'agent', kind: 'state', text: '@restart' });
        bot = await boot();
        continue;
      }
      now += STEP_MS;
      rec.owner(s.text!);
      await bot.say(s.text!);
      if (i % 10 === 0) console.log(`${name}: ${i + 1} of ${steps.length} sent`);
    }
  } finally {
    bot.close();
  }
  const t: Transcript = { app: 'jigri', chat, recordedAt: new Date().toISOString(), via: 'app-direct (not the Telegram path)', events: rec.events };
  writeFileSync(join(OUT, `jigri-${chat}-${name}.json`), JSON.stringify(t, null, 2));
  return t;
}

test('MEM-G11: 20 things said in passing over a week, asked after a restart', { skip: SKIP, timeout: 3 * 3600_000 }, async () => {
  const t = await play('week', WEEK_CHAT, weekScript());
  const r = await scoreWeek(t);
  console.log(memoryReport([r.score], t.recordedAt));
  writeFileSync(join(OUT, 'week-verdicts.json'), JSON.stringify(r, null, 2));
  assert.ok(r.score.pass, `${r.score.summary}. Bar ${WEEK_BAR} of 20.\n${r.score.misses.join('\n')}`);
});

test('MEM-G17: 10 things corrected or forgotten in plain words, then the view and the questions after a restart', { skip: SKIP, timeout: 3 * 3600_000 }, async () => {
  const t = await play('fix', FIX_CHAT, fixScript());
  const r = await scoreFix(t);
  console.log(memoryReport([r.score], t.recordedAt));
  writeFileSync(join(OUT, 'fix-verdicts.json'), JSON.stringify(r, null, 2));
  assert.ok(r.score.pass, `${r.score.summary}. Bar ${FIX_BAR} of 10.\n${r.score.misses.join('\n')}`);
});

test('MEM-G11b: 40 things on any matter (not facts about him) said in passing, asked after a restart', { skip: SKIP, timeout: 4 * 3600_000 }, async () => {
  const t = await play('matters', MATTERS_CHAT, mattersScript());
  const r = await scoreWeek(t);
  console.log(memoryReport([r.score], t.recordedAt));
  writeFileSync(join(OUT, 'matters-verdicts.json'), JSON.stringify(r, null, 2));
  assert.ok(r.score.pass, `${r.score.summary}. Bar ${barFor(MATTERS.length)} of ${MATTERS.length}.\n${r.score.misses.join('\n')}`);
});
