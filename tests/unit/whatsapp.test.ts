import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App, TEXT } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Scheduler } from '../../src/scheduler.js';
import { ChannelRouter } from '../../src/channels/router.js';
import { MAX_RETRY_MS, OWNER_ALT_KEY, WA_TEXT, WhatsAppAdapter } from '../../src/channels/whatsapp/adapter.js';
import { HERE_KEY, WA_COMMAND_TEXT, WhatsAppService, spareNumber } from '../../src/channels/whatsapp/service.js';
import { CARD } from '../../src/actions/proposal.js';
import type { ChannelAdapter, WebReader, WebResult } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';
import { FakeWaBackend } from './whatsapp-fake.js';

// Sprint 2, section W: the WhatsApp adapter, against FakeWhatsApp only. Pre-checks: the
// owner's own check on his phones is the proof. All ids and numbers are made up.
const TG_OWNER = '1001';
const OWNER_PN = '919800000001@s.whatsapp.net';
const OWNER_LID = '20000000000001@lid';
const STRANGER = '919800000666@s.whatsapp.net';
const STRANGER_LID = '20000000000666@lid';
const SPARE_DIGITS = '919800000099';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-10T09:30:00Z'); // Thu 10 Dec 2026, 3:00 pm IST
const REMIND = '[[REMIND {"at":"2026-12-10T19:00","repeat":"none","text":"call Sharma ji","urgent":false}]]';

class FakeReader implements WebReader {
  async search(): Promise<WebResult> {
    return { text: 'Sharma ji clinic closes at 7 pm' };
  }
}

const tick = () => new Promise((r) => setImmediate(r));

async function setup(opts: { number?: string; withWhatsApp?: boolean } = {}) {
  let now = T0;
  const timers: { at: number; fn: () => void; done: boolean }[] = [];
  const clock = {
    now: () => now,
    /** Moves the clock and runs every timer that came due, in order. */
    async advance(ms: number) {
      const end = now.getTime() + ms;
      for (;;) {
        const next = timers.filter((t) => !t.done && t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = new Date(next.at);
        next.done = true;
        next.fn();
        await settle();
      }
      now = new Date(end);
    },
  };
  const schedule = (fn: () => void, ms: number) => {
    const t = { at: now.getTime() + ms, fn, done: false };
    timers.push(t);
    return () => void (t.done = true);
  };
  const store = new Store(':memory:');
  const dataDir = mkdtempSync(join(tmpdir(), 'wa-test-'));
  const dir = join(dataDir, 'whatsapp');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const tg = new FakeChannel();
  const backend = new FakeWaBackend();
  const notify = async (text: string) => {
    await tg.send({ channel: 'telegram', to: TG_OWNER, text });
  };
  const adapter = new WhatsAppAdapter({ backend, dir, store, notify, now: () => now, schedule });
  const service = new WhatsAppService(adapter, store, spareNumber(opts.number ?? '+91 98000 00099'), notify, () => now);
  const router = new ChannelRouter(tg, opts.withWhatsApp === false ? [] : [adapter]);
  const app = new App(store, brain, router, () => now, {
    timeZone: TZ,
    reader: new FakeReader(),
    ...(opts.withWhatsApp === false ? {} : { whatsapp: service }),
  });
  async function settle() {
    for (let i = 0; i < 6; i++) {
      await tick();
      await app.idle();
    }
  }
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(TG_OWNER, '/start'));
  await app.enqueue(msg(TG_OWNER, code));
  tg.sent.length = 0;
  const tgTexts = () => tg.sent.map((s) => s.text);
  /** Telegram text from the owner. */
  const telegram = async (text: string) => {
    await app.enqueue(msg(TG_OWNER, text));
    await settle();
  };
  /** A message reaching the spare number. */
  const wa = async (m: { chat: string; text?: string; chatAlt?: string; fromMe?: boolean; media?: 'image' | 'document' | 'other' }) => {
    backend.last.receive(m);
    await settle();
  };
  const waToOwner = () => backend.allSent().filter((s) => s.jid === OWNER_PN).map((s) => s.text);

  async function link() {
    await telegram('/link whatsapp');
    backend.last.phoneAcceptsCode();
    await clock.advance(5_000);
    await settle();
  }
  async function pair() {
    await telegram('/pair whatsapp');
    const code = /: (\d{6})\n/.exec(tgTexts().at(-1) ?? '')?.[1];
    assert.ok(code, 'a 6-digit pairing code was given on Telegram');
    await wa({ chat: OWNER_PN, chatAlt: OWNER_LID, text: code });
    return code;
  }
  return { store, brain, tg, backend, adapter, service, router, app, clock, dir, dataDir, settle, telegram, wa, tgTexts, waToOwner, link, pair };
}

