// The old-chats test set (docs/golden/OLD-CHATS.md). Every chat here is made up: his own never enter this repository.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { change, coverage, keep, parseSet, resultOf, secretIn, summary, type OldSet, type Result } from '../golden/old-chats.js';
import type { Event, Transcript } from '../golden/transcript.js';

const one = (x: object = {}): object => ({ n: 1001, category: 'reminder', small: true, send: ['remind me to water the plants'], bars: ['A reminder exists.'], ...x });
const raw = (...chats: object[]): string => JSON.stringify({ chats, cover: {} });
const chat = (events: Partial<Event>[]): Transcript => ({ app: 'jigri', chat: 1001, recordedAt: '2026-12-25T00:00:00Z', via: 'trial', events: events.map((e, i) => ({ t: i * 1000, who: 'agent', kind: 'text', text: '', ...e }) as Event) });
const asked = { who: 'owner', text: 'zebra-word' } as const;

test('OC-1: everything that reaches the real world is off, even when the set asks for it', () => {
  const c = parseSet(raw(one({ env: { AGENT_APPS: 'on', AGENT_ERRANDS: '1', AGENT_STYLE: 'x' } }))).chats[0]!;
  assert.equal(c.env!.AGENT_APPS, '0');
  assert.equal(c.env!.AGENT_ERRANDS, '0');
  assert.equal(c.env!.GOOGLE_CLIENT_ID, '');
  assert.equal(c.env!.AGENT_STYLE, 'x');
});

test('OC-2: codes, passwords and keys are refused, and the error does not repeat them; sums and prices pass', () => {
  for (const s of ['482913', 'code is 482913 ok', 'my password is hunter2', 'otp: 9921', 'sk-abcdefghijklmnop1234'])  {
    assert.equal(secretIn(s), true, s);
    assert.throws(() => parseSet(raw(one({ send: [s] }))), (e: Error) => /old chat 1001/.test(e.message) && !e.message.includes(s));
  }
  for (const s of ['3300 ka 12%', 'what is 7% of 1,900', 'rent 21,500 due', 'wake me at 6:45', 'btc at 104250.55']) assert.equal(secretIn(s), false, s);
});

test('OC-3: no tap that approves, no golden number, no double number', () => {
  assert.throws(() => parseSet(raw(one({ send: ['mail raj', '@tap:Approve'] }))), /only a tap that cancels/);
  assert.doesNotThrow(() => parseSet(raw(one({ send: ['mail raj', '@tap:Cancel'] }))));
  assert.throws(() => parseSet(raw(one({ n: 13 }))), /1000 or more/);
  assert.throws(() => parseSet(raw(one(), one())), /used twice/);
});

test('OC-4: broken means it passed before and fails now; a chat that did not run keeps its earlier result', () => {
  const pass: Result = { chat: 1001, state: 'pass', missed: [] };
  const fail: Result = { chat: 1001, state: 'fail', missed: [2] };
  const none: Result = { chat: 1001, state: 'not run', missed: [] };
  assert.equal(change(fail, pass), 'BROKEN');
  assert.equal(change(fail, fail), 'still failing');
  assert.equal(change(fail, undefined), 'new, failing');
  assert.equal(change(pass, fail), 'fixed');
  assert.equal(change(none, pass), 'not run');
  assert.deepEqual(keep([none], [pass]), [pass]);
  assert.deepEqual(keep([fail], [pass]), [fail]);
});

test('OC-5: a frozen PC or a usage limit is not run; silence without a freeze is a fail', () => {
  const silent = chat([asked]);
  const met = [{ met: true }];
  assert.equal(resultOf(1001, undefined, '', met).state, 'not run');
  assert.equal(resultOf(1001, silent, 'job held: the bot itself could not move for 53343 ms', met).why, 'the PC or the bot froze');
  assert.equal(resultOf(1001, silent, 'job held: the bot itself could not move for 900 ms', met).state, 'fail');
  assert.equal(resultOf(1001, chat([asked, { text: "You've hit your weekly limit" }]), '', met).why, 'usage limit or no sign-in');
  assert.equal(resultOf(1001, chat([asked, { text: 'done' }]), '', undefined).why, 'no verdict');
  assert.equal(resultOf(1001, chat([asked, { text: 'done' }]), '', met).state, 'pass');
  assert.deepEqual(resultOf(1001, chat([asked, { text: 'done' }]), '', [{ met: true }, { met: false }]).missed, [2]);
});

test('OC-6: the summary and the counts hold no word of a chat', () => {
  const set: OldSet = parseSet(JSON.stringify({ chats: [one({ title: 'zebra-title', send: ['zebra-word'], bars: ['zebra-bar'] })], cover: { 1: 'played:1001', 2: 'golden:13', 3: 'out:cannot be played', 4: 'played:1009', 5: '' } }));
  const text = `${summary(set, [resultOf(1001, chat([asked, { text: 'zebra-answer' }]), 'zebra-log', [{ met: false }])], [])}\n${coverage(set)}`;
  assert.doesNotMatch(text, /zebra/);
  assert.match(text, /1001 {2}reminder: fail, bars 1/);
  assert.match(text, /5 lines of his: 1 played, 1 the same as a golden chat, 0 comments used for a bar, 1 left out, 2 unaccounted/);
});
