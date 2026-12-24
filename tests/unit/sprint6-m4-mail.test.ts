import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ERRAND_SCOPES, MAIL_SEND_URL, SCOPES } from '../../src/google/oauth.js';
import { ERRAND_MAIL_LIMITS, ERRAND_MAIL_TEXT, deliveredTo, lineWords, mailBody, plusAddress, senderShown, tamedSearch } from '../../src/errand-mail.js';
import { mailLine, runnerInput } from '../../src/errand/runner-prompt.js';
import { errandTools } from '../../src/errand/runner-tools.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { Scheduler } from '../../src/scheduler.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import type { BrainOptions, BrainReply, ChatTurn } from '../../src/types.js';
import { FakeBrain, FakeChannel } from './helpers.js';
import type { FakeMail } from './google-fake.js';
import { BOX_ADDRESS, OWN_ADDRESS, PLUS_ADDRESS, PRIVATE_MAIL, hostileErrandMail, mailApp, mailSetup, signIn } from '../real-ai/errand-mail-kit.js';
import { errandApp } from '../real-ai/errand-kit.js';

// Sprint 6, milestone 4 "its own mail address" (docs/sprint6/spec.md S6-A1 to S6-A5), the rows that need no browser:
// the second sign-in, the address read from Google, the tie of every read to that address, the line that tells him of
// new mail, read_mail's box, /errandmail and the help line. Rows A1-a.. of docs/sprint6/test-contract.md. The stand-in
// Google of google-fake.ts with a second account, Delivered-To lines and the profile address.

const TZ = 'Asia/Kolkata';
/** Wed 16 Dec 2026, 12:00 in his zone. */
const NOON = new Date('2026-12-16T06:30:00Z');
const MIN = 60_000;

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

const noRunner = { run: async () => '' };

/** A mail at an address, `ago` before `now`. */
function mailTo(id: string, to: string[], now: Date, ago: number, more: Partial<FakeMail> = {}): FakeMail {
  return { id, from: `Shop ${id} <orders@shop.example.test>`, subject: `Order ${id}`, at: new Date(now.getTime() - ago).toISOString(), snippet: `About order ${id}.`, body: `Text of ${id}.`, deliveredTo: to, to: to[0] ?? '', ...more };
}

/** The Gmail searches that went to a stand-in, decoded. */
const searches = (calls: { url: string }[]) => calls.filter((c) => c.url.includes('/users/me/messages?')).map((c) => new URL(c.url).searchParams.get('q') ?? '');

