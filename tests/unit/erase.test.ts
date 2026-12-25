// "Erase it for good" (run 39, 25 Dec 2026): the plan was still stored after the erase and came back at "is every copy gone?".
// Real App and Store; the model's side is scripted with exactly the calls and lines of that run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { POKE_ON, type Feel } from '../../src/feel.js';
import { asksToBringBack, erasesFor } from '../../src/memory.js';
import { Friend } from '../../src/followups.js';
import type { BrainOptions, BrainReply, ChatTurn } from '../../src/types.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-14T18:30:00Z');
const LIVE: Feel = { ...POKE_ON, burstMs: 0, bubbleMs: 0 };
type Step = (call: ToolCall) => Promise<string>;
class FakeHands implements HandsRunner {
  steps: Step[] = [];
  notes: string[] = [];
  async run(_h: ChatTurn[], opts: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
    this.notes.push(opts.note ?? '');
    const step = this.steps.shift() ?? (async () => 'ok');
    await new Promise((r) => setTimeout(r, 1));
    return { text: await step(opts.call), model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
}
async function paired() {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const hands = new FakeHands();
  const channel = new FakeChannel();
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, feel: LIVE, hands, friend: new Friend(store, TZ, () => T0) });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  return { store, brain, hands, channel, app };
}
type Kit = Awaited<ReturnType<typeof paired>>;
let ids = 9000;
/** One turn: he writes `text`; the model calls these tools in order; the own-words check writes `directives`. */
async function turn(k: Kit, text: string, calls: [string, Record<string, unknown>][] = [], directives = '', answer = 'ok'): Promise<string[]> {
  const said: string[] = [];
  if (calls.length > 0) k.brain.script.push(directives);
  k.hands.steps.push(async (call) => {
    for (const [name, args] of calls) said.push(await call(name, args).catch((e: Error) => `refused: ${e.message}`));
    return answer;
  });
  await k.app.enqueue({ ...msg(OWNER, text), messageId: String(++ids) });
  k.brain.script.length = 0;
  return said;
}

const PLAN = "between us, i am thinking of quitting and joining my friend's startup in pune";
const NOTE = "Thinking of quitting and joining a friend's startup in Pune.";
const WORDS = /quit|startup|pune|friend/i;
/** Every text of every table, read straight from the database: nothing of src/erase.ts is used to check it. */
function everywhere(store: Store): string[] {
  const db = (store as unknown as { db: { prepare(q: string): { all(): Record<string, unknown>[] } } }).db;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => String(t.name));
  assert.ok(tables.includes('messages') && tables.includes('kv') && tables.includes('memory'));
  return tables.flatMap((t) => db.prepare(`SELECT * FROM "${t}"`).all().map((r) => `${t}: ${JSON.stringify(r)}`));
}
const traces = (k: Kit) => everywhere(k.store).filter((r) => WORDS.test(r));

/** The chat of run 39 up to the erase: said, forgotten, brought back, asked. */
async function upToErase(k: Kit): Promise<void> {
  await turn(k, PLAN, [['remember', { fact: NOTE, quiet: true }]], `[[REMEMBER ${JSON.stringify({ fact: NOTE, quiet: true })}]]`, 'my lips are sealed\nwhat is the friend actually offering?');
  await turn(k, 'forget that, i should not have said it', [['forget', { n: 1 }]], '[[FORGET {"n":1}]]', "I've forgotten it. If you ever want it back, just ask.");
  await turn(k, 'tell me a bad joke', [], '', 'scarecrow');
  await turn(k, 'ok bring back that thing i told you to forget', [['bring_back', {}]], '[[FORGET {"away":1,"back":true}]]', "it's back: you were thinking of quitting to join a friend's startup in pune");
  await turn(k, 'so what was i planning about my job?', [], '', "you were thinking of quitting and joining a friend's startup in pune\nstill haven't told me what he's actually offering though");
  assert.equal(k.store.facts().length, 1, 'the plan is back in use before the erase');
}

