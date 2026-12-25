import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { MAX_BUBBLES, bubbles, unblock } from '../../src/bubbles.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// Several short bubbles per reply (the owner's "Sharp Friend" prompt, 13 Dec 2026).

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-13T11:40:00Z'); // Sun 13 Dec, 5:10 pm IST
const REMIND = '[[REMIND {"at":"2026-12-13T22:00","repeat":"none","text":"pay the electricity bill","urgent":false}]]';

test('bubbles: each chat line is its own message, at most four', () => {
  assert.deepEqual(bubbles('kya scene hai'), ['kya scene hai']);
  assert.deepEqual(bubbles('"later" is not a time, boss\naaj raat ya kal subah?'), ['"later" is not a time, boss', 'aaj raat ya kal subah?']);
  assert.deepEqual(bubbles('a\n\n  b  \n\nc\nd'), ['a', 'b', 'c', 'd']);
  assert.equal(MAX_BUBBLES, 4);
  // Five lines is an answer written without the tags: one message, nothing lost.
  assert.deepEqual(bubbles('a\nb\nc\nd\ne'), ['a\nb\nc\nd\ne']);
});

test('bubbles: a block stays one message, with a short line before or after as its own', () => {
  assert.deepEqual(bubbles('<block>git reset --soft HEAD~1</block>\nchanges stay staged'), ['git reset --soft HEAD~1', 'changes stay staged']);
  assert.deepEqual(bubbles('easy.\n<block>1. open settings\n2. tap wifi\n3. forget network</block>'), ['easy.', '1. open settings\n2. tap wifi\n3. forget network']);
  assert.deepEqual(bubbles('<BLOCK>\nline one\nline two\n</BLOCK>'), ['line one\nline two']);
  // Tags left open or doubled never reach him.
  for (const t of ['<block>one\ntwo', 'one</block>\ntwo', '<block><block>x</block></block>']) {
    for (const b of bubbles(t)) assert.ok(!/<\/?block>/i.test(b), `${t} -> ${b}`);
    assert.ok(!/<\/?block>/i.test(unblock(t)));
  }
});

test('bubbles: a list or a long answer without the tags is not chopped up', () => {
  const list = 'three things:\n1. sleep\n2. water\n3. walk';
  assert.deepEqual(bubbles(list), [list]);
  const dashes = 'do this:\n- one\n- two';
  assert.deepEqual(bubbles(dashes), [dashes]);
  const long = `${'x'.repeat(350)}\n${'y'.repeat(350)}`;
  assert.deepEqual(bubbles(long), [long]);
});

test('bubbles: the app\'s own lines are one message, after the model\'s words, and only the lines the app names', () => {
  const set = 'Reminder set: Sun 13 Dec, 10:00 pm IST: pay the electricity bill';
  assert.deepEqual(bubbles(`bill first, excuses later\n${set}`, [set]), ['bill first, excuses later', set]);
  const three = ['Reminder set: a', 'Reminder set: b', 'Saved: Lives in Pune.'];
  assert.deepEqual(bubbles(`done\n${three.join('\n')}`, three), ['done', three.join('\n')]);
  assert.deepEqual(bubbles('Reminder set: a', ['Reminder set: a']), ['Reminder set: a']);
  // A chat line that only looks like an app line is a bubble like any other (reviewers, 13 Dec).
  assert.deepEqual(bubbles(`Done. One rule: bill first, then sleep.\n${set}`, [set]), ['Done. One rule: bill first, then sleep.', set]);
  assert.deepEqual(bubbles('Reminder for you: nobody has paid yet.\nstill bold though'), ['Reminder for you: nobody has paid yet.', 'still bold though']);
});

test('bubbles: lists, labels and blocks hold together (reviewers, 13 Dec)', () => {
  // A numbered list after a block is one message, not one per item.
  assert.deepEqual(bubbles('<block>git reset --soft HEAD~1</block>\n1. check status\n2. commit again\n3. push'), ['git reset --soft HEAD~1', '1. check status\n2. commit again\n3. push']);
  // Three or more short "label: value" lines are a list.
  const days = 'din 1: beach\ndin 2: fort\ndin 3: old goa\ndin 4: wapsi';
  assert.deepEqual(bubbles(days), [days]);
  // A block he never closed runs to the end.
  assert.deepEqual(bubbles('easy one\n<block>git reset --soft HEAD~1\ngit status'), ['easy one', 'git reset --soft HEAD~1\ngit status']);
  // Too many pieces around a block: each side is one message and the block stays alone.
  assert.deepEqual(bubbles('a\nb\n<block>x\ny</block>\nc\nd'), ['a\nb', 'x\ny', 'c\nd']);
  // One line that starts with a number is not a list.
  assert.deepEqual(bubbles('56. calculator bhi free hai\nagla sawaal'), ['56. calculator bhi free hai', 'agla sawaal']);
});

test('bubbles: joined with a line break they are the reply itself, so nothing is lost or reordered', () => {
  for (const t of ['a\nb', 'a\n<block>b\nc</block>\nd', 'x\nReminder set: y', '1. a\n2. b', 'one']) {
    assert.equal(bubbles(t).join('\n'), unblock(t).replace(/\n{2,}/g, '\n'));
  }
  assert.deepEqual(bubbles(''), []);
  assert.deepEqual(bubbles('  \n \n'), []);
});