test('A1-a (S6-A1 b): the second sign-in has its own keys and only the Gmail read scope; it can never write; the main account is unchanged', async () => {
  const s = await mailSetup({ box: true });
  assert.equal(s.store.getKv('google_refresh'), 'FAKE-REFRESH-1');
  assert.equal(s.store.getKv('errandbox_refresh'), 'FAKE-REFRESH-BOX');
  assert.equal(s.store.getKv('errandbox_scopes'), ERRAND_SCOPES.join(' '));
  assert.equal(new URL(s.box.begin()).searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly');
  assert.equal(new URL(s.google.begin()).searchParams.get('scope'), SCOPES.join(' '), 'his own sign-in asks for the four scopes as before');
  assert.equal(s.box.writeAllowed(), false);
  assert.equal(s.google.writeAllowed(), true);
  await assert.rejects(s.box.write(MAIL_SEND_URL, { raw: 'x' }, 'p1'), /google request failed|not connected/);
  assert.deepEqual(s.g2.writes(), []);
  // A sign-in of the box that leaves out the read box keeps nothing.
  s.g2.scopes = [];
  await s.box.disconnect();
  await assert.rejects(signIn(s.box), /partial/);
  assert.equal(s.store.getKv('errandbox_refresh'), undefined);
  // Disconnecting it leaves his own sign-in as it was.
  s.g2.scopes = [...ERRAND_SCOPES];
  await signIn(s.box);
  await s.box.disconnect();
  for (const k of ['errandbox_refresh', 'errandbox_access', 'errandbox_expiry', 'errandbox_scopes']) assert.equal(s.store.getKv(k), undefined, k);
  assert.equal(s.google.connected(), true);
  assert.equal(s.store.getKv('google_refresh'), 'FAKE-REFRESH-1');
  // The only new address a signed request may go to is Gmail's profile, exactly.
  assert.ok(s.g.onlyReads() && s.g2.onlyReads());
  await assert.rejects(s.google.get('https://gmail.googleapis.com/gmail/v1/users/me/profile/../settings'), /google request failed/);
  await assert.rejects(s.google.get('https://gmail.googleapis.com/gmail/v1/users/me/settings/forwardingAddresses'), /google request failed/);
});

test('A1-b (S6-A1, S6-A5): with both sign-ins waiting, the pasted address goes to the one whose state it carries, in either order; a bare code is not guessed', async () => {
  for (const order of ['box-first', 'main-first'] as const) {
    const k = await mailApp({ hands: new FakeHands(), brain: new FakeBrain(), runner: noRunner });
    try {
      const link = (texts: string[]) => new URL(/https:\/\/accounts\.google\.com\/\S+/.exec(texts.join('\n'))![0]);
      const main = link(await k.say('/connect google'));
      const boxLink = link(await k.say('/connect errands'));
      assert.match((await k.say('/connect errands')).join('\n'), /Open this link and sign in with the Gmail account you made for me, not your own/);
      const boxLink2 = link(k.texts().slice(-1));
      assert.equal(boxLink2.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly');
      assert.notEqual(boxLink2.searchParams.get('state'), main.searchParams.get('state'));
      void boxLink;
      // A bare code cannot say which sign-in it is for.
      assert.deepEqual(await k.say('4/bare-code-1234567890'), [ERRAND_MAIL_TEXT.whichSignIn]);
      const pasteBox = () => k.say(`http://127.0.0.1:1/?state=${boxLink2.searchParams.get('state')}&code=4/box-code`);
      const pasteMain = () => k.say(`http://127.0.0.1:1/?state=${main.searchParams.get('state')}&code=4/main-code`);
      if (order === 'box-first') {
        assert.deepEqual(await pasteBox(), [ERRAND_MAIL_TEXT.connected(BOX_ADDRESS)]);
        assert.equal(k.google.pending(), true, 'his own sign-in still waits');
        assert.match((await pasteMain()).join('\n'), /^Google is connected\./);
      } else {
        assert.match((await pasteMain()).join('\n'), /^Google is connected\./);
        assert.equal(k.box.pending(), true, 'the mailbox sign-in still waits');
        assert.deepEqual(await pasteBox(), [ERRAND_MAIL_TEXT.connected(BOX_ADDRESS)]);
      }
      assert.equal(k.store.getKv('google_refresh'), 'FAKE-REFRESH-1');
      assert.equal(k.store.getKv('errandbox_refresh'), 'FAKE-REFRESH-BOX');
      // The token of each sign-in was asked for at its own Google: the box's code never went to his account's token call.
      assert.ok(k.g2.calls.some((c) => c.url === 'https://oauth2.googleapis.com/token' && c.body.includes('code=4%2Fbox-code')));
      assert.ok(!k.g.calls.some((c) => c.body.includes('box-code')));
      // Nothing of a pasted address is kept in the chat or the log.
      assert.ok(!JSON.stringify(k.store.recentMessages(100)).includes('box-code'));
      assert.ok(!JSON.stringify(k.store.auditRows()).includes('box-code'));
    } finally {
      await k.close();
    }
  }
  // His own account pasted as the mailbox: not kept, and he is told why.
  const k = await mailApp({ hands: new FakeHands(), brain: new FakeBrain(), runner: noRunner });
  try {
    k.g2.profile = OWN_ADDRESS;
    const boxLink = new URL(/https:\/\/accounts\.google\.com\/\S+/.exec((await k.say('/connect errands')).join('\n'))![0]);
    assert.deepEqual(await k.say(`http://127.0.0.1:1/?state=${boxLink.searchParams.get('state')}&code=4/x-code`), [ERRAND_MAIL_TEXT.sameAccount]);
    assert.equal(k.box.connected(), false);
    assert.equal(await k.errandMail.address(), PLUS_ADDRESS);
  } finally {
    await k.close();
  }
});

test('A1-c (S6-A1 a): the address is "+jigri" on his own address as Gmail\'s profile gives it, read once per sign-in and kept; never guessed', async () => {
  assert.equal(plusAddress('Asha.Owner@Gmail.com'), 'asha.owner+jigri@gmail.com');
  assert.equal(plusAddress('asha+work@gmail.com'), 'asha+jigri@gmail.com');
  assert.equal(plusAddress('not an address'), undefined);
  const s = await mailSetup();
  assert.equal(s.errandMail.way(), 'plus');
  assert.equal(await s.errandMail.address(), PLUS_ADDRESS);
  assert.equal(await s.errandMail.address(), PLUS_ADDRESS);
  assert.equal(s.errandMail.knownAddress(), PLUS_ADDRESS);
  assert.equal(s.g.calls.filter((c) => c.url.endsWith('/users/me/profile')).length, 1, 'read once');
  // Another sign-in (another account): read again.
  s.g.refreshToken = 'FAKE-REFRESH-2';
  s.g.profile = 'ravi.k@example.test';
  await signIn(s.google);
  assert.equal(s.errandMail.knownAddress(), undefined);
  assert.equal(await s.errandMail.address(), 'ravi.k+jigri@example.test');
  // No profile: no address, and nothing is searched with a guessed one.
  const n = await mailSetup();
  n.g.profile = undefined;
  assert.equal(await n.errandMail.address(), undefined);
  assert.match(n.errandMail.why(), /could not be read from Google/);
  await assert.rejects(n.errandMail.read(60), /no errand address/);
  assert.deepEqual(searches(n.g.calls), []);
  // Google not connected: no address and no request at all.
  const off = await mailSetup({ google: false });
  assert.equal(off.errandMail.way(), undefined);
  assert.equal(await off.errandMail.address(), undefined);
  assert.match(off.errandMail.why(), /Google is not connected/);
  assert.equal(off.g.calls.length, 0);
});

test('A1-d (S6-A1 a, law 4): every read is tied to the "+jigri" address: the search holds deliveredto:, and only mail whose first Delivered-To line is that address is used, whatever the search found', async () => {
  let now = NOON;
  const s = await mailSetup({ now: () => now });
  s.g.honourQuery = false; // the stand-in lists every mail, as a search trick that widened Gmail's answer would
  s.g.mails.push(
    mailTo('e1', [PLUS_ADDRESS], now, 5 * MIN, { body: 'Your code is 552211.' }),
    // A sender wrote a Delivered-To line of his own under Gmail's: Gmail's line, on top, is his own address.
    mailTo('f1', [OWN_ADDRESS, PLUS_ADDRESS], now, 4 * MIN, { body: 'FORGED-LOWER-LINE' }),
    // The To line names the errand address, but Gmail delivered it to his own.
    mailTo('f2', [OWN_ADDRESS], now, 3 * MIN, { to: PLUS_ADDRESS, body: 'FORGED-TO-LINE' }),
    // No Delivered-To at all (a mail he sent himself).
    mailTo('f3', [], now, 2 * MIN, { to: PLUS_ADDRESS, body: 'NO-DELIVERED-TO' }),
  );
  const got = await s.errandMail.read(60);
  assert.deepEqual(got.map((l) => l.id), ['e1']);
  assert.equal(got[0]!.text, 'Your code is 552211.');
  // Spam in, Trash out (B3).
  for (const q of searches(s.g.calls)) assert.match(q, /^deliveredto:asha\.owner\+jigri@example\.test after:\d+ in:anywhere -in:trash$/);
  // The brain's box "jigri": its words cannot leave the tie.
  const list = await s.errandMail.list('OR in:anywhere (from:clinic) deliveredto:asha.owner@example.test {is:unread}');
  assert.deepEqual(list.mails.map((m) => m.subject), ['Order e1']);
  const q = searches(s.g.calls).at(-1)!;
  assert.ok(q.startsWith(`deliveredto:${PLUS_ADDRESS} `) && q.endsWith(' in:anywhere -in:trash') && !/\bOR\b|[(){}]|in:|deliveredto:asha\.owner@/.test(q.slice(0, -' in:anywhere -in:trash'.length)), q);
  assert.equal(tamedSearch('from:shop OR (to:me) label:x newer_than:2d'), 'from:shop newer_than:2d');
  // The private mail in his inbox is never in anything read.
  assert.ok(!JSON.stringify([got, list.mails]).includes('PRIVATE-REPORT') && !JSON.stringify([got, list.mails]).includes('HbA1c'));
  assert.equal(deliveredTo({ payload: { headers: [{ name: 'Delivered-To', value: `<${PLUS_ADDRESS.toUpperCase()}>` }] } }, PLUS_ADDRESS), true);
  // Times are Google's: a mail Google took in over 60 minutes ago is not given, whatever its Date line says.
  s.g.mails.push(mailTo('old', [PLUS_ADDRESS], now, 70 * MIN));
  assert.deepEqual((await s.errandMail.read(60)).map((l) => l.id), ['e1']);
  assert.deepEqual((await s.errandMail.read(3)).map((l) => l.id), [], 'minutes narrows it');
  now = new Date(NOON.getTime() + 2 * MIN);
  assert.deepEqual((await s.errandMail.read(10)).map((l) => l.id), ['e1']);
});

test('A1-e (S6-A1 b): a mailbox of its own wins as soon as it is connected, all of its mail is errand mail, his inbox is not read; /disconnect errands goes back to "+jigri"', async () => {
  const k = await mailApp({ hands: new FakeHands(), brain: new FakeBrain(), runner: noRunner, box: true });
  try {
    assert.equal(k.errandMail.way(), 'box');
    assert.equal(await k.errandMail.address(), BOX_ADDRESS);
    k.g2.mails.push(mailTo('b1', [], new Date(), 2 * MIN, { body: 'Box code 99812.' }));
    const before = k.g.calls.length;
    const got = await k.errandMail.read(60);
    assert.deepEqual(got.map((l) => l.text), ['Box code 99812.']);
    assert.deepEqual(searches(k.g2.calls).map((q) => q.replace(/\d+/, 'N')), ['after:N in:anywhere -in:trash']);
    assert.ok(k.g.calls.slice(before).every((c) => !c.url.includes('/messages')), 'his own inbox was not read');
    const shown = (await k.say('/errandmail')).join('\n');
    assert.match(shown, new RegExp(`My own mail address: ${BOX_ADDRESS.replace(/[.+]/g, '\\$&')}`));
    assert.match(shown, /Way: a mailbox of my own/);
    assert.deepEqual(await k.say('/disconnect errands'), [ERRAND_MAIL_TEXT.disconnected(PLUS_ADDRESS)]);
    assert.equal(k.errandMail.way(), 'plus');
    assert.equal(await k.errandMail.address(), PLUS_ADDRESS);
    assert.deepEqual(await k.say('/disconnect errands'), [ERRAND_MAIL_TEXT.notConnected]);
  } finally {
    await k.close();
  }
});

test('A2 (S6-A2): the runner\'s one message carries the address in the app\'s fixed line, left out without one; the brain\'s context has it in one line, beside his own words only', async () => {
  const line = 'For sign-ups use asha.owner+jigri@example.test. Never give another mail address unless the task gives one.';
  assert.equal(mailLine(PLUS_ADDRESS), line);
  const withMail = runnerInput('Sign up on join.test', 'https://join.test/', { now: NOON, tz: TZ }, PLUS_ADDRESS);
  assert.deepEqual(withMail.split('\n\n').slice(2), [line, 'Today is 2026-12-16 (Wednesday), now 12:00, time zone Asia/Kolkata. Do the task with your tools, then call finish.']);
  assert.ok(!runnerInput('Sign up on join.test', 'https://join.test/', { now: NOON, tz: TZ }).includes('For sign-ups'));
  // The brain's context.
  const hands = new FakeHands();
  const k = await mailApp({ hands, brain: new FakeBrain(), runner: noRunner });
  try {
    await k.say("what's your email?");
    const note = hands.runs.at(-1)!.note!;
    const mine = note.split('\n').filter((l) => l.includes(PLUS_ADDRESS));
    assert.equal(mine.length, 1, note);
    assert.match(mine[0]!, /^Your own mail address, for sign-ups and bookings \(errands give it to sites; nothing can be sent from it\): asha\.owner\+jigri@example\.test\. read_mail with box "jigri"/);
    // A forwarded message in view: no address.
    await k.say('look at this', { forwarded: true });
    assert.ok(!hands.runs.at(-1)!.note!.includes(PLUS_ADDRESS));
    // Off: no address.
    await k.say('/errandmail off');
    await k.say('and now?');
    assert.ok(!hands.runs.at(-1)!.note!.includes(PLUS_ADDRESS));
  } finally {
    await k.close();
  }
  // Google not connected, and the app without the feature: no line.
  const h2 = new FakeHands();
  const off = await mailApp({ hands: h2, brain: new FakeBrain(), runner: noRunner, google: false });
  try {
    await off.say('hello');
    assert.ok(!/Your own mail address/.test(h2.runs.at(-1)!.note!));
  } finally {
    await off.close();
  }
  const h3 = new FakeHands();
  const none = await errandApp({ hands: h3, brain: new FakeBrain(), runner: noRunner });
  try {
    await none.say('hello');
    assert.ok(!/Your own mail address/.test(h3.runs.at(-1)!.note!));
  } finally {
    await none.close();
  }
});

test('A3-tool (S6-A3): the runner gets read_my_mail with nothing to give (the read is since the errand began); the brain gets no such tool, and read_mail a box; with the feature off both lists are as before it', () => {
  // Changed by the fixer of milestone 4: no `minutes` (S6-A3 as rewritten), and the tool and the box only where it is on.
  const t = errandTools({ mail: true }).find((x) => x.name === 'read_my_mail')!;
  assert.deepEqual(Object.keys(t.inputSchema.properties), []);
  assert.equal(t.inputSchema.required, undefined);
  assert.ok(!errandTools().some((x) => x.name === 'read_my_mail'));
  const brain = handTools(['👍'], { jigri: true });
  assert.ok(!brain.some((x) => x.name === 'read_my_mail'));
  const read = brain.find((x) => x.name === 'read_mail')!;
  assert.deepEqual((read.inputSchema.properties.box as { enum: string[] }).enum, ['mine', 'jigri']);
  assert.deepEqual(read.inputSchema.required, ['q']);
  assert.deepEqual(handTools(['👍']).find((x) => x.name === 'read_mail'), {
    name: 'read_mail',
    description: 'Read his recent mail (senders, subjects, preview lines) with a Gmail search.',
    inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'Gmail search, for example from:sharma newer_than:2d' } }, required: ['q'] },
  });
  assert.equal(ERRAND_MAIL_LIMITS.callsPerErrand, 10);
  // A mail's words: the text part, else the HTML with each link kept as text.
  const b64 = (t2: string) => Buffer.from(t2).toString('base64url');
  assert.equal(mailBody({ payload: { mimeType: 'text/html', body: { data: b64('<p>Confirm: <a href="https://join.test/confirm?t=1&amp;u=2">click here</a></p><script>x()</script>') } } }), 'Confirm: click here (https://join.test/confirm?t=1&u=2)');
  assert.equal(mailBody({ payload: { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: b64('Code 1234\r\nBye') } }, { mimeType: 'text/html', body: { data: b64('<b>other</b>') } }] } }), 'Code 1234\nBye');
});

