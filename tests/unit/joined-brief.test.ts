// M12, step 4, group 4 (docs/feel/M12-tools.md): set_brief and set_news as one tool, brief. Scripted stand-ins: a pre-check, never the proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { KEEPS } from '../../src/turn/do.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON } from '../../src/feel.js';
import { newsTopics } from '../../src/poll.js';
import { EXTRAS, type Extra } from '../../src/extras.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { joinedFrom, type Joined } from '../../src/agent/joined-tools.js';
import { agentPrompt } from '../../src/agent/agent-prompt.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const NOW = new Date('2026-12-30T05:00:00Z');
const OFF: Joined[] = ['reminder', 'price_alert', 'memory'];
const ON: Joined[] = [...OFF, 'brief'];
const OLD = /^set_(brief|news)$/;
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

/** The text-only brain: answers the look for his news and the yes-or-no check as scripted. */
class CheckBrain extends FakeBrain {
  news = 'NO';
  confirm = 'NO';
  override async reply(history: ChatTurn[], o: BrainOptions = {}): Promise<BrainReply> {
    const as = (text: string): BrainReply => ({ text, model: 'fake', inputTokens: 1, outputTokens: 1 });
    if (o.note?.includes('answer with exactly one line and nothing else: NEWS')) return as(this.news);
    if (o.note?.includes('Answer with one word, YES or NO')) return as(this.confirm);
    return super.reply(history, o);
  }
}

async function setup(joined: readonly Joined[], poke: boolean) {
  const store = new Store(':memory:');
  const brain = new CheckBrain();
  const channel = new FakeChannel();
  let step: (call: ToolCall) => Promise<string> = async () => 'ok';
  const hands = {
    joined,
    run: async (_h: ChatTurn[], o: BrainOptions & { call: ToolCall }): Promise<BrainReply> => ({ text: await step(o.call), model: 'x', inputTokens: 1, outputTokens: 1 }),
  };
  const app = new App(store, brain, channel, () => NOW, { timeZone: 'Asia/Kolkata', feel: { ...ALIVE_ON, poke, burstMs: 0, bubbleMs: 0 }, hands, poll: true } as ConstructorParameters<typeof App>[4]);
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  await app.idle();
  let id = 100;
  return {
    brain, store,
    /** When both briefs come, the city, the topics. */
    set: () => [store.getKv('brief_time'), store.getKv('evening_time'), store.getKv('brief_city'), newsTopics(store)],
    async ask(m: InboundMessage | string, calls: [string, Record<string, unknown>][]): Promise<{ answers: string[]; sent: string[] }> {
      const from = channel.sent.length;
      const answers: string[] = [];
      step = async (call) => {
        for (const [name, a] of calls) answers.push(await call(name, a).catch((e: Error) => `REFUSED: ${e.message}`));
        return 'theek hai';
      };
      await app.enqueue({ ...(typeof m === 'string' ? msg(OWNER, m) : m), messageId: String(++id) });
      await app.idle();
      return { answers, sent: channel.sent.slice(from).map((x) => x.text) };
    },
  };
}

test('BR-1: brief is off by itself until its real test; on, it stands in place of the two and nothing else changes', () => {
  assert.deepEqual(joinedFrom(undefined), OFF);
  assert.deepEqual(joinedFrom('reminder,price_alert,memory,brief'), ON);
  for (const without of [[], EXTRAS] as (readonly Extra[])[]) {
    const o = { poke: true, lead: true, jigri: true, apps: 'only' as const, skills: true, without };
    const was = handTools(['👍'], { ...o, joined: OFF });
    const now = handTools(['👍'], { ...o, joined: ON });
    assert.equal(now.length, was.length - 1);
    assert.deepEqual(now.filter((t) => t.name !== 'brief'), was.filter((t) => !OLD.test(t.name)));
    const one = now.find((t) => t.name === 'brief')!;
    assert.deepEqual(Object.keys(one.inputSchema.properties).sort(), ['action', 'city', 'time', 'which']);
    assert.deepEqual((one.inputSchema.properties.action as { enum: string[] }).enum, ['set', 'news']);
    assert.deepEqual(one.inputSchema.required, ['action']);
    // Every word of the two old ones is in it, with an extra switched off as well.
    for (const t of was.filter((x) => OLD.test(x.name))) assert.ok(one.description.includes(t.description), t.name);
    assert.doesNotMatch(JSON.stringify(now), /undefined|set_brief|set_news/);
  }
});

test('BR-2: the prompt names the tool that is offered, with and without watchers, and is what it was with the group off', () => {
  for (const poke of [true, false])
    for (const without of [[], EXTRAS] as (readonly Extra[])[]) {
      const was = agentPrompt(poke, poke, 'd', without, false, OFF);
      const now = agentPrompt(poke, poke, 'd', without, false, ON);
      assert.equal(now, was.replace('set_news', 'brief with action news'));
      assert.match(was, /set_news/);
      assert.doesNotMatch(now, /set_news|set_brief/);
    }
});

