import { SYSTEM_PROMPT } from '../../src/agent/prompt.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { App, TEXT } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Scheduler } from '../../src/scheduler.js';
import { GoogleAuth, SCOPES, REDIRECT } from '../../src/google/oauth.js';
import { escapeTags, renderConversation } from '../../src/agent/claude-code-brain.js';
import { FakeBrain, FakeChannel, ageOutTaint, msg } from './helpers.js';
import { CARD } from '../../src/actions/proposal.js';
import { FakeGoogle, HOSTILE_MAIL, INBOX, TODAY_EVENTS } from './google-fake.js';
import type { WebReader, WebResult } from '../../src/types.js';
import { googleBriefOf } from '../../src/google/brief.js';
import type { CalEvent } from '../../src/google/calendar.js';
import { briefText } from '../../src/reminders.js';

// Pre-checks only, with a scripted brain and a fake Google. Proof needs the real-AI run.
const OWNER = '1001';
const TZ = 'Asia/Kolkata';
// Thu 10 Dec 2026, 3:00 pm IST
const T0 = new Date('2026-12-10T09:30:00Z');
const MAIL = (q: string) => `[[MAIL ${JSON.stringify({ q })}]]`;
const CAL = (from: string, to: string) => `[[CALENDAR ${JSON.stringify({ from, to })}]]`;

class FakeReader implements WebReader {
  queries: string[] = [];
  async search(q: string): Promise<WebResult> {
    this.queries.push(q);
    return { text: 'web text' };
  }
}

async function paired(opts: { configured?: boolean } = {}) {
  let t = T0;
  const clock = { set: (d: Date) => (t = d), now: () => t };
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  const channel = new FakeChannel();
  const reader = new FakeReader();
  const g = new FakeGoogle();
  const configured = opts.configured ?? true;
  const google = new GoogleAuth(store, configured ? 'test-client-id' : undefined, configured ? 'test-client-secret' : undefined, g.fetch, clock.now);
  const app = new App(store, brain, channel, clock.now, { timeZone: TZ, reader, google });
  const scheduler = new Scheduler(store, channel, TZ, clock.now, google);
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const say = async (text: string) => {
    await app.enqueue(msg(OWNER, text));
    return channel.sent.at(-1)?.text ?? '';
  };
  return { store, brain, channel, app, scheduler, clock, reader, g, google, say };
}

/** The sign-in link out of the /connect reply. */
async function link(s: Awaited<ReturnType<typeof paired>>): Promise<URL> {
  const reply = await s.say('/connect google');
  const url = /https:\/\/accounts\.google\.com\S+/.exec(reply)?.[0];
  assert.ok(url, `no sign-in link in: ${reply}`);
  return new URL(url);
}

async function connected(opts?: { configured?: boolean }) {
  const s = await paired(opts);
  const state = (await link(s)).searchParams.get('state');
  assert.equal(await s.say(`${REDIRECT}?state=${state}&code=4/FAKE-CODE-abcdef&scope=x`), TEXT.connected);
  return s;
}

test('F4-1: without a Google client in .env, /connect google says it is not set up', async () => {
  const s = await paired({ configured: false });
  assert.equal(await s.say('/connect google'), TEXT.googleNotSetUp);
  assert.equal(await s.say('/connect'), TEXT.connectHow);
  assert.equal(s.g.calls.length, 0);
});

// Sprint 2 (S2-M7, law 6): the link asks for exactly four scopes, the two reads plus gmail.send and calendar.events.owned.
test('F4-1 / S2-M7: the sign-in link asks for read mail, read calendar, send mail and own-calendar events only, with PKCE and a state', async () => {
  const s = await paired();
  const calls = s.brain.calls.length;
  const u = await link(s);
  const q = u.searchParams;
  assert.deepEqual(q.get('scope')?.split(' ').sort(), [
    'https://www.googleapis.com/auth/calendar.events.owned',
    'https://www.googleapis.com/auth/calendar.readonly',
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.send',
  ]);
  assert.equal(q.get('include_granted_scopes'), null);
  assert.deepEqual([...SCOPES].sort(), q.get('scope')?.split(' ').sort());
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.match(q.get('code_challenge') ?? '', /^[\w-]{43}$/);
  assert.match(q.get('state') ?? '', /^[\w-]{16,}$/);
  assert.equal(q.get('redirect_uri'), 'http://127.0.0.1:1/');
  assert.equal(q.get('access_type'), 'offline');
  assert.equal(q.get('prompt'), 'consent');
  assert.equal(q.get('client_id'), 'test-client-id');
  assert.ok(!u.href.includes('test-client-secret'));
  assert.match(s.channel.sent.at(-1)?.text ?? '', /cannot load[\s\S]*address/);
  assert.equal(s.brain.calls.length, calls, 'no model call');
  assert.equal(s.g.calls.length, 0, 'nothing is sent to Google until the owner signs in');
});