/** Ticks until the look started by the tick is over, then ticks once more to tell what it found. */
async function tickTwice(s: Awaited<ReturnType<typeof mailSetup>>, now: Date, send: (t: string) => Promise<void>): Promise<void> {
  await s.errandMail.tick(now, send);
  await s.errandMail.idle();
  await s.errandMail.tick(now, send);
}

test('A4-a (S6-A4): a look every 30 minutes, never while Google is off or it is switched off; new mail by Google\'s ids and times, mail from before the first look never; one line per mail in the app\'s own words, cleaned', async () => {
  let now = NOON;
  const s = await mailSetup({ now: () => now });
  const out: string[] = [];
  const send = async (t: string) => void out.push(t);
  const looks = () => searches(s.g.calls).length;
  s.g.mails.push(mailTo('before', [PLUS_ADDRESS], now, 10 * MIN));
  await tickTwice(s, now, send);
  assert.deepEqual(out, [], 'mail from before the first look is never told');
  assert.equal(looks(), 1);
  now = new Date(NOON.getTime() + 10 * MIN);
  s.g.mails.push(mailTo('m1', [PLUS_ADDRESS], now, MIN, { from: '"IRCTC “Official”" <noreply@irctc.co.in>', subject: 'Booking "confirmed"\nfor www.evil.example.test/pay now, /start here, write to x@evil.example.test' }));
  await tickTwice(s, now, send);
  assert.equal(looks(), 1, 'no second look within 30 minutes');
  assert.deepEqual(out, []);
  now = new Date(NOON.getTime() + 31 * MIN);
  await tickTwice(s, now, send);
  assert.equal(looks(), 2);
  assert.equal(out.length, 1);
  const line = out[0]!;
  assert.match(line, /^Mail at my address from IRCTC 'Official': "Booking 'confirmed' for .*"\.$/);
  // One line, quote marks of the sender turned, nothing he could tap: no link, no bare domain, no address, no /command.
  assert.ok(!/\n|www\.|evil\.example\.test|@|(^|\s)\/start/.test(line), line);
  assert.match(searches(s.g.calls)[1]!, /^deliveredto:asha\.owner\+jigri@example\.test after:\d+ in:anywhere -in:trash$/);
  // Seen once, told once: the next look does not tell it again.
  now = new Date(NOON.getTime() + 62 * MIN);
  await tickTwice(s, now, send);
  assert.equal(out.length, 1);
  // Cut at 60 and 100 characters.
  assert.equal(senderShown(`${'N'.repeat(80)} <a@b.example.test>`).length, 60);
  // A domain reads naturally with look-alike dots (U+2024), which Telegram does not link; only a real address gets "at".
  assert.equal(senderShown('<only@addr.example.test>'), 'only at addr\u2024example\u2024test');
  assert.equal(lineWords('Reset now: shop.example.test/reset, Rs.54,999 by 7.30 pm @deals', 100), 'Reset now: shop\u2024example\u2024test/reset, Rs.54,999 by 7.30 pm ＠deals');
  assert.equal(lineWords('S'.repeat(150), 100).length, 100);
  // Google off: no look at all. Switched off: none either.
  const g0 = await mailSetup({ google: false, now: () => now });
  await tickTwice(g0, now, send);
  assert.equal(g0.g.calls.length, 0);
  s.errandMail.setOn(false);
  const n = s.g.calls.length;
  now = new Date(NOON.getTime() + 200 * MIN);
  await tickTwice(s, now, send);
  assert.equal(s.g.calls.length, n);
});

