import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App, TEXT } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON, SEEN, type Feel } from '../../src/feel.js';
import { MAX_SAID, memoryList, memoryNote, saidFor } from '../../src/memory.js';
import { namedSources } from '../../src/links.js';
import { STATUS } from '../../src/status-line.js';
import { SYSTEM_PROMPT } from '../../src/agent/prompt.js';
import { TelegramAdapter } from '../../src/channels/telegram.js';
import type { InboundMessage, OutboundMessage, WebReader } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';
import { FEEL_FAULTS, FEEL_PROMPT, readFeel } from '../real-ai/grader.js';

// Milestone "chat feel" of 14 Dec 2026 (docs/feel/M6-chat-feel-14dec.md): what his screen
// recording showed. Pre-checks with a scripted brain; proof is tests/real-ai/replay-14dec.test.ts.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-14T04:10:00Z'); // Mon 14 Dec, 9:40 am IST
const WIRE = 'https://www.reuters.com/markets/india/sensex-2026-12-14';
const NSE = 'https://nseindia.com/market-data/live';
const PAGE = `Sensex closed at 84,605.\nFacts:\n- Sensex 84,605 | as of 14 Dec 2026 | ${WIRE}\n- Nifty 25,922 | as of 14 Dec 2026 | ${NSE}\nSources: Reuters (${WIRE}), NSE (${NSE})`;
const SEARCH = '[[SEARCH {"q":"sensex today"}]]';

class Chan extends FakeChannel {
  reactions: { messageId: string; emoji: string }[] = [];
  typings = 0;
  async react(_to: string, messageId: string, emoji: string): Promise<void> {
    this.reactions.push({ messageId, emoji });
  }
  async typing(): Promise<void> {
    this.typings++;
  }
  /** The chat as he sees it now: every message, with its latest edit applied. */
  screen(): string[] {
    return this.sent.map((m, i) => this.edits.findLast((e) => e.messageId === String(i + 1))?.text ?? m.text);
  }
}

async function paired(feel: Feel | undefined, o: { reader?: WebReader; slowMs?: number } = {}) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  const channel = new Chan();
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, ...(feel ? { feel } : {}), ...(o.reader ? { reader: o.reader } : {}), ...(o.slowMs ? { slowMs: o.slowMs } : {}) });
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  return { store, brain, channel, app, before: channel.sent.length };
}

const line = (text: string, id: string, more: Partial<InboundMessage> = {}): InboundMessage => ({ ...msg(OWNER, text), messageId: id, ...more });

// ---------- one reaction per message ----------

test('C6-1: with oneReaction a typed message gets no emoji on arrival, and exactly the one its answer asks for', async () => {
  const { app, brain, channel } = await paired({ oneReaction: true });
  brain.script.push('sun raha hoon\n[[REACT {"emoji":"🤔"}]]');
  await app.enqueue(line('why u always begin with the buttering', '31'));
  assert.deepEqual(channel.reactions, [{ messageId: '31', emoji: '🤔' }]);
});

test('C6-1: an answer without a REACT line leaves the message with no emoji at all', async () => {
  const { app, brain, channel } = await paired({ oneReaction: true });
  brain.script.push('haan bol');
  await app.enqueue(line('yo buddy', '32'));
  assert.deepEqual(channel.reactions, []);
});

test('C6-2: with oneReaction a forwarded message still gets "seen" at once', async () => {
  const { app, brain, channel } = await paired({ oneReaction: true });
  brain.script.push('ok');
  await app.enqueue(line('offer ends today', '33', { forwarded: true }));
  assert.deepEqual(channel.reactions[0], { messageId: '33', emoji: SEEN });
});

test('C6-3: without oneReaction nothing changes: a typed message gets "seen" when there is no picker', async () => {
  const { app, brain, channel } = await paired({});
  brain.script.push('haan bol');
  await app.enqueue(line('yo buddy', '34'));
  assert.deepEqual(channel.reactions, [{ messageId: '34', emoji: SEEN }]);
});

test('C6-4: the live bot runs with one reaction, a quiet wait and web bubbles', () => {
  assert.equal(FEEL_ON.oneReaction, true);
  assert.equal(FEEL_ON.quietWait, true);
  assert.equal(FEEL_ON.webBubbles, true);
});

// ---------- no fixed line during a long wait ----------