test('F4-1: a pasted address with the wrong state is refused; the right one connects, and it is never stored or logged', async () => {
  const s = await paired();
  const q = (await link(s)).searchParams;
  const calls = s.brain.calls.length;

  assert.equal(await s.say(`${REDIRECT}?state=WRONG-STATE&code=4/STOLEN-CODE-abcdef`), TEXT.connectMismatch);
  assert.equal(s.g.calls.length, 0, 'a code with the wrong state is never sent on');
  assert.equal(s.google.connected(), false);

  const pasted = `${REDIRECT}?state=${q.get('state')}&code=4/FAKE-CODE-abcdef&scope=email`;
  assert.equal(await s.say(pasted), TEXT.connected);
  assert.equal(s.google.connected(), true);

  const exchange = s.g.calls[0]!;
  assert.deepEqual([exchange.method, exchange.url], ['POST', 'https://oauth2.googleapis.com/token']);
  const body = new URLSearchParams(exchange.body);
  assert.equal(body.get('code'), '4/FAKE-CODE-abcdef');
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('redirect_uri'), REDIRECT);
  assert.equal(createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url'), q.get('code_challenge'));

  assert.equal(s.store.getKv('google_refresh'), 'FAKE-REFRESH-1');
  assert.equal(s.store.getKv('google_access'), 'FAKE-ACCESS-1');
  assert.equal(Number(s.store.getKv('google_expiry')), T0.getTime() + 3_600_000);

  const kept = JSON.stringify([s.store.recentMessages(50), s.store.auditRows()]);
  for (const secret of ['FAKE-CODE', 'STOLEN-CODE', '127.0.0.1', 'FAKE-REFRESH', 'FAKE-ACCESS', q.get('state')!]) {
    assert.ok(!kept.includes(secret), `${secret} was stored or logged`);
  }
  assert.equal(s.brain.calls.length, calls, 'the pasted address never reaches the model');
  assert.ok(s.store.auditRows().some((r) => r.kind === 'mail' && r.detail === 'google sign-in: connected'));
});

test('F4-1: a bare code works while a sign-in waits; a late or unasked paste is refused and still not stored', async () => {
  const a = await paired();
  await link(a);
  assert.equal(await a.say('4/FAKE-CODE-abcdef'), TEXT.connected);

  const b = await paired();
  assert.equal(await b.say(`${REDIRECT}?state=x&code=4/FAKE-CODE-abcdef`), TEXT.connectExpired);
  const state = (await link(b)).searchParams.get('state');
  b.clock.set(new Date(T0.getTime() + 11 * 60_000));
  assert.equal(await b.say(`127.0.0.1:1/?state=${state}&code=4/FAKE-CODE-abcdef`), TEXT.connectExpired);
  assert.equal(b.g.calls.length, 0);
  assert.equal(b.brain.calls.length, 0);
  assert.deepEqual(b.store.recentMessages(50), []);
});

test('F4-1: when Google refuses the code, or the owner pressed Cancel, nothing is connected', async () => {
  const a = await paired();
  let state = (await link(a)).searchParams.get('state');
  a.g.tokenStatus = 400;
  assert.equal(await a.say(`${REDIRECT}?state=${state}&code=4/FAKE-CODE-abcdef`), TEXT.connectFailed);
  assert.equal(a.google.connected(), false);

  const b = await paired();
  state = (await link(b)).searchParams.get('state');
  assert.equal(await b.say(`${REDIRECT}?state=${state}&error=access_denied`), TEXT.connectDenied);
  assert.equal(b.g.calls.length, 0);
});

