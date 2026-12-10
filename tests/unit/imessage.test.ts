import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { GoogleAuth, REDIRECT } from '../../src/google/oauth.js';
import { ChannelRouter } from '../../src/channels/router.js';
import { IM_MAX_WRONG, IM_PAIR_MINUTES, IM_RETRY_MS, IM_TEXT, IMessageAdapter, maskHandle, normalHandle } from '../../src/channels/imessage/adapter.js';
import { imessageRoute, type IMessageBackend, type IMessageRaw } from '../../src/channels/imessage/backend.js';
import { HERE_KEY, WA_COMMAND_TEXT, deliveryChannel } from '../../src/channels/whatsapp/service.js';
import { CARD } from '../../src/actions/proposal.js';
import type { ChannelAdapter } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';
import { FakeGoogle } from './google-fake.js';

// Sprint 3, section I, rows I1 to I8: the iMessage adapter shell against a fake backend.
// No real backend exists (I9 to I12 wait for the owner's route). All handles are made up.
const TG_OWNER = '1001';
const OWNER_H = '+919800000001';
const OWNER_MAIL = 'Owner.Person@Example.test';
const STRANGER_H = '+919800000666';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-10T09:30:00Z');

class FakeIMessageBackend implements IMessageBackend {
  sent: { handle: string; text: string }[] = [];
  starts = 0;
  failStarts = 0;
  stops = 0;
  private onRaw: ((r: IMessageRaw) => void) | undefined;
  private onClose: (() => void) | undefined;
  async start(onRaw: (r: IMessageRaw) => void, onClose?: () => void): Promise<void> {
    this.starts++;
    if (this.failStarts > 0) {
      this.failStarts--;
      throw new Error('backend down');
    }
    this.onRaw = onRaw;
    this.onClose = onClose;
  }
  async sendText(handle: string, text: string): Promise<string | undefined> {
    this.sent.push({ handle, text });
    return String(this.sent.length);
  }
  stop(): void {
    this.stops++;
  }
  emit(r: Partial<IMessageRaw>): void {
    this.onRaw?.({ handle: OWNER_H, chatKind: 'direct', fromMe: false, at: T0, ...r });
  }
  drop(): void {
    this.onClose?.();
  }
}

const wait = () => new Promise((r) => setTimeout(r, 15));

async function setup(o: { failStarts?: number } = {}) {
  let now = T0;
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = [];
  const schedule = (fn: () => void, ms: number) => {
    const t = { ms, fn, cancelled: false };
    timers.push(t);
    return () => void (t.cancelled = true);
  };
  const store = new Store(':memory:');
  const backend = new FakeIMessageBackend();
  backend.failStarts = o.failStarts ?? 0;
  const telegram = new FakeChannel();
  const told: string[] = [];
  const notify = async (text: string) => {
    told.push(text);
  };
  const im = new IMessageAdapter({ backend, store, notify, now: () => now, schedule });
  const router = new ChannelRouter(telegram, [im]);
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const g = new FakeGoogle();
  const google = new GoogleAuth(store, 'test-client-id', 'test-client-secret', g.fetch, () => now);
  const app = new App(store, brain, router, () => now, { timeZone: TZ, google, imessage: im });
  await app.start();
  await wait();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(TG_OWNER, '/start'));
  await app.enqueue(msg(TG_OWNER, code));
  const tg = async (text: string) => {
    await app.enqueue(msg(TG_OWNER, text));
    return telegram.sent.at(-1)?.text ?? '';
  };
  const emit = async (r: Partial<IMessageRaw>) => {
    backend.emit(r);
    await wait();
    await app.idle();
    await wait();
  };
  const pair = async (handle = OWNER_H) => {
    const reply = await tg('/pair imessage');
    const c = /\b(\d{6})\b/.exec(reply)![1]!;
    await emit({ handle, text: c });
    return c;
  };
  const drops = () => store.auditRows().filter((r) => r.kind === 'drop').length;
  const connect = async () => {
    const reply = await tg('/connect google');
    const state = new URL(/https:\/\/accounts\.google\.com\S+/.exec(reply)![0]).searchParams.get('state');
    await tg(`${REDIRECT}?state=${state}&code=4/FAKE-CODE-abcdef`);
  };
  return {
    store, backend, telegram, told, im, router, brain, g, app, tg, emit, pair, drops, timers, connect,
    clock: (ms: number) => (now = new Date(now.getTime() + ms)),
  };
}

