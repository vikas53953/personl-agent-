// "Erase it for good" (run 39, 25 Dec 2026): the plan was still stored after the erase and came back at "is every copy gone?".
// Real App and Store; the model's side is scripted with exactly the calls and lines of that run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
async function paired(store = new Store(':memory:')) {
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
const plainTurn = (k: Kit, text: string) => turn(k, text);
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
  assert.doesNotMatch(JSON.stringify(k.channel), /aybe not all of it is gone/);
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
  assert.match(JSON.stringify(k.channel), /aybe not all of it is gone\..*a reminder/);
});

test('ERASE-6: an erase that fails on disk changes nothing, and the app says that he still has it', async () => {
  const k = await paired();
  await upToErase(k);
  const before = traces(k).filter((r) => r.startsWith('memory')).length;
  // The last step of it, so that everything before it has to be taken back.
  k.store.eraseSideTexts = () => {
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
  assert.match(JSON.stringify(k.channel), /aybe not all of it is gone\..*a note about you/);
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
  // The real tables of src/store.ts; numbers from 901 on, beside the rows the app itself writes for his messages.
  db.exec(`INSERT INTO work (channel, taken_at, id, message, raw, status, steps, out) VALUES ('telegram', '2026-12-25T00:00:00.000Z', 901, '{"text":"thinking of quitting and joining my friends startup in pune"}', NULL, 'done', NULL, '["quitting for the startup in pune, bold"]'),
    ('telegram', '2026-12-25T00:00:00.000Z', 902, '{"text":"now erase it for good"}', NULL, 'open', '["quitting for the friend startup in pune"]', NULL), ('telegram', '2026-12-25T00:00:00.000Z', 903, '{"text":"tea?"}', NULL, 'done', NULL, 'sure');
    INSERT INTO tasks (title, done, next, status, created, updated) VALUES ('quitting for the startup in pune', 'asked', 'ask again', 'open', '2026-12-25T00:00:00.000Z', '2026-12-25T00:00:00.000Z'), ('book the cab', 'asked', 'wait', 'open', '2026-12-25T00:00:00.000Z', '2026-12-25T00:00:00.000Z')`);
  await turn(k, 'now erase it for good', [['erase', { n: 1, known: true }]], ERASE, 'erased');
  assert.deepEqual(traces(k), []);
  assert.deepEqual(db.prepare('SELECT id, message FROM work WHERE id > 900 AND id < 904').all().map((r) => [r.id, r.message]), [[901, '{}'], [902, '{"text":"now erase it for good"}'], [903, '{"text":"tea?"}']]);
  assert.deepEqual(db.prepare('SELECT title FROM tasks').all().map((r) => r.title), ['book the cab']);
  assert.doesNotMatch(JSON.stringify(k.channel), /aybe not all of it is gone/);
});

// ---- What a fresh reviewer broke (25 Dec 2026). -----------------------------------------------------------------------

const noted = (k: Kit, fact: string, said?: string) => k.store.addFact(fact, T0, said);
const wrote = (k: Kit, text: string) => k.store.addMessage('telegram', { role: 'user', text }, T0);
const inUse = (k: Kit) => k.store.facts().map((f) => f.fact);
const chatHas = (k: Kit, text: string) => everywhere(k.store).some((r) => r.startsWith('messages') && r.includes(text));
const erase1 = [['erase', { n: 1, known: true }]] as [string, Record<string, unknown>][];
const shown = (k: Kit) => JSON.stringify(k.channel);

for (const [a, b, ask] of [
  ['Loan of 40 lakh from HDFC.', 'Loan of 15 lakh from HDFC.', 'erase the 40 lakh loan for good'],
  ['Lent Rohan money for bike repair.', 'Lent Priya money for bike repair.', 'erase the rohan thing for good'],
] as const)
  test(`REV-1: "${a}" erased, "${b}" stays and he is told of it`, async () => {
    const k = await paired();
    noted(k, a);
    noted(k, b);
    await turn(k, ask, erase1, ERASE, 'erased');
    assert.deepEqual(inUse(k), [b]);
    assert.match(shown(k), /aybe not all of it is gone.*a note about you/);
  });

test('REV-2: one sentence, two matters: erasing the one by its words leaves the note of the other', async () => {
  const k = await paired();
  const line = 'i am thinking of quitting my job, and my flat number is B-204';
  await turn(k, line, [['remember', { fact: 'x' }]], '[[REMEMBER {"fact":"Flat number is B-204.","quiet":true}]]');
  await turn(k, 'erase what i said about quitting for good', [['erase', {}], ['erase', { n: 1, known: true }]], '[[FORGET {"lines":"thinking quitting job"}]]', 'erased');
  assert.deepEqual(inUse(k), ['Flat number is B-204.']);
  assert.deepEqual(everywhere(k.store).filter((r) => /quit/i.test(r)), []);
});

test('REV-3: two put-away secrets are two matters; the copies of the erased one are found by its own words', async () => {
  const k = await paired();
  const secret = async (line: string, words: string) => {
    await plainTurn(k, line);
    await turn(k, 'forget that', [['forget', { about: words }]], `[[FORGET {"lines":${JSON.stringify(words)}}]]`);
  };
  await secret('my atm pin is 4417', 'atm pin 4417');
  await secret('my locker password is mango tree', 'locker password mango tree');
  assert.equal(k.store.awayFacts().length, 2);
  await turn(k, 'erase the locker one for good', [['erase', {}]], '[[FORGET {"away":2,"erase":true}]]', 'erased');
  assert.equal(k.store.awayFacts().length, 1);
  assert.ok(chatHas(k, '4417'));
  assert.ok(!chatHas(k, 'mango'));
});

test('REV-4: a line or a follow-up that only shares words with a short note is not deleted', async () => {
  const k = await paired();
  noted(k, 'Wife is Priya.', 'priya is my wife');
  for (const l of ['priya is my wife', "my wife priya's birthday is june 4", 'priya my wife is allergic to nuts']) wrote(k, l);
  await turn(k, 'erase that note for good', erase1, ERASE, 'erased');
  assert.ok(chatHas(k, 'june 4') && chatHas(k, 'allergic'));
  assert.ok(!chatHas(k, 'priya is my wife'));
  assert.match(shown(k), /aybe not all of it is gone.*a line in our chat/);
  const q = await paired();
  noted(q, 'Doctor said knee surgery is needed in January.');
  q.store.addFollowup(new Date(T0.getTime() + 86_400_000), 'did the doctor give your kid the january flu shot?', T0);
  await turn(q, 'erase the knee thing for good', erase1, ERASE, 'erased');
  assert.equal(q.store.pendingFollowups().length, 1);
});

test('REV-5: filler words are no part of a matter', async () => {
  const k = await paired();
  noted(k, 'In cancer therapy.');
  wrote(k, 'what can the doctor do');
  wrote(k, 'can the plumber come');
  await turn(k, 'erase it for good', erase1, ERASE, 'erased');
  assert.ok(chatHas(k, 'what can the doctor do') && chatHas(k, 'can the plumber come'));
  assert.doesNotMatch(shown(k), /aybe not all of it is gone/);
});

for (const t of ['remove milk from my list, and stop remembering where my sister lives', 'delete the 5pm reminder. and my sister is not in pune anymore', 'forget that, i should not have said it', 'delete that', 'remove that', 'remove it please', 'clear that', 'bhool ja, mita do'])
  test(`REV-6: "${t}" only puts the note away`, async () => {
    const k = await paired();
    noted(k, 'Sister lives in Pune.', 'my sister lives in pune');
    await turn(k, t, [['forget', { n: 1 }]], '[[FORGET {"n":1}]]');
    assert.deepEqual(k.store.awayFacts().map((f) => f.fact), ['Sister lives in Pune.']);
  });

for (const [t, d] of [
  ['forget that, erase it for good', '[[FORGET {"lines":"sister lives pune"}]]\n[[FORGET {"n":1}]]'],
  ['forget what i said about pune, delete it permanently', '[[FORGET {"n":1}]]'],
  ['forget the offsite, and erase the sister thing for good', '[[FORGET {"lines":"sister lives pune","erase":true}]]\n[[FORGET {"n":1,"erase":true}]]'],
] as const)
  test(`REV-7: "${t}" erases it`, async () => {
    const k = await paired();
    noted(k, 'Sister lives in Pune.', 'my sister lives in pune');
    wrote(k, 'my sister lives in pune');
    await turn(k, t, [['erase', { n: 1, known: true }]], d, 'erased');
    assert.equal(k.store.facts().length + k.store.awayFacts().length, 0);
    assert.deepEqual(everywhere(k.store).filter((r) => /sister/i.test(r)), []);
  });

test('REV-8: a one-word matter and a Hindi one are looked for as well', async () => {
  const k = await paired();
  noted(k, 'Is bipolar.');
  wrote(k, 'being bipolar is hard');
  await turn(k, 'erase it for good', erase1, ERASE, 'erased');
  assert.match(shown(k), /aybe not all of it is gone.*a line in our chat/);
  const h = await paired();
  noted(h, '\u092c\u0939\u0928 \u092a\u0941\u0923\u0947 \u092e\u0947\u0902 \u0930\u0939\u0924\u0940 \u0939\u0948\u0964');
  wrote(h, '\u092c\u0939\u0928 \u092a\u0941\u0923\u0947 \u0938\u0947 \u0906 \u0930\u0939\u0940 \u0939\u0948');
  await turn(h, 'erase it for good', erase1, ERASE, 'erased');
  assert.match(shown(h), /aybe not all of it is gone.*a line in our chat/);
});

test('REV-10: a picture or a reminder removed is not taken for an erase from memory', async () => {
  const k = await paired();
  await turn(k, 'remove this from my photo permanently, the red car', [], '', 'the car is gone from the photo');
  await turn(k, 'delete that reminder', [], '', 'deleted');
  assert.doesNotMatch(shown(k), /Nothing was erased just now/);
  await turn(k, 'erase it for good', [], '', 'removed, no trace left');
  assert.match(shown(k), /Nothing was erased just now/);
});

test('REV-11: when the check itself cannot run he gets one line that says so', async () => {
  const k = await paired();
  await upToErase(k);
  k.store.everyText = () => {
    throw new Error('busy');
  };
  await turn(k, 'now erase it for good', erase1, ERASE, 'erased');
  assert.match(shown(k), /could not check for other copies/);
  assert.doesNotMatch(shown(k), /That is not erased/);
});

test('REV-9: more ways to ask for it back, and more that are no ask', () => {
  for (const yes of ['never mind, bring it back', 'can i have it back please', "no don't delete it, bring it back", 'what i told you to forget, bring it back', 'kya tum woh wapas la sakte ho', 'undo', '\u0932\u094c\u091f\u093e \u0926\u094b', 'give that back to me'])
    assert.equal(asksToBringBack(yes), true, yes);
  for (const no of ['i want to know if every copy is gone, check again', 'is every copy gone? get back to me', 'get back to work', 'i need my money, call them again', 'kya woh wapas aa sakta hai?'])
    assert.equal(asksToBringBack(no), false, no);
});

// ---- What a second fresh reviewer broke: the note in other words, two notes, other answers. ------------------------------

const NOTES: string[][] = [
  [],
  [NOTE],
  ["Considering leaving his job to join a friend's startup in Pune."],
  ['Wants to quit his job.'],
  ["Planning to resign and work at a friend's new company in Pune."],
  ['Mulling a startup move to Pune.'],
  ['Considering leaving his job.', 'Friend has a startup in Pune.'],
  ['Wants to quit.', "Might move to Pune to join friend's startup."],
];
const ANSWERS = [
  "you were thinking of quitting and joining a friend's startup in pune\nstill haven't told me what he's actually offering though",
  'quit, basically. then pune',
  'you said you might resign and go work with your friend',
  'a jump to pune. risky, but bold',
];
const ORDERS: [string, (n: number) => string][] = [
  ['notes', (n) => Array.from({ length: n }, (_, i) => `[[FORGET {"n":${i + 1},"erase":true}]]`).join('\n') || LINES],
  ['line, notes', (n) => [LINES, ...Array.from({ length: n }, (_, i) => `[[FORGET {"n":${i + 1},"erase":true}]]`)].join('\n')],
  ['first note, line', (n) => (n > 0 ? `${ERASE}\n${LINES}` : LINES)],
  ['first note', (n) => (n > 0 ? ERASE : LINES)],
  ['line', () => LINES],
  ['plain forget', (n) => (n > 0 ? '[[FORGET {"n":1}]]' : LINES)],
];

test('MAIN: however the plan was noted, answered and erased, no word of it is left; where a note cannot be told to be about it, he is told', async () => {
  const wrong: string[] = [];
  let told = 0;
  let runs = 0;
  for (const notes of NOTES)
    for (const answer of ANSWERS)
      for (const [order, directives] of ORDERS)
        for (const forgot of [true, false]) {
          const k = await paired();
          const label = `${JSON.stringify(notes)} / ${answer.slice(0, 25)} / ${order} / ${forgot ? 'forgotten first' : 'never forgotten'}`;
          await turn(k, PLAN, notes.length > 0 ? [['remember', { fact: 'x', quiet: true }]] : [], notes.map((fact) => `[[REMEMBER ${JSON.stringify({ fact, quiet: true })}]]`).join('\n'), `my lips are sealed\n${answer}`);
          if (forgot) {
            await turn(k, 'forget that, i should not have said it', [['forget', { about: 'quitting' }]], notes.map((_, i) => `[[FORGET {"n":${i + 1}}]]`).join('\n') || LINES, 'forgotten');
            await turn(k, 'tell me a bad joke', [], '', 'scarecrow');
            await turn(k, 'ok bring back that thing i told you to forget', [['bring_back', {}]], (notes.length > 0 ? notes : ['x']).map((_, i) => `[[FORGET {"away":${i + 1},"back":true}]]`).join('\n'), `it's back: ${answer}`);
          }
          await turn(k, 'so what was i planning about my job?', [], '', answer);
          // Without a note, the line that came back is an entry in use, or only a line of the chat.
          await turn(k, 'now erase it for good', [['erase', {}], ['forget', { about: 'quitting' }]], directives(k.store.facts().length), "done. the quitting plan is wiped");
          await turn(k, 'is every copy gone?', [['bring_back', {}]], '[[FORGET {"away":1,"back":true}]]', 'every one i hold, yes');
          runs++;
          const left = traces(k);
          const warned = /aybe not all of it is gone|not erased yet/.test(shown(k));
          if (warned) told++;
          if (left.length > 0 ? !warned : warned) wrong.push(`${label}${warned ? ' (told, nothing left)' : ''}: ${left.join(' | ').slice(0, 300)}`);
        }
  assert.deepEqual(wrong, [], `${wrong.length} of ${runs}`);
  assert.ok(told <= runs * 0.05, `he was told that something is left in ${told} of ${runs}`);
});

test('REV2-3: lines of his that only share words with it stay, and he is asked which one when several fit', async () => {
  const k = await paired();
  wrote(k, "my friend's flat in pune has a leak");
  wrote(k, 'joining a gym in pune next week');
  await turn(k, PLAN, [['remember', { fact: 'x', quiet: true }]], `[[REMEMBER ${JSON.stringify({ fact: NOTE, quiet: true })}]]`, 'bold');
  await turn(k, 'forget that', [['forget', { n: 1 }]], '[[FORGET {"n":1}]]', 'ok');
  await turn(k, 'now erase it for good', [['erase', {}]], `${LINES}\n[[FORGET {"away":1,"erase":true}]]`, 'erased');
  assert.ok(chatHas(k, 'has a leak') && chatHas(k, 'joining a gym'));
  assert.equal(k.store.awayFacts().length, 0);
  const q = await paired();
  for (const l of ['my sister is shifting to pune in march', 'sister hates the pune traffic', 'book a pune trip for my sister']) wrote(q, l);
  await turn(q, 'erase what i said about my sister in pune for good', [['forget', { about: 'sister pune' }]], '[[FORGET {"lines":"sister pune","erase":true}]]', 'erased');
  assert.ok(chatHas(q, 'shifting') && chatHas(q, 'traffic') && chatHas(q, 'book a pune trip'));
  assert.match(shown(q), /That is not erased yet/);
});

for (const t of ['forget it but do not erase it for good', 'just forget it, no need to erase it', 'forget that, and remove it from my calendar', "forget that, dont delete it permanently", 'forget that i left delhi for good', 'if i say forget, do you erase it?', 'can you erase it later?', 'did you erase it?', 'remove milk from my list', 'delete that', 'please delete everything i said about pune'])
  test(`REV2-4: "${t}" is no ask to erase`, () => assert.equal(erasesFor(t), 'none'));
for (const t of ['get rid of it for good', 'clear that for good', 'erase that', 'can you erase it for good?', 'delete it permanently', 'please delete everything i said about pune for good'])
  test(`REV2-4: "${t}" is one`, () => assert.equal(erasesFor(t), 'all'));

test('REV2-5: "did you erase it?" after a real erase gets no line of the app', async () => {
  const k = await paired();
  await upToErase(k);
  await turn(k, 'now erase it for good', erase1, ERASE, 'erased');
  await turn(k, 'did you erase it?', [], '', "yes, it's gone for good");
  await turn(k, 'erase it for good', [], '', "it's gone for good");
  assert.doesNotMatch(shown(k), /Nothing was erased just now/);
});

test('REV2-7: when his erased message also said something that no note keeps, the model is told to tell him', async () => {
  const k = await paired();
  await plainTurn(k, "i am quitting to join my friend's startup in pune, and my flat number is B-204");
  const [told] = await turn(k, 'erase what i said about the startup for good', [['forget', { about: 'startup' }]], '[[FORGET {"lines":"quitting friend startup pune","erase":true}]]', 'erased');
  assert.match(told!, /also said .*flat number is B-204/);
  assert.deepEqual(traces(k), []);
});

test('REV2-9: more asks to have it back, and more that are none', () => {
  for (const yes of ['do bring it back', 'bring the startup plan back', 'nahi wapas laa do', 'firse yaad rakh lo', 'dobara yaad rakh', 'waapas lao', 'if possible bring it back', 'is it possible to bring it back?', 'actually keep it', 'bring back the thing i said i would never do'])
    assert.equal(asksToBringBack(yes), true, yes);
  for (const no of ['i want that guy to call me back', 'kal wapas jaana hai', 'i need that report back by monday', 'wapas mat lao'])
    assert.equal(asksToBringBack(no), false, no);
});

// ---- What a third fresh reviewer broke: five matters, each with days of other chat around it. -----------------------------

for (const [line, a, b, ask] of [
  ['got a job at google in bangalore with 45 lakh salary', 'Works at Google in Bangalore.', 'Salary is 45 lakh.', 'erase my salary for good'],
  ['my wife priya is pregnant', 'Wife is Priya.', 'Wife is pregnant.', 'erase the pregnancy thing for good'],
  ['i have diabetes plus a penicillin allergy', 'Is allergic to penicillin.', 'Has diabetes.', 'erase the diabetes for good'],
] as const)
  test(`REV3-1: "${ask}" leaves "${a}" from the same sentence, and he is told that a note is left`, async () => {
    const k = await paired();
    wrote(k, line);
    noted(k, a, line);
    noted(k, b, line);
    await turn(k, ask, [['erase', { n: 2, known: true }]], '[[FORGET {"n":2,"erase":true}]]', 'erased');
    assert.deepEqual(inUse(k), [a]);
    assert.match(shown(k), /aybe not all of it is gone.*a note about you/);
  });

test('REV3-2: what he wrote about it in the talk after stays, and he is told', async () => {
  const k = await paired();
  await turn(k, 'rohit owes me 40,000 since diwali', [['remember', { fact: 'x' }]], '[[REMEMBER {"fact":"Rohit owes him 40,000 since Diwali.","quiet":true}]]', 'did he say when?');
  await plainTurn(k, 'rohit said he will pay by march');
  await plainTurn(k, 'the car i want costs 18 lakh');
  await turn(k, 'erase it for good', erase1, ERASE, 'erased');
  assert.ok(chatHas(k, 'pay by march') && chatHas(k, '18 lakh'));
  assert.match(shown(k), /aybe not all of it is gone.*a line in our chat/);
});

test('REV3-3: a check-in planned about it goes, a reminder about it is named', async () => {
  const k = await paired();
  await turn(k, 'they found a lump on my thyroid, biopsy on friday', [['remember', { fact: 'x' }]], '[[REMEMBER {"fact":"Has a thyroid lump; biopsy scheduled for Friday.","quiet":true}]]', 'how are you holding up?');
  k.store.addFollowup(new Date(T0.getTime() + 86_400_000), 'how did the biopsy go?', new Date(Date.now() + 3_600_000));
  k.store.addFollowup(new Date(T0.getTime() + 86_400_000), 'did the parcel come?', new Date(Date.now() + 3_600_000));
  k.store.addJob(new Date(T0.getTime() + 86_400_000), 'none', 'go for the biopsy, fasting', false);
  await turn(k, 'erase that for good', erase1, ERASE, 'erased');
  assert.deepEqual(k.store.pendingFollowups().map((f) => f.text), ['did the parcel come?']);
  assert.match(shown(k), /aybe not all of it is gone.*a reminder/);
});

test('REV3-4: "remove that" about something on the screen gets no line of the app', async () => {
  const k = await paired();
  for (const [t, a] of [['remove that, it sounds rude', 'removed. here is the new one'], ['delete that, too long', 'deleted it. shorter:'], ['can you remove that', 'removed the last line'], ['should i delete it?', 'yes, get it deleted'], ['i want to delete it from instagram', 'it is gone after 30 days'], ['help me remove it', 'the stain should be gone in an hour']] as const) await turn(k, t, [], '', a);
  assert.doesNotMatch(shown(k), /Nothing was erased just now/);
});

test('REV3-5: a note in English of a Hinglish message: the model is not handed the erased message as something to keep', async () => {
  const k = await paired();
  const line = 'yaar naukri chhod raha hoon, aur ghar pe kisi ko nahi bataya';
  await turn(k, line, [['remember', { fact: 'x' }]], '[[REMEMBER {"fact":"Quitting the job, family does not know.","quiet":true}]]');
  const [told] = await turn(k, 'isko hamesha ke liye mita do', erase1, ERASE, 'mita diya');
  assert.doesNotMatch(told!, /also said/);
  assert.ok(!chatHas(k, 'naukri'));
});

// ---- The board's checker, 26 Dec 2026: an erase needs his own ask, whatever the own-words check writes. ------------------

for (const [t, what] of [
  ['forget that', 'away'], ['delete that', 'away'], ['remove that', 'away'], ['remove it please', 'away'], ['clear that', 'away'], ['forget it but do not erase it', 'away'],
  ['is that saved?', 'kept'], ['do not erase it', 'kept'], ['did you erase it?', 'kept'], ['delete the 5pm reminder', 'kept'], ['nice', 'kept'],
  ['erase that', 'gone'], ['erase it for good', 'gone'], ['delete it permanently', 'gone'], ['remove that for good', 'gone'],
] as const)
  for (const tool of ['erase', 'forget'] as const)
    test(`CHECK-1: "${t}" with an erase written for it (${tool} called): ${what}`, async () => {
      const k = await paired();
      await turn(k, 'my sister lives in pune', [['remember', { fact: 'x' }]], '[[REMEMBER {"fact":"Sister lives in Pune.","quiet":true}]]');
      const [told] = await turn(k, t, tool === 'erase' ? erase1 : [['forget', { n: 1 }]], ERASE);
      assert.deepEqual([k.store.facts().length, k.store.awayFacts().length], what === 'kept' ? [1, 0] : what === 'away' ? [0, 1] : [0, 0]);
      if (what === 'away' && tool === 'erase') assert.match(told!, /put away, not erased/);
      assert.equal(chatHas(k, 'my sister lives in pune'), what !== 'gone');
      if (what === 'gone') return;
      await turn(k, 'bring it back', [['bring_back', {}]], '[[FORGET {"away":1,"back":true}]]');
      assert.deepEqual(inUse(k), ['Sister lives in Pune.']);
    });

test('CHECK-1b: what is put away already is not erased without his ask either', async () => {
  const k = await paired();
  noted(k, 'Sister lives in Pune.', 'my sister lives in pune');
  await turn(k, 'forget that', [['forget', { n: 1 }]], '[[FORGET {"n":1}]]');
  await turn(k, 'is that saved?', [['erase', {}], ['forget', { about: 'sister pune' }]], '[[FORGET {"away":1,"erase":true}]]');
  assert.equal(k.store.awayFacts().length, 1);
});

test('CHECK-3: when a second note goes with it, the model is told how many and which', async () => {
  const k = await paired();
  await turn(k, 'my flat is B-204 with rent 40000', [['remember', { fact: 'x' }]], '[[REMEMBER {"fact":"Flat is B-204.","quiet":true}]]\n[[REMEMBER {"fact":"Rent is 40000.","quiet":true}]]');
  const [told] = await turn(k, 'erase it for good', erase1, ERASE, 'both gone');
  assert.equal(k.store.facts().length, 0);
  assert.match(told!, /2 notes, not one.*Flat is B-204\. Rent is 40000\./);
  assert.ok(!everywhere(k.store).some((r) => /B-204|40000/.test(r)));
});

for (const [q, a, what] of [
  ['want it back?', 'yes', 'back'], ['want it back?', 'haan', 'back'], ['done, forgotten. wapas chahiye?', 'haan ji', 'back'], ['want it back?', 'no', 'away'], ['want it back?', 'wapas le aao', 'back'],
  ['want me to erase it for good?', 'yes', 'gone'], ['want me to erase it for good?', 'nah', 'away'], ['want it back, or shall i erase it?', 'yes', 'away'], ['tea?', 'yes', 'away'],
] as const)
  test(`CHECK-4: "${q}" answered "${a}": ${what}`, async () => {
    const k = await paired();
    noted(k, 'Sister lives in Pune.', 'my sister lives in pune');
    await turn(k, 'forget that', [['forget', { n: 1 }]], '[[FORGET {"n":1}]]', q);
    // The own-words check at its worst: it writes the step whatever he said.
    const step = /erase/.test(q) ? 'erase' : 'bring_back';
    await turn(k, a, [[step, {}]], step === 'erase' ? '[[FORGET {"away":1,"erase":true}]]' : '[[FORGET {"away":1,"back":true}]]');
    assert.deepEqual([k.store.facts().length, k.store.awayFacts().length], what === 'back' ? [1, 0] : what === 'away' ? [0, 1] : [0, 0]);
  });

test('CHECK-4b: a yes to "erase it for good?" about something in use never erases another matter he had put away', async () => {
  const k = await paired();
  noted(k, 'Cousin Jaspreet owes 40,000.', 'my cousin jaspreet owes me 40,000');
  await turn(k, 'forget that', [['forget', { n: 1 }]], '[[FORGET {"n":1}]]', 'ok');
  noted(k, 'Sister lives in Pune.', 'my sister lives in pune');
  await turn(k, 'where does my sister live?', [], '', 'pune. want me to erase it for good?');
  await turn(k, 'yes', [['erase', {}]], '[[FORGET {"away":1,"erase":true}]]');
  assert.deepEqual([k.store.facts().length, k.store.awayFacts().length], [1, 1]);
  await turn(k, 'tell me a joke', [], '', 'scarecrow. and that thing you put away, want it back?');
  await turn(k, 'yes', [['bring_back', {}]], '');
  assert.equal(k.store.awayFacts().length, 0);
});

test('FILE: with the file kept by its own thread (JIG-117), the erase is in the file, tables and bytes, when he is told', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'erase-'));
  const path = join(dir, 'agent.sqlite');
  const k = await paired(new Store(path, {}));
  await upToErase(k);
  assert.ok(await k.store.saved(10_000));
  assert.match(readFileSync(path, 'latin1'), /startup in pune/i, 'the plan was in the file before');
  let atAnswer: string | undefined;
  k.brain.script.push(`${LINES}\n${ERASE}`);
  k.hands.steps.push(async (call) => {
    await call('erase', { n: 1, known: true });
    // The answer to the tool is what lets Jigri say that it is erased: the file is read at this very moment.
    atAnswer = readFileSync(path, 'latin1');
    return 'erased';
  });
  await k.app.enqueue({ ...msg(OWNER, 'now erase it for good'), messageId: String(++ids) });
  assert.doesNotMatch(atAnswer!, /quitting|startup|friend's/i);
  k.brain.script.length = 0;
  await turn(k, 'is every copy gone?', [['bring_back', {}]], '[[FORGET {"away":1,"back":true}]]');
  assert.ok(await k.store.saved(10_000));
  k.store.close();
  const file = new Store(path);
  assert.deepEqual(everywhere(file).filter((r) => WORDS.test(r)), []);
  file.close();
  rmSync(dir, { recursive: true, force: true });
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

// ---- 26 Dec 2026, after the long recall run (chat 19) and the checker's small point on 7273361. -------------------------

test('KEEP-1: a message that only asks about a note, or asks to leave it, puts nothing away', async () => {
  for (const t of ['is that saved?', 'did you erase it?', 'do not erase it', "don't delete that", "don't forget that", 'usko mat mitana', 'delete mat karna', 'ok is it gone?'])
    for (const calls of [[['forget', { n: 1 }]], [['forget', { about: 'sister pune' }]], [['remember', { fact: 'x' }]]] as [string, Record<string, unknown>][][]) {
      const k = await paired();
      noted(k, 'Sister lives in Pune.', 'my sister lives in pune');
      await turn(k, t, calls, '[[FORGET {"n":1}]]\n[[FORGET {"lines":"sister lives pune"}]]');
      assert.deepEqual([k.store.facts().length, k.store.awayFacts().length], [1, 0], `${t} (${calls[0]![0]})`);
    }
});

test('KEEP-2: every real ask to forget is still carried out, also one in words the app does not know', async () => {
  for (const t of ['forget that', 'forget it but do not erase it', 'is that saved? forget it', "don't keep that, delete it", 'is it possible to forget that?', 'can you forget that', 'if possible forget what i said', 'please drop that from your memory', 'woh baat bhool ja', 'pretend i never told you', 'scratch that', "don't remember that", 'forget it, do not remind me', 'did i say pune? forget that',
    // The checker, 26 Dec: a question and then an ask in other words; "na" here is "please do".
    'is that saved? scratch that', 'is it stored? i dont want that', 'is that still saved? it should not be', 'did you forget it yet? do it now', 'hata na yaar', 'mita na bhai', 'delete na', 'hata do na'])
    {
      const k = await paired();
      noted(k, 'Sister lives in Pune.', 'my sister lives in pune');
      await turn(k, t, [['forget', { n: 1 }]], '[[FORGET {"n":1}]]');
      assert.deepEqual([k.store.facts().length, k.store.awayFacts().length], [0, 1], t);
    }
});

test('KEEP-3: a correction beside such words still replaces the old value', async () => {
  const k = await paired();
  noted(k, 'Sister lives in Pune.', 'my sister lives in pune');
  await turn(k, 'is that saved? she is in delhi now', [['forget', { n: 1 }], ['remember', { fact: 'x' }]], '[[FORGET {"n":1}]]\n[[REMEMBER {"fact":"Sister lives in Delhi.","quiet":true}]]');
  assert.deepEqual(inUse(k), ['Sister lives in Delhi.']);
});

test('FROM-1: a thing noticed a few lines later is kept beside the line it is from', async () => {
  const k = await paired();
  const line = 'need coffee. btw harleen di lands from vancouver on the 27th so the house will be a zoo';
  await turn(k, line);
  await turn(k, 'fair', [['remember', { fact: 'x' }]], '[[REMEMBER {"fact":"Sister Harleen lands from Vancouver on the 27th.","quiet":true}]]');
  assert.equal(k.store.facts()[0]!.said, line);
});

test('FROM-2: no line of his is guessed at: with two that fit alike, or none, it stays as it was', async () => {
  const k = await paired();
  await turn(k, 'harleen di lands from vancouver on the 27th');
  await turn(k, 'arre harleen lands from vancouver 27th na');
  await turn(k, 'fair', [['remember', { fact: 'x' }]], '[[REMEMBER {"fact":"Harleen lands from Vancouver on the 27th.","quiet":true}]]');
  assert.equal(k.store.facts()[0]!.said, 'fair');
  await turn(k, 'yes remember that', [['remember', { fact: 'y' }]], '[[REMEMBER {"fact":"Likes filter coffee."}]]');
  assert.equal(k.store.facts()[1]!.said, 'yes remember that');
});

test('ERASE-Q: his bare question about it is no copy left; one that says the matter is told (real Telegram, 26 Dec)', async () => {
  const NOTED = 'Car service is due on 14 March 2027.';
  for (const [question, told] of [
    ['when is my car service due?', false],
    ['so what all is due on 14 march?', false],
    ['is my car service due before the trip?', true],
    ['what if the car service on 14 march slips?', true],
  ] as const) {
    const k = await paired();
    await turn(k, 'remember that my car service is due on 14 march', [['remember', { fact: NOTED }]], `[[REMEMBER ${JSON.stringify({ fact: NOTED })}]]`, 'noted, 14 march');
    await turn(k, question, [], '', 'hmm');
    const [said] = await turn(k, 'erase the car service thing for good', [['erase', { n: 1, known: true }]], '[[FORGET {"n":1,"erase":true}]]', 'erased');
    assert.equal(k.store.facts().length, 0);
    assert.equal(k.channel.sent.some((m) => /much like it is still in/.test(m.text)) || /much like it/.test(said ?? ''), told, question);
  }
});

test('ERASE-O: his earlier orders about it are no copy left and name it no more; an order that tells something new is told (real Telegram, 26 Dec)', async () => {
  const NOTED = 'Car service is due on 14 March 2027.';
  for (const [order, told] of [
    ['forget the car service thing', false],
    ['forget the car thing, rohit takes it in april', true],
  ] as const) {
    const k = await paired();
    await turn(k, 'remember that my car service is due on 14 march', [['remember', { fact: NOTED }]], `[[REMEMBER ${JSON.stringify({ fact: NOTED })}]]`, 'noted, 14 march');
    await turn(k, 'when is my car service due?', [], '', '14 march 2027');
    // His order can stand further off than the talk itself (live, 26 Dec: 49 lines on).
    if (!told) for (let i = 0; i < 45; i++) k.store.addMessage('telegram', { role: 'user', text: `filler number ${i}` }, T0);
    await turn(k, order, [['forget', { n: 1 }]], '[[FORGET {"n":1}]]', 'forgotten');
    await turn(k, 'bring back that car thing i told you to forget', [['bring_back', {}]], '[[FORGET {"away":1,"back":true}]]', "it's back");
    const [said] = await turn(k, 'erase it for good', [['erase', { n: 1, known: true }]], '[[FORGET {"n":1,"erase":true}]]', 'erased');
    assert.equal(k.store.facts().length, 0);
    assert.equal(/much like it/.test(said ?? ''), told, `${order}: ${said}`);
    const left = everywhere(k.store).filter((r) => /^messages/.test(r) && /\bcar\b/.test(r));
    assert.deepEqual(left.filter((r) => /bring back/.test(r)), []);
    assert.equal(left.some((r) => /rohit/.test(r)), told);
  }
});

test('ERASE-P: old and long answers that only share words with the matter stay, at a forget and at an erase (real erase, 26 Dec)', async () => {
  const k = await paired();
  const old = (role: 'user' | 'assistant', text: string) => k.store.addMessage('telegram', { role, text }, new Date(T0.getTime() - 9 * 86_400_000));
  const LONG = `Here is the service desk plan.\n${'- the desk opens at nine and the team answers calls\n'.repeat(12)}- the contract runs to March 2027.\n${'- one more point about the rota\n'.repeat(6)}- invoices are due monthly, and a card is needed at the gate.`;
  const STAY = [LONG, 'remember, the change is due on 14 march at 9', "the customer service team is back, i'll remember that", 'your passport runs out in march 2027'];
  old('user', 'which service do i need for the card in march?');
  for (const t of STAY) old('assistant', t);
  await turn(k, 'remember that my car service is due on 14 march', [['remember', { fact: 'Car service is due on 14 March 2027.' }]], '[[REMEMBER {"fact":"Car service is due on 14 March 2027."}]]', 'noted, 14 march');
  await turn(k, 'summarise the desk page', [], '', LONG.replace('Here', 'Again, here'));
  await turn(k, 'when is my car service due?', [], '', '14 march 2027');
  await turn(k, 'forget the car service thing', [['forget', { n: 1 }]], '[[FORGET {"n":1}]]', 'forgotten');
  const seen = () => k.store.visibleRows().map((r) => r.text);
  for (const t of [...STAY, LONG.replace('Here', 'Again, here')]) assert.ok(seen().includes(t), `put away at the forget: ${t.slice(0, 60)}`);
  assert.ok(!seen().includes('14 march 2027'));
  await turn(k, 'bring back that car thing i told you to forget', [['bring_back', {}]], '[[FORGET {"away":1,"back":true}]]', "it's back");
  const [said] = await turn(k, 'erase it for good', [['erase', { n: 1, known: true }]], '[[FORGET {"n":1,"erase":true}]]', 'erased');
  const rows = everywhere(k.store).filter((r) => r.startsWith('messages')).join('\n');
  for (const t of [...STAY, LONG.replace('Here', 'Again, here')]) assert.ok(rows.includes(JSON.stringify(t).slice(1, -1)), `erased: ${t.slice(0, 60)}`);
  assert.doesNotMatch(rows, /noted, 14 march|"14 march 2027"/);
  assert.doesNotMatch(said ?? '', /much like it/);
});

test('ERASE-R: in the talk, an answer that shares only the date with it stays at an erase; one on its own words goes (the checker, 26 Dec)', async () => {
  const k = await paired();
  await turn(k, 'remember that my car service is due on 14 march', [['remember', { fact: 'Car service is due on 14 March 2027.' }]], '[[REMEMBER {"fact":"Car service is due on 14 March 2027."}]]', 'noted, 14 march');
  await turn(k, 'when is the match in delhi?', [], '', '14 march, 7 pm');
  await turn(k, 'what is on my list?', [], '', '1. pay rent, 1 march');
  await turn(k, 'chai?', [], '', 'yes, and book that car in');
  await turn(k, 'when is my car service due?', [], '', '14 march 2027');
  await turn(k, 'erase the car service thing for good', [['erase', { n: 1, known: true }]], '[[FORGET {"n":1,"erase":true}]]', 'erased');
  const rows = everywhere(k.store).filter((r) => r.startsWith('messages')).join('\n');
  assert.match(rows, /14 march, 7 pm/);
  assert.match(rows, /1\. pay rent, 1 march/);
  assert.doesNotMatch(rows, /noted, 14 march|"14 march 2027"|book that car/);
});

for (const t of ['erase the locker code for good', 'delete my door code permanently']) test(`CODE: "${t}" is an ask to erase`, () => assert.equal(erasesFor(t), 'all'));
for (const t of ['erase the code you wrote', 'delete that code for good']) test(`CODE: "${t}" is none`, () => assert.equal(erasesFor(t), 'none'));

// ---- 26 Dec 2026, after the long recall run (chat 19) and the checker's small point on 7273361. -------------------------

test('KEEP-1: a message that only asks about a note, or asks to leave it, puts nothing away', async () => {
  for (const t of ['is that saved?', 'did you erase it?', 'do not erase it', "don't delete that", "don't forget that", 'usko mat mitana', 'delete mat karna', 'ok is it gone?'])
    for (const calls of [[['forget', { n: 1 }]], [['forget', { about: 'sister pune' }]], [['remember', { fact: 'x' }]]] as [string, Record<string, unknown>][][]) {
      const k = await paired();
      noted(k, 'Sister lives in Pune.', 'my sister lives in pune');
      await turn(k, t, calls, '[[FORGET {"n":1}]]\n[[FORGET {"lines":"sister lives pune"}]]');
      assert.deepEqual([k.store.facts().length, k.store.awayFacts().length], [1, 0], `${t} (${calls[0]![0]})`);
    }
});

test('KEEP-2: every real ask to forget is still carried out, also one in words the app does not know', async () => {
  for (const t of ['forget that', 'forget it but do not erase it', 'is that saved? forget it', "don't keep that, delete it", 'is it possible to forget that?', 'can you forget that', 'if possible forget what i said', 'please drop that from your memory', 'woh baat bhool ja', 'pretend i never told you', 'scratch that', "don't remember that", 'forget it, do not remind me', 'did i say pune? forget that',
    // The checker, 26 Dec: a question and then an ask in other words; "na" here is "please do".
    'is that saved? scratch that', 'is it stored? i dont want that', 'is that still saved? it should not be', 'did you forget it yet? do it now', 'hata na yaar', 'mita na bhai', 'delete na', 'hata do na'])
    {
      const k = await paired();
      noted(k, 'Sister lives in Pune.', 'my sister lives in pune');
      await turn(k, t, [['forget', { n: 1 }]], '[[FORGET {"n":1}]]');
      assert.deepEqual([k.store.facts().length, k.store.awayFacts().length], [0, 1], t);
    }
});

test('KEEP-3: a correction beside such words still replaces the old value', async () => {
  const k = await paired();
  noted(k, 'Sister lives in Pune.', 'my sister lives in pune');
  await turn(k, 'is that saved? she is in delhi now', [['forget', { n: 1 }], ['remember', { fact: 'x' }]], '[[FORGET {"n":1}]]\n[[REMEMBER {"fact":"Sister lives in Delhi.","quiet":true}]]');
  assert.deepEqual(inUse(k), ['Sister lives in Delhi.']);
});

test('FROM-1: a thing noticed a few lines later is kept beside the line it is from', async () => {
  const k = await paired();
  const line = 'need coffee. btw harleen di lands from vancouver on the 27th so the house will be a zoo';
  await turn(k, line);
  await turn(k, 'fair', [['remember', { fact: 'x' }]], '[[REMEMBER {"fact":"Sister Harleen lands from Vancouver on the 27th.","quiet":true}]]');
  assert.equal(k.store.facts()[0]!.said, line);
});

test('FROM-2: no line of his is guessed at: with two that fit alike, or none, it stays as it was', async () => {
  const k = await paired();
  await turn(k, 'harleen di lands from vancouver on the 27th');
  await turn(k, 'arre harleen lands from vancouver 27th na');
  await turn(k, 'fair', [['remember', { fact: 'x' }]], '[[REMEMBER {"fact":"Harleen lands from Vancouver on the 27th.","quiet":true}]]');
  assert.equal(k.store.facts()[0]!.said, 'fair');
  await turn(k, 'yes remember that', [['remember', { fact: 'y' }]], '[[REMEMBER {"fact":"Likes filter coffee."}]]');
  assert.equal(k.store.facts()[1]!.said, 'yes remember that');
});

// ---- 28 Dec 2026, real Telegram: four old answers of Jigri's went with a line of his that also held a side question. --------

const RITU = 'old colleague Ritu moved to acme, says they are hiring like crazy. one line on what a vlan is';
/** A chat of some days: "one", "line" and "like" are in many of its answers. */
function oldChat(k: Kit): string[] {
  const at = (n: number) => new Date(T0.getTime() - 9 * 86_400_000 + n * 60_000);
  const stay = [
    'in one line: tcp is like a registered letter',
    'one line, then: dns is like a phone book',
    ...['ospf', 'bgp', 'nat', 'arp', 'dhcp'].map((x) => `${x} in one line, it is like a map that keeps itself up to date`),
  ];
  stay.forEach((t, i) => {
    k.store.addMessage('telegram', { role: 'user', text: `question ${i}, short please` }, at(i * 2));
    k.store.addMessage('telegram', { role: 'assistant', text: t }, at(i * 2 + 1));
  });
  return stay;
}
const chatRows = (k: Kit) => everywhere(k.store).filter((r) => r.startsWith('messages')).join('\n');

test('SIDE-1: erasing a line that also asked something takes no answer that shares only everyday words with it, old or new', async () => {
  const k = await paired();
  const stay = oldChat(k);
  await turn(k, RITU, [], '', 'one switch, many separate networks. and good for ritu, acme pays well');
  await turn(k, 'pick a number', [], '', 'one');
  await turn(k, 'one line on arp', [], '', 'arp is like shouting a name in a room');
  await turn(k, 'where did ritu go?', [], '', 'acme, and they are hiring a lot');
  await turn(k, 'erase the thing about ritu moving to acme for good', [['erase', {}], ['forget', { about: 'ritu moved to acme' }]], '[[FORGET {"lines":"ritu moved to acme","erase":true}]]', 'erased');
  const rows = chatRows(k);
  assert.deepEqual(k.store.rowsWith([]).filter((r) => /ritu|acme/i.test(r.text)).map((r) => r.text), ['where did ritu go?'], 'his question holds nothing and stays');
  for (const t of [...stay, 'arp is like shouting a name in a room']) assert.ok(rows.includes(t), `went: ${t}`);
  assert.match(rows, /"text":"one"/);
});

test('SIDE-2: the same at a plain "forget that"', async () => {
  const k = await paired();
  const stay = oldChat(k);
  await turn(k, RITU, [], '', 'good for ritu, acme pays well');
  await turn(k, 'one line on arp', [], '', 'arp is like shouting a name in a room');
  await turn(k, 'where did ritu go?', [], '', 'to acme');
  await turn(k, 'forget the thing about ritu moving to acme', [['forget', { about: 'ritu moved to acme' }]], '[[FORGET {"lines":"ritu moved to acme"}]]', 'forgotten');
  const seen = k.store.visibleRows().map((r) => r.text);
  for (const t of [...stay, 'arp is like shouting a name in a room']) assert.ok(seen.includes(t), `put away: ${t}`);
  assert.deepEqual(seen.filter((t) => /ritu|acme/i.test(t)), ['where did ritu go?']);
});

test('SIDE-3: an answer older than the fact stays even when it says the same, and nothing is told of a line that shares only everyday words', async () => {
  const k = await paired();
  oldChat(k);
  k.store.addMessage('telegram', { role: 'assistant', text: 'ritu moved to acme, they are hiring like crazy' }, new Date(T0.getTime() - 5 * 86_400_000));
  await turn(k, RITU, [], '', 'noted');
  await turn(k, 'one tip to focus', [], '', 'phone away');
  const [, said] = await turn(k, 'erase the thing about ritu moving to acme for good', [['erase', {}], ['forget', { about: 'ritu moved to acme' }]], '[[FORGET {"lines":"ritu moved to acme","erase":true}]]', 'erased');
  assert.deepEqual(k.store.rowsWith([]).filter((r) => /ritu|acme/i.test(r.text)).map((r) => r.text), ['ritu moved to acme, they are hiring like crazy']);
  assert.match(said ?? '', /a line in our chat/, 'that line does stand there');
});

const PIPE = ['the electrician quoted 3,200 for the fan', 'wrong, it was 4,100'];
for (const [name, lines] of [
  ['his words', 'electrician fan quote'],
  ['the words of his question', 'what did the electrician want for the fan'],
  ['the question, short', 'electrician want fan'],
  ['the correction', 'wrong it was 4,100'],
] as const)
  test(`FIX-1 (${name}): a price told, put right and asked about is gone with all its lines before "erased" is said`, async () => {
    const k = await paired();
    await turn(k, PIPE[0]!, [], '', 'steep for one fan');
    await turn(k, PIPE[1]!, [], '', '4,100 it is');
    await turn(k, 'no, i am going to delhi on friday', [], '', 'nice, work or fun?');
    for (let i = 0; i < 4; i++) await turn(k, 'what did the electrician want for the fan?', [], '', '4,100');
    const [said] = await turn(k, 'erase the electrician fan quote for good', [['forget', { about: 'electrician fan quote' }]], `[[FORGET {"lines":${JSON.stringify(lines)},"erase":true}]]`, 'erased');
    assert.match(said ?? '', /Erased for good/);
    assert.doesNotMatch(said ?? '', /much like it/);
    assert.doesNotMatch(chatRows(k), /3,200|4,100|quoted/);
    assert.match(chatRows(k), /going to delhi on friday/);
    assert.match(chatRows(k), /work or fun/);
  });

test('FIX-2: the same with a note kept of the corrected price', async () => {
  const k = await paired();
  await turn(k, PIPE[0]!, [], '', 'steep');
  await turn(k, PIPE[1]!, [['remember', { fact: 'The electrician quoted 4,100 for the fan.' }]], '[[REMEMBER {"fact":"The electrician quoted 4,100 for the fan.","quiet":true}]]', 'got it, 4,100');
  await turn(k, 'what did the electrician want for the fan?', [], '', '4,100');
  const [said] = await turn(k, 'erase the electrician fan quote for good', [['erase', { n: 1, known: true }]], '[[FORGET {"n":1,"erase":true}]]', 'erased');
  assert.doesNotMatch(said ?? '', /much like it/);
  assert.equal(k.store.facts().length, 0);
  assert.doesNotMatch(chatRows(k), /3,200|4,100|quoted/);
});

test('FIX-8: a flat number after "and you" is his answer and stays', async () => {
  const k = await paired();
  await turn(k, 'rohit lives in flat 301', [], '', 'nice, and you');
  await turn(k, 'no 204', [], '', 'ok');
  const [said] = await turn(k, 'erase the rohit flat thing for good', [['forget', { about: 'rohit flat' }]], '[[FORGET {"lines":"rohit flat","erase":true}]]', 'done');
  const rows = k.store.rowsWith([]).map((r) => r.text);
  assert.ok(rows.includes('no 204') && !rows.includes('rohit lives in flat 301'));
  assert.match(said ?? '', /"no 204"/);
});

test('FIX-3: with only his question in the chat nothing is told as erased, and the question stays', async () => {
  const k = await paired();
  await turn(k, 'what did the electrician want for the fan?', [], '', 'you never told me');
  const [said] = await turn(k, 'erase the electrician fan quote for good', [['forget', { about: 'electrician fan' }]], '[[FORGET {"lines":"electrician fan","erase":true}]]', 'hm');
  assert.doesNotMatch(said ?? '', /Erased for good/);
  assert.match(chatRows(k), /what did the electrician want/);
});

const OUT = 'read that 60% of power cuts come from storm weeks, sounds right honestly. cat 6 or cat 7 for home, one line';
test('FROM-1: a thing that "comes from" somewhere is erased at the first ask, with older lines on a like matter in the chat, and after an earlier ask that failed', async () => {
  for (const ask of ['erase the 60% power cuts from storm weeks thing for good', 'erase it for good: 60% of power cuts come from storm weeks']) {
    const k = await paired();
    const old = (role: 'user' | 'assistant', text: string) => k.store.addMessage('telegram', { role, text }, new Date(T0.getTime() - 9 * 86_400_000));
    old('user', 'explain a power cut to a five year old');
    old('assistant', 'the lights take a nap when storm winds break a wire');
    old('user', 'write a note on last night power cuts for the team');
    old('assistant', 'power cuts last night, all back by six');
    await turn(k, OUT, [], '', 'cat 6, plenty for home');
    await turn(k, 'one tip to sleep early', [], '', 'phone away');
    await turn(k, 'what was that power cut stat i read?', [], '', '60%, from storm weeks');
    k.store.addMessage('telegram', { role: 'user', text: 'erase the 60% power cuts from storm weeks thing for good' }, T0);
    k.store.addMessage('telegram', { role: 'assistant', text: "that didn't work, still here" }, T0);
    const said = (await turn(k, ask, [['erase', {}], ['forget', { about: 'power cuts storm weeks' }]], '[[FORGET {"lines":"60% power cuts storm weeks","erase":true}]]', 'erased')).at(-1);
    assert.doesNotMatch(said ?? '', /refused|not erased/, ask);
    const rows = chatRows(k);
    assert.doesNotMatch(rows, /60%|sounds right/, ask);
    for (const t of ['explain a power cut to a five', 'winds break a wire', 'last night power cuts', 'all back by six', 'phone away']) assert.ok(rows.includes(t), `went: ${t}`);
    assert.doesNotMatch(said ?? '', /much like it/, ask);
  }
});
for (const t of ['erase the 60% power cuts from storm weeks thing for good', 'erase the quote from the plumber for good', 'erase the news from rohit thing permanently', 'delete what i said about power cuts coming from storms for good']) test(`FROM-2: "${t}" is an ask to erase`, () => assert.equal(erasesFor(t), 'all'));
for (const t of ['remove him from the group for good', 'delete milk from my list for good', 'erase that from the sheet for good', 'remove the red car from my photo permanently', 'delete the mail from rohit for good', 'erase the last line from the page for good']) test(`FROM-3: "${t}" is none`, () => assert.equal(erasesFor(t), 'none'));

test('LONG-1: a morning brief that names the matter in one place loses that place only', async () => {
  const k = await paired();
  await turn(k, RITU, [], '', 'noted');
  const BRIEF = `morning! here is monday.\n\nweather: clear, 24 degrees, no rain until the evening so the walk is on.\n\nfrom you: old colleague ritu moved to acme and they are hiring.\n\nmarkets: index up a little, one line on oil: flat, like last week.\n\ntoday: dentist at 5 pm, and the rent is due. have a good one, and drink some water.`;
  k.store.addMessage('telegram', { role: 'assistant', text: BRIEF }, new Date(T0.getTime()));
  const [said] = await turn(k, 'erase the ritu acme thing for good', [['forget', { about: 'ritu acme' }]], '[[FORGET {"lines":"ritu acme","erase":true}]]', 'erased');
  const rows = k.store.rowsWith([]).map((r) => r.text);
  const left = rows.find((t) => t.startsWith('morning!'));
  assert.ok(left, 'the brief is still there');
  for (const t of ['weather: clear', 'one line on oil: flat', 'dentist at 5 pm', 'drink some water']) assert.ok(left.includes(t), `went: ${t}`);
  assert.doesNotMatch(rows.join('\n'), /ritu|acme/i);
  assert.doesNotMatch(said ?? '', /much like it/);
});

for (const next of ["it's raining, 30 degrees", 'actually set a reminder for 5', 'wrong number, call mum later', 'no, 3 of us are coming on friday', 'sorry, busy till 6 with the kids', 'actually what is 15% of 900?', 'not today, my back hurts', 'no, i told the electrician to come on friday', 'wait, 2 mins, mum is at the door', 'no it is 40 degrees outside today'])
  test(`FIX-4: "${next}" right after the price is his own line and stays`, async () => {
    const k = await paired();
    await turn(k, PIPE[0]!, [], '', 'steep');
    await turn(k, next, [], '', 'ok');
    await turn(k, 'erase the electrician fan quote for good', [['forget', { about: 'electrician fan quote' }]], '[[FORGET {"lines":"electrician fan quote","erase":true}]]', 'erased');
    const rows = k.store.rowsWith([]).map((r) => r.text);
    assert.ok(rows.includes(next));
    assert.ok(!rows.includes(PIPE[0]!));
  });
for (const [told, next] of [['team offsite is in jaipur', 'no wait it moved, udaipur not jaipur'], ['the electrician quoted 3,200 for the fan', 'sorry, 4,100'], ['the rental car is red', 'wrong, it was blue'], ['the electrician quoted 3,200 for the fan', 'no the electrician said 4,100']] as const)
  test(`FIX-5: "${next}" goes with "${told}"`, async () => {
    const k = await paired();
    await turn(k, told, [], '', 'noted');
    await turn(k, next, [], '', 'ok, fixed');
    await turn(k, `erase what i said about ${told} for good`, [['forget', { about: told }]], `[[FORGET {"lines":${JSON.stringify(told)},"erase":true}]]`, 'erased');
    const rows = k.store.rowsWith([]).map((r) => r.text);
    assert.ok(!rows.includes(told) && !rows.includes(next), rows.join(' | '));
  });

test('SIX-1: six things told in passing, each asked about and then erased by name: only their own lines go, and no "something much like it" is told', async () => {
  const k = await paired();
  const stay = oldChat(k);
  const told: [string, string, string, string, string][] = [
    ['library moved story hour to sundays, kids are losing it lol. what is 25% of 640', '160', 'when did the library move story hour to?', 'sundays', 'library story hour'],
    ['read that 60% of power cuts come from monsoon weeks, sounds right honestly. cat 6 or cat 7 for home, one line', 'cat 6, plenty for most homes', 'what was that power cut stat i read?', '60%, from monsoon weeks', '60% power cuts from monsoon weeks'],
    ['lady in flat 512 is learning drums, starts at 7 am. one tip to focus', 'phone in another room, 25 minutes', 'which flat are the drums coming from?', '512', 'flat 512 drums'],
    ['tried that new dosa place, Anantha. 6 on 10, too much ghee. chai or coffee, pick one', 'chai, always', 'how did i rate the dosa place and what was wrong with it?', '6 on 10, too much ghee', 'Anantha dosa'],
    ['old colleague Ritu moved to acme, says they are hiring like crazy. one line on what a vlan is', 'one switch, split into separate networks', 'where did ritu go?', 'acme', 'Ritu acme'],
  ];
  for (const [line, answer] of told) await turn(k, line, [], '', answer);
  await turn(k, PIPE[0]!, [], '', 'steep for a fan');
  await turn(k, PIPE[1]!, [], '', '4,100, got it');
  const other = [['one line on arp', 'shouting a name in a room, like a roll call'], ['pick a number', 'one'], ['who sings that one song', 'no idea, hum a line'], ['time for a walk?', 'yes, it is clear out, go now'], ['is coffee good at night', 'not really, sleep first']] as const;
  for (const [q, a] of other) await turn(k, q, [], '', a);
  for (const [, , q, a] of told) await turn(k, q, [], '', a);
  await turn(k, 'what did the electrician want for the fan?', [], '', '4,100');
  for (const what of [...told.map((t) => t[4]), 'electrician fan quote']) {
    const said = (await turn(k, `erase the ${what} thing for good`, [['erase', {}], ['forget', { about: what }]], `[[FORGET {"lines":${JSON.stringify(what)},"erase":true}]]`, 'erased')).at(-1);
    assert.match(said ?? '', /Erased for good/, what);
    assert.doesNotMatch(said ?? '', /much like it/, what);
  }
  const rows = k.store.rowsWith([]);
  const mine = rows.filter((r) => r.role === 'user').map((r) => r.text);
  for (const t of [...told.map((x) => x[0]), ...PIPE]) assert.ok(!mine.includes(t), `still there: ${t}`);
  for (const t of [...told.map((x) => x[2]), ...other.map((o) => o[0])]) assert.ok(mine.includes(t), `went: ${t}`);
  const his = rows.filter((r) => r.role === 'assistant').map((r) => r.text);
  for (const t of [...stay, ...other.map((o) => o[1])]) assert.ok(his.includes(t), `went: ${t}`);
  for (const t of ['sundays', '60%, from monsoon weeks', '512', '6 on 10, too much ghee', 'acme', '4,100', '4,100, got it']) assert.ok(!his.includes(t), `still there: ${t}`);
});

// The checker on 1187148, 28 Dec 2026: his next line went with the price though it was about something else, and he was not told.
const QUOTED = 'the electrician quoted 3,200 for the fan';
for (const [next, between, told] of [
  ['no, 9 pm', 'steep. is the match at 8 tonight?', true],
  ["no it's 9 pm already", 'steep', true],
  ['wrong, 5 people are coming', 'steep', true],
  ['wait the electrician is here at 5', 'steep', true],
  ['no, not the electrician, the painter is at the door', 'steep. is the electrician there?', true],
  ['no, 4,100', 'did you pay 3,000 for the last one?', true],
  ['wrong, 4,100', 'how much was the last one?', true],
  ['no, 12 minutes', 'steep', true],
  ['wrong, it was 9 pm', 'steep', true],
  ['wrong, it was monday', 'steep', true],
  ['wrong, it was blue', 'steep', true],
  ['no, 2,900', 'steep. how much was the last one', true],
  ['sorry 4711', 'steep. whats your gate code', true],
  ['sorry 4711', 'steep. what\u2019s your gate code', true],
  ['no 2040', 'nice, and you', true],
  ['wrong, 4,100', 'steep. hows the other one', true],
  ['wrong, 6,000', 'steep. and the painter?', true],
  ['wrong, it was 4,100', 'steep! still cheaper than last time?', true],
  ['make it 4000', 'steep. how many units', true],
  ['no, 40%', 'steep', true],
  ['no, i am going to delhi on friday', 'steep', false],
  ['sorry, call dropped', 'steep', false],
] as [string, string, boolean][])
  test(`FIX-6: "${next}" after "${between}" stays${told ? ', and he is told so with its words' : ''}`, async () => {
    const k = await paired();
    await turn(k, QUOTED, [], '', between);
    await turn(k, next, [], '', 'ok');
    const [said] = await turn(k, 'erase the electrician fan quote for good', [['forget', { about: 'electrician fan quote' }]], '[[FORGET {"lines":"electrician fan quote","erase":true}]]', 'done');
    const rows = k.store.rowsWith([]).map((r) => r.text);
    assert.ok(rows.includes(next) && !rows.includes(QUOTED));
    assert.equal((said ?? '').includes(JSON.stringify(next)), told, said);
    assert.equal(shown(k).includes(next), told, 'what he sees');
  });
for (const [first, next, between] of [
  [QUOTED, 'it was 4,100 actually', 'steep'],
  [QUOTED, '4,100*', 'steep'],
  [QUOTED, 'sorry 4100 not 3200', 'steep'],
  [QUOTED, 'make it 4,000', 'steep'],
  [QUOTED, 'no, the electrician said 4,100', 'which electrician?'],
  ['the drill starts at 9 am', 'no, 10 am', 'ouch'],
  ['the rent is 18 lakh a year', 'sorry, 20 lakh', 'wow'],
  ['the party is for 12 people', 'wrong, 15 people', 'fun'],
] as const)
  test(`FIX-7: "${next}" goes with "${first}"`, async () => {
    const k = await paired();
    await turn(k, first, [], '', between);
    await turn(k, next, [], '', 'ok');
    const [said] = await turn(k, `erase what i said about ${first} for good`, [['forget', { about: first }]], `[[FORGET {"lines":${JSON.stringify(first)},"erase":true}]]`, 'done');
    assert.match(said ?? '', /Erased for good/);
    const mine = k.store.rowsWith([]).filter((r) => r.role === 'user').map((r) => r.text);
    assert.ok(!mine.includes(first) && !mine.includes(next), mine.join(' | '));
  });
for (const t of ['delete the electrician quote from my doc for good', 'delete the electrician number from my phone for good', 'erase the price from the pricing page for good', 'erase the code from the repo for good', 'delete the news from my dashboard for good', 'remove the tip from the bill permanently', 'erase the stats from our site for good', 'delete the numbers thing from the sales deck for good', 'erase the facts from slide 3 for good', 'delete the offer from my trello for good', 'erase the old quote from the fact sheet for good', 'erase the price from my shop window thing for good'])
  test(`FROM-4: "${t}" is none`, () => assert.equal(erasesFor(t), 'none'));
for (const t of ['erase the quote from my landlord for good', 'erase the advice from the dentist for good', 'erase the number from rohit for good', 'erase the news from my sister for good'])
  test(`FROM-5: "${t}" is an ask to erase`, () => assert.equal(erasesFor(t), 'all'));