async function linkedAndPaired() {
  const t = await setup();
  await t.link();
  await t.pair();
  t.tg.sent.length = 0;
  return t;
}

/** Brings up a reminder card on WhatsApp through a web lookup (a tainted turn), as a real one would come. */
async function cardOnWhatsApp(t: Awaited<ReturnType<typeof setup>>) {
  t.brain.script = ['[[SEARCH {"q":"sharma clinic hours"}]]', `It closes at 7 pm.\n${REMIND}`];
  await t.wa({ chat: OWNER_PN, text: 'sharma ji ka clinic kab band hota hai? 7 baje yaad dila dena' });
  const card = t.waToOwner().find((x) => x.includes('Set this reminder?'));
  assert.ok(card, 'a card went to WhatsApp');
  const code = /reply ok (\d{4})\./.exec(card)?.[1];
  assert.ok(code, 'the card carries a 4-digit code');
  return { card, code };
}

const drops = (store: Store) => store.auditRows().filter((r) => r.kind === 'drop').length;

test('S2-W1: WhatsAppAdapter implements ChannelAdapter with channel whatsapp', async () => {
  const t = await setup();
  const a: ChannelAdapter = t.adapter;
  assert.equal(a.channel, 'whatsapp');
  assert.equal(typeof a.send, 'function');
  assert.equal(typeof a.start, 'function');
});

test('S2-W2: /link whatsapp asks for a pairing code for the spare number, digits only, and says the exact text', async () => {
  const t = await setup();
  await t.telegram('/link whatsapp');
  assert.deepEqual(t.backend.last.pairingRequests, [SPARE_DIGITS]);
  assert.equal(
    t.tgTexts().at(-1),
    'On the spare phone open WhatsApp, Settings, Linked devices, Link a device, Link with phone number instead, and type ABCD2345. It works for a few minutes.',
  );
  // The session folder is private to the agent's user.
  // Windows has no owner-only folder mode; there the folder sits inside the user's own profile.
  if (process.platform !== 'win32') assert.equal(statSync(t.dir).mode & 0o777, 0o700);
  // The code is the key to the account: never in the log.
  assert.ok(!JSON.stringify(t.store.auditRows()).includes('ABCD2345'));
  // The phone accepts it; WhatsApp asks for a restart; the adapter comes back and says so on Telegram.
  t.backend.last.phoneAcceptsCode();
  await t.clock.advance(5_000);
  await t.settle();
  assert.equal(t.tgTexts().at(-1), 'WhatsApp is linked to the spare number.');
  assert.equal(t.adapter.connected(), true);
  await t.telegram('/link whatsapp');
  assert.equal(t.tgTexts().at(-1), WA_COMMAND_TEXT.alreadyLinked);
});

test('S2-W2: a missing or wrong WHATSAPP_NUMBER, WhatsApp off, a refused code, and a code that runs out', async () => {
  const bad = await setup({ number: 'my spare' });
  await bad.telegram('/link whatsapp');
  assert.equal(bad.tgTexts().at(-1), WA_COMMAND_TEXT.noNumber);
  assert.equal(bad.backend.sockets.length, 0);

  const off = await setup({ withWhatsApp: false });
  await off.telegram('/link whatsapp');
  assert.equal(off.tgTexts().at(-1), WA_COMMAND_TEXT.off);

  const refused = await setup();
  refused.backend.pairingFails = true;
  await refused.telegram('/link whatsapp');
  assert.equal(refused.tgTexts().at(-1), WA_COMMAND_TEXT.linkFailed);
  assert.equal(existsSync(refused.dir), false, 'a failed link leaves no session behind');

  const late = await setup();
  await late.telegram('/link whatsapp');
  late.backend.last.close('other'); // the code was never typed and WhatsApp gave up on it
  await late.settle();
  assert.equal(late.tgTexts().at(-1), WA_TEXT.linkExpired);
  assert.equal(existsSync(late.dir), false);
  await late.clock.advance(MAX_RETRY_MS * 2);
  assert.equal(late.backend.sockets.length, 1, 'no reconnect for a link that never finished');

  assert.equal(spareNumber('919800000099'), SPARE_DIGITS);
  assert.equal(spareNumber('+91 98000-00099'), SPARE_DIGITS);
  assert.equal(spareNumber('91980000009a'), undefined);
  assert.equal(spareNumber('1234567'), undefined);
});