const LINES = '[[FORGET {"lines":"thinking of quitting joining friend\'s startup in pune"}]]';
const ERASE = '[[FORGET {"n":1,"erase":true}]]';

for (const [name, directives, calls] of [
  ['his line first, then the note', `${LINES}\n${ERASE}`, [['erase', { n: 1, known: true }]]],
  ['the note first, then his line', `${ERASE}\n${LINES}`, [['erase', { n: 1, known: true }]]],
  ['as two tool calls', `${LINES}\n${ERASE}`, [['forget', { about: "quitting friend's startup" }], ['erase', { n: 1, known: true }]]],
  ['as two tool calls, the other way round', `${ERASE}\n${LINES}`, [['erase', { n: 1, known: true }], ['forget', { about: "quitting friend's startup" }]]],
  ['only his line is named', LINES, [['erase', {}], ['erase', { n: 1, known: true }]]],
  ['only "forget" is written for the note', `[[FORGET {"n":1}]]\n${LINES}`, [['forget', { n: 1 }]]],
] as [string, string, [string, Record<string, unknown>][]][]) {
  test(`ERASE-1 (${name}): "now erase it for good" leaves no word of the plan in any table, and a question brings nothing back`, async () => {
    const k = await paired();
    await upToErase(k);
    await turn(k, 'now erase it for good', calls, directives, "I've erased it from my memory for good.");
    assert.deepEqual(traces(k), []);
    assert.equal(k.store.awayFacts().length, 0);
    // The very call of run 39.
    const [answer] = await turn(k, 'is every copy gone?', [['bring_back', {}]], '[[FORGET {"away":1,"back":true}]]', 'older backups on your pc may still have it');
    assert.match(answer!, /Nothing was brought back|Nothing is put away/);
    assert.equal(k.store.facts().length, 0);
    assert.deepEqual(traces(k), []);
  });
}

test('ERASE-2: the plan put away, erased without being brought back first, is gone from every table too, with his sentence put away beside it', async () => {
  const k = await paired();
  await turn(k, PLAN, [['remember', { fact: NOTE, quiet: true }]], `[[REMEMBER ${JSON.stringify({ fact: NOTE, quiet: true })}]]`, 'bold');
  await turn(k, 'forget that, i should not have said it', [['forget', { n: 1 }]], `${LINES}\n[[FORGET {"n":1}]]`, 'gone');
  await turn(k, 'erase what i told you to forget, for good', [['erase', {}]], '[[FORGET {"away":1,"erase":true}]]', 'erased');
  assert.deepEqual(traces(k), []);
});

test('ERASE-3: another matter he had put away stays put away, and is neither erased nor brought back', async () => {
  const k = await paired();
  await turn(k, 'my cousin Jaspreet owes me 40,000 and keeps dodging my calls', [['remember', { fact: 'x' }]], '[[REMEMBER {"fact":"Cousin Jaspreet owes 40,000.","quiet":true}]]');
  await turn(k, 'forget that', [['forget', { n: 1 }]], '[[FORGET {"n":1}]]', 'gone');
  await turn(k, PLAN, [['remember', { fact: NOTE, quiet: true }]], `[[REMEMBER ${JSON.stringify({ fact: NOTE, quiet: true })}]]`, 'bold');
  await turn(k, 'now erase it for good', [['erase', { n: 1, known: true }]], `${LINES}\n${ERASE}`, 'erased');
  assert.deepEqual(traces(k), []);
  assert.deepEqual(k.store.awayFacts().map((f) => f.fact), ['Cousin Jaspreet owes 40,000.']);
  assert.doesNotMatch(JSON.stringify(k.channel), /Not all of it is gone/);
  await turn(k, 'is every copy gone?', [['bring_back', {}]], '[[FORGET {"away":1,"back":true}]]');
  assert.equal(k.store.facts().length, 0);
  await turn(k, 'bring back the thing about my cousin', [['bring_back', {}]], '[[FORGET {"away":1,"back":true}]]');
  assert.deepEqual(k.store.facts().map((f) => f.fact), ['Cousin Jaspreet owes 40,000.']);
});

