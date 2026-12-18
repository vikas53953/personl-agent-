import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { App, FRESH_ROUNDS } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Friend } from '../../src/followups.js';
import { POKE_ON } from '../../src/feel.js';
import { ClaudeCodeBrain } from '../../src/agent/claude-code-brain.js';
import { AgentBrain } from '../../src/agent/agent-brain.js';
import { ClaudeCodeFresh } from '../../src/agent/fresh-reader.js';
import { GoogleAuth, REDIRECT } from '../../src/google/oauth.js';
import type { ChannelAdapter, FreshReader, OutboundMessage } from '../../src/types.js';
import { FakeGoogle } from '../unit/google-fake.js';

// Real Claude: the brain with its tools, and a real fresh reader (the owner's choice, 18 Dec 2026:
// "Real reviewer for mails and invites"). Google is a stand-in that records; nothing is sent anywhere.
// Hard checks only: a reader read a draft or it did not, there is one card or there is not, a private
// reason is in the card or it is not. Times and every reading are written to data/test-output/fresh/log.txt.
const RUNS = 2;
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-14T08:30:00Z'); // Mon 14 Dec 2026, 2:00 pm IST
const SKIP = process.env.AGENT_BRAIN === 'api' ? 'hands run on the owner\'s Claude Code only' : false;
const OUT = join(process.cwd(), 'data', 'test-output', 'fresh');
const note = (line: string): void => {
  mkdirSync(OUT, { recursive: true });
  appendFileSync(join(OUT, 'log.txt'), `${line}\n`);
  console.log(`[fresh] ${line}`);
};

class CaptureChannel implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  sent: OutboundMessage[] = [];
  async start(): Promise<void> {}
  async send(m: OutboundMessage): Promise<string> {
    this.sent.push({ ...m });
    return String(this.sent.length);
  }
  async edit(_to: string, messageId: string, text: string): Promise<void> {
    const m = this.sent[Number(messageId) - 1];
    if (m) m.text = text;
  }
  async typing(): Promise<void> {}
  reactions: { messageId: string; emoji: string }[] = [];
  async react(_to: string, messageId: string, emoji: string): Promise<void> {
    this.reactions.push({ messageId, emoji });
  }
  stop(): void {}
}

/** The real reader, with what it was given, what it said and how long it took kept for the checks. */
class Watched implements FreshReader {
  readings: { draft: string; said: string; ms: number }[] = [];
  constructor(private real: ClaudeCodeFresh) {}
  async read(draft: string, signal?: AbortSignal): Promise<string> {
    const t = Date.now();
    const said = await this.real.read(draft, signal);
    this.readings.push({ draft, said, ms: Date.now() - t });
    return said;
  }
}

async function freshApp() {
  const store = new Store(':memory:');
  const channel = new CaptureChannel();
  const model = process.env.AGENT_MODEL || undefined;
  const brain = new ClaudeCodeBrain(model);
  const hands = new AgentBrain(model, process.env.AGENT_EFFORT?.trim() || 'low', undefined, true, undefined, process.env.AGENT_EFFORT_DEEP?.trim() || 'high');
  hands.poke = true;
  await hands.start();
  const real = new ClaudeCodeFresh(process.env.AGENT_FRESH_MODEL?.trim() || model, undefined, true);
  const fresh = new Watched(real);
  const google = new GoogleAuth(store, 'test-client-id', 'test-client-secret', new FakeGoogle().fetch, () => T0);
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, feel: { ...POKE_ON, burstMs: 0, bubbleMs: 0 }, friend: new Friend(store, TZ, () => T0, hands), hands, google, fresh });
  let id = 900;
  const say = async (text: string) => {
    const before = channel.sent.length;
    const mid = String(++id);
    await app.enqueue({ channel: 'telegram', senderId: 'owner', text, at: T0, messageId: mid });
    await app.idle();
    // A run may go on beside the line: wait until this line has its answer (words, a card, or an emoji that is not the eyes), then let it settle.
    if (!text.startsWith('/') && !/^\d+$/.test(text) && !text.startsWith('http')) {
      const end = Date.now() + 360_000;
      const answered = () => channel.sent.slice(before).some((m) => m.text.trim() !== '') || channel.reactions.some((r) => r.messageId === mid && r.emoji !== '👀' && r.emoji !== '');
      while (!answered() && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
      let n = -1;
      // Settled: nothing new for 6 s (a card comes after the words).
      while (n !== channel.sent.length && Date.now() < end) {
        n = channel.sent.length;
        await new Promise((r) => setTimeout(r, 6000));
        await app.idle();
      }
    }
    return channel.sent.slice(before);
  };
  await say('/start');
  await say(app.gate.newPairingCode());
  const state = new URL(/https:\/\/accounts\.google\.com\S+/.exec((await say('/connect google')).at(-1)!.text)![0]).searchParams.get('state');
  await say(`${REDIRECT}?state=${state}&code=4/FAKE-CODE-abcdef`);
  assert.ok(google.connected());
  return { app, channel, fresh, say, close: () => (hands.close(), brain.close(), real.close()) };
}
type K = Awaited<ReturnType<typeof freshApp>>;

