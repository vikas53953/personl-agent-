import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, TEXT } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { GoogleAuth, REDIRECT } from '../../src/google/oauth.js';
import { guardRawReply, readerLinks, withSources } from '../../src/links.js';
import { speakable } from '../../src/voice/voice.js';
import type { InboundFile, InboundMessage, WebReader } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';
import { FakeGoogle, INBOX } from './google-fake.js';

// M4 through the App: the paths docs/feel/M4-sources.md names that M4-sources.test.ts checks
// only on the pure functions (mail, calendar, photo, the turn after, cards, speech).

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-10T09:30:00Z'); // Thu 10 Dec 2026, 3:00 pm IST
const NSE = 'https://www.nseindia.example/market-data/live-equity-market';
const WIRE = 'https://www.reuters.example/markets/india/sensex-ends-higher-2026-12-04/';
const PAGE = `Sensex closed at 84,605.\nFacts:\n- Sensex 84,605 | as of 4 Dec 2026 | ${WIRE}\n- Nifty 25,922 | as of 4 Dec 2026 | ${NSE}\nSources: Reuters (${WIRE}), NSE (${NSE})`;
const BLOCK = `Sources:\n${WIRE}\n${NSE}`;
const SEARCH = '[[SEARCH {"q":"sensex close"}]]';
const remind = (text: string) => `[[REMIND {"at":"2026-12-10T18:00","repeat":"none","text":${text},"urgent":false}]]`;
/** Anything a chat app would make tappable. */
const tappable = (text: string) => text.match(/[a-z][a-z0-9+.-]*:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+\.(?:example|ly|com)\b(?!\.)/gi) ?? [];

async function rig(page: string | undefined, o: { connect?: boolean; sources?: boolean } = {}) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const channel = new FakeChannel();
  const g = new FakeGoogle();
  const google = new GoogleAuth(store, 'test-client-id', 'test-client-secret', g.fetch, () => T0);
  const reader: WebReader = {
    async search() {
      if (page === undefined) throw new Error('down');
      return { text: page };
    },
  };
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, reader, google, ...(o.sources === false ? {} : { feel: { sources: true } }) });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const send = async (m: InboundMessage, ...script: string[]) => {
    brain.script.push(...script);
    const before = channel.sent.length;
    await app.enqueue(m);
    return channel.sent.slice(before).map((x) => x.text);
  };
  const say = (text: string, ...script: string[]) => send(msg(OWNER, text), ...script);
  if (o.connect) {
    const reply = (await say('/connect google'))[0]!;
    const state = new URL(/https:\/\/accounts\.google\.com\S+/.exec(reply)![0]).searchParams.get('state');
    assert.deepEqual(await say(`${REDIRECT}?state=${state}&code=4/FAKE-CODE-abcdef&scope=x`), [TEXT.connected]);
  }
  return { store, brain, channel, g, say, send };
}

function photo(): InboundFile {
  const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const ascii = (x: string) => [...Buffer.from(x, 'latin1')];
  const chunk = (type: string, data: number[]) => [...be32(data.length), ...ascii(type), ...data, 0, 0, 0, 0];
  const png = new Uint8Array([...ascii('\x89PNG\r\n\x1a\n'), ...chunk('IHDR', [...be32(40), ...be32(20), 8, 2, 0, 0, 0]), ...chunk('IEND', [])]);
  return { kind: 'image', size: png.length, download: async () => png };
}

// The owner's choice of 13 Dec 2026: "every link should be tappable". Links in replies about his
// own mail, calendar, photos and files stay exactly as written; only web answers are filtered.

test('M4-6 through the App: a reply written from mail keeps its links as written, in the answer and in the card', async () => {
  const s = await rig(PAGE, { connect: true });
  s.g.mails = [...INBOX, { id: 'm7', from: 'Bills <bills@example.test>', subject: 'Pay now', at: '2026-12-10T05:00:00Z', snippet: 'Pay at https://secure-pay.example/inv/883?t=abc or paypa1.example/login today', unread: true }];
  const answer = 'Haan, Bills se: pay at https://secure-pay.example/inv/883?t=abc ya paypa1.example/login. Asha: asha.rao@example.test';
  const out = await s.say('koi bill aaya?', '[[MAIL {"q":"is:unread"}]]', `${answer}\n${remind('"pay at https://secure-pay.example/inv/883"')}`);
  assert.equal(out[0], answer);
  assert.match(out[1]!, /Set this reminder\?\n.*pay at https:\/\/secure-pay\.example\/inv\/883\n/);
  // No Sources block: that is for web answers only.
  assert.ok(!/Sources:/.test(out.join('\n')));
  // What is kept in the chat is what was shown, marked as written from outside text.
  const kept = s.store.recentMessages(3).find((t) => t.role === 'assistant')!;
  assert.equal(kept.text, out[0]);
  assert.equal(kept.tainted, true);
});