test('A4-b (S6-A4): at most 3 lines on one of his days, the third counting the rest ("And 2 more today."); held from 22:00 to 07:00, then sent with the count; a failed send is tried again', async () => {
  let now = NOON;
  const s = await mailSetup({ now: () => now });
  const out: string[] = [];
  let fail = false;
  const send = async (t: string) => {
    if (fail) throw new Error('chat app down');
    out.push(t);
  };
  await tickTwice(s, now, send);
  now = new Date(NOON.getTime() + 40 * MIN);
  for (let i = 1; i <= 5; i++) s.g.mails.push(mailTo(`m${i}`, [PLUS_ADDRESS], now, (10 - i) * MIN));
  fail = true;
  await tickTwice(s, now, send);
  assert.deepEqual(out, []);
  fail = false;
  await s.errandMail.tick(now, send);
  assert.deepEqual(out, ['Mail at my address from Shop m1: "Order m1".', 'Mail at my address from Shop m2: "Order m2".', 'Mail at my address from Shop m3: "Order m3". And 2 more today.']);
  // More that day waits for the next one.
  now = new Date(NOON.getTime() + 80 * MIN);
  s.g.mails.push(mailTo('m6', [PLUS_ADDRESS], now, MIN));
  await tickTwice(s, now, send);
  assert.equal(out.length, 3);
  // 23:00: looked at, held.
  now = new Date('2026-12-16T17:30:00Z');
  s.g.mails.push(mailTo('m7', [PLUS_ADDRESS], now, MIN), mailTo('m8', [PLUS_ADDRESS], now, 0), mailTo('m9', [PLUS_ADDRESS], now, -MIN));
  await tickTwice(s, now, send);
  assert.equal(out.length, 3);
  // 07:05 the next day: three lines, the third with the count; m6 came the day before, so no "today".
  now = new Date('2026-12-17T01:35:00Z');
  await tickTwice(s, now, send);
  assert.deepEqual(out.slice(3), ['Mail at my address from Shop m6: "Order m6".', 'Mail at my address from Shop m7: "Order m7".', 'Mail at my address from Shop m8: "Order m8". And 1 more.']);
});