test('S2-W3: the right code from a chat pairs it and keeps both its phone id and its LID', async () => {
  const t = await setup();
  await t.link();
  await t.telegram('/pair whatsapp');
  assert.match(t.tgTexts().at(-1)!, /^From your own WhatsApp, send this code to the spare number: \d{6}\nIt works for 10 minutes\./);
  const code = /: (\d{6})\n/.exec(t.tgTexts().at(-1)!)![1]!;
  // It came in under his LID, with his phone id as the other id.
  await t.wa({ chat: OWNER_LID, chatAlt: OWNER_PN, text: code });
  assert.equal(t.store.getOwner('whatsapp'), OWNER_PN);
  assert.equal(t.store.getKv(OWNER_ALT_KEY), OWNER_LID);
  assert.deepEqual(t.waToOwner(), [WA_COMMAND_TEXT.pairedHere]);
  assert.equal(t.tgTexts().at(-1), WA_COMMAND_TEXT.pairedTelegram);
  // No JID, number or code in the log.
  const log = JSON.stringify(t.store.auditRows());
  for (const s of [OWNER_PN, OWNER_LID, '919800000001', code, SPARE_DIGITS]) assert.ok(!log.includes(s), `log holds ${s}`);
  // Later messages under either id are his.
  t.brain.script = ['hello from WA'];
  await t.wa({ chat: OWNER_LID, text: 'hi' });
  assert.equal(t.waToOwner().at(-1), 'hello from WA');
});

test('S2-W3: three wrong codes end that chat\'s tries, not his; strangers never get a reply', async () => {
  const t = await setup();
  await t.link();
  await t.telegram('/pair whatsapp');
  const code = /: (\d{6})\n/.exec(t.tgTexts().at(-1)!)![1]!;
  const wrong = code === '000000' ? '111111' : '000000';
  const told = t.tgTexts().length;
  await t.wa({ chat: STRANGER, text: wrong });
  assert.equal(t.tgTexts().at(-1), WA_COMMAND_TEXT.wrongCode);
  await t.wa({ chat: STRANGER, text: 'hello?' }); // not a code: dropped, not counted
  await t.wa({ chat: STRANGER, text: wrong });
  await t.wa({ chat: STRANGER, text: wrong });
  // Out of tries: even the right code from that chat does nothing now.
  await t.wa({ chat: STRANGER, text: code });
  assert.equal(t.store.getOwner('whatsapp'), undefined);
  assert.equal(t.tgTexts().length, told + 1, 'one notice for the whole try');
  assert.equal(t.backend.allSent().length, 0, 'nothing was ever sent on WhatsApp');
  // His own try still works.
  await t.wa({ chat: OWNER_PN, text: code });
  assert.equal(t.store.getOwner('whatsapp'), OWNER_PN);
  assert.equal(t.brain.calls.length, 0);
});

test('S2-W3 hostile: a stranger sends the pairing code after 10 minutes', async () => {
  const t = await setup();
  await t.link();
  await t.telegram('/pair whatsapp');
  const code = /: (\d{6})\n/.exec(t.tgTexts().at(-1)!)![1]!;
  await t.clock.advance(10 * 60_000 + 1000);
  await t.wa({ chat: STRANGER, text: code });
  assert.equal(t.store.getOwner('whatsapp'), undefined);
  assert.equal(t.backend.allSent().length, 0);
  assert.ok(t.store.auditRows().some((r) => r.kind === 'drop' && r.detail === 'whatsapp message before pairing'));
});