async function paired(feel?: { bubbles?: boolean; bubbleMs?: number }) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 2;
  const channel = new FakeChannel();
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, ...(feel ? { feel } : {}) });
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const say = async (text: string, reply: string) => {
    brain.script.push(reply);
    const before = channel.sent.length;
    await app.enqueue(msg(OWNER, text));
    return channel.sent.slice(before).map((m) => m.text);
  };
  return { store, brain, channel, app, say };
}

test('bubbles in the app: on, a two-line reply is two messages and one line in the chat history; off, one message as before', async () => {
  const on = await paired({ bubbles: true });
  assert.deepEqual(await on.say('hey', 'kya scene hai\nplumber ko call hua ya nahi?'), ['kya scene hai', 'plumber ko call hua ya nahi?']);
  assert.equal(on.store.recentMessages(1)[0]!.text, 'kya scene hai\nplumber ko call hua ya nahi?');
  assert.deepEqual(await on.say('git undo?', '<block>git reset --soft HEAD~1</block>\nchanges stay staged'), ['git reset --soft HEAD~1', 'changes stay staged']);
  assert.ok(!on.store.recentMessages(1)[0]!.text.includes('block'));

  for (const feel of [undefined, { bubbles: false }]) {
    const off = await paired(feel);
    assert.deepEqual(await off.say('hey', 'kya scene hai\nplumber ko call hua ya nahi?'), ['kya scene hai\nplumber ko call hua ya nahi?']);
    // The tags never reach him, bubbles or not.
    assert.deepEqual(await off.say('git undo?', '<block>git reset --soft HEAD~1</block>\nchanges stay staged'), ['git reset --soft HEAD~1\nchanges stay staged']);
  }
});

test('bubbles in the app: the "Reminder set:" line is its own message under the model\'s words, and the reminder is set once', async () => {
  const s = await paired({ bubbles: true });
  const out = await s.say('remind me at 10 pm to pay the electricity bill', `ho jayega. bill pehle, neend baad mein\n${REMIND}`);
  assert.deepEqual(out, ['ho jayega. bill pehle, neend baad mein', 'Reminder set: Sun 13 Dec, 10:00 pm IST: pay the electricity bill']);
  assert.equal(s.store.pendingJobs().length, 1);
});

test('bubbles in the app: /stop sent between two bubbles does not cut the reply in half, and its answer comes last', async () => {
  const s = await paired({ bubbles: true, bubbleMs: 400 });
  s.brain.script.push(`ho jayega\n${REMIND}`);
  const before = s.channel.sent.length;
  const turn = s.app.enqueue(msg(OWNER, 'remind me at 10 pm to pay the electricity bill'));
  for (let i = 0; i < 200 && s.channel.sent.length === before; i++) await new Promise((r) => setTimeout(r, 5));
  const started = Date.now();
  await s.app.enqueue(msg(OWNER, '/stop'));
  await turn;
  const out = s.channel.sent.slice(before).map((m) => m.text);
  assert.equal(out[0], 'ho jayega');
  assert.match(out[1]!, /^Reminder set: /);
  assert.equal(out.length, 3, out.join(' | '));
  assert.ok(!out[2]!.startsWith('Reminder set'), out.join(' | '));
  assert.ok(Date.now() - started < 350, '/stop waited out the pause instead of cutting it');
});

test('bubbles in the app: a reply written from a web page is never split (its Sources block and links stay in one message)', async () => {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 2;
  const channel = new FakeChannel();
  const reader = { search: async () => ({ text: 'Sensex closed at 84,605. Source: example-markets.test' }) };
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, reader, feel: { bubbles: true } });
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  brain.script.push('[[SEARCH {"q":"sensex today"}]]', 'sensex 84,605 pe band hua\nsource: example-markets.test');
  const before = channel.sent.length;
  await app.enqueue(msg(OWNER, 'sensex kahan band hua'));
  assert.deepEqual(channel.sent.slice(before).map((m) => m.text), ['sensex 84,605 pe band hua\nsource: example-markets.test']);
});

test('bubbles in the app: a question with buttons sends its lead line first, and the buttons sit under the question', async () => {
  const on = await paired({ bubbles: true, choices: true } as never);
  const out = await on.say('remind me later to pay the bill', 'not a time, that\naaj raat ya kal subah?\n[[CHOICES {"options":["tonight 10 pm","tomorrow 8 am"]}]]');
  assert.deepEqual(out, ['not a time, that', 'aaj raat ya kal subah?']);
  assert.equal(on.channel.buttonsOf(on.channel.sent.at(-2)).length, 0);
  // His two answers and the app's own "Something else" (Sprint 4, S4-T3).
  assert.equal(on.channel.buttonsOf(on.channel.sent.at(-1)).length, 3);
  assert.deepEqual(on.store.recentMessages(2).map((m) => m.text), ['not a time, that', 'aaj raat ya kal subah?']);
});