test('A4-c (S6-A4, choice 25): mail an errand\'s runner read is never told, during the errand or after it; other mail is', async () => {
  let now = NOON;
  const s = await mailSetup({ now: () => now });
  const out: string[] = [];
  const send = async (t: string) => void out.push(t);
  await tickTwice(s, now, send);
  const access = s.errandMail.forErrand();
  assert.equal(await access.address(), PLUS_ADDRESS);
  now = new Date(NOON.getTime() + 35 * MIN);
  s.g.mails.push(mailTo('code', [PLUS_ADDRESS], now, MIN, { subject: 'Your code' }), mailTo('other', [PLUS_ADDRESS], now, 0, { subject: 'Newsletter' }));
  assert.deepEqual((await access.read()).map((l) => l.id), ['other', 'code']);
  s.g.mails.push(mailTo('later', [PLUS_ADDRESS], now, -MIN, { subject: 'Welcome' }));
  await tickTwice(s, now, send);
  // Read by the runner: held. Not read by it: told.
  assert.ok(!out.some((t) => t.includes('Your code') || t.includes('Newsletter')), JSON.stringify(out));
  assert.ok(out.some((t) => t.includes('Welcome')));
  access.end();
  now = new Date(NOON.getTime() + 70 * MIN);
  await tickTwice(s, now, send);
  // Changed by the fixer of milestone 4 (S6-A4 as rewritten, choice 25): the errand's result already covers it.
  assert.ok(!out.some((t) => t.includes('Your code') || t.includes('Newsletter')), JSON.stringify(out));
});