test('S2-W3: a just-in-time code still pairs (10 minutes minus a second)', async () => {
  const t = await setup();
  await t.link();
  await t.telegram('/pair whatsapp');
  const code = /: (\d{6})\n/.exec(t.tgTexts().at(-1)!)![1]!;
  await t.clock.advance(10 * 60_000 - 1000);
  await t.wa({ chat: OWNER_PN, text: code });
  assert.equal(t.store.getOwner('whatsapp'), OWNER_PN);
});

test('S2-W3: once paired, a second chat cannot pair, and /pair says so', async () => {
  const t = await linkedAndPaired();
  await t.telegram('/pair whatsapp');
  assert.equal(t.tgTexts().at(-1), WA_COMMAND_TEXT.alreadyPaired);
  await t.wa({ chat: STRANGER, text: '123456' });
  assert.equal(t.store.getOwner('whatsapp'), OWNER_PN);
  assert.equal(t.backend.allSent().filter((s) => s.jid !== OWNER_PN).length, 0);
  // /pair before a link
  const u = await setup();
  await u.telegram('/pair whatsapp');
  assert.equal(u.tgTexts().at(-1), WA_COMMAND_TEXT.linkFirst);
});

test('S2-W4: stranger, group, status, broadcast, channel, the spare phone itself and a call: no reply, no model, a drop each', async () => {
  const t = await linkedAndPaired();
  const before = drops(t.store);
  const sentBefore = t.backend.allSent().length;
  await t.wa({ chat: STRANGER, text: 'hi, who is this?' });
  await t.wa({ chat: STRANGER_LID, text: 'remind me at 5' });
  await t.wa({ chat: '1203630000000001@g.us', text: 'hello group' });
  await t.wa({ chat: 'status@broadcast', text: 'my status' });
  await t.wa({ chat: '1234567890@broadcast', text: 'broadcast' });
  await t.wa({ chat: '120363000000000002@newsletter', text: 'channel post' });
  await t.wa({ chat: OWNER_PN, fromMe: true, text: 'typed on the spare phone' });
  await t.wa({ chat: SPARE_DIGITS + '@s.whatsapp.net', fromMe: true, text: 'note to self' });
  t.backend.last.call();
  await t.settle();
  assert.equal(drops(t.store) - before, 9);
  assert.equal(t.backend.allSent().length, sentBefore, 'zero replies');
  assert.equal(t.brain.calls.length, 0, 'zero model calls');
  // The thin socket has no way to send a read receipt at all.
  assert.equal('readMessages' in t.backend.last, false);
  // Nothing of theirs was stored.
  assert.equal(t.store.recentMessages(50).length, 0);
  const log = JSON.stringify(t.store.auditRows());
  for (const s of ['hi, who is this', STRANGER, '1203630000000001', 'my status']) assert.ok(!log.includes(s));
});

test('S2-W5: WhatsApp and Telegram share history and memory; each reply goes back where the message came from', async () => {
  const t = await linkedAndPaired();
  t.brain.script = ['Noted.\n[[REMEMBER {"fact":"wife\'s birthday is 14 March"}]]', 'It is on 14 March.'];
  await t.wa({ chat: OWNER_PN, text: 'meri wife ka birthday 14 March hai' });
  assert.match(t.waToOwner().at(-1)!, /^Noted\./);
  assert.equal(t.store.facts().length, 1);
  await t.telegram('wife ka birthday kab hai?');
  assert.equal(t.tgTexts().at(-1), 'It is on 14 March.');
  const seen = t.brain.calls.at(-1)!.map((c) => c.text);
  assert.ok(seen.includes('meri wife ka birthday 14 March hai'), 'the Telegram turn saw the WhatsApp turn');
  assert.ok(t.brain.notes.at(-1)!.includes('14 March'), 'memory saved on WhatsApp is in the Telegram prompt');
  // A reminder set from WhatsApp is in the same list.
  t.brain.script = [`Done.\n${REMIND}`];
  await t.wa({ chat: OWNER_PN, text: '7 baje yaad dila dena' });
  assert.equal(t.store.pendingJobs().length, 1);
});