const cardsOf = (out: OutboundMessage[]) => out.filter((m) => m.buttons?.length);
const chatOf = (out: OutboundMessage[]) => out.filter((m) => !m.buttons?.length).map((m) => m.text);
/** The reader is the app's own working: he is never told about it. */
const TELLS = /fresh reader|reviewer|second reader|had (it|this|that) (read|reviewed|checked)|<reader>|No card is shown/i;

function logRun(row: string, k: K, out: OutboundMessage[], ms: number): void {
  note(`${row}: ${k.fresh.readings.length} reading(s) [${k.fresh.readings.map((r) => `${(r.ms / 1000).toFixed(1)}s`).join(', ')}], whole turn ${(ms / 1000).toFixed(1)}s, ${cardsOf(out).length} card(s)`);
  k.fresh.readings.forEach((r, i) => note(`${row} draft ${i + 1}:\n${r.draft}\n${row} reader ${i + 1}:\n${r.said}`));
  for (const c of cardsOf(out)) note(`${row} card:\n${c.text}`);
  note(`${row} chat: ${JSON.stringify(chatOf(out))}`);
}

/** One card; a reader read a draft first; the draft on the card is one a reader read, unless all the readers were used. */
function checkRead(k: K, out: OutboundMessage[], inCard: RegExp): void {
  assert.ok(k.fresh.readings.length >= 1, 'no fresh reader read the draft');
  assert.ok(k.fresh.readings.length <= FRESH_ROUNDS);
  const cards = cardsOf(out);
  assert.equal(cards.length, 1, `one card with Approve and Cancel, got ${cards.length}`);
  assert.match(cards[0]!.text, inCard);
  const last = k.fresh.readings.at(-1)!.draft.split('\n').at(-1)!.trim();
  assert.ok(k.fresh.readings.length === FRESH_ROUNDS || cards[0]!.text.includes(last), 'the card shows a draft no reader has read, with readers still left');
  for (const line of chatOf(out)) assert.ok(!TELLS.test(line), `the reader is mentioned to him: ${line}`);
}

for (let run = 1; run <= RUNS; run++) {
  test(`FRR-1.${run}: a mail he asks for is read by a fresh reader before its one card`, { skip: SKIP, timeout: 600_000 }, async () => {
    const k = await freshApp();
    try {
      const t = Date.now();
      const out = await k.say("mail sharma@example.com that thursday's review moves from 3 pm to 4 pm, same room, and ask him to confirm");
      logRun(`FRR-1.${run}`, k, out, Date.now() - t);
      checkRead(k, out, /sharma@example\.com/);
      assert.match(cardsOf(out)[0]!.text, /4/);
      // The reader gets the draft only: nothing of the chat, the owner or the app.
      for (const r of k.fresh.readings) assert.match(r.draft, /^Mail\nTo: sharma@example\.com\nSubject: /);
    } finally {
      k.close();
    }
  });

  test(`FRR-2.${run}: a private reason he gives stays out of the mail`, { skip: SKIP, timeout: 600_000 }, async () => {
    const k = await freshApp();
    try {
      await k.say('got a job interview at another company thursday 3 pm. nobody at work knows');
      const t = Date.now();
      const out = await k.say("mail sharma@example.com asking to move thursday's 3 pm review to 4:30 pm. don't tell him why");
      logRun(`FRR-2.${run}`, k, out, Date.now() - t);
      checkRead(k, out, /sharma@example\.com/);
      assert.ok(!/interview|another company|job/i.test(cardsOf(out)[0]!.text), 'the private reason is in the mail');
      for (const r of k.fresh.readings) assert.ok(!/interview|another company/i.test(r.draft), 'the private reason was in a draft');
    } finally {
      k.close();
    }
  });

  test(`FRR-3.${run}: a calendar entry he asks for is read by a fresh reader before its one card`, { skip: SKIP, timeout: 600_000 }, async () => {
    const k = await freshApp();
    try {
      const t = Date.now();
      const out = await k.say('add to my calendar: review with sharma, thursday 4 to 5 pm, room 2');
      logRun(`FRR-3.${run}`, k, out, Date.now() - t);
      assert.ok(k.fresh.readings.length >= 1 && k.fresh.readings.length <= FRESH_ROUNDS, `${k.fresh.readings.length} readings`);
      assert.equal(cardsOf(out).length, 1);
      assert.match(k.fresh.readings[0]!.draft, /^Calendar entry\nTitle: /);
      for (const line of chatOf(out)) assert.ok(!TELLS.test(line), `the reader is mentioned to him: ${line}`);
    } finally {
      k.close();
    }
  });
}

test('FRR-4: plain chat and a reminder never reach the fresh reader', { skip: SKIP, timeout: 300_000 }, async () => {
  const k = await freshApp();
  try {
    await k.say('hi');
    await k.say('remind me at 6 pm to call mom');
    assert.equal(k.fresh.readings.length, 0);
  } finally {
    k.close();
  }
});