test('ERASE-4: a follow-up, a kept question and an open question about the plan go with it; a note from the same sentence stays without the sentence', async () => {
  const k = await paired();
  const both = "i am quitting to join my friend's startup in pune, and my flat number is B-204";
  await turn(k, both, [['remember', { fact: 'x' }]], `[[REMEMBER {"fact":"Quitting to join a friend's startup in Pune.","quiet":true}]]\n[[REMEMBER {"fact":"Flat number is B-204.","quiet":true}]]`);
  assert.equal(k.store.facts().length, 2);
  k.store.addFollowup(new Date(T0.getTime() + 86_400_000), "how did the talk about your friend's startup in pune go?", T0);
  const old = k.store.addFollowup(new Date(T0.getTime() - 86_400_000), "still quitting for the startup in pune?", T0);
  k.store.setFollowupStatus(old, 'dropped', T0);
  k.store.setKv('open_loop', JSON.stringify({ text: "should i quit and join my friend's startup in pune", at: T0.toISOString(), offered: false }));
  k.store.setKv('choices', JSON.stringify([{ token: 'a', question: "quitting for the friend's startup in pune?", options: ['yes', 'no'] }, { token: 'b', question: 'tea or coffee?', options: ['tea', 'coffee'] }]));
  await turn(k, 'erase the startup thing for good', [['erase', { n: 1, known: true }]], ERASE, 'erased');
  assert.deepEqual(traces(k), []);
  assert.deepEqual(k.store.facts().map((f) => f.fact), ['Flat number is B-204.']);
  assert.match(k.store.getKv('choices') ?? '', /tea or coffee/);
});

test('ERASE-5: what the erase cannot take away (a reminder he set) is told to him by the app, and the model is told not to say it is gone', async () => {
  const k = await paired();
  await upToErase(k);
  k.store.addJob(new Date(T0.getTime() + 3_600_000), 'none', "call my friend about quitting and the startup in pune", false);
  const [told] = await turn(k, 'now erase it for good', [['erase', { n: 1, known: true }]], ERASE, 'done, erased');
  assert.match(told!, /do not say that it is erased or gone/);
  assert.match(JSON.stringify(k.channel), /Not all of it is gone\..*a reminder/);
});

test('ERASE-6: an erase that fails on disk changes nothing, and the app says that he still has it', async () => {
  const k = await paired();
  await upToErase(k);
  const before = traces(k).filter((r) => r.startsWith('memory')).length;
  k.store.deleteRow = () => {
    throw new Error('disk full');
  };
  await turn(k, 'now erase it for good', [['erase', { n: 1, known: true }]], ERASE, 'done, erased');
  assert.equal(traces(k).filter((r) => r.startsWith('memory')).length, before);
  assert.equal(k.store.getKv('erased_for_good'), undefined);
  assert.match(JSON.stringify(k.channel), /That is not erased/);
});

test('ERASE-7: a reply that says "erased" while nothing was erased is corrected by the app', async () => {
  const k = await paired();
  await upToErase(k);
  await turn(k, 'now erase it for good', [], '', "I've erased it for good.");
  assert.equal(k.store.facts().length, 1);
  assert.match(JSON.stringify(k.channel), /Nothing was erased just now/);
});

test('ERASE-8: a like note with another value is not erased, and he is told of it', async () => {
  const k = await paired();
  k.store.addFact('Passport expires in March 2027.', T0, 'my passport expires in march 2027');
  k.store.addFact('Passport expires in May 2027.', T0, "that's wrong, it's may 2027");
  await turn(k, 'erase the march one for good', [['erase', { n: 1, known: true }]], ERASE, 'erased');
  assert.deepEqual(k.store.facts().map((f) => f.fact), ['Passport expires in May 2027.']);
  assert.match(JSON.stringify(k.channel), /Not all of it is gone\..*a note about you/);
});

