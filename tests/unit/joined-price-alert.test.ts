// M12, step 4, group 2 (docs/feel/M12-tools.md): set_trap and cancel_trap as one tool, price_alert. Scripted stand-ins: a pre-check, never the proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { KEEPS } from '../../src/turn/do.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON } from '../../src/feel.js';
import { Traps, type Quote } from '../../src/traps.js';
import { shownSymbol } from '../../src/price-feed.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { JOINED, joinedFrom, type Joined } from '../../src/agent/joined-tools.js';
import { agentPrompt } from '../../src/agent/agent-prompt.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const NOW = new Date('2026-12-29T05:00:00Z');
const OLD = /^(set|cancel)_trap$/;
const BOTH: Joined[] = ['reminder', 'price_alert'];

/** The text-only brain: answers the look for an alert and the yes-or-no check as scripted. */
class CheckBrain extends FakeBrain {
  trap = 'NO';
  confirm = 'YES';
  override async reply(history: ChatTurn[], o: BrainOptions = {}): Promise<BrainReply> {
    const as = (text: string): BrainReply => ({ text, model: 'fake', inputTokens: 1, outputTokens: 1 });
    if (o.note?.includes('write one line, and nothing else:\nTRAP')) return as(this.trap);
    if (o.note?.includes('Answer with one word, YES or NO')) return as(this.confirm);
    return super.reply(history, o);
  }
}

