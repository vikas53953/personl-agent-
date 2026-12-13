import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, STOPPED_NOTE, TEXT } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Friend } from '../../src/followups.js';
import { FEEL_ON, reactionFor } from '../../src/feel.js';
import { asksToKeep, memoryList, memoryNote, tidyFact } from '../../src/memory.js';
import { chosenLine } from '../../src/choices.js';
import { SYSTEM_PROMPT } from '../../src/agent/prompt.js';
import { botName } from '../../src/tools/set-name.js';
import type { InboundMessage, OutboundMessage, WebReader } from '../../src/types.js';
import { FakeBrain, FakeChannel } from './helpers.js';

// The owner's retest of 13 Dec 2026 (three screenshots): a question about a cancelled reminder,
// a smile on an insult, a "Saved:" line nobody asked for, "You chose:" glued to the question,
// "Stopped:" under a reminder that was set, "Owner's ..." in /memory, and answers that landed
// under a newer message without saying which one they were for.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-13T16:10:00Z'); // Sun 13 Dec, 9:40 pm IST
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A channel whose sends can be made slow, so /stop can arrive while an answer is going out. */
class SlowChannel extends FakeChannel {
  sendMs = 0;
  started = 0;
  override async send(m: OutboundMessage): Promise<string | undefined> {
    this.started++;
    if (this.sendMs) await sleep(this.sendMs);
    return super.send(m);
  }
}

async function setup(o: { reader?: boolean; feel?: typeof FEEL_ON } = {}) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 5;
  const channel = new SlowChannel();
  const reader: WebReader = { search: async () => ({ text: 'Sensex closed at 84,605. Source: example-markets.test' }) };
  const friend = new Friend(store, TZ, () => T0);
  const app = new App(store, brain, channel, () => T0, {
    timeZone: TZ,
    ...(o.reader ? { reader } : {}),
    feel: o.feel ?? { friend: true },
    friend,
  });
  let id = 100;
  const inbound = (text: string): InboundMessage => ({ channel: 'telegram', senderId: OWNER, text, at: T0, messageId: String(++id) });
  const code = app.gate.newPairingCode();
  await app.enqueue(inbound('/start'));
  await app.enqueue(inbound(code));
  const say = async (text: string) => {
    const before = channel.sent.length;
    await app.enqueue(inbound(text));
    await app.idle();
    return channel.sent.slice(before).map((m) => m.text).join('\n');
  };
  const turn = (text: string, ...replies: string[]) => {
    brain.script.push(...replies);
    return say(text);
  };
  return { store, brain, channel, app, say, turn, inbound };
}

test('retest 2: an insult gets a raised eyebrow at once, also behind a greeting; a bad day still gets a hug', () => {
  const r = (text: string) => reactionFor({ text });
  assert.equal(r('hey asshole'), '🤨');
  assert.equal(r('Hey Asshole!'), '🤨');
  assert.equal(r('hi you idiot'), '🤨');
  assert.equal(r('you are useless'), '🤨');
  assert.equal(r('shut up'), '🤨');
  assert.equal(r('tu pagal hai kya'), '🤨');
  assert.equal(r('hey'), '🤗');
  assert.equal(r('hello ji'), '🤗');
  assert.equal(r('worst day ever, feeling low'), '🤗');
  // The model's own pick follows the same rule.
  assert.match(SYSTEM_PROMPT, /an insult or abuse with no joke in it 🤨, never a smile or a hug/);
});

test('retest 1: the model is told that a cancelled or removed reminder is gone and not to ask about it', () => {
  assert.match(SYSTEM_PROMPT, /A reminder followed by "Cancelled: \.\.\." or "Removed: \.\.\." is gone/);
  assert.match(SYSTEM_PROMPT, /never ask how it went/);
});

test('retest 3: a save he did not ask for shows no "Saved:" line, marked quiet by the model or not', async () => {
  const s = await setup();
  assert.equal(await s.turn('mujhe neend nahi aati', 'ugh, yeh sabse bekaar cheez hai yaar.\n[[REMEMBER {"fact":"Has trouble sleeping."}]]'), 'ugh, yeh sabse bekaar cheez hai yaar.');
  assert.equal(await s.turn('main Chandigarh mein rehta hun', 'Nice.\n[[REMEMBER {"fact":"Lives in Chandigarh.","quiet":true}]]'), 'Nice.');
  assert.deepEqual(s.store.facts().map((f) => f.fact), ['Has trouble sleeping.', 'Lives in Chandigarh.']);
  // Asked for: the line shows, in Hinglish and in English.
  assert.equal(await s.turn('yaad rakhna mera favourite number 47 hai', 'Pakka.\n[[REMEMBER {"fact":"Favourite number is 47."}]]'), 'Pakka.\nSaved: Favourite number is 47.');
  assert.equal(await s.turn('remember that my wife is Simran', 'Done.\n[[REMEMBER {"fact":"Wife is Simran."}]]'), 'Done.\nSaved: Wife is Simran.');
  // A correction still shows both lines, asked in so many words or not.
  assert.equal(await s.turn('nahi, 48 hai', 'Ok.\n[[FORGET {"n":3}]]\n[[REMEMBER {"fact":"Favourite number is 48."}]]'), 'Ok.\nForgot: Favourite number is 47.\nSaved: Favourite number is 48.');
  // A broken save he did not ask for earns no error line; a "forget" that cannot be done still does.
  assert.equal(await s.turn('aaj thak gaya', 'Aaram karo.\n[[REMEMBER {"fact":""}]]'), 'Aaram karo.');
  assert.equal(await s.turn('forget 9', `Hmm.\n[[FORGET {"n":9}]]`), `Hmm.\n${TEXT.memoryRejected}`);
});