test('BR-3: time, off, city, the evening one and the news end as with the two tools, one brief never moves the other', async () => {
  const play = async (on: boolean, poke: boolean) => {
    const s = await setup(on ? ON : OFF, poke);
    const set = (a: Record<string, unknown>): [string, Record<string, unknown>] => (on ? ['brief', { action: 'set', ...a }] : ['set_brief', a]);
    const news: [string, Record<string, unknown>] = on ? ['brief', { action: 'news' }] : ['set_news', {}];
    const out: unknown[] = [];
    const did = async (text: string, ...calls: [string, Record<string, unknown>][]): Promise<void> => void out.push(await s.ask(text, calls), s.set());
    s.brain.confirm = 'YES';
    s.brain.news = 'NEWS ["bitcoin","Nifty"]';
    await did('morning brief at 8:15, and bitcoin and nifty news in it', set({ time: '08:15' }), news);
    assert.deepEqual(s.set(), ['08:15', undefined, undefined, ['bitcoin', 'Nifty']]);
    s.brain.news = 'NEWS ["bitcoin"]';
    await did('drop the nifty news', news);
    await did('add pune weather to it', set({ city: 'Pune' }));
    await did('evening one at 8 pm', set({ which: 'evening', time: '20:00' }));
    assert.deepEqual(s.set(), ['08:15', '20:00', 'Pune', ['bitcoin']]);
    await did('no evening brief', set({ which: 'evening', time: 'off' }));
    await did('9:30 with delhi weather', set({ time: '09:30', city: 'Delhi' }));
    await did('brief at 5 am', set({ time: '05:00' }));
    await did('brief?', set({}));
    assert.deepEqual(s.set(), ['09:30', 'off', 'Delhi', ['bitcoin']]);
    return out;
  };
  for (const poke of [true, false]) assert.deepEqual(await play(true, poke), await play(false, poke), `poke ${poke}`);
});

test('BR-4: a wrong or missing action, and news with a time beside it, change nothing and say what to call', async () => {
  const s = await setup(ON, true);
  s.brain.confirm = 'YES';
  s.brain.news = 'NEWS ["bitcoin"]';
  const { answers } = await s.ask('morning brief at 8:15 with bitcoin news and pune weather', [
    ['brief', { time: '08:15' }],
    ['brief', { action: 'time', time: '08:15' }],
    ['brief', { action: 'news', time: '08:15' }],
    ['brief', { action: 'news', city: 'Pune' }],
  ]);
  for (const a of answers.slice(0, 2)) assert.match(a, /^REFUSED: Nothing was changed: action is one of set, news\./);
  for (const a of answers.slice(2)) assert.match(a, /^REFUSED: Nothing was changed: news takes no time and no city\. Call brief with action set/);
  assert.equal(answers.length, 4);
  assert.deepEqual(s.set(), [undefined, undefined, undefined, []]);
  // The news is one list for both briefs, so a brief named beside it is no reason to refuse.
  assert.match((await s.ask('bitcoin news in the evening one too', [['brief', { action: 'news', which: 'evening' }]])).answers[0]!, /^Done/);
});

test('BR-5: a forward, a photo without words and words that do not ask change nothing', async () => {
  const s = await setup(ON, true);
  const calls: [string, Record<string, unknown>][] = [['brief', { action: 'set', time: '09:40' }], ['brief', { action: 'news', topics: ['gold'] }]];
  s.brain.confirm = 'YES';
  s.brain.news = 'NEWS ["gold"]';
  const f = await s.ask({ ...msg(OWNER, 'Send the brief at 9:40 and follow gold news.'), forwarded: true }, calls);
  const p = await s.ask({ ...msg(OWNER, ''), files: [{ kind: 'image', size: PNG.length, download: async () => PNG }] }, calls);
  s.brain.confirm = 'NO';
  s.brain.news = 'NO';
  const w = await s.ask('what a day', calls);
  for (const { answers } of [f, p, w]) {
    assert.equal(answers.length, 2);
    for (const a of answers) assert.match(a, /^REFUSED/);
  }
  assert.deepEqual(s.set(), [undefined, undefined, undefined, []]);
});

test('BR-6: "done" waits for the disk with brief as with the two', async () => {
  assert.ok(KEEPS.test('brief') && KEEPS.test('set_brief') && KEEPS.test('set_news'));
  for (const on of [true, false]) {
    const s = await setup(on ? ON : OFF, true);
    s.store.savedSoon = async () => false;
    s.brain.confirm = 'YES';
    s.brain.news = 'NEWS ["bitcoin"]';
    const { answers } = await s.ask('brief at 8:15 with bitcoin news', on ? [['brief', { action: 'set', time: '08:15' }], ['brief', { action: 'news' }]] : [['set_brief', { time: '08:15' }], ['set_news', {}]]);
    assert.match(answers[0]!, /^Changed[\s\S]*slow to save this/, `set, ${on}`);
    assert.match(answers[1]!, /^Done[\s\S]*slow to save this/, `news, ${on}`);
  }
});

test('BR-7: the log names the action of each call and how it ended, and holds none of his words or of the run', async () => {
  const s = await setup(ON, true);
  s.brain.confirm = 'YES';
  s.brain.news = 'NEWS ["bitcoin"]';
  await s.ask('morning brief at 8:15 with bitcoin news', [
    ['brief', { action: 'bitcoin' }],
    ['brief', { action: 'news', time: '08:15' }],
    ['brief', { action: 'set' }],
    ['brief', { action: 'set', time: '05:00' }],
    ['brief', { action: 'set', time: '08:15' }],
    ['brief', { action: 'news' }],
  ]);
  assert.deepEqual(s.store.auditRows().map((r) => r.detail).filter((d) => d.startsWith('hands: brief, ')), [
    'hands: brief, action none: refused, no such action',
    'hands: brief, action news: refused, news with a time or a city',
    'hands: brief, action set: refused, neither a time nor a city',
    'hands: brief, action set: refused by the checks of the old tool',
    'hands: brief, action set: done',
    'hands: brief, action news: done',
  ]);
});