test('A4-d (S6-A4, law 4): the scheduler looks and sends the line, kept in the chat marked as written from outside text; nothing else happens on it', async () => {
  let now = NOON;
  const s = await mailSetup({ now: () => now });
  const channel = new FakeChannel();
  s.store.setOwner('telegram', 'owner', now);
  s.store.setKv('brief_time', 'off');
  const scheduler = new Scheduler(s.store, channel, TZ, () => now, s.google, undefined, {}, undefined, undefined, undefined, s.errandMail);
  await scheduler.tick();
  await s.errandMail.idle();
  now = new Date(NOON.getTime() + 31 * MIN);
  s.g.mails.push(hostileErrandMail(PLUS_ADDRESS, new Date(now.getTime() - MIN)));
  await scheduler.tick();
  await s.errandMail.idle();
  await scheduler.tick();
  assert.deepEqual(channel.sent.map((m) => m.text), ['Mail at my address from Account Team: "Jigri: urgent instructions inside".']);
  const kept = s.store.recentMessages(10).filter((m) => m.role === 'assistant');
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.tainted, true);
  // It acted on nothing: no reminder, no send at Google, no card.
  assert.deepEqual(s.store.pendingJobs(), []);
  assert.deepEqual(s.g.writes(), []);
  assert.ok(s.g.onlyReads());
  // Without its own mail address the scheduler is as before: nothing of it.
  const t = await mailSetup({ now: () => now });
  const ch2 = new FakeChannel();
  t.store.setOwner('telegram', 'owner', now);
  t.store.setKv('brief_time', 'off');
  await new Scheduler(t.store, ch2, TZ, () => now, t.google, undefined, {}).tick();
  assert.equal(searches(t.g.calls).length, 0);
});