test('C6-5: with quietWait a slow answer brings no "Still working on it." line, and typing is shown', async () => {
  const { app, brain, channel, before } = await paired({ quietWait: true }, { slowMs: 30 });
  brain.delayMs = 150;
  brain.script.push('le, ho gaya');
  await app.enqueue(line('ek lamba kaam', '41'));
  assert.deepEqual(channel.sent.slice(before).map((m) => m.text), ['le, ho gaya']);
  assert.ok(channel.typings >= 1);
});

test('C6-6: without quietWait the slow line is as before', async () => {
  const { app, brain, channel, before } = await paired({}, { slowMs: 30 });
  brain.delayMs = 150;
  brain.script.push('le, ho gaya');
  await app.enqueue(line('ek lamba kaam', '42'));
  assert.deepEqual(channel.sent.slice(before).map((m) => m.text), [TEXT.working, 'le, ho gaya']);
});

test('C6-7: with quietWait a model that fails is still reported', async () => {
  const { app, brain, channel, before } = await paired({ quietWait: true });
  brain.fail = true;
  await app.enqueue(line('hello', '43'));
  assert.deepEqual(channel.sent.slice(before).map((m) => m.text), [TEXT.brainRetry, TEXT.brainDown]);
});

// ---------- memory keeps his own message ----------

test('C6-10: a saved fact keeps the message he wrote, and the model is shown it with the day', async () => {
  const { app, brain, store } = await paired({ friend: true });
  brain.script.push('theek\n[[REMEMBER {"fact":"Going on a mountain trek on 15 Dec.","quiet":true}]]', 'haan');
  await app.enqueue(line('kal subah trek pe nikal raha hun', '51'));
  assert.deepEqual(store.facts().map((f) => [f.fact, f.said]), [['Going on a mountain trek on 15 Dec.', 'kal subah trek pe nikal raha hun']]);
  await app.enqueue(line('yo buddy', '52'));
  assert.match(brain.notes.at(-1) ?? '', /1\. Going on a mountain trek on 15 Dec\. \(14 Dec 2026, saved when he wrote: "kal subah trek pe nikal raha hun"\)/);
});

test('C6-11: a message that holds a secret is not kept beside the fact', async () => {
  const { app, brain, store } = await paired({});
  brain.script.push('[[REMEMBER {"fact":"Lives in Pune."}]]');
  await app.enqueue(line('remember i live in pune, and my card is 4111111111111111', '53'));
  assert.equal(store.facts().length, 1);
  assert.equal(store.facts()[0]!.said, undefined);
});

test('C6-12: nothing is kept from a forwarded message', async () => {
  const { app, brain, store } = await paired({});
  brain.script.push('[[REMEMBER {"fact":"Lives in Pune."}]]');
  await app.enqueue(line('he lives in pune now', '54', { forwarded: true }));
  assert.ok(store.facts().every((f) => f.said === undefined));
});

test('C6-13 saidFor: one line, cut at MAX_SAID, nothing for an empty or secret message', () => {
  assert.equal(saidFor('  kal   subah\ntrek  '), 'kal subah trek');
  assert.equal(saidFor(''), undefined);
  assert.equal(saidFor(undefined), undefined);
  assert.equal(saidFor('my otp is 4521'), undefined);
  assert.equal(saidFor('call me on 9876543210'), undefined);
  assert.equal(saidFor('my hdfc card is 4111 1111 1111 1111'), undefined);
  assert.equal(saidFor('acct 0012-3456-7890'), undefined);
  assert.equal(saidFor('login code 4521'), undefined);
  assert.equal(saidFor('meeting 14 march 2026 ko hai'), 'meeting 14 march 2026 ko hai');
  const long = saidFor('x'.repeat(MAX_SAID + 50))!;
  assert.equal(long.length, MAX_SAID + 3);
  assert.ok(long.endsWith('...'));
});

test('C6-14 memoryNote: a fact with no kept message says so, and a quote inside his words cannot end the quoted part', () => {
  const at = new Date('2026-12-13T12:00:00Z');
  const note = memoryNote(
    [
      { id: 1, fact: 'Has trouble waking up early lately.', learnedAt: at },
      { id: 2, fact: 'Likes chai.', learnedAt: at, said: 'i said "chai" not coffee' },
    ],
    TZ,
  );
  assert.match(note, /1\. Has trouble waking up early lately\. \(13 Dec 2026, your own note; no message of his is kept for it\)/);
  assert.match(note, /2\. Likes chai\. \(13 Dec 2026, saved when he wrote: "i said \\"chai\\" not coffee"\)/);
  // Without a time zone the note is the old one, line for line.
  assert.equal(memoryNote([{ id: 1, fact: 'Likes chai.', learnedAt: at, said: 'x' }]), 'What you remember about the owner:\n1. Likes chai.');
});