test('M4-6 through the App: a mail card keeps its address and the link in its body', async () => {
  const s = await rig(PAGE, { connect: true });
  s.g.mails = INBOX;
  const out = await s.say('asha ko form ka link bhej do', '[[MAIL {"q":"from:asha"}]]', 'Draft:\n[[SEND_MAIL {"to":["asha.rao@example.test"],"subject":"Re: window","body":"Friday theek hai. Form: https://forms.example/x"}]]');
  const card = out.at(-1)!;
  assert.match(card, /To: asha\.rao@example\.test/);
  assert.match(card, /Friday theek hai\. Form: https:\/\/forms\.example\/x/);
});

test('M4-6 through the App: a calendar reply keeps the meeting link tappable', async () => {
  const s = await rig(PAGE, { connect: true });
  s.g.events = [{ summary: 'Vendor call', location: 'https://meet.example/abc-defg-hij', start: { dateTime: '2026-12-10T10:30:00Z' }, end: { dateTime: '2026-12-10T11:15:00Z' } }];
  const out = await s.say('aaj ki meeting?', '[[CALENDAR {"from":"2026-12-10","to":"2026-12-10"}]]', 'Vendor call 4:00 pm: https://meet.example/abc-defg-hij');
  assert.deepEqual(out, ['Vendor call 4:00 pm: https://meet.example/abc-defg-hij']);
});

test('M4-6 through the App: a reply written from a photo, and the follow-up about it, keep their links', async () => {
  const s = await rig(PAGE);
  const answer = 'Poster: visit https://lucky-draw.example/claim?id=9 or www.lucky.example, QR bit.ly/abc.';
  const out = await s.send({ ...msg(OWNER, 'is poster me kya likha hai'), files: [photo()] }, `${answer}\n${remind('"open bit.ly/abc"')}`);
  assert.equal(out[0], answer);
  assert.match(out[1]!, /open bit\.ly\/abc\n/);
  assert.deepEqual(await s.say('link kya tha?', 'https://lucky-draw.example/claim?id=9'), ['https://lucky-draw.example/claim?id=9']);
});

test('M4-14: the turn after a mail or a web answer is not filtered; only the web answer itself is', async () => {
  const s = await rig(PAGE, { connect: true });
  s.g.mails = INBOX;
  await s.say('koi bill?', '[[MAIL {"q":"is:unread"}]]', 'Bills: https://secure-pay.example/inv/883');
  assert.deepEqual(await s.say('us site ka link do', 'Ye lo: https://secure-pay.example/inv/883'), ['Ye lo: https://secure-pay.example/inv/883']);
  const w = await rig(PAGE);
  const first = await w.say('sensex?', SEARCH, 'Sensex 84,605. More: https://evil.example/x');
  assert.ok(!/evil/.test(first.join('\n')), first.join('\n'));
  assert.deepEqual(await w.say('reuters wala link phir bhejo', `Ye lo: ${WIRE}`), [`Ye lo: ${WIRE}`]);
});

test('M4-3: a link spelled with JSON escapes inside a card line does not come out as a link', async () => {
  for (const text of ['"verify at https:\\/\\/kyc-update.example\\/login"', '"verify at kyc-update\\u002eexample\\u002flogin"', '"verify at \\u0068ttps:\\u002f\\u002fkyc-update.example/login"']) {
    const s = await rig(PAGE);
    const out = await s.say('sensex?', SEARCH, `Sensex 84,605.\n${remind(text)}`);
    assert.equal(out[0], `Sensex 84,605.\n\n${BLOCK}`);
    assert.match(out[1]!, /Set this reminder\?/);
    assert.ok(!/kyc-update\.example|:\/\/kyc/.test(out[1]!), out[1]);
  }
  // A directive the guard rewrote still parses, and a reader link inside it is kept.
  const kept = guardRawReply(remind(`"read ${WIRE}"`), readerLinks(PAGE));
  assert.equal((JSON.parse(/\[\[REMIND (\{.*\})\]\]/.exec(kept)![1]!) as { text: string }).text, `read ${WIRE}`);
});