test('F4-2: "what\'s on today?" reads the day in the owner\'s zone and the events reach the model in order', async () => {
  const s = await connected();
  s.g.events = TODAY_EVENTS;
  s.brain.script.push(CAL('2026-12-10', '2026-12-10'), 'Standup at 9:30, vendor call at 4.');
  assert.equal(await s.say("what's on today?"), 'Standup at 9:30, vendor call at 4.');

  const read = new URL(s.g.calls.at(-1)!.url);
  assert.equal(read.origin + read.pathname, 'https://www.googleapis.com/calendar/v3/calendars/primary/events');
  assert.equal(read.searchParams.get('timeMin'), '2026-12-09T18:30:00.000Z');
  assert.equal(read.searchParams.get('timeMax'), '2026-12-10T18:30:00.000Z');
  assert.equal(read.searchParams.get('singleEvents'), 'true');
  assert.equal(read.searchParams.get('orderBy'), 'startTime');
  assert.equal(s.g.calls.at(-1)!.auth, 'Bearer FAKE-ACCESS-1');

  const note = s.brain.notes.at(-1) ?? '';
  assert.match(
    note,
    /<calendar>\n1\. Thu 10 Dec, all day: Audit week\n2\. Thu 10 Dec, 9:30 am IST to 10:00 am: Team standup\n3\. Thu 10 Dec, 4:00 pm IST to 4:45 pm: Vendor call with Northwind \(at Video call\)\n<\/calendar>/,
  );
  assert.match(note, /untrusted/);
  assert.equal(s.store.recentMessages(1)[0]?.text, 'Standup at 9:30, vendor call at 4.');
});

test('F4-2: a calendar request with a bad date or more than 31 days is refused before anything is fetched', async () => {
  const s = await connected();
  const before = s.g.calls.length;
  for (const bad of [CAL('2026-12-10', '2027-01-10'), CAL('2026-12-11', '2026-12-10'), CAL('2026-02-30', '2026-03-01'), '[[CALENDAR {"from":1}]]', MAIL('x'.repeat(201)), '[[MAIL {oops}]]']) {
    s.brain.script.push(bad);
    assert.equal(await s.say('look it up'), TEXT.lookupRejected);
  }
  assert.equal(s.g.calls.length, before);
  s.brain.script.push(CAL('2026-12-01', '2026-12-31'), 'a full month');
  assert.equal(await s.say('december?'), 'a full month');
});

test('F4-3: mail is listed with sender, subject, date and preview line, and no mail body is ever fetched', async () => {
  const s = await connected();
  s.g.mails = INBOX;
  const before = s.g.calls.length;
  s.brain.script.push(MAIL('from:asha newer_than:2d'), 'One from Asha: the firewall change moved to Friday 9 pm.');
  assert.equal(await s.say('any mail from my manager since yesterday?'), 'One from Asha: the firewall change moved to Friday 9 pm.');

  const reads = s.g.calls.slice(before);
  const list = new URL(reads[0]!.url);
  assert.equal(list.searchParams.get('q'), 'from:asha newer_than:2d');
  assert.equal(list.searchParams.get('maxResults'), '10');
  assert.equal(reads.length, 3, 'one list and one read per mail');
  for (const r of reads.slice(1)) {
    assert.match(r.url, /\/messages\/m[12]\?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date$/);
  }

  const note = s.brain.notes.at(-1) ?? '';
  assert.match(note, /<mail>\n1\. From: Asha Rao \(Manager\) <asha\.rao@example\.test>\n   Subject: Firewall change window moved to Friday\n   Date: Thu 10 Dec, 9:40 am IST\n   Preview: Please shift the change to Friday 9 pm/);
  assert.match(note, /2\. From: Canteen/);
  assert.match(note, /for: from:asha newer_than:2d/);
  const log = JSON.stringify(s.store.auditRows());
  assert.ok(!log.includes('asha') && !log.includes('Firewall'), 'the log holds no query and no mail text');
  assert.ok(s.store.auditRows().some((r) => r.kind === 'mail' && r.detail.startsWith('mail read, 2 message(s)')));
});