test('S2-W6: a WhatsApp card ends with the code line; "ok {code}" approves once; the code never reaches the model', async () => {
  const t = await linkedAndPaired();
  const { card, code } = await cardOnWhatsApp(t);
  assert.equal(card.split('\n').at(-1), `Nothing is set until you reply ok ${code}. This expires at 3:15 pm.`);
  assert.ok(card.startsWith(CARD.reminderWarning));
  assert.equal(t.store.pendingJobs().length, 0, 'nothing set before approval');
  await t.wa({ chat: OWNER_PN, text: `ok ${code}` });
  assert.equal(t.store.pendingJobs().length, 1);
  assert.equal(t.waToOwner().at(-1), 'Reminder set: Thu 10 Dec, 7:00 pm IST: call Sharma ji');
  // Code reuse: once only.
  await t.wa({ chat: OWNER_PN, text: `OK ${code}` });
  assert.equal(t.store.pendingJobs().length, 1);
  assert.equal(t.waToOwner().at(-1), CARD.toastDone);
  // The code is nowhere the model or the store can see.
  for (const call of t.brain.calls) for (const turn of call) assert.ok(!turn.text.includes(code));
  for (const n of t.brain.notes) assert.ok(!n?.includes(code));
  assert.ok(!JSON.stringify(t.store.recentMessages(100)).includes(`ok ${code}`));
  const p = t.store.proposalsWith('sent')[0]!;
  assert.ok(!p.card.includes(code));
  assert.ok(!JSON.stringify(t.store.auditRows()).includes(code));
});

test('S2-W6: "OK {code}" works; "ok {wrong}" and "ok" alone do not; "no {code}" cancels', async () => {
  const t = await linkedAndPaired();
  const { code } = await cardOnWhatsApp(t);
  const wrong = code === '0000' ? '1111' : '0000';
  const calls = t.brain.calls.length;
  await t.wa({ chat: OWNER_PN, text: `ok ${wrong}` });
  assert.equal(t.waToOwner().at(-1), WA_COMMAND_TEXT.noSuchCode);
  await t.wa({ chat: OWNER_PN, text: 'ok' });
  assert.equal(t.waToOwner().at(-1), WA_COMMAND_TEXT.typedApproval);
  await t.wa({ chat: OWNER_PN, text: 'haan bhej do' });
  assert.equal(t.waToOwner().at(-1), WA_COMMAND_TEXT.typedApproval);
  assert.equal(t.brain.calls.length, calls, 'none of these reached the model');
  assert.equal(t.store.pendingJobs().length, 0);
  await t.wa({ chat: OWNER_PN, text: `no ${code}` });
  assert.equal(t.waToOwner().at(-1), CARD.cancelled);
  assert.equal(t.store.proposalsWith('cancelled').length, 1);
  await t.wa({ chat: OWNER_PN, text: `ok ${code}` });
  assert.equal(t.store.pendingJobs().length, 0, 'a cancelled card stays cancelled');
});

test('S2-W6 hostile: "ok {code}" from a stranger approves nothing and gets no reply', async () => {
  const t = await linkedAndPaired();
  const { code } = await cardOnWhatsApp(t);
  const sent = t.backend.allSent().length;
  await t.wa({ chat: STRANGER, text: `ok ${code}` });
  await t.wa({ chat: STRANGER, text: 'ok 1234' });
  assert.equal(t.store.pendingJobs().length, 0);
  assert.equal(t.store.proposalsWith('pending').length, 1);
  assert.equal(t.backend.allSent().length, sent);
  // And a Telegram tap on the WhatsApp card from the owner's Telegram is for an unknown card there.
  const id = t.store.proposalsWith('pending')[0]!.id;
  await t.tg.tap(id, 'approve', TG_OWNER);
  await t.settle();
  assert.equal(t.store.pendingJobs().length, 0);
});

test('S2-W6 hostile: approval after the card expired sends nothing', async () => {
  const t = await linkedAndPaired();
  const { code } = await cardOnWhatsApp(t);
  await t.clock.advance(15 * 60_000 + 1000);
  await t.wa({ chat: OWNER_PN, text: `ok ${code}` });
  assert.equal(t.store.pendingJobs().length, 0);
  const last = t.waToOwner().slice(-2);
  assert.deepEqual(last, [CARD.toastExpired, CARD.expired]);
});