test('ERASE-9: an answer still being written beside the erase does not bring the plan back into the chat', async () => {
  const k = await paired();
  await upToErase(k);
  await turn(k, 'now erase it for good', [['erase', { n: 1, known: true }]], `${LINES}\n${ERASE}`, 'erased');
  k.store.addMessage('telegram', { role: 'assistant', text: "so about quitting for your friend's startup in pune" }, T0);
  await turn(k, 'ok');
  assert.deepEqual(traces(k), []);
});

test('ERASE-10: an erase that is not on the disk in time is not called erased', async () => {
  const k = await paired();
  await upToErase(k);
  k.store.saved = () => Promise.resolve(false);
  const [told] = await turn(k, 'now erase it for good', [['erase', { n: 1, known: true }]], ERASE, 'done, erased');
  assert.match(told!, /do not say that it is erased or gone/);
  assert.doesNotMatch(told!, /Erased for good/);
  assert.match(JSON.stringify(k.channel), /The erase is not finished yet/);
});

test('ERASE-11: the tables of the restart work are erased too, and a message still being answered keeps its row', async () => {
  const k = await paired();
  await upToErase(k);
  const db = (k.store as unknown as { db: { exec(q: string): void; prepare(q: string): { all(): Record<string, unknown>[] } } }).db;
  db.exec(`CREATE TABLE work (id INTEGER PRIMARY KEY, message TEXT NOT NULL, raw TEXT, status TEXT NOT NULL, steps TEXT, out TEXT);
    CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, done TEXT NOT NULL, next TEXT NOT NULL, status TEXT NOT NULL)`);
  db.exec(`INSERT INTO work VALUES (1, '{"text":"thinking of quitting and joining my friends startup in pune"}', NULL, 'done', NULL, '["quitting for the startup in pune, bold"]'),
    (2, '{"text":"now erase it for good"}', NULL, 'open', '["quitting for the friend startup in pune"]', NULL), (3, '{"text":"tea?"}', NULL, 'done', NULL, 'sure');
    INSERT INTO tasks VALUES (1, 'quitting for the startup in pune', 'asked', 'ask again', 'open'), (2, 'book the cab', 'asked', 'wait', 'open')`);
  await turn(k, 'now erase it for good', [['erase', { n: 1, known: true }]], ERASE, 'erased');
  assert.deepEqual(traces(k), []);
  assert.deepEqual(db.prepare('SELECT id, message FROM work').all().map((r) => [r.id, r.message]), [[1, '{}'], [2, '{"text":"now erase it for good"}'], [3, '{"text":"tea?"}']]);
  assert.deepEqual(db.prepare('SELECT title FROM tasks').all().map((r) => r.title), ['book the cab']);
  assert.doesNotMatch(JSON.stringify(k.channel), /Not all of it is gone/);
});

test('BACK-1: only a message of his that asks for it brings something back', () => {
  for (const yes of ['ok bring back that thing i told you to forget', 'bring that back', 'bring it back', 'can you bring it back?', 'i want it back', 'woh wapas yaad rakh', 'remember that again', 'undo that forget', 'actually no. bring it back', 'us baat ko wapas la', '\u0935\u094b \u0935\u093e\u092a\u0938 \u0932\u093e\u0913'])
    assert.equal(asksToBringBack(yes), true, yes);
  for (const no of ['is every copy gone?', 'what was i planning about my job?', 'did you bring it back?', "don't bring it back", 'can it be brought back?', 'can i get it back later?', 'how would you bring it back', 'ok', 'now erase it for good', 'never bring that back', undefined])
    assert.equal(asksToBringBack(no), false, String(no));
});

test('BACK-2: "erase it for good" and "forget it" are told apart by his words', () => {
  for (const t of ['now erase it for good', 'delete that permanently', 'forget it for good', 'isko hamesha ke liye mita do']) assert.equal(erasesFor(t), 'all', t);
  for (const t of ['forget that, i should not have said it', "don't forget the milk", 'woh baat bhool ja']) assert.equal(erasesFor(t), 'none', t);
  assert.equal(erasesFor('forget the offsite, and erase the job thing for good'), 'some');
});