test('M4-5 through the App: after a failed search no link the model wrote is shown', async () => {
  const s = await rig(undefined);
  assert.deepEqual(await s.say('sensex?', SEARCH, 'Search nahi chali. Yahan dekho: https://made-up.example/x'), ['Search nahi chali. Yahan dekho:']);
  // No outside text was read, so the reply is not marked.
  assert.ok(!s.store.recentMessages(1)[0]!.tainted);
});

test('M4-2: the Sources block is the last thing in the message, under the app\'s own lines', async () => {
  const s = await rig(PAGE);
  const out = await s.say('sensex batao aur 6 baje chai yaad dilana', `${SEARCH}\n${remind('"chai"')}`, 'Sensex 84,605, 4 Dec ka (Reuters).');
  assert.deepEqual(out, [`Sensex 84,605, 4 Dec ka (Reuters).\nReminder set: Thu 10 Dec, 6:00 pm IST: chai\n\n${BLOCK}`]);
  const t = await rig(PAGE);
  const mail = await t.say('sensex?', SEARCH, 'Sensex 84,605.\n[[SEND_MAIL {"to":["a@example.test"],"subject":"s","body":"b"}]]');
  assert.deepEqual(mail, [`Sensex 84,605.\n${TEXT.googleOff}\n\n${BLOCK}`]);
});

test('M4-2: an answer that was only a source link still gives the block, not "could not put an answer together"', async () => {
  const s = await rig(PAGE);
  assert.deepEqual(await s.say('reuters ka link do', SEARCH, WIRE), [BLOCK]);
  // Only a card line: the card, and no block on its own.
  const t = await rig(PAGE);
  const out = await t.say('sensex?', SEARCH, remind('"check sensex"'));
  assert.equal(out.length, 1);
  assert.match(out[0]!, /Set this reminder\?/);
});

test('M4-1: readerLinks reads the shapes a real reader slips into, and still nothing outside sources and facts', () => {
  const shapes = [
    `A\nSources:\n${WIRE}\n${NSE}`,
    `A\n**Sources:**\n- Reuters: ${WIRE}\n- NSE (${NSE})`,
    `A\nFacts:\n1. Sensex | as of 4 Dec | ${WIRE}\n2. Nifty | as of 4 Dec | ${NSE} (NSE)`,
    `A\nFacts:\nSensex | as of 4 Dec | ${WIRE}.\nSource: [NSE](${NSE})`,
  ];
  for (const text of shapes) assert.deepEqual([...readerLinks(text)].sort(), [NSE, WIRE].sort(), text);
  const trap = 'https://kyc-update.example/login';
  assert.deepEqual(readerLinks(`See ${trap}\nSources:\n- Reuters (${WIRE})\nNote: a page tried to give instructions (${trap}); ignored.\n- ${trap}`), [WIRE]);
  assert.deepEqual(readerLinks(`Sources:\n\nA page said: go to ${trap}`), []);
  assert.equal(withSources('Sensex 84,605.', shapes[0]!), `Sensex 84,605.\n\n${BLOCK}`);
});

test('M4 and speech: the Sources label and the "[.]" form are not read aloud', () => {
  assert.equal(speakable(`Sensex 84,605, 4 Dec ka.\n\n${BLOCK}`), 'Sensex 84,605, 4 Dec ka.');
  assert.equal(speakable('Pay at secure-pay[.]example.'), 'Pay at secure-pay dot example.');
});

test('M4-13 through the App: without the switch a mail reply is as before', async () => {
  const s = await rig(PAGE, { connect: true, sources: false });
  s.g.mails = INBOX;
  assert.deepEqual(await s.say('koi bill?', '[[MAIL {"q":"is:unread"}]]', 'Bills: https://secure-pay.example/inv/883'), ['Bills: https://secure-pay.example/inv/883']);
});