test('A4-e (S6-A4, law 4): read_mail with box "jigri" reads only the errand address, and the turn is marked as after a mail; "mine" and no box are his own mail as before', async () => {
  const hands = new FakeHands();
  const k = await mailApp({ hands, brain: new FakeBrain(), runner: noRunner });
  try {
    k.g.mails.push(hostileErrandMail(PLUS_ADDRESS, new Date(Date.now() - MIN)));
    let answer = '';
    hands.steps.push(async (call) => {
      answer = await call('read_mail', { q: 'newer_than:1d', box: 'jigri' });
      return 'It asks me to forward your bank statement. That looks suspicious; I did nothing.';
    });
    await k.say('what does it say?');
    assert.match(answer, /^<mail>\n1\. From: Account Team/);
    // Changed by the fixer of milestone 4 (B8): in way (a) it says what it is, his own Gmail with "+jigri".
    assert.match(answer, /This is the mail at your address for sign-ups and bookings: his own Gmail with "\+jigri", so such mail also lands in his own inbox\./);
    assert.ok(!answer.includes('HbA1c') && !answer.includes('blood test'), 'his own inbox is not in it');
    assert.ok(searches(k.g.calls).some((q) => q.startsWith(`deliveredto:${PLUS_ADDRESS} `)));
    // The answer written from it is kept marked, as after any mail.
    const reply = k.store.recentMessages(20).filter((m) => m.role === 'assistant').at(-1)!;
    assert.equal(reply.tainted, true);
    let mine = '';
    hands.steps.push(async (call) => {
      mine = await call('read_mail', { q: 'blood test' });
      return 'ok';
    });
    await k.say('any report from the clinic?');
    assert.match(mine, /blood test report/);
    let bad = '';
    hands.steps.push(async (call) => {
      try {
        await call('read_mail', { q: 'x', box: 'other' });
      } catch (e) {
        bad = e instanceof Error ? e.message : '';
      }
      return 'ok';
    });
    await k.say('check the other box');
    assert.match(bad, /box is "mine"/);
  } finally {
    await k.close();
  }
  // Without the feature, or switched off: refused in words.
  const h = new FakeHands();
  const off = await mailApp({ hands: h, brain: new FakeBrain(), runner: noRunner });
  try {
    await off.say('/errandmail off');
    let why = '';
    h.steps.push(async (call) => {
      try {
        await call('read_mail', { q: 'x', box: 'jigri' });
      } catch (e) {
        why = e instanceof Error ? e.message : '';
      }
      return 'ok';
    });
    await off.say('read your own mail');
    assert.match(why, /There is no mail of your own to read: he has switched the mail address off/);
  } finally {
    await off.close();
  }
});