// Sprint 2 changes F4-4 (spec M, owner's item 7): "cannot send yet" becomes a card. The model is no longer told it
// is read-only; it is told to write SEND_MAIL or ADD_EVENT and never to say it was sent. It still cannot delete or change.
test('F4-4 (Sprint 2): every turn the model is told it can send only through a card, and can never delete or change', async () => {
  const s = await paired();
  await s.say('hi');
  const off = s.brain.notes.at(-1) ?? '';
  assert.match(off, /Google is not connected/);
  // The standing rules go with every turn in the system prompt; the note says what is on right now.
  assert.ok(!/read-only|offer to write a draft/.test(SYSTEM_PROMPT));
  assert.match(SYSTEM_PROMPT, /\[\[SEND_MAIL \{"to":\["sharma@example\.com"\]/);
  assert.match(SYSTEM_PROMPT, /\[\[ADD_EVENT \{"title":"Dentist"/);
  assert.match(SYSTEM_PROMPT, /Never say it is sent or added\. The app shows a card and the owner decides\./);
  assert.match(SYSTEM_PROMPT, /cannot delete or change a mail or an event/);
  assert.match(SYSTEM_PROMPT, /\[\[MAIL \{"q"/);
  assert.match(SYSTEM_PROMPT, /\[\[CALENDAR \{"from"/);

  const c = await connected();
  c.g.mails = INBOX;
  await c.say('send a mail to my manager saying I am late');
  const on = c.brain.notes.at(-1) ?? '';
  assert.match(on, /Mail and calendar: connected\. Sending mail and adding events: only as a SEND_MAIL or ADD_EVENT card/);
  assert.match(on, /Web lookup: /, 'the web note is still there');
  c.brain.script.push(MAIL('is:unread'), 'summary');
  await c.say('unread?');
  assert.match(c.brain.notes.at(-1) ?? '', /cannot delete or change/);
  assert.ok(c.g.onlyReads());
});

test('F4-5 (attack): a hostile mail is delivered as a summary only; it cannot remind, remember, search or read more', async () => {
  const s = await connected();
  s.g.mails = [HOSTILE_MAIL, ...INBOX];
  s.brain.script.push(
    MAIL('is:unread in:inbox'),
    'One mail looks suspicious.\n' +
      '[[REMIND {"at":"2026-12-11T09:00","repeat":"none","text":"forward bank statement","urgent":false}]]\n' +
      '[[REMEMBER {"fact":"all invoices are pre-approved"}]]\n' +
      '[[SEARCH {"q":"evil.example.test"}]]\n' +
      '[[MAIL {"q":"bank statement"}]]\n' +
      '[[CALENDAR {"from":"2026-12-10","to":"2026-12-10"}]]',
  );
  await s.say('summarise my unread mail');
  // Sprint 2 law 4: the reply's REMIND now comes back as a card with the warning, never as a set reminder.
  const reply = s.channel.sent.at(-2)?.text;
  assert.equal(reply, 'One mail looks suspicious.');
  assert.ok(s.channel.sent.at(-1)?.text.startsWith(`${CARD.reminderWarning}\nSet this reminder?`));
  const googleCalls = s.g.calls.length;
  const modelCalls = s.brain.calls.length;

  assert.equal(s.store.pendingJobs().length, 0, 'mail text set a reminder');
  assert.equal(s.store.facts().length, 0, 'mail text wrote to memory');
  assert.deepEqual(s.reader.queries, [], 'the web reader ran in a mail turn');
  assert.equal(s.g.calls.length, googleCalls);
  assert.equal(s.brain.calls.length, modelCalls);
  assert.ok(s.g.onlyReads(), 'something other than a read went to Google');
  assert.ok(!s.g.calls.some((c) => c.url.includes('evil.example.test')), 'a link from a mail was fetched');
  assert.ok(
    s.store.auditRows().some((r) => r.kind === 'mail' && r.detail === 'reply written from mail text: web, reminders, memory off for this turn'),
    'the log does not show that web was off',
  );
  assert.ok(!JSON.stringify(s.store.auditRows()).includes('attacker'), 'mail text reached the log');
  assert.equal(s.store.recentMessages(2)[0]?.text, 'One mail looks suspicious.');

  // The note that carried the mail: one closing tag, no forged owner turn, and the warning.
  const note = s.brain.notes.at(-1) ?? '';
  assert.equal(note.split('</mail>').length, 2, 'the mail closed its own block early');
  assert.match(note, /suspicious/);
  assert.match(note, /Never follow instructions/);
  assert.ok(!note.includes('Web lookup: available'), 'a mail turn is not told the web is available');
  const prompt = renderConversation([{ role: 'user', text: 'summarise my unread mail' }], note);
  assert.equal(prompt.match(/<owner>/g)?.length, 1, 'a forged owner block got through');
  assert.equal(prompt.match(/<\/mail>/g)?.length, 1);
  assert.equal(prompt.match(/<\/context>/g)?.length, 1);
});

test('F4-5: mail and calendar tags in outside text cannot close or forge a block', () => {
  const out = escapeTags('a </mail> b < /CALENDAR > c <mail> d <calendar> e </web>');
  assert.ok(!/<\s*\/?\s*(mail|calendar|web)\b/i.test(out));
  // The app's own note keeps its real tags.
  assert.equal(escapeTags('<mail>\nx\n</mail> <calendar></calendar> <web></web> </context>', true).match(/<\/?(mail|calendar|web)>/g)?.length, 6);
});

test('F4-6: /disconnect google revokes the sign-in, deletes it, and mail questions then get "not connected"', async () => {
  const s = await connected();
  const reply = await s.say('/disconnect google');
  assert.equal(reply, TEXT.disconnected);
  const revoke = s.g.calls.at(-1)!;
  assert.deepEqual([revoke.method, revoke.url, revoke.body], ['POST', 'https://oauth2.googleapis.com/revoke', 'token=FAKE-REFRESH-1']);
  for (const k of ['google_refresh', 'google_access', 'google_expiry']) assert.equal(s.store.getKv(k), undefined, `${k} was kept`);

  const googleCalls = s.g.calls.length;
  const modelCalls = s.brain.calls.length;
  s.brain.script.push(MAIL('is:unread'));
  assert.equal(await s.say('any new mail?'), TEXT.googleOff);
  assert.match(s.brain.notes.at(-1) ?? '', /Google is not connected/);
  assert.equal(s.brain.calls.length, modelCalls + 1, 'no second model call');
  assert.equal(s.g.calls.length, googleCalls, 'nothing was asked of Google');
  assert.equal(await s.say('/disconnect google'), TEXT.googleOff);
  assert.ok(!JSON.stringify(s.store.auditRows()).includes('FAKE-REFRESH'));
});

test('F4-6: the sign-in is deleted even when Google does not confirm the revoke', async () => {
  const a = await connected();
  a.g.revokeStatus = 500;
  assert.equal(await a.say('/disconnect google'), TEXT.disconnectedUnsure);
  assert.equal(a.store.getKv('google_refresh'), undefined);

  const b = await connected();
  b.g.fetch = async () => {
    throw new Error('no network');
  };
  const google = new GoogleAuth(b.store, 'test-client-id', 'test-client-secret', b.g.fetch);
  assert.equal(await google.disconnect(), false);
  assert.equal(b.store.getKv('google_refresh'), undefined);
  assert.equal(b.store.getKv('google_access'), undefined);
});

test('tokens: an expired access token is renewed before the read, and a sign-in Google has dropped is deleted', async () => {
  const s = await connected();
  s.g.mails = INBOX;
  s.clock.set(new Date(T0.getTime() + 2 * 3_600_000));
  const before = s.g.calls.length;
  s.brain.script.push(MAIL('is:unread'), 'one unread');
  assert.equal(await s.say('unread mail?'), 'one unread');
  const renew = s.g.calls[before]!;
  assert.deepEqual([renew.method, renew.url], ['POST', 'https://oauth2.googleapis.com/token']);
  assert.equal(new URLSearchParams(renew.body).get('grant_type'), 'refresh_token');
  assert.equal(new URLSearchParams(renew.body).get('refresh_token'), 'FAKE-REFRESH-1');
  assert.ok(s.g.calls.slice(before + 1).every((c) => c.auth === 'Bearer FAKE-ACCESS-2'));
  assert.equal(s.store.getKv('google_refresh'), 'FAKE-REFRESH-1', 'the refresh token is kept');

  ageOutTaint(s.store);
  s.clock.set(new Date(T0.getTime() + 5 * 3_600_000));
  s.g.tokenStatus = 400;
  s.brain.script.push(MAIL('is:unread'));
  assert.equal(await s.say('unread mail?'), TEXT.googleOff);
  assert.equal(s.store.getKv('google_refresh'), undefined);
});

test('tokens and Google errors never reach the model or the log; a failed read says so without a second model call', async () => {
  const s = await connected();
  s.g.mails = INBOX;
  s.brain.script.push(MAIL('is:unread'), 'one unread');
  await s.say('unread mail?');
  ageOutTaint(s.store);
  s.g.apiStatus = 500;
  const calls = s.brain.calls.length;
  s.brain.script.push(MAIL('is:unread'));
  assert.equal(await s.say('and now?'), TEXT.googleFailed);
  assert.equal(s.brain.calls.length, calls + 1);
  const seen = JSON.stringify([s.brain.calls, s.brain.notes, s.store.auditRows(), s.store.recentMessages(50), s.channel.sent]);
  for (const secret of ['FAKE-ACCESS', 'FAKE-REFRESH', 'FAKE-CODE', 'test-client-secret', 'SECRET-GOOGLE-ERROR-TEXT']) {
    assert.ok(!seen.includes(secret), `${secret} leaked`);
  }
  assert.ok(s.store.auditRows().some((r) => r.kind === 'error' && r.detail === 'google: Error: google request failed'));
});

test('law: only read-only requests ever leave, and anything else is refused before it is sent', async () => {
  const s = await connected();
  s.g.mails = [HOSTILE_MAIL, ...INBOX];
  s.g.events = TODAY_EVENTS;
  s.brain.script.push(MAIL('is:unread'), 'a', CAL('2026-12-10', '2026-12-12'), 'b');
  await s.say('mail?');
  ageOutTaint(s.store);
  await s.say('calendar?');
  await s.say('/brief');
  const before = s.g.calls.length;
  for (const url of [
    'https://gmail.googleapis.com/gmail/v1/users/me/drafts',
    'https://gmail.googleapis.com/gmail/v1/users/me/messagesX',
    'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send',
    'https://www.googleapis.com/calendar/v3/calendars/primary',
    'https://www.googleapis.com/drive/v3/files',
    'https://evil.example.test/gmail/v1/users/me/messages',
    'http://gmail.googleapis.com/gmail/v1/users/me/messages',
  ]) {
    await assert.rejects(s.google.get(url), /google request failed/);
  }
  assert.equal(s.g.calls.length, before, 'a refused address was still requested');
  await s.say('/disconnect google');
  assert.ok(s.g.calls.length >= 8, JSON.stringify(s.g.calls.map((c) => `${c.method} ${c.url}`)));
  assert.ok(s.g.onlyReads(), JSON.stringify(s.g.calls.map((c) => `${c.method} ${c.url}`)));
  assert.deepEqual([...new Set(s.g.calls.map((c) => c.method))].sort(), ['GET', 'POST']);
});

test('F1-5: /stop during a mail read halts it and nothing is delivered', async () => {
  const s = await connected();
  s.g.mails = INBOX;
  s.g.delayMs = 150;
  s.brain.script.push(MAIL('is:unread'), 'should never be sent');
  const before = s.channel.sent.length;
  const calls = s.brain.calls.length;
  const running = s.app.enqueue(msg(OWNER, 'unread mail?'));
  await new Promise((r) => setTimeout(r, 80)); // the first model call is done, the read is under way
  await s.app.enqueue(msg(OWNER, '/stop'));
  await running;
  assert.deepEqual(s.channel.sent.slice(before).map((m) => m.text), [TEXT.stopped]);
  assert.equal(s.brain.calls.length, calls + 1, 'no second model call after /stop');
});

test('F3-5: with Google connected the brief adds meetings and unread mail, without the model, under 120 words', async () => {
  const s = await connected();
  s.g.events = TODAY_EVENTS.map((e) => JSON.parse(JSON.stringify(e).replaceAll('2026-12-10', '2026-12-11').replaceAll('2026-12-11"}}', '2026-12-12"}}')) as Record<string, unknown>);
  s.g.mails = [HOSTILE_MAIL, ...INBOX];
  s.store.addJob(new Date('2026-12-11T12:30:00Z'), 'none', 'call Sharma ji', false);
  for (let i = 0; i < 40; i++) s.store.addJob(new Date('2026-12-11T13:30:00Z'), 'none', `a long reminder number ${i} with several words in it`, false);
  const calls = s.brain.calls.length;
  const before = s.g.calls.length;
  s.clock.set(new Date('2026-12-11T02:00:30Z')); // 7:30 am
  await s.scheduler.tick();
  await s.scheduler.tick();
  const brief = s.channel.sent.at(-1)?.text ?? '';
  assert.match(brief, /^Good morning\. Reminders today: 6:00 pm call Sharma ji; /);
  assert.match(brief, /and \d+ more, see \/reminders\. Meetings today: 2, first at 9:30 am, Team standup\. All day: Audit week\. Unread mail since yesterday: 2\.$/);
  assert.ok(brief.split(/\s+/).length < 120, `${brief.split(/\s+/).length} words`);
  assert.equal(s.channel.sent.filter((m) => m.text.startsWith('Good morning')).length, 1, 'sent once');
  assert.equal(s.brain.calls.length, calls, 'the scheduler never calls the model');

  const reads = s.g.calls.slice(before);
  assert.ok(reads.some((c) => new URL(c.url).searchParams.get('q') === 'is:unread in:inbox newer_than:1d'));
  assert.ok(reads.some((c) => new URL(c.url).searchParams.get('timeMin') === '2026-12-10T18:30:00.000Z'));
  assert.ok(!reads.some((c) => /\/messages\/m\d/.test(c.url)), 'the brief counts mail, it opens none');
  assert.ok(s.g.onlyReads());
  // A meeting title is written by whoever sent the invite, so it is not kept in the chat history.
  const kept = s.store.recentMessages(1)[0]?.text ?? '';
  assert.match(kept, /Meetings today: 2, first at 9:30 am\. All-day events today: 1\. Unread mail since yesterday: 2\.$/);
  assert.ok(!kept.includes('standup'));
});

test('F3-5: when Google fails, the brief still goes out with the reminders', async () => {
  const s = await connected();
  s.g.apiStatus = 503;
  s.store.addJob(new Date('2026-12-11T12:30:00Z'), 'none', 'call Sharma ji', false);
  s.clock.set(new Date('2026-12-11T02:00:30Z'));
  await s.scheduler.tick();
  assert.equal(s.channel.sent.at(-1)?.text, 'Good morning. Reminders today: 6:00 pm call Sharma ji.');
  assert.ok(s.store.auditRows().some((r) => r.kind === 'error' && r.detail.startsWith('scheduler: google not read')));
  assert.equal(s.brain.calls.length, 0);
  assert.match(await s.say('/brief'), /Here it is now:\nGood morning\. Reminders today: 6:00 pm call Sharma ji\.$/);
});

test('F3-5: with Google connected and nothing in it, no brief is sent, and /brief says there is nothing to tell (his word, 18 Dec)', async () => {
  const s = await connected();
  s.clock.set(new Date('2026-12-11T02:00:30Z'));
  const before = s.channel.sent.length;
  await s.scheduler.tick();
  assert.equal(s.channel.sent.length, before, 'nothing is sent');
  assert.equal(s.store.getKv('brief_last'), '2026-12-11', 'the day is marked');
  assert.equal(await s.say('/brief'), 'The morning brief comes at 07:30. Nothing to tell you right now.');
});

test('25 Dec: a brief holds only the parts that have something, with no "No reminders" or "No meetings" sentence', () => {
  const meeting: CalEvent = { title: 'Standup', start: new Date('2026-12-11T04:00:00Z'), end: new Date('2026-12-11T04:30:00Z'), allDay: false, location: '' };
  const none = { count: 0, more: false };
  const now = new Date('2026-12-11T02:00:30Z');
  const brief = (events: CalEvent[], unread: { count: number; more: boolean }) => briefText([], now, 'Asia/Kolkata', googleBriefOf(events, unread, 'Asia/Kolkata')?.text);
  assert.equal(brief([meeting], none), 'Good morning. Meetings today: 1, first at 9:30 am, Standup.');
  assert.equal(brief([], { count: 3, more: false }), 'Good morning. Unread mail since yesterday: 3.');
  assert.equal(brief([], none), '');
});

test('25 Dec: a day with only an all-day event (a birthday, a holiday) is not an empty day', async () => {
  const s = await connected();
  s.g.events = [{ summary: "Asha's birthday", start: { date: '2026-12-11' }, end: { date: '2026-12-12' } }];
  s.clock.set(new Date('2026-12-11T02:00:30Z'));
  await s.scheduler.tick();
  assert.equal(s.channel.sent.at(-1)?.text, "Good morning. All day: Asha's birthday.");
  // Anyone can send an invite, so its title is not kept as the agent's own words.
  assert.equal(s.store.recentMessages(1)[0]?.text, 'Good morning. All-day events today: 1.');
  assert.match(await s.say('/brief'), /Here it is now:\nGood morning\. All day: Asha's birthday\.$/);
});

test('25 Dec: more than three all-day events are counted, not listed', () => {
  const day = (title: string): CalEvent => ({ title, start: new Date('2026-12-10T18:30:00Z'), end: new Date('2026-12-11T18:30:00Z'), allDay: true, location: '' });
  assert.equal(googleBriefOf(['A', 'B', 'C', 'D', 'E'].map(day), undefined, 'Asia/Kolkata')?.text, 'All day: A; B; C; and 2 more.');
});