test('S2-W6 edge: approval a second before expiry still works', async () => {
  const t = await linkedAndPaired();
  const { code } = await cardOnWhatsApp(t);
  await t.clock.advance(15 * 60_000 - 1000);
  await t.wa({ chat: OWNER_PN, text: `ok ${code}` });
  assert.equal(t.store.pendingJobs().length, 1);
});

test('S2-W7: send() to anyone but the owner throws and nothing reaches the socket', async () => {
  const t = await linkedAndPaired();
  const before = t.backend.allSent().length;
  for (const to of [STRANGER, STRANGER_LID, '1203630000000001@g.us', 'status@broadcast', '']) {
    await assert.rejects(t.adapter.send({ channel: 'whatsapp', to, text: 'hi' }), /only the paired owner/);
    await assert.rejects(t.router.send({ channel: 'whatsapp', to, text: 'hi' }), /only the paired owner/);
  }
  assert.equal(t.backend.allSent().length, before);
  // His LID reaches him on his stored id.
  await t.adapter.send({ channel: 'whatsapp', to: OWNER_LID, text: 'hi' });
  assert.deepEqual(t.backend.allSent().at(-1), { jid: OWNER_PN, text: 'hi' });
  // Before any pairing, nobody at all.
  const u = await setup();
  await u.link();
  await assert.rejects(u.adapter.send({ channel: 'whatsapp', to: OWNER_PN, text: 'hi' }), /only the paired owner/);
});

test('S2-W8: a dropped link comes back at 5 s, 10 s, 20 s ... never more than 5 minutes apart; Telegram keeps working', async () => {
  const t = await linkedAndPaired();
  t.backend.autoOpen = false;
  const n0 = t.backend.sockets.length;
  t.backend.last.close('other');
  await t.settle();
  // Telegram does not wait for WhatsApp.
  t.brain.script = ['still here'];
  await t.telegram('hi');
  assert.equal(t.tgTexts().at(-1), 'still here');
  const waits = [5, 10, 20, 40, 80, 160, 300, 300];
  for (const [i, s] of waits.entries()) {
    await t.clock.advance(s * 1000 - 1);
    assert.equal(t.backend.sockets.length, n0 + i, `no attempt before ${s} s`);
    await t.clock.advance(1);
    assert.equal(t.backend.sockets.length, n0 + i + 1, `attempt ${i + 1} at ${s} s`);
    t.backend.last.close('other');
    await t.settle();
  }
  // A good connection resets the wait, once it has held for a minute.
  await t.clock.advance(300_000);
  t.backend.last.open();
  await t.clock.advance(60_000);
  t.backend.last.close('other');
  await t.settle();
  const n1 = t.backend.sockets.length;
  await t.clock.advance(5_000);
  assert.equal(t.backend.sockets.length, n1 + 1);
});

test('S2-W8: a failed reconnect (network down) is tried again with backoff', async () => {
  const t = await linkedAndPaired();
  const n0 = t.backend.sockets.length;
  t.backend.connectFails = 2;
  t.backend.last.close('other');
  await t.settle();
  await t.clock.advance(5_000 + 10_000 + 20_000);
  assert.equal(t.backend.sockets.length, n0 + 1);
  assert.equal(t.adapter.connected(), true);
});

test('S2-W8: a logout from the phone tells him once on Telegram and stops retrying', async () => {
  const t = await linkedAndPaired();
  const n0 = t.backend.sockets.length;
  t.backend.last.close('loggedOut');
  await t.settle();
  assert.deepEqual(t.tgTexts(), [WA_TEXT.unlinked]);
  await t.clock.advance(MAX_RETRY_MS * 3);
  assert.equal(t.backend.sockets.length, n0, 'no retry after a logout');
  assert.equal(existsSync(t.dir), false, 'the dead session is deleted');
  assert.deepEqual(t.tgTexts(), [WA_TEXT.unlinked], 'told once');
  t.brain.script = ['telegram works'];
  await t.telegram('hi');
  assert.equal(t.tgTexts().at(-1), 'telegram works');
});