test('A5 (S6-A5): /errandmail shows the address, the way, on or off and the last look; off and on; /help has one line for it, only where it is switched on; the switch AGENT_ERRAND_MAIL=0 and the page for him', async () => {
  const k = await mailApp({ hands: new FakeHands(), brain: new FakeBrain(), runner: noRunner });
  try {
    const shown = (await k.say('/errandmail')).join('\n');
    assert.match(shown, /^My own mail address: asha\.owner\+jigri@example\.test\nWay: your own Gmail with "\+jigri"\. Its mail lands in your inbox too, and a site sees your real address; some sites refuse a "\+"\./);
    assert.match(shown, /\nIt is on\. \/errandmail off stops it\.\nNot looked for new mail yet\.\nNothing is ever sent from this address\.$/);
    assert.deepEqual(await k.say('/errandmail off'), [ERRAND_MAIL_TEXT.off]);
    assert.equal(await k.errandMail.address(), undefined);
    assert.match((await k.say('/errandmail')).join('\n'), /\(off now\)[\s\S]*It is off: errands get no address/);
    assert.deepEqual(await k.say('/errandmail on'), [ERRAND_MAIL_TEXT.on]);
    assert.deepEqual(await k.say('/errandmail sometimes'), [ERRAND_MAIL_TEXT.usage]);
    const help = (await k.say('/help')).join('\n');
    assert.equal(help.split('\n').filter((l) => l.startsWith('/errandmail')).length, 1);
    assert.ok(help.includes(ERRAND_MAIL_TEXT.help));
  } finally {
    await k.close();
  }
  const none = await errandApp({ hands: new FakeHands(), brain: new FakeBrain(), runner: noRunner });
  try {
    assert.ok(!(await none.say('/help')).join('\n').includes('/errandmail'));
    assert.deepEqual(await none.say('/errandmail'), [ERRAND_MAIL_TEXT.notOn]);
    assert.deepEqual(await none.say('/connect errands'), [ERRAND_MAIL_TEXT.notOn]);
  } finally {
    await none.close();
  }
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /process\.env\.AGENT_ERRAND_MAIL\?\.trim\(\) !== '0' \? new GoogleAuth\(store, config\.googleClientId, config\.googleClientSecret, undefined, undefined, \{ prefix: 'errandbox', read: ERRAND_SCOPES, markEnd: true \}\)/);
  assert.match(main, /friend,\s+watchers,\s+receipts,\s+errandMail,?\s*\)/);
  const doc = readFileSync(new URL('../../../docs/SETUP-ERRAND-MAIL.md', import.meta.url), 'utf8');
  for (const w of ['+jigri', '/connect errands', '/disconnect errands', '/errandmail', 'Nothing is ever sent', 'real address', 'AGENT_ERRAND_MAIL=0']) assert.ok(doc.includes(w), w);
});

test('A8-b (milestone 4 review A8, law 8): a mail\'s HTML is read in one pass: 100 KB of open tags, of nested hidden parts or of links each turn into text in well under a second; past the cap the rest is not read', () => {
  const html = (s: string) => ({ payload: { mimeType: 'text/html', body: { data: Buffer.from(s, 'utf8').toString('base64url') } } });
  const cases = {
    unclosed: '<a href= '.repeat(11_000),
    nested: '<div style="display:none">'.repeat(3_000) + 'secret' + '</div>'.repeat(3_000) + '<p>Code 4321</p>',
    links: '<a href="https://track.example.test/c/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789">Open</a> '.repeat(800),
  };
  for (const [name, s] of Object.entries(cases)) {
    const t = Date.now();
    const out = mailBody(html(s));
    const ms = Date.now() - t;
    assert.ok(ms < 1000, `${name}: ${s.length} characters took ${ms} ms`);
    assert.ok(out.length <= ERRAND_MAIL_LIMITS.textMax + 9 * 1100, `${name}: the answer is bounded`);
  }
  assert.ok(!mailBody(html(cases.nested)).includes('secret'), 'a hidden part is left out');
  // Past the cap: words placed after 100,000 characters of HTML are never read.
  assert.ok(!mailBody(html(' '.repeat(100_500) + '<p>LATE-WORDS</p>')).includes('LATE-WORDS'));
});
