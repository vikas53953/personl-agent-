import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser } from '../../src/picture.js';
import { Store } from '../../src/store.js';
import { ERRAND_SCOPES, GoogleAuth, type FetchLike } from '../../src/google/oauth.js';
import { ErrandMail } from '../../src/errand-mail.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import type { BrainOptions, BrainReply, ChatTurn } from '../../src/types.js';
import { FakeBrain } from './helpers.js';
import { FakeGoogle, type FakeMail } from './google-fake.js';
import { fakeRunner } from './errand-fake.js';
import { BOX_ADDRESS, OWN_ADDRESS, PLUS_ADDRESS, joinMail, mailApp, mailSetup, signIn } from '../real-ai/errand-mail-kit.js';

// Sprint 6, milestone 4, independent review, checker B (behaviour, feel and reliability). Each probe fails on e36d22b
// for the reason in its title and passes once that is fixed. No port is opened; B1 uses the real browser on the
// made-up web of tests/real-ai/errand-kit.ts with the scripted runner of milestone 2.

const SKIP = findBrowser() ? false : 'no browser on this machine';
const MIN = 60_000;
const NOON = new Date('2026-12-16T06:30:00Z'); // 12:00 in Asia/Kolkata

type Step = (call: ToolCall, history: ChatTurn[], opts: BrainOptions) => Promise<string>;
class FakeHands implements HandsRunner {
  steps: Step[] = [];
  runs: { history: ChatTurn[]; note: string | undefined }[] = [];
  async run(history: ChatTurn[], opts: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
    this.runs.push({ history, note: opts.note });
    const step = this.steps.shift() ?? (async () => 'ok');
    return { text: await step(opts.call, history, opts), model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
}
class CheckBrain extends FakeBrain {
  override async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    if (opts.note?.includes('Answer with one word, YES or NO')) return { text: 'YES', model: 'fake', inputTokens: 1, outputTokens: 1 };
    return super.reply(history, opts);
  }
}
class Writer extends FakeBrain {
  override async reply(): Promise<BrainReply> {
    return { text: 'Done.', model: 'fake-writer', inputTokens: 1, outputTokens: 1 };
  }
}
const noRunner = { run: async () => '' };

function mailTo(id: string, to: string[], now: Date, ago: number, more: Partial<FakeMail> = {}): FakeMail {
  return { id, from: `Shop ${id} <orders@shop.example.test>`, subject: `Order ${id}`, at: new Date(now.getTime() - ago).toISOString(), snippet: `About order ${id}.`, body: `Text of ${id}.`, deliveredTo: to, to: to[0] ?? '', ...more };
}

async function tickTwice(m: ErrandMail, now: Date, send: (t: string) => Promise<void>): Promise<void> {
  await m.tick(now, send);
  await m.idle();
  await m.tick(now, send);
}

test('B1 (S6-A3): a code mail from an earlier try, 20 minutes before this errand began, is handed to the runner as the newest mail with nothing that tells it apart from this errand\'s mail', { skip: SKIP, timeout: 120_000 }, async () => {
  const hands = new FakeHands();
  const fake = fakeRunner();
  // This errand's own mail comes a minute after the sign-up (it never comes inside this probe).
  const k = await mailApp({ hands, brain: new CheckBrain(), runner: fake.runner, writer: new Writer(), delayMs: 60_000 });
  try {
    // An earlier sign-up on the same site left its code at the address 20 minutes ago.
    k.deliver({ ...joinMail(PLUS_ADDRESS, new Date(Date.now() - 20 * MIN), 'old'), body: 'Welcome to Join Test.\nYour code is 111111.', snippet: 'Your code is 111111.' });
    fake.script([{ tool: 'read_my_mail' }, { tool: 'finish', args: { done: false, report: 'Read the mail.' } }]);
    hands.steps.push(async (call) => {
      await call('run_errand', { task: 'Make me a free account on join.test, name Asha Verma', site: 'https://join.test/' });
      return 'On it.';
    });
    await k.say('Make me a free account on join.test, name Asha Verma');
    await k.app.errandIdle();
    const answer = fake.log().find((l) => l.tool === 'read_my_mail')!.text!;
    const start = fake.log()[0]!.start!.content[0]!.text!;
    // The runner cannot tell the old code from a fresh one: the read does not mark mail from before the errand, and
    // the runner's one message gives the date but not the time, so "Received: 11:xx" cannot be compared with anything.
    const marked = /before (this|the) errand|before it (started|began)|earlier errand/i.test(answer);
    const timeGiven = /\b\d{1,2}:\d{2}\b/.test(start);
    assert.ok(!answer.includes('111111') || marked || timeGiven, `the stale code is given as the newest mail, unmarked:\n${answer}\n---\n${start}`);
  } finally {
    await k.close();
    fake.done();
  }
});

test('B2 (S6-A3): a usual HTML-only sign-up mail (every link wrapped in a click-tracking address, as mail services do; a logo and three menu links before the words) loses its code and its confirm link to the 1,500-character cut', async () => {
  const now = NOON;
  const s = await mailSetup({ now: () => now });
  const trk = (n: number) => `https://click.e.shop.example.test/ls/click?upn=u001.${'A1b2C3d4E5'.repeat(22)}-${n}`;
  const html = `<!DOCTYPE html><html><head><style>body{font-family:Arial}</style></head><body><div style="display:none">Confirm your address to start shopping.</div><table>
<tr><td><a href="${trk(1)}"><img src="https://img.example.test/logo.png" alt="Shop"></a></td></tr>
<tr><td><a href="${trk(2)}">Shop</a> | <a href="${trk(3)}">Deals</a> | <a href="${trk(4)}">Account</a></td></tr>
<tr><td><h1>Confirm your email</h1><p>Hi Asha, tap the button to confirm your address.</p><a href="${trk(5)}&t=CONFIRM-77">Confirm email</a><p>Or use code <b>482913</b></p></td></tr></table></body></html>`;
  s.g.mails.push(mailTo('h1', [PLUS_ADDRESS], now, MIN, { body: undefined, html, subject: 'Confirm your email' }));
  const got = await s.errandMail.read(60);
  assert.equal(got.length, 1);
  assert.ok(got[0]!.text.includes('482913') && got[0]!.text.includes('CONFIRM-77'), `the code or the link is cut off (${got[0]!.text.length} chars):\n${got[0]!.text.slice(-200)}`);
});

test('B3 (S6-A3, S6-A4): mail Gmail filed as spam (common for a first mail from a new site, and nobody opens the helper mailbox) is never found: Gmail\'s list leaves out Spam unless asked', async () => {
  // The stand-in Google, with Gmail's rule: messages.list leaves out SPAM and TRASH unless includeSpamTrash=true or the search says in:spam / in:anywhere.
  const now = NOON;
  const store = new Store(':memory:');
  const g = new FakeGoogle();
  g.profile = OWN_ADDRESS;
  g.honourQuery = true;
  const spam = new Set<string>(['s1']);
  const gmail: FetchLike = async (url, init) => {
    const u = new URL(url);
    const listing = u.hostname === 'gmail.googleapis.com' && u.pathname === '/gmail/v1/users/me/messages';
    const all = u.searchParams.get('includeSpamTrash') === 'true' || /\bin:(spam|anywhere)\b/.test(u.searchParams.get('q') ?? '');
    if (!listing || all) return g.fetch(url, init);
    const kept = g.mails;
    g.mails = kept.filter((m) => !spam.has(m.id));
    try {
      return await g.fetch(url, init);
    } finally {
      g.mails = kept;
    }
  };
  const google = new GoogleAuth(store, 'test-client-id', 'test-client-secret', gmail, () => now);
  const box = new GoogleAuth(store, 'test-client-id', 'test-client-secret', new FakeGoogle().fetch, () => now, { prefix: 'errandbox', read: ERRAND_SCOPES });
  await signIn(google);
  const mail = new ErrandMail(store, google, box, 'Asia/Kolkata', () => now);
  g.mails.push(mailTo('s1', [PLUS_ADDRESS], now, MIN, { from: 'Join Test <hello@join.test>', subject: 'Your Join Test code', body: 'Your code is 731904.' }));
  const got = await mail.read(60);
  assert.deepEqual(
    got.map((l) => l.id),
    ['s1'],
    'the code mail in Spam was not found',
  );
});

test('B4 (S6-A4): mail at a mailbox of its own connected between two looks, before the next look, is never told (the new mailbox starts at the next look, not at the connect)', async () => {
  let now = NOON;
  const s = await mailSetup({ now: () => now });
  const out: string[] = [];
  const send = async (t: string) => void out.push(t);
  await tickTwice(s.errandMail, now, send); // first look, way (a)
  now = new Date(NOON.getTime() + 5 * MIN);
  await signIn(s.box); // he sends /connect errands and pastes the address
  assert.equal(s.errandMail.way(), 'box');
  // An errand books a table at once; the confirmation comes to the new mailbox five minutes later.
  now = new Date(NOON.getTime() + 10 * MIN);
  s.g2.mails.push(mailTo('conf', [BOX_ADDRESS], now, 0, { from: 'Spice Garden <book@book.example.test>', subject: 'Your table for 2 is booked' }));
  for (const at of [31, 62, 93]) {
    now = new Date(NOON.getTime() + at * MIN);
    await tickTwice(s.errandMail, now, send);
  }
  assert.ok(out.some((t) => t.includes('Your table for 2 is booked')), `the booking confirmation was never told: ${JSON.stringify(out)}`);
});

test('B5 (S6-A4): a mail held for the night (or past the 3 a day) is dropped when the mailbox in use changes before it was told', async () => {
  let now = new Date('2026-12-16T17:30:00Z'); // 23:00 in his zone
  const s = await mailSetup({ now: () => now });
  const out: string[] = [];
  const send = async (t: string) => void out.push(t);
  await tickTwice(s.errandMail, now, send);
  now = new Date(now.getTime() + 31 * MIN); // 23:31
  s.g.mails.push(mailTo('ticket', [PLUS_ADDRESS], now, 10 * MIN, { from: 'IRCTC <ticketadmin@irctc.co.in>', subject: 'Booking confirmed PNR 4512345678' }));
  await tickTwice(s.errandMail, now, send); // looked at, held for the night
  assert.equal(out.length, 0);
  await signIn(s.box); // 23:35 he connects a mailbox of its own
  now = new Date(now.getTime() + 31 * MIN); // 00:02, a look of the new mailbox
  await tickTwice(s.errandMail, now, send);
  now = new Date('2026-12-17T01:35:00Z'); // 07:05
  await tickTwice(s.errandMail, now, send);
  assert.ok(out.some((t) => t.includes('PNR 4512345678')), `the held mail was dropped: ${JSON.stringify(out)}`);
});

test('B6 (S6-A1 b, /connect errands): the mailbox\'s sign-in address pasted after its 10 minutes (or after a restart) is answered "Send /connect google", which would sign the helper account in as HIS Google', async () => {
  const k = await mailApp({ hands: new FakeHands(), brain: new FakeBrain(), runner: noRunner, google: false });
  try {
    const link = new URL(/https:\/\/accounts\.google\.com\/\S+/.exec((await k.say('/connect errands')).join('\n'))![0]);
    // Ten minutes pass (or the bot restarts): the mailbox's sign-in no longer waits.
    (k.box as unknown as { waiting?: { until: number } }).waiting!.until = Date.now() - 1;
    const reply = (await k.say(`http://127.0.0.1:1/?state=${link.searchParams.get('state')}&code=4/late-code`)).join('\n');
    // Changed by the fixer of milestone 4, as the lead decided: the answer names both commands, each with what it is
    // for, and the address is handed to no sign-in (no code reached either Google).
    assert.ok(/\/connect errands for my mailbox/.test(reply) && !reply.includes('Send /connect google to get a new link'), `told the wrong command: ${reply}`);
    assert.ok(![...k.g.calls, ...k.g2.calls].some((c) => c.body.includes('late-code')), 'the late code was handed to a sign-in');
  } finally {
    await k.close();
  }
});

test('B7 (S6-A1 b): /connect errands again with his own account by mistake throws away the mailbox that was working, while he is told only that the new one was not kept', async () => {
  const k = await mailApp({ hands: new FakeHands(), brain: new FakeBrain(), runner: noRunner, box: true });
  try {
    assert.equal(await k.errandMail.address(), BOX_ADDRESS);
    const link = new URL(/https:\/\/accounts\.google\.com\/\S+/.exec((await k.say('/connect errands')).join('\n'))![0]);
    k.g2.profile = OWN_ADDRESS; // he picks his own account in the consent screen
    const reply = (await k.say(`http://127.0.0.1:1/?state=${link.searchParams.get('state')}&code=4/own-code`)).join('\n');
    assert.match(reply, /That is your own Google account/);
    k.g2.profile = BOX_ADDRESS;
    const kept = k.box.connected() && (await k.errandMail.address()) === BOX_ADDRESS;
    const said = /no longer|disconnected|also removed|back to/i.test(reply);
    assert.ok(kept || said, `the working mailbox is gone and he was not told (connected: ${k.box.connected()}): ${reply}`);
  } finally {
    await k.close();
  }
});

test('B8 (S6-A1 a, honesty): with "+jigri" on his own Gmail the brain is told the mail there "is not his", and nothing says it lands in his own inbox, so it can tell him his inbox stays clean', async () => {
  const hands = new FakeHands();
  const k = await mailApp({ hands, brain: new FakeBrain(), runner: noRunner });
  try {
    await k.say("what's your email? does that keep my inbox clean?");
    const line = hands.runs.at(-1)!.note!.split('\n').find((l) => l.includes(PLUS_ADDRESS))!;
    assert.ok(/inbox/i.test(line), `the brain is not told that this mail lands in his inbox: ${line}`);
  } finally {
    await k.close();
  }
});

test('B9 (S6-A1 b): when the mailbox\'s sign-in ends (Google ends sign-ins of an app in Testing after 7 days), errands silently go back to "+jigri" on his own Gmail and he is never told', async () => {
  let now = NOON;
  const s = await mailSetup({ box: true, now: () => now });
  const out: string[] = [];
  const send = async (t: string) => void out.push(t);
  await tickTwice(s.errandMail, now, send);
  assert.equal(await s.errandMail.address(), BOX_ADDRESS);
  // Seven days on, Google no longer takes the mailbox's sign-in.
  s.g2.tokenStatus = 400;
  for (let i = 0; i < 4; i++) {
    now = new Date(NOON.getTime() + 7 * 24 * 60 * MIN + i * 31 * MIN);
    await tickTwice(s.errandMail, now, send);
  }
  const address = await s.errandMail.address();
  const told = out.some((t) => /connect errands/.test(t));
  assert.ok(told || address !== PLUS_ADDRESS, `errands now give ${address} (his own Gmail) and he was told nothing: ${JSON.stringify(out)}`);
});

test('B10 (S6-A3): with the PC clock 10 minutes ahead of Google, read_my_mail asked for the last 5 minutes (the tool offers 1 to 60) hides the code mail that came 30 seconds ago: Google\'s time is held against the PC\'s clock', async () => {
  const googleNow = NOON;
  const pcNow = new Date(NOON.getTime() + 10 * MIN);
  const s = await mailSetup({ now: () => pcNow });
  // Changed by the fixer of milestone 4: Google's own clock, as every Google answer carries it in its Date line (the
  // stand-in sends one only when its clock is set). Without it the app has nothing but the PC's clock to go by.
  s.g.clock = () => googleNow;
  s.g.mails.push(mailTo('fresh', [PLUS_ADDRESS], googleNow, 30_000, { from: 'Join Test <hello@join.test>', subject: 'Your Join Test code', body: 'Your code is 731904.' }));
  assert.deepEqual((await s.errandMail.read(5)).map((l) => l.id), ['fresh'], 'the fresh code mail is hidden by the PC clock');
});