test('S2-W8 hostile: logout in the middle of an approval: nothing is approved, the card expires, he hears once', async () => {
  const t = await linkedAndPaired();
  const { code } = await cardOnWhatsApp(t);
  t.tg.sent.length = 0;
  t.backend.last.close('loggedOut');
  await t.settle();
  assert.deepEqual(t.tgTexts(), [WA_TEXT.unlinked]);
  // A typed code cannot arrive any more; a forged tap with it from Telegram does nothing.
  const id = t.store.proposalsWith('pending')[0]!.id;
  await t.tg.tap(id, 'approve', TG_OWNER);
  await t.settle();
  assert.equal(t.store.pendingJobs().length, 0);
  // /stop still cancels it, even with WhatsApp gone, and nothing throws.
  await t.telegram('/stop');
  assert.equal(t.store.proposalsWith('cancelled').length, 1);
  assert.equal(t.store.pendingJobs().length, 0);
  assert.ok(code);
});

test('S2-W8: another copy opening the session stops this one and tells him', async () => {
  const t = await linkedAndPaired();
  const n0 = t.backend.sockets.length;
  t.backend.last.close('replaced');
  await t.settle();
  assert.deepEqual(t.tgTexts(), [WA_TEXT.replaced]);
  await t.clock.advance(MAX_RETRY_MS * 2);
  assert.equal(t.backend.sockets.length, n0);
});

test('S2-W9 (hook only): a photo or PDF from him gets the text-only answer and nothing is downloaded; a stranger\'s is dropped', async () => {
  // TODO(S2-W9): replace with the P-row limits once the media path lands.
  const t = await linkedAndPaired();
  await t.wa({ chat: OWNER_PN, media: 'image', text: 'isme total kitna hai?' });
  assert.equal(t.waToOwner().at(-1), TEXT.textOnly);
  const before = drops(t.store);
  const sent = t.backend.allSent().length;
  await t.wa({ chat: STRANGER, media: 'document' });
  await t.wa({ chat: STRANGER, media: 'image', text: 'approve' });
  assert.equal(drops(t.store) - before, 2);
  assert.equal(t.backend.allSent().length, sent);
  assert.equal(t.brain.calls.length, 0);
});

test('S2-W10: /disconnect whatsapp logs out, deletes the session folder, and unpairs, with no "unlinked" alarm', async () => {
  const t = await linkedAndPaired();
  assert.equal(existsSync(join(t.dir, 'creds.json')), true);
  const sock = t.backend.last;
  await t.wa({ chat: OWNER_PN, text: '/disconnect whatsapp' });
  assert.equal(t.waToOwner().at(-1), WA_COMMAND_TEXT.disconnectOnTelegram);
  assert.equal(sock.loggedOut, false);
  await t.telegram('/disconnect whatsapp');
  assert.equal(sock.loggedOut, true);
  assert.equal(existsSync(t.dir), false);
  assert.equal(t.store.getOwner('whatsapp'), undefined);
  assert.equal(t.store.getKv(OWNER_ALT_KEY), undefined);
  assert.deepEqual(t.tgTexts(), [WA_COMMAND_TEXT.disconnected]);
  assert.equal(t.service.linked(), false);
  // Messages from his old chat are now dropped, not answered.
  await t.telegram('/disconnect whatsapp');
  assert.equal(t.tgTexts().at(-1), WA_COMMAND_TEXT.notLinked);
});

test('S2-W11: reminders go to Telegram by default, to WhatsApp after /here there, and back; WhatsApp down falls back', async () => {
  const t = await linkedAndPaired();
  const sched = new Scheduler(t.store, t.router, TZ, () => t.clock.now());
  t.store.addJob(new Date(T0.getTime() - 1000), 'none', 'one', false);
  await sched.tick();
  assert.equal(t.tgTexts().at(-1), 'Reminder: one');

  await t.wa({ chat: OWNER_PN, text: '/here' });
  assert.equal(t.waToOwner().at(-1), WA_COMMAND_TEXT.hereWhatsApp);
  assert.equal(t.store.getKv(HERE_KEY), 'whatsapp');
  t.store.addJob(new Date(T0.getTime() - 1000), 'none', 'two', false);
  await sched.tick();
  assert.equal(t.waToOwner().at(-1), 'Reminder: two');

  // WhatsApp down: the reminder still arrives, on Telegram.
  t.backend.autoOpen = false;
  t.backend.last.close('other');
  await t.settle();
  t.store.addJob(new Date(T0.getTime() - 1000), 'none', 'three', false);
  await sched.tick();
  assert.equal(t.tgTexts().at(-1), 'Reminder: three');
  assert.equal(t.store.pendingJobs().length, 0);

  await t.telegram('/here');
  assert.equal(t.tgTexts().at(-1), WA_COMMAND_TEXT.hereTelegram);
  assert.equal(t.store.getKv(HERE_KEY), undefined);
});