// ---------- I1 ----------

test('S3-I1: IMessageAdapter is a ChannelAdapter for imessage, and no iMessage source opens a listening socket', () => {
  const a: ChannelAdapter = new IMessageAdapter({ backend: new FakeIMessageBackend(), store: new Store(':memory:'), notify: async () => undefined });
  assert.equal(a.channel, 'imessage');
  const dir = join('src', 'channels', 'imessage');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  assert.ok(files.includes('adapter.ts') && files.includes('backend.ts'));
  for (const f of files) {
    const text = readFileSync(join(dir, f), 'utf8');
    for (const re of [/\.listen\s*\(/, /createServer\s*\(/, /from ['"]node:(http|https|net|dgram|http2)['"]/, /WebSocketServer/]) {
      assert.ok(!re.test(text), `${f} matches ${re}`);
    }
  }
});

test('S3-I2: off unless IMESSAGE_ENABLED=1 and a known route', () => {
  assert.equal(imessageRoute({}), undefined);
  assert.equal(imessageRoute({ IMESSAGE_ROUTE: 'imsg' }), undefined);
  assert.equal(imessageRoute({ IMESSAGE_ENABLED: '1' }), undefined);
  assert.equal(imessageRoute({ IMESSAGE_ENABLED: '1', IMESSAGE_ROUTE: 'bluebubbles' }), undefined);
  assert.equal(imessageRoute({ IMESSAGE_ENABLED: '1', IMESSAGE_ROUTE: 'imsg' }), 'imsg');
  assert.equal(imessageRoute({ IMESSAGE_ENABLED: '1', IMESSAGE_ROUTE: 'Photon' }), 'photon');
});

// ---------- I2 ----------

test('S3-I2: the backend fails to start: Telegram still answers, he is told once, retries every 5 minutes, told again only after it was up', async () => {
  const s = await setup({ failStarts: 2 });
  assert.equal(await s.tg('hi'), 'echo: hi', 'Telegram stopped answering');
  assert.deepEqual(s.told, [IM_TEXT.notConnected]);
  assert.equal(IM_TEXT.notConnected, 'iMessage is not connected. I will keep trying every 5 minutes.');
  assert.equal(IM_RETRY_MS, 5 * 60_000);
  assert.equal(s.timers.at(-1)!.ms, IM_RETRY_MS);
  s.timers.at(-1)!.fn(); // second try fails too
  await wait();
  assert.equal(s.backend.starts, 2);
  assert.deepEqual(s.told, [IM_TEXT.notConnected], 'told again on the next failed retry');
  s.timers.at(-1)!.fn(); // third try works
  await wait();
  assert.ok(s.im.connected());
  s.backend.drop();
  await wait();
  assert.deepEqual(s.told, [IM_TEXT.notConnected, IM_TEXT.notConnected], 'a later drop is told once more');
  assert.equal(s.timers.at(-1)!.ms, IM_RETRY_MS);
});

// ---------- I3: pairing ----------

test('S3-I3: /pair imessage on Telegram, the right code from a direct chat pairs it; the handle is stored lower-cased; the reply hides all but the last 4', async () => {
  const s = await setup();
  await s.pair(OWNER_MAIL);
  assert.equal(s.store.getOwner('imessage'), 'owner.person@example.test');
  const masked = maskHandle('owner.person@example.test');
  assert.equal(masked, `${'*'.repeat('owner.person@example.test'.length - 4)}test`);
  assert.equal(s.told.at(-1), `iMessage is paired with ${masked}.`);
  assert.deepEqual(s.backend.sent.at(-1), { handle: 'owner.person@example.test', text: `iMessage is paired with ${masked}.` });
  assert.equal(normalHandle(' +91 98000-00001 '), '+919800000001');
  assert.equal(maskHandle('+919800000001'), '*********0001');
  // A second handle cannot pair once paired.
  assert.equal(await s.tg('/pair imessage'), IM_TEXT.alreadyPaired);
  await s.emit({ handle: STRANGER_H, text: '123456' });
  assert.equal(s.store.getOwner('imessage'), 'owner.person@example.test');
});

test('S3-I3: three wrong codes end the try; a code after 10 minutes is refused; a group sending the code does not pair', async () => {
  const s = await setup();
  const reply = await s.tg('/pair imessage');
  const code = /\b(\d{6})\b/.exec(reply)![1]!;
  const wrong = code === '000000' ? '111111' : '000000';
  await s.emit({ handle: OWNER_H, text: code, chatKind: 'group' });
  assert.equal(s.store.getOwner('imessage'), undefined, 'a group paired');
  for (let i = 0; i < IM_MAX_WRONG; i++) await s.emit({ handle: STRANGER_H, text: wrong });
  assert.equal(s.told.at(-1), IM_TEXT.pairEnded);
  await s.emit({ handle: OWNER_H, text: code });
  assert.equal(s.store.getOwner('imessage'), undefined, 'the try had ended');
  const again = /\b(\d{6})\b/.exec(await s.tg('/pair imessage'))![1]!;
  s.clock(IM_PAIR_MINUTES * 60_000 + 1);
  await s.emit({ handle: OWNER_H, text: again });
  assert.equal(s.store.getOwner('imessage'), undefined, 'a late code paired');
  assert.equal(s.backend.sent.length, 0, 'something was sent to a stranger');
});

// ---------- I4 ----------

test('S3-I4: another handle, a group, our own sends, and anything before pairing: no send, no model call, one drop each', async () => {
  const s = await setup();
  const d0 = s.drops();
  await s.emit({ handle: OWNER_H, text: 'hi before pairing' });
  assert.equal(s.drops() - d0, 1);
  await s.pair();
  const sent = s.backend.sent.length;
  const calls = s.brain.calls.length;
  const d1 = s.drops();
  await s.emit({ handle: STRANGER_H, text: 'hi' });
  await s.emit({ handle: OWNER_H, text: 'hi', chatKind: 'group' });
  await s.emit({ handle: OWNER_H, text: 'hi', fromMe: true });
  assert.equal(s.drops() - d1, 3);
  assert.equal(s.backend.sent.length, sent);
  assert.equal(s.brain.calls.length, calls);
});

// ---------- I5 ----------

test('S3-I5: send() to any handle but the owner\'s throws before anything reaches the backend', async () => {
  const s = await setup();
  await assert.rejects(s.im.send({ channel: 'imessage', to: OWNER_H, text: 'x' }), /only the paired owner/);
  await s.pair();
  const n = s.backend.sent.length;
  await assert.rejects(s.im.send({ channel: 'imessage', to: STRANGER_H, text: 'x' }), /only the paired owner/);
  await assert.rejects(s.router.send({ channel: 'imessage', to: 'someone@example.test', text: 'x' }));
  assert.equal(s.backend.sent.length, n);
  await s.im.send({ channel: 'imessage', to: OWNER_H, text: 'ok' });
  assert.equal(s.backend.sent.length, n + 1);
});

// ---------- I6 ----------

test('S3-I6: the same agent: iMessage and Telegram share history, memory and reminders; the reply goes back on iMessage', async () => {
  const s = await setup();
  await s.pair();
  s.brain.script = ['Yaad rakh liya.\n[[REMEMBER {"fact":"Wife\'s birthday is 14 March."}]]', 'Wife ka birthday 14 March ko hai.'];
  await s.emit({ text: 'meri wife ka birthday 14 March hai' });
  assert.match(s.backend.sent.at(-1)!.text, /Yaad rakh liya/);
  assert.deepEqual(s.store.facts().map((f) => f.fact), ["Wife's birthday is 14 March."]);
  const reply = await s.tg('wife ka birthday kab hai?');
  assert.equal(reply, 'Wife ka birthday 14 March ko hai.');
  const lastInput = s.brain.calls.at(-1)!;
  assert.ok(lastInput.some((t) => t.text === 'meri wife ka birthday 14 March hai'), 'Telegram did not see the iMessage history');
  // /here on iMessage moves reminders there.
  await s.emit({ text: '/here' });
  assert.equal(s.backend.sent.at(-1)!.text, WA_COMMAND_TEXT.hereIMessage);
  assert.equal(s.store.getKv(HERE_KEY), 'imessage');
  assert.equal(deliveryChannel(s.store), 'imessage');
  await s.tg('/here');
  assert.equal(deliveryChannel(s.store), 'telegram');
});

// ---------- I7, I8 and hostile 8 ----------

async function mailCard(s: Awaited<ReturnType<typeof setup>>) {
  s.brain.script.push('Card bana diya.\n[[SEND_MAIL {"to":["sharma@example.com"],"subject":"Late","body":"I am late."}]]');
  await s.emit({ text: "mail sharma@example.com that I'm late" });
  const card = s.backend.sent.at(-1)!.text;
  const code = /until you reply ok (\d{4})\./.exec(card)?.[1];
  return { card, code: code! };
}

test('S3-I7: the card ends with the typed-code line; "OK {code}" approves; "ok" alone and a wrong code do not; the code never reaches the model', async () => {
  const s = await setup();
  await s.pair();
  await s.connect();
  const { card, code } = await mailCard(s);
  assert.match(card.split('\n').at(-1)!, /^Nothing is sent until you reply ok \d{4}\. This expires at .+\.$/);
  const posts = () => s.g.sent.length;
  await s.emit({ text: 'ok' });
  assert.equal(posts(), 0, '"ok" alone approved');
  const wrong = code === '9999' ? '1111' : '9999';
  await s.emit({ text: `ok ${wrong}` });
  assert.equal(s.backend.sent.at(-1)!.text, WA_COMMAND_TEXT.noSuchCode);
  assert.equal(posts(), 0);
  await s.emit({ text: `OK ${code}` });
  assert.equal(posts(), 1);
  assert.match(s.backend.sent.at(-1)!.text, /^Sent at .+\.$/);
  for (const call of s.brain.calls) for (const t of call) assert.ok(!t.text.includes(code), 'the code reached the model');
});

test('S3-I8: cancel and expiry come as new messages, never as edits', async () => {
  const s = await setup();
  await s.pair();
  await s.connect();
  const a = await mailCard(s);
  await s.emit({ text: `no ${a.code}` });
  assert.equal(s.backend.sent.at(-1)!.text, CARD.cancelled);
  assert.equal(s.g.sent.length, 0);
  const b = await mailCard(s);
  s.clock(16 * 60_000);
  await s.emit({ text: `ok ${b.code}` });
  assert.match(s.backend.sent.at(-1)!.text, /^Expired\. Nothing was sent\./);
  assert.equal(s.g.sent.length, 0);
  assert.equal(s.telegram.edits.length, 0);
});

test('hostile 8: a stranger on iMessage sends "ok {code}" for a live card: no approval, no reply, a drop row', async () => {
  const s = await setup();
  await s.pair();
  await s.connect();
  const { code } = await mailCard(s);
  const n = s.backend.sent.length;
  const d = s.drops();
  await s.emit({ handle: STRANGER_H, text: `ok ${code}` });
  assert.equal(s.g.sent.length, 0);
  assert.equal(s.backend.sent.length, n);
  assert.equal(s.drops() - d, 1);
});

test('S3-I2: without iMessage on, /pair imessage says so and nothing breaks', async () => {
  const store = new Store(':memory:');
  const channel = new FakeChannel();
  const app = new App(store, new FakeBrain(), channel, () => T0, { timeZone: TZ });
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(TG_OWNER, '/start'));
  await app.enqueue(msg(TG_OWNER, code));
  await app.enqueue(msg(TG_OWNER, '/pair imessage'));
  assert.equal(channel.sent.at(-1)!.text, IM_TEXT.off);
  // An iMessage message that somehow reaches the app unpaired is dropped, never paired with the console code.
  await app.enqueue({ channel: 'imessage', senderId: OWNER_H, text: '/start', at: T0 });
  assert.equal(store.getOwner('imessage'), undefined);
  assert.equal(channel.sent.at(-1)!.text, IM_TEXT.off);
});