async function setup(joined: readonly Joined[]) {
  const store = new Store(':memory:');
  const brain = new CheckBrain();
  const channel = new FakeChannel();
  const notes: string[] = [];
  let step: (call: ToolCall) => Promise<string> = async () => 'ok';
  const hands = {
    joined,
    async run(_h: ChatTurn[], o: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
      notes.push(o.note ?? '');
      return { text: await step(o.call), model: 'x', inputTokens: 1, outputTokens: 1 };
    },
  };
  const feed = { name: 'one', quote: async (): Promise<Quote> => ({ price: 23950, at: NOW }) };
  const traps = new Traps(store, feed, () => NOW, shownSymbol);
  const app = new App(store, brain, channel, () => NOW, { timeZone: 'Asia/Kolkata', feel: { ...ALIVE_ON, burstMs: 0, bubbleMs: 0 }, hands, traps, feed } as ConstructorParameters<typeof App>[4]);
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  await app.idle();
  return {
    brain, traps, notes, store,
    armed: () => traps.armed().map((t) => [t.symbol, t.level, t.side, t.line]),
    /** One message of his and the one call the run makes. Back: the tool's answer and what he is sent. */
    async ask(m: InboundMessage, tool: string, args: Record<string, unknown>): Promise<{ answer: string; sent: string[] }> {
      const from = channel.sent.length;
      let answer = '';
      step = async (call) => {
        answer = await call(tool, args).catch((e: Error) => `REFUSED: ${e.message}`);
        return 'theek hai';
      };
      await app.enqueue(m);
      await app.idle();
      return { answer, sent: channel.sent.slice(from).map((x) => x.text) };
    },
  };
}
/** Enough of a PNG for the app to take it as one. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const ALERT = 'TRAP {"what":"NIFTY","level":24000,"side":"any","line":"Nifty crossed 24,000"}';

test('PA-1: price_alert is on by itself and can be left out; it stands in place of the two and nothing else changes', () => {
  assert.deepEqual(joinedFrom(undefined), [...BOTH, 'memory']);
  assert.deepEqual(joinedFrom('reminder, Price_Alert'), BOTH);
  assert.deepEqual(joinedFrom('0'), []);
  assert.deepEqual(joinedFrom('reminder'), ['reminder']);
  const o = { poke: true, lead: true, jigri: true, apps: 'only' as const, skills: true };
  const was = handTools(['👍'], { ...o, joined: ['reminder'] });
  const now = handTools(['👍'], { ...o, joined: BOTH });
  assert.equal(now.length, was.length - 1);
  assert.deepEqual(now.filter((t) => t.name !== 'price_alert'), was.filter((t) => !OLD.test(t.name)));
  const one = now.find((t) => t.name === 'price_alert')!;
  assert.deepEqual(Object.keys(one.inputSchema.properties).sort(), ['action', 'level', 'n', 'what']);
  assert.deepEqual(one.inputSchema.required, ['action']);
  assert.doesNotMatch(JSON.stringify(now), /undefined|(?:set|cancel)_trap/);
  // Alone it works as well: neither group leans on the other.
  assert.deepEqual(handTools(['👍'], { ...o, joined: ['price_alert'] }).filter((t) => /reminder/.test(t.name)).map((t) => t.name), ['set_reminder', 'cancel_reminder']);
});

test('PA-2: the prompt names the tool that is offered, and is what it was with the group off', () => {
  for (const poke of [true, false]) {
    const was = agentPrompt(poke, poke);
    assert.equal(agentPrompt(poke, poke, undefined, [], false, ['reminder']), was);
    const now = agentPrompt(poke, poke, undefined, [], false, BOTH);
    assert.equal(now, was.replace('set_trap', 'price_alert'));
    assert.doesNotMatch(now, /set_trap|cancel_trap/);
  }
});

test('PA-3: set and cancel end as with the two tools, and the list he set names the tool that is there', async () => {
  const play = async (on: boolean) => {
    const s = await setup(on ? BOTH : ['reminder']);
    s.brain.trap = ALERT;
    const set = await s.ask(msg(OWNER, 'nifty 24000 tode to batana'), on ? 'price_alert' : 'set_trap', { ...(on ? { action: 'set' } : {}), what: 'NIFTY', level: 24000 });
    const mid = s.armed();
    s.brain.trap = 'NO';
    const cancel = await s.ask(msg(OWNER, 'drop that nifty alert'), on ? 'price_alert' : 'cancel_trap', { ...(on ? { action: 'cancel' } : {}), n: 1 });
    return { end: { set, mid, cancel, left: s.armed() }, note: s.notes.at(-1)! };
  };
  const [on, off] = [await play(true), await play(false)];
  assert.deepEqual(on.end, off.end);
  assert.match(on.end.set.answer, /^Armed/);
  assert.deepEqual(on.end.mid, [['nse:NIFTY 50', 24000, 'above', 'Nifty crossed 24,000']]);
  assert.match(on.end.cancel.answer, /^Gone/);
  assert.deepEqual(on.end.left, []);
  assert.match(off.note, /cancel_trap takes the number/);
  assert.match(on.note, /price_alert with action cancel takes the number/);
});

test('PA-4: a wrong or missing action changes nothing and says which there are', async () => {
  const s = await setup(BOTH);
  s.brain.trap = ALERT;
  for (const action of [undefined, 'move', 'SET'])
    assert.match((await s.ask(msg(OWNER, 'nifty 24000 tode to batana'), 'price_alert', { action, what: 'NIFTY', level: 24000, n: 1 })).answer, /^REFUSED: Nothing was changed: action is one of set, cancel\./);
  assert.deepEqual(s.armed(), []);
});

test('PA-5: only his own words arm or drop one: a forward, a photo without words, words that do not ask, a level of the run', async () => {
  const s = await setup(BOTH);
  s.brain.trap = ALERT;
  const set = { action: 'set', what: 'NIFTY', level: 24000 };
  assert.match((await s.ask({ ...msg(OWNER, 'tell me when nifty breaks 24000'), forwarded: true }, 'price_alert', set)).answer, /^REFUSED/);
  assert.match((await s.ask({ ...msg(OWNER, ''), files: [{ kind: 'image', size: PNG.length, download: async () => PNG }] }, 'price_alert', set)).answer, /^REFUSED: Nothing was armed: this message holds no words of his own/);
  assert.deepEqual(s.armed(), []);
  s.brain.trap = 'NO';
  assert.match((await s.ask(msg(OWNER, 'what is nifty doing'), 'price_alert', set)).answer, /did not find him asking/);
  assert.deepEqual(s.armed(), []);
  // Two of his own, and a level that is neither: which two there are, and the name of this tool.
  s.brain.trap = `${ALERT}\nTRAP {"what":"BANKNIFTY","level":52000,"side":"any","line":"x"}`;
  const other = await s.ask(msg(OWNER, 'nifty 24000 aur banknifty 52000 tode to batana'), 'price_alert', { action: 'set', what: 'NIFTY', level: 1 });
  assert.match(other.answer, /Nothing was armed by this call.*Call price_alert with action set once for each/);
  assert.deepEqual(s.armed(), []);
  s.traps.add({ symbol: 'nse:NIFTY 50', level: 24000, side: 'above', said: 'x', line: 'x' });
  s.brain.confirm = 'NO';
  assert.match((await s.ask(msg(OWNER, 'nice weather'), 'price_alert', { action: 'cancel', n: 1 })).answer, /^REFUSED: Nothing was changed/);
  assert.match((await s.ask(msg(OWNER, 'drop number 4'), 'price_alert', { action: 'cancel', n: 4 })).answer, /^REFUSED: There is no such number/);
  assert.equal(s.armed().length, 1);
});

test('PA-6: "done" waits for the disk with every joined tool as with the tools it stands for, and he is told when it is late', async () => {
  const o = { poke: true, lead: true, jigri: true, apps: 'only' as const, skills: true };
  const names = (joined: readonly Joined[]): string[] => handTools(['👍'], { ...o, joined }).map((t) => t.name);
  for (const j of JOINED) {
    const [was, now] = [names([]), names([j])];
    assert.equal(KEEPS.test(j), was.filter((n) => !now.includes(n)).some((n) => KEEPS.test(n)), j);
  }
  for (const on of [true, false]) {
    const s = await setup(on ? BOTH : ['reminder']);
    s.store.savedSoon = async () => false;
    s.brain.trap = ALERT;
    const set = await s.ask(msg(OWNER, 'nifty 24000 tode to batana'), on ? 'price_alert' : 'set_trap', { ...(on ? { action: 'set' } : {}), what: 'NIFTY', level: 24000 });
    assert.match(set.answer, /^Armed[\s\S]*slow to save this/, `set, ${on}`);
    s.brain.trap = 'NO';
    const cancel = await s.ask(msg(OWNER, 'drop that nifty alert'), on ? 'price_alert' : 'cancel_trap', { ...(on ? { action: 'cancel' } : {}), n: 1 });
    assert.match(cancel.answer, /^Gone[\s\S]*slow to save this/, `cancel, ${on}`);
  }
});
