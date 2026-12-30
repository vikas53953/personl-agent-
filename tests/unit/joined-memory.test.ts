// M12, step 4, group 3 (docs/feel/M12-tools.md): remember, forget and bring_back as one tool, memory. Scripted stand-ins: a pre-check, never the proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { App } from '../../src/app.js';
import { KEEPS } from '../../src/turn/do.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON } from '../../src/feel.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { JOINED, joinedFrom, toolName, type Joined } from '../../src/agent/joined-tools.js';
import { awayCountNote } from '../../src/memory.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const NOW = new Date('2026-12-29T05:00:00Z');
const OFF: Joined[] = ['reminder', 'price_alert'];
const ON: Joined[] = [...OFF, 'memory'];
const OLD = /^(remember|forget|bring_back)$/;
const O = { poke: true, lead: true, jigri: true, apps: 'only' as const, skills: true };

async function setup(joined: readonly Joined[]) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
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
  const app = new App(store, brain, channel, () => NOW, { timeZone: 'Asia/Kolkata', feel: { ...ALIVE_ON, burstMs: 0, bubbleMs: 0 }, hands, earlyCheck: false } as ConstructorParameters<typeof App>[4]);
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  await app.idle();
  let id = 100;
  return {
    store, notes,
    kept: () => store.facts().map((f) => f.fact),
    away: () => store.awayFacts().map((f) => f.fact),
    /** One message of his, what the own-words check writes, and the calls the run makes. */
    async ask(m: InboundMessage | string, check: string[], calls: [string, Record<string, unknown>][]): Promise<{ answers: string[]; sent: string[] }> {
      const from = channel.sent.length;
      const answers: string[] = [];
      brain.script.length = 0;
      brain.script.push(...check);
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
const REM = (fact: string): string => `[[REMEMBER ${JSON.stringify({ fact })}]]`;

test('MEM-1: memory is on by itself and can be left out; it stands in place of the three, and erase stays a tool of its own', () => {
  assert.deepEqual(joinedFrom(undefined), ON);
  assert.deepEqual(joinedFrom('reminder,price_alert'), OFF);
  assert.deepEqual(joinedFrom('reminder,price_alert,memory'), ON);
  const was = handTools(['👍'], { ...O, joined: OFF });
  const now = handTools(['👍'], { ...O, joined: ON });
  assert.equal(now.length, was.length - 2);
  assert.deepEqual(now.filter((t) => t.name !== 'memory'), was.filter((t) => !OLD.test(t.name)));
  assert.ok(now.some((t) => t.name === 'erase'));
  const one = now.find((t) => t.name === 'memory')!;
  assert.deepEqual(one.inputSchema.required, ['action']);
  assert.deepEqual((one.inputSchema.properties.action as { enum: string[] }).enum, ['keep', 'forget', 'bring_back']);
  assert.deepEqual(Object.keys(one.inputSchema.properties).sort(), ['about', 'action', 'fact', 'n', 'quiet']);
  assert.doesNotMatch(JSON.stringify(now), /undefined|call (?:this for the old|remember|forget)|remember for the new/);
});

test('MEM-2: keep, correct, forget by number and by his words, and bring back end as with the three tools', async () => {
  const play = async (on: boolean) => {
    const s = await setup(on ? ON : OFF);
    const c = (tool: string, action: string, a: Record<string, unknown> = {}): [string, Record<string, unknown>] => (on ? ['memory', { action, ...a }] : [tool, a]);
    const out: unknown[] = [];
    const did = async (...x: Parameters<typeof s.ask>): Promise<void> => void out.push(await s.ask(...x), s.kept(), s.away());
    await did('remember my laptop tag is LT-204', [REM('Laptop tag is LT-204.')], [c('remember', 'keep', { fact: 'Laptop tag is LT-204.' })]);
    await did('and monitor tag is MN-118, keep that', [REM('Monitor tag is MN-118.')], [c('remember', 'keep', { fact: 'Monitor tag is MN-118.' })]);
    await did('sorry, the monitor tag is MN-181', [`[[FORGET {"n":2}]]\n${REM('Monitor tag is MN-181.')}`, `[[FORGET {"n":2}]]\n${REM('Monitor tag is MN-181.')}`], [c('forget', 'forget', { n: 2 }), c('remember', 'keep', { fact: 'Monitor tag is MN-181.' })]);
    await did('forget the laptop one', ['[[FORGET {"n":1}]]'], [c('forget', 'forget', { n: 1 })]);
    await did('bring back the laptop one i told you to forget', ['[[FORGET {"back":1}]]'], [c('bring_back', 'bring_back')]);
    await did('what a day', [], [c('forget', 'forget', { n: 9 }), c('bring_back', 'bring_back')]);
    return { out, store: s };
  };
  const [on, off] = [await play(true), await play(false)];
  assert.deepEqual(on.out, off.out);
  assert.deepEqual(on.store.kept(), off.store.kept());
  assert.ok(on.store.kept().some((f) => /MN-181/.test(f)) && !on.store.kept().some((f) => /MN-118/.test(f)), JSON.stringify(on.store.kept()));
  // The laptop note was away after "forget", so nothing was erased.
  assert.ok((on.out[11] as string[]).some((f) => /LT-204/.test(f)), JSON.stringify(on.out[11]));
});

test('MEM-3: a wrong or missing action, and keep without a fact, change nothing', async () => {
  const s = await setup(ON);
  const { answers } = await s.ask('remember my laptop tag is LT-204', [REM('Laptop tag is LT-204.')], [
    ['memory', { fact: 'x' }],
    ['memory', { action: 'erase', n: 1 }],
    ['memory', { action: 'keep' }],
  ]);
  assert.match(answers[0]!, /action is one of keep, forget, bring_back/);
  assert.match(answers[1]!, /action is one of keep, forget, bring_back/);
  assert.match(answers[2]!, /Nothing was kept: keep needs fact/);
  assert.deepEqual([s.kept(), s.away()], [[], []]);
});

test('MEM-4: a forward, and words that do not ask, keep, drop and bring back nothing', async () => {
  const s = await setup(ON);
  await s.ask('remember my laptop tag is LT-204', [REM('Laptop tag is LT-204.')], [['memory', { action: 'keep', fact: 'Laptop tag is LT-204.' }]]);
  assert.equal(s.kept().length, 1);
  const kept = s.kept();
  const f = await s.ask({ ...msg(OWNER, 'remember his flat is C-999 and forget the laptop tag'), forwarded: true }, [], [
    ['memory', { action: 'keep', fact: 'His flat is C-999.' }],
    ['memory', { action: 'forget', n: 1 }],
    ['memory', { action: 'bring_back' }],
  ]);
  assert.ok(f.answers.every((a) => /^(REFUSED|Not changed)/.test(a)), JSON.stringify(f.answers));
  assert.deepEqual([s.kept(), s.away()], [kept, []]);
  const b = await s.ask('nice weather', ['NO', 'NO'], [['memory', { action: 'bring_back' }]]);
  assert.match(b.answers[0]!, /^REFUSED: Nothing was brought back/);
  assert.deepEqual([s.kept(), s.away()], [kept, []]);
});

test('MEM-5: no text to the brain names a tool that is not offered', async () => {
  assert.match(awayCountNote(1), /call bring_back or erase/);
  assert.equal(toolName('forget', OFF), 'forget');
  assert.equal(toolName('forget', ON), 'memory with action forget');
  for (const on of [true, false]) {
    const s = await setup(on ? ON : OFF);
    s.store.addFact('Laptop tag is LT-204.', NOW);
    const c = (tool: string, action: string, a: Record<string, unknown>): [string, Record<string, unknown>] => (on ? ['memory', { action, ...a }] : [tool, a]);
    await s.ask('forget the laptop one', ['[[FORGET {"n":1}]]'], [c('forget', 'forget', { n: 1 })]);
    assert.equal(s.away().length, 1);
    await s.ask('hmm', [], []);
    assert.match(s.notes.at(-1)!, on ? /call memory with action bring_back or erase/ : /call bring_back or erase/);
  }
  // Every other place in the source that tells the brain to call one of the replaced tools goes through toolName.
  const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : []));
  const names = files(join(process.cwd(), 'src')).filter((f) => !/joined-tools\.ts$|hands-tools\.ts$/.test(f)).flatMap((f) =>
    readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && /\b[Cc]all (?:set_reminder|cancel_reminder|set_trap|cancel_trap|remember|forget|bring_back)\b/.test(l)).map((l) => `${f}: ${l.slice(0, 120)}`));
  assert.deepEqual(names, []);
});

test('MEM-6: "done" waits for the disk with every joined tool as with the tools it stands for', () => {
  const names = (joined: readonly Joined[]): string[] => handTools(['👍'], { ...O, joined }).map((t) => t.name);
  const was = names([]);
  for (const j of JOINED) assert.equal(KEEPS.test(j), was.filter((n) => !names([j]).includes(n)).some((n) => KEEPS.test(n)), j);
});