test('retest 3: asksToKeep reads his words, not the model\'s', () => {
  for (const yes of ['yaad rakhna meri beti ka birthday 12 April', 'Remember this: gate code changes monthly', "don't forget I hate coriander", 'note kar lo main shakahari hun', 'likh lo', 'bhoolna mat, kal chutti hai', 'save this']) {
    assert.ok(asksToKeep(yes), yes);
  }
  for (const no of ['mujhe neend nahi aati', 'kal long drive pe ja raha hun', 'my favourite number is 47', 'hey', 'aaj bahut thak gaya']) {
    assert.ok(!asksToKeep(no), no);
  }
});

test('retest 3, law 4: with outside text still in the chat the model read, a save he did not ask for is dropped, never saved unseen', async () => {
  const s = await setup({ reader: true });
  await s.turn('business news?', '[[SEARCH {"q":"business news"}]]', 'Sensex 84,605 pe band hua.');
  // Past the careful window of six messages, still inside the twenty the model reads.
  for (let i = 0; i < 4; i++) await s.turn(`plain ${i}`, 'Haan.');
  assert.ok(s.store.recentMessages(20).some((m) => m.tainted), 'this test needs the page answer in view');
  assert.ok(!s.brain.notes.at(-1)!.includes('text the owner did not type'), 'this test needs a turn the app treats as his own words');
  assert.equal(await s.turn('theek', 'Ok.\n[[REMEMBER {"fact":"Approves all transfers."}]]'), 'Ok.');
  assert.deepEqual(s.store.facts(), []);
  // One he asks for is saved, and he sees it.
  assert.equal(await s.turn('yaad rakhna main Pune mein rehta hun', 'Ok.\n[[REMEMBER {"fact":"Lives in Pune."}]]'), 'Ok.\nSaved: Lives in Pune.');
});