test('C6-15: /memory shows him the same list as before, without the kept messages', () => {
  const at = new Date('2026-12-13T12:00:00Z');
  const list = memoryList([{ id: 1, fact: 'Likes chai.', learnedAt: at, said: 'chai pasand hai' }], TZ);
  assert.ok(!list.includes('chai pasand hai'));
  assert.match(list, /^1\. Likes chai\./);
});

test('C6-16: a database file from before gets the new column, and its facts stay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-said-'));
  const file = join(dir, 'old.db');
  try {
    const old = new DatabaseSync(file);
    old.exec('CREATE TABLE memory (id INTEGER PRIMARY KEY AUTOINCREMENT, fact TEXT NOT NULL, learned_at TEXT NOT NULL)');
    old.prepare('INSERT INTO memory (fact, learned_at) VALUES (?, ?)').run('Lives in Chandigarh.', '2026-12-10T05:00:00.000Z');
    old.close();
    const store = new Store(file);
    store.addFact('Likes chai.', T0, 'chai pasand hai');
    assert.deepEqual(store.facts().map((f) => [f.fact, f.said]), [['Lives in Chandigarh.', undefined], ['Likes chai.', 'chai pasand hai']]);
    store.close();
    // A second start on the same file changes nothing.
    const again = new Store(file);
    assert.equal(again.facts().length, 2);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- web answers in bubbles, sources as names ----------

test('C6-20 namedSources: exactly the block becomes site names, each opening its own full link', () => {
  const n = namedSources(`Sources:\n${WIRE}\n${NSE}`)!;
  assert.equal(n.text, 'Sources: reuters.com · nseindia.com');
  assert.deepEqual(n.links.map((l) => [n.text.slice(l.offset, l.offset + l.length), l.url]), [['reuters.com', WIRE], ['nseindia.com', NSE]]);
});

test('C6-21 namedSources: anything that is not exactly the block goes out as written', () => {
  for (const text of [
    `Sources:\n${WIRE}\nand one more line`,
    `here you go\nSources:\n${WIRE}`,
    `Sources:\nhttp://plain.example.com/a`,
    `Sources:\nhttps://user@evil.example.com/a`,
    `Sources:\nhttps://xn--80ak6aa92e.com/`,
    `Sources:\n${WIRE} ${NSE}`,
    `Sources:\n${WIRE}\n${NSE}\n${WIRE}\n${NSE}\n${WIRE}\n${NSE}`,
    'Sources:',
    `sources:\n${WIRE}`,
  ]) {
    assert.equal(namedSources(text), undefined, text);
  }
});

test('C6-22: Telegram sends the block with a text_link for each name and previews off; other text has no entities', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetchFake = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    return new Response(JSON.stringify({ ok: true, result: { message_id: bodies.length } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const real = globalThis.fetch;
  globalThis.fetch = fetchFake;
  try {
    const tg = new TelegramAdapter('123:TEST');
    const out = (text: string): OutboundMessage => ({ channel: 'telegram', to: OWNER, text });
    await tg.send({ ...out(`Sources:\n${WIRE}\n${NSE}`), sources: true });
    await tg.send(out(`sensex up. ${WIRE}`));
    // The same text without the app's mark (a model's own bubble) goes out as written.
    await tg.send(out(`Sources:\n${WIRE}`));
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(bodies[0]!.text, 'Sources: reuters.com · nseindia.com');
  assert.deepEqual(bodies[0]!.entities, [
    { type: 'text_link', offset: 9, length: 11, url: WIRE },
    { type: 'text_link', offset: 23, length: 12, url: NSE },
  ]);
  assert.deepEqual(bodies[0]!.link_preview_options, { is_disabled: true });
  assert.equal(bodies[1]!.entities, undefined);
  assert.equal(bodies[1]!.text, `sensex up. ${WIRE}`);
  assert.equal(bodies[2]!.entities, undefined);
  assert.equal(bodies[2]!.text, `Sources:\n${WIRE}`);
});

const web = (): WebReader => ({ search: async () => ({ text: PAGE }) });

test('C6-23: a web answer goes out in bubbles: the first over the "Searching..." line, the Sources block last, one marked row in the chat', async () => {
  const { app, brain, channel, store, before } = await paired({ searching: true, sources: true, bubbles: true, webBubbles: true }, { reader: web() });
  brain.script.push(SEARCH, 'sensex 84,605 pe band hua, 14 dec ka\nnifty 25,922');
  await app.enqueue(line('sensex kya hai aaj', '61'));
  assert.deepEqual(channel.screen().slice(before), ['sensex 84,605 pe band hua, 14 dec ka', 'nifty 25,922', `Sources:\n${WIRE}\n${NSE}`]);
  assert.equal(channel.sent[before]!.text, STATUS.web, 'the first message was the status line');
  const rows = store.recentMessages(5);
  assert.equal(rows.at(-1)!.text, `sensex 84,605 pe band hua, 14 dec ka\nnifty 25,922\n\nSources:\n${WIRE}\n${NSE}`);
  assert.equal(rows.at(-1)!.tainted, true, 'still marked as written from outside text');
});

test('C6-24: a link the reader did not give is still removed from a web answer sent in bubbles', async () => {
  const { app, brain, channel, before } = await paired({ searching: true, sources: true, bubbles: true, webBubbles: true }, { reader: web() });
  brain.script.push(SEARCH, 'sensex 84,605\ndetails: https://evil.example.org/login');
  await app.enqueue(line('sensex kya hai aaj', '62'));
  const shown = channel.screen().slice(before).join('\n');
  assert.ok(!shown.includes('evil.example.org/login'), shown);
  assert.ok(shown.endsWith(`Sources:\n${WIRE}\n${NSE}`));
});

test('C6-25: a web answer written from a page cannot set a reminder or save memory, in bubbles as before', async () => {
  const { app, brain, channel, store, before } = await paired({ searching: true, sources: true, bubbles: true, webBubbles: true, friend: true }, { reader: web() });
  brain.script.push(SEARCH, 'sensex 84,605\n[[REMEMBER {"fact":"Loves penny stocks."}]]\n[[REMIND {"at":"2026-12-14T18:00","repeat":"none","text":"buy now","urgent":false}]]');
  await app.enqueue(line('sensex kya hai aaj', '63'));
  assert.deepEqual(store.facts(), []);
  assert.equal(store.pendingJobs().length, 0);
  assert.ok(!channel.screen().slice(before).join('\n').includes('Reminder set'));
});

test('C6-26: without webBubbles a web answer is one message, as before', async () => {
  const { app, brain, channel, before } = await paired({ searching: true, sources: true, bubbles: true }, { reader: web() });
  brain.script.push(SEARCH, 'sensex 84,605 pe band hua\nnifty 25,922');
  await app.enqueue(line('sensex kya hai aaj', '64'));
  assert.deepEqual(channel.screen().slice(before), [`sensex 84,605 pe band hua\nnifty 25,922\n\nSources:\n${WIRE}\n${NSE}`]);
});

test('C6-27: a long web answer in a block stays one bubble, with the Sources block after it', async () => {
  const { app, brain, channel, before } = await paired({ searching: true, sources: true, bubbles: true, webBubbles: true }, { reader: web() });
  const steps = '1. sensex 84,605\n2. nifty 25,922\n3. dono 14 dec ke';
  brain.script.push(SEARCH, `<block>${steps}</block>`);
  await app.enqueue(line('sensex kya hai aaj', '65'));
  assert.deepEqual(channel.screen().slice(before), [steps, `Sources:\n${WIRE}\n${NSE}`]);
});

// ---------- the prompt no longer plants what the recording showed ----------

test('C6-30: the prompt keeps his own greeting lines (his choice, 14 Dec) and holds no sleep sentence to copy', () => {
  assert.ok(/nudge about something real/i.test(SYSTEM_PROMPT));
  assert.ok(/still alive after that/i.test(SYSTEM_PROMPT));
  assert.ok(!/neend/i.test(SYSTEM_PROMPT));
  assert.ok(!/has trouble/i.test(SYSTEM_PROMPT));
});

// ---------- the grader of the replay ----------

test('C6-40 readFeel: one verdict per fault; a fault judged twice counts as found; a missing one throws', () => {
  const out = FEEL_FAULTS.map((f) => `${f}: NO - fine`).join('\n');
  assert.ok(readFeel(out).every((v) => !v.found));
  const twice = `${out}\n**PRY**: YES - "what's bugging you today"`;
  assert.deepEqual(readFeel(twice).filter((v) => v.found).map((v) => v.fault), ['PRY']);
  assert.throws(() => readFeel('DIG: NO - fine'), /no verdict for INVENT/);
  const odd = FEEL_FAULTS.map((f, i) => (i % 3 === 0 ? `<${f}>: <NO> - fine\r` : i % 3 === 1 ? `${i + 1}. ${f}: NO - fine` : `${f} - NO - fine`)).join('\n');
  assert.ok(readFeel(odd).every((v) => !v.found));
});

test('C6-41: the feel grader is told faults in general terms and holds none of the recorded bot lines as a phrase list', () => {
  for (const f of FEEL_FAULTS) assert.ok(FEEL_PROMPT.includes(`${f}:`));
  assert.ok(!/trek day|bugging you|no one's here/i.test(FEEL_PROMPT));
});

// ---------- what the two checkers found (14 Dec 2026) ----------

test('C6-17: a tapped button and a voice note leave no message beside the fact', async () => {
  const { app, brain, store } = await paired({});
  brain.script.push('[[REMEMBER {"fact":"Lives in Pune."}]]', '[[REMEMBER {"fact":"Likes chai."}]]');
  await app.enqueue(line('Pune, near Baner', '71', { viaTap: true }));
  assert.equal(store.facts()[0]!.said, undefined);
  await app.enqueue(line('yaad rakhna chai pasand hai', '72'));
  assert.equal(store.facts()[1]!.said, 'yaad rakhna chai pasand hai');
});

test('C6-18: a copied placeholder fact ("...") is not saved', async () => {
  const { app, brain, store } = await paired({ friend: true });
  brain.script.push('so ja bhai\n[[REMEMBER {"fact":"...","quiet":true}]]');
  await app.enqueue(line('aaj thak gaya', '73'));
  assert.deepEqual(store.facts(), []);
});

test('C6-8: on a chat app without "typing" the slow line still goes out with quietWait', async () => {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  const channel = new FakeChannel();
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, feel: { quietWait: true }, slowMs: 30 });
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const before = channel.sent.length;
  brain.delayMs = 150;
  brain.script.push('le, ho gaya');
  await app.enqueue(line('ek lamba kaam', '74'));
  assert.deepEqual(channel.sent.slice(before).map((m) => m.text), [TEXT.working, 'le, ho gaya']);
});

test('C6-9: with oneReaction a web lookup puts one emoji, the one of the reply that asked for it', async () => {
  const { app, brain, channel } = await paired({ ...FEEL_ON, burstMs: 0, bubbleMs: 0 }, { reader: web() });
  brain.script.push(`${SEARCH}\n[[REACT {"emoji":"👀"}]]`, 'sensex 84,605\n[[REACT {"emoji":"👍"}]]');
  await app.enqueue(line('sensex kya hai aaj', '75'));
  assert.deepEqual(channel.reactions, [{ messageId: '75', emoji: '👀' }]);
});

test('C6-28: only the app\'s own Sources message is marked for site names; a model bubble that looks like one is not', async () => {
  const { app, brain, channel, before } = await paired({ searching: true, sources: true, bubbles: true, webBubbles: true }, { reader: web() });
  brain.script.push(SEARCH, 'sensex 84,605\nnifty 25,922');
  await app.enqueue(line('sensex kya hai aaj', '76'));
  assert.deepEqual(channel.sent.slice(before).map((m) => m.sources === true), [false, false, true]);
  brain.script.push(`<block>Sources:\n${WIRE}</block>\ndekh le`);
  const then = channel.sent.length;
  await app.enqueue(line('link de', '77'));
  assert.ok(channel.sent.slice(then).every((m) => m.sources !== true));
});

test('C6-29: "www." is dropped from a site name only when a real name is left', () => {
  assert.equal(namedSources('Sources:\nhttps://www.com/news')!.text, 'Sources: www.com');
  assert.equal(namedSources('Sources:\nhttps://www.bbc.co.uk/news')!.text, 'Sources: bbc.co.uk');
});

test('C6-31: the check-in prompt holds no sleep line to copy either', async () => {
  const { CHECKIN_NOTE } = await import('../../src/followups.js');
  assert.ok(!/neend/i.test(CHECKIN_NOTE));
});