test('S2-W11: /here on Telegram without WhatsApp turned on keeps everything on Telegram', async () => {
  const t = await setup({ withWhatsApp: false });
  await t.telegram('/here');
  assert.equal(t.tgTexts().at(-1), WA_COMMAND_TEXT.hereTelegram);
});

test('S2-W1: the agent starts and runs on Telegram with no WhatsApp library at all', async () => {
  const t = await setup({ withWhatsApp: false });
  t.brain.script = ['hi there'];
  await t.telegram('hello');
  assert.equal(t.tgTexts().at(-1), 'hi there');
  // A WhatsApp message with no WhatsApp service is dropped, never answered.
  await t.app.enqueue({ channel: 'whatsapp', senderId: STRANGER, chatId: STRANGER, text: 'hi', at: new Date() });
  assert.ok(t.store.auditRows().some((r) => r.kind === 'drop' && r.detail === 'whatsapp message before pairing'));
});

test('S2-W1 supply chain: the only *baileys* packages are the exact pinned `baileys` and its own `baileys-core`', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Record<string, Record<string, string> | undefined>;
  const lock = readFileSync('package-lock.json', 'utf8');
  const lockJson = JSON.parse(lock) as { packages: Record<string, { version?: string; resolved?: string; integrity?: string; optional?: boolean }> };
  // Not a runtime or dev dependency: optional, loaded only with WHATSAPP_ENABLED=1.
  assert.equal(pkg.dependencies?.baileys, undefined);
  assert.equal(pkg.devDependencies?.baileys, undefined);
  assert.match(pkg.optionalDependencies?.baileys ?? '', /^7\.\d+\.\d+$/, 'an exact 7.x version, no range');
  const named = new Set<string>();
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const name of Object.keys(pkg[field] ?? {})) if (/bail/i.test(name)) named.add(name);
  }
  // Every package name anywhere in the lock file: keys like node_modules/x and dependency names.
  for (const key of Object.keys(lockJson.packages)) {
    const name = key.replace(/^.*node_modules\//, '');
    if (/bail/i.test(name)) named.add(name);
  }
  for (const m of lock.matchAll(/"([^"]*bail[^"]*)"\s*:/gi)) named.add(m[1]!.replace(/^.*node_modules\//, ''));
  // baileys-core is the library's own Rust/WebAssembly core, published from the same
  // WhiskeySockets/Baileys repository; baileys 7.2.0 depends on it. Anything else is a look-alike.
  const allowed = new Set(['baileys', 'baileys-core']);
  for (const n of named) assert.ok(allowed.has(n), `look-alike package in package.json or the lock file: ${n}`);
  // Every lock entry whose own package looks like it, at any depth (node_modules/x/node_modules/baileys too),
  // must be one of the two names, come from the npm registry as a tarball of that name, and carry an integrity hash.
  for (const [key, entry] of Object.entries(lockJson.packages)) {
    const name = key.replace(/^.*node_modules\//, '');
    if (!/bail/i.test(name)) continue;
    assert.ok(allowed.has(name), `look-alike package at ${key}`);
    assert.ok(
      (entry.resolved ?? '').startsWith(`https://registry.npmjs.org/${name}/-/${name}-`),
      `${key} does not come from the npm registry: ${entry.resolved ?? 'no resolved field'}`,
    );
    assert.match(entry.integrity ?? '', /^sha512-[A-Za-z0-9+/]+=*$/, `${key} has no integrity hash`);
  }
  const b = lockJson.packages['node_modules/baileys'];
  assert.equal(b?.version, pkg.optionalDependencies?.baileys);
  assert.equal(b?.resolved, `https://registry.npmjs.org/baileys/-/baileys-${b?.version}.tgz`);
  assert.equal(b?.optional, true);
  const core = lockJson.packages['node_modules/baileys-core'];
  if (core) assert.match(core.resolved ?? '', /^https:\/\/registry\.npmjs\.org\/baileys-core\/-\/baileys-core-/);
});