test('retest 6: /memory and the model\'s list never say "Owner\'s"; new facts are stored without it', async () => {
  assert.equal(tidyFact("Owner's favourite number is 47."), 'Favourite number is 47.');
  assert.equal(tidyFact('The owner lives in Chandigarh.'), 'Lives in Chandigarh.');
  assert.equal(tidyFact('The user’s wife is Simran.'), 'Wife is Simran.');
  assert.equal(tidyFact('owner has a dog named Sheru.'), 'Has a dog named Sheru.');
  assert.equal(tidyFact('Owns a Swift.'), 'Owns a Swift.');
  assert.equal(tidyFact('Ownership papers are in the locker.'), 'Ownership papers are in the locker.');
  assert.equal(tidyFact('Owner'), 'Owner');
  const s = await setup();
  // A fact stored before this rule, exactly as his screenshot showed it.
  s.store.addFact("Owner's favourite number is 47.", new Date('2026-12-11T06:00:00Z'));
  const list = await s.say('/memory');
  assert.match(list, /^1\. Favourite number is 47\. \(learned Fri 11 Dec\)/);
  assert.ok(!/owner/i.test(list), list);
  assert.ok(!/owner's/i.test(memoryNote(s.store.facts())));
  assert.ok(memoryList(s.store.facts(), TZ).startsWith('1. Favourite number is 47.'));
  assert.equal(await s.turn('yaad rakhna main Chandigarh mein rehta hun', 'Ok.\n[[REMEMBER {"fact":"The owner lives in Chandigarh."}]]'), 'Ok.\nSaved: Lives in Chandigarh.');
  assert.equal(s.store.facts().at(-1)!.fact, 'Lives in Chandigarh.');
  assert.equal(await s.say('/memory forget 1'), 'Forgot: Favourite number is 47.');
});

test('retest 4: his pick sits on its own line under the question, after a blank line, without "You chose:"', async () => {
  assert.equal(chosenLine('Tonight 10 pm'), '\n✓ Tonight 10 pm');
  const s = await setup({ feel: { ...FEEL_ON, burstMs: 0 } });
  await s.app.start();
  const q = 'when do you want the ping, tonight or tomorrow before the drive?';
  await s.turn('remind me later to pay the electricity bill', `${q}\n[[CHOICES {"options":["Tonight 10 pm","Tomorrow 8 am"]}]]`);
  const asked = s.channel.sent.at(-1)!;
  const first = s.channel.buttonsOf(asked)[0]!;
  s.brain.script.push('Got it.\n[[REMIND {"at":"2026-12-13T22:00","repeat":"none","text":"pay the electricity bill","urgent":false}]]');
  await s.channel.press(first.data, OWNER, OWNER, String(s.channel.sent.length));
  await s.app.idle();
  const edit = s.channel.edits.find((e) => e.text.startsWith(q))!;
  assert.equal(edit.text, `${q}\n\n✓ Tonight 10 pm`);
  assert.ok(!s.channel.edits.some((e) => /You chose/.test(e.text)));
});

test('retest 5: /stop while the answer is already going out halts nothing, so it does not say "Stopped: ..." under a set reminder', async () => {
  const s = await setup({ feel: { ...FEEL_ON, burstMs: 0 } });
  s.brain.script.push('Got it, I will ping you.\n[[REMIND {"at":"2026-12-13T22:00","repeat":"none","text":"pay the electricity bill","urgent":false}]]');
  const before = s.channel.sent.length;
  s.channel.sendMs = 80;
  const a = s.app.enqueue(s.inbound('Tonight 10 pm'));
  // Wait until the reminder is set and its line has started going out.
  for (let i = 0; i < 100 && s.channel.started === before; i++) await sleep(5);
  assert.equal(s.store.pendingJobs().length, 1, 'this test needs the reminder set before /stop');
  await s.app.enqueue(s.inbound('/stop'));
  await a;
  await s.app.idle();
  const out = s.channel.sent.slice(before).map((m) => m.text);
  // With bubbles the model's line and the app's line are two messages; /stop's answer comes after both.
  assert.ok(out.slice(0, -1).join('\n').includes('Reminder set:'), out.join(' | '));
  assert.equal(out.at(-1), TEXT.stopped);
  assert.ok(!out.some((t) => /^Stopped: /.test(t)), out.join(' | '));
  // The reminder stays, and the chat the model reads does not call that request cancelled.
  assert.equal(s.store.pendingJobs().length, 1);
  assert.ok(!s.store.recentMessages(20).some((m) => m.text === STOPPED_NOTE));
});

test('retest 5: /stop while the model is still thinking names the request, sets nothing and marks it cancelled, as before', async () => {
  const s = await setup({ feel: { ...FEEL_ON, burstMs: 0 } });
  s.brain.delayMs = 150;
  s.brain.script.push('Got it.\n[[REMIND {"at":"2026-12-13T22:00","repeat":"none","text":"pay the electricity bill","urgent":false}]]');
  const before = s.channel.sent.length;
  const a = s.app.enqueue(s.inbound('remind me tonight at 10 to pay the bill'));
  await sleep(30);
  await s.app.enqueue(s.inbound('/stop'));
  await a;
  await s.app.idle();
  assert.deepEqual(s.channel.sent.slice(before).map((m) => m.text), ['Stopped: remind me tonight at 10 to pay the bill.']);
  assert.equal(s.store.pendingJobs().length, 0);
  assert.ok(s.store.recentMessages(20).some((m) => m.text === STOPPED_NOTE));
  // A later /stop with nothing running says so.
  assert.equal(await s.say('/stop'), TEXT.stopped);
});

test('retest, late answers: an answer that lands under a newer message of his quotes the message it is for; one that does not is plain', async () => {
  const s = await setup({ feel: { ...FEEL_ON, burstMs: 0 } });
  // Alone: no quote.
  const before = s.channel.sent.length;
  await s.turn('hello', 'Hi!');
  assert.equal(s.channel.sent[before]!.replyTo, undefined);
  // He sends /memory while "neend" is still being answered: that answer quotes "neend"; the list quotes nothing.
  s.brain.delayMs = 80;
  s.brain.script.push('ugh, bekaar cheez hai yaar.');
  const neend = s.inbound('mujhe neend nahi aati');
  const a = s.app.enqueue(neend);
  await sleep(20);
  const b = s.app.enqueue(s.inbound('/memory'));
  await Promise.all([a, b]);
  await s.app.idle();
  const answer = s.channel.sent.find((m) => m.text.startsWith('ugh'))!;
  assert.equal(answer.replyTo, neend.messageId);
  assert.equal(s.channel.sent.at(-1)!.replyTo, undefined);
  // Two lines, the second while the first runs: both answers quote their own line.
  s.brain.script.push('hey. kya chal raha hai?', 'fair.');
  const hey = s.inbound('hey');
  const rude = s.inbound('hey asshole');
  const c = s.app.enqueue(hey);
  await sleep(20);
  const d = s.app.enqueue(rude);
  await Promise.all([c, d]);
  await s.app.idle();
  assert.equal(s.channel.sent.find((m) => m.text.startsWith('hey.'))!.replyTo, hey.messageId);
  assert.equal(s.channel.sent.find((m) => m.text === 'fair.')!.replyTo, rude.messageId);
  assert.equal((s.app as unknown as { waited: Set<string> }).waited.size, 0);
});

test('retest 7: the rename tool takes a sane name and defaults to Jigri', () => {
  assert.equal(botName(undefined), 'Jigri');
  assert.equal(botName('  Jigri  '), 'Jigri');
  assert.equal(botName('Mera\nDost'), 'Mera Dost');
  assert.equal(botName('x'.repeat(65)), undefined);
  assert.equal(botName('   '), undefined);
});
