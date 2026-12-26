import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, type Proposal } from '../../src/store.js';
import { Approvals } from '../../src/actions/approvals.js';
import { Executors } from '../../src/actions/execute.js';
import { CARD } from '../../src/actions/proposal.js';
import { ChannelRouter } from '../../src/channels/router.js';
import { FIRST_RETRY_MS, OWNER_ALT_KEY, STABLE_MS, WhatsAppAdapter } from '../../src/channels/whatsapp/adapter.js';
import { MAX_WRONG, MAX_WRONG_TOTAL, WA_COMMAND_TEXT, WhatsAppService } from '../../src/channels/whatsapp/service.js';
import { baileysEntry } from '../../src/channels/whatsapp/baileys-socket.js';
import { dataPaths, loadConfig } from '../../src/config.js';
import { HOST_TEXT, HostWatch, parseAuthStatus, runAuthStatus } from '../../src/host.js';
import type { InboundMessage } from '../../src/types.js';
import { FakeChannel, msg } from './helpers.js';
import { FakeWaBackend } from './whatsapp-fake.js';

// Round 4 fixes: WhatsApp at restart, unlink with the link down, reconnect backoff, pairing
// against strangers, the server unit and install script, the sign-in check, the supply chain.
// All ids and numbers are made up.
const TG_OWNER = '1001';
const OWNER_PN = '919800000001@s.whatsapp.net';
const STRANGER = (n: number) => `9198000006${String(n).padStart(2, '0')}@s.whatsapp.net`;
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-10T09:30:00Z');

const tick = () => new Promise((r) => setImmediate(r));
async function settle() {
  for (let i = 0; i < 6; i++) await tick();
}

function tempDir(prefix: string): { dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A fake clock whose timers run only when the test moves it. */
function fakeClock() {
  let now = T0;
  const timers: { at: number; fn: () => void; done: boolean }[] = [];
  return {
    now: () => now,
    schedule: (fn: () => void, ms: number) => {
      const t = { at: now.getTime() + ms, fn, done: false };
      timers.push(t);
      return () => void (t.done = true);
    },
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
}

/** A linked spare number (session folder written), with the adapter and service around it. */
function waRig(opts: { autoOpen?: boolean; paired?: boolean } = {}) {
  const clock = fakeClock();
  const store = new Store(':memory:');
  store.setOwner('telegram', TG_OWNER, T0);
  const { dir: dataDir, done } = tempDir('wa-r4-');
  const dir = join(dataDir, 'whatsapp');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'creds.json'), JSON.stringify({ registered: true }));
  const backend = new FakeWaBackend();
  backend.autoOpen = opts.autoOpen ?? true;
  const told: string[] = [];
  const notify = async (text: string) => void told.push(text);
  const adapter = new WhatsAppAdapter({ backend, dir, store, notify, now: clock.now, schedule: clock.schedule });
  const service = new WhatsAppService(adapter, store, '919800000099', notify, clock.now);
  if (opts.paired) {
    store.setOwner('whatsapp', OWNER_PN, T0);
    store.setKv(OWNER_ALT_KEY, '20000000000001@lid');
  }
  return { clock, store, dir, backend, told, adapter, service, done };
}

const tg = (text: string): InboundMessage => ({ ...msg(TG_OWNER, text) });
const waMsg = (chat: string, text: string): InboundMessage => ({ channel: 'whatsapp', senderId: chat, chatId: chat, text, at: T0 });

// 1. Restart with WhatsApp cards in the store

function card(store: Store, id: string, status: Proposal['status'], channel: Proposal['channel'], chat: string): void {
  const payload = JSON.stringify({ at: '2026-12-10T13:30:00.000Z', repeat: 'none', text: 'call Sharma ji', urgent: false });
  store.addProposal({
    id,
    kind: 'reminder',
    payload,
    hash: 'x',
    tainted: false,
    created: T0,
    expires: new Date(T0.getTime() + 15 * 60_000),
    status,
    channel,
    chat,
    turn: 't',
    card: 'Set this reminder?',
    messageId: 'whatsapp:m1',
  });
}

test('R4-1: at restart a WhatsApp card left running is told on Telegram, and open WhatsApp cards expire with one line there', async () => {
  const r = waRig({ paired: true, autoOpen: false });
  const telegram = new FakeChannel();
  const router = new ChannelRouter(telegram, [r.adapter]);
  card(r.store, 'p_wa_exec_000000000001', 'executing', 'whatsapp', OWNER_PN);
  card(r.store, 'p_wa_open_000000000001', 'pending', 'whatsapp', OWNER_PN);
  card(r.store, 'p_wa_open_000000000002', 'pending', 'whatsapp', OWNER_PN);
  card(r.store, 'p_tg_open_000000000001', 'pending', 'telegram', TG_OWNER);
  const approvals = new Approvals(r.store, router, () => T0, TZ, new Executors());
  await approvals.recover();
  assert.deepEqual(
    telegram.sent.map((s) => [s.channel, s.to, s.text]),
    [
      ['telegram', TG_OWNER, CARD.unknownReminder],
      ['telegram', TG_OWNER, CARD.waExpiredOnRestart],
    ],
  );
  assert.equal(r.store.getProposal('p_wa_exec_000000000001')?.status, 'unknown');
  assert.equal(r.store.getProposal('p_wa_open_000000000001')?.status, 'expired');
  assert.equal(r.store.getProposal('p_wa_open_000000000002')?.status, 'expired');
  // A Telegram card keeps its buttons across a restart, so it stays open.
  assert.equal(r.store.getProposal('p_tg_open_000000000001')?.status, 'pending');
  assert.equal(r.backend.allSent().length, 0, 'nothing tried on WhatsApp, which is not up yet');
  // A second start has nothing left to tell.
  await approvals.recover();
  assert.equal(telegram.sent.length, 2);
  r.done();
});

test('R4-1: a Telegram card left running is still told in its own chat; no WhatsApp cards, no extra line', async () => {
  const store = new Store(':memory:');
  store.setOwner('telegram', TG_OWNER, T0);
  const telegram = new FakeChannel();
  card(store, 'p_tg_exec_000000000001', 'executing', 'telegram', TG_OWNER);
  await new Approvals(store, telegram, () => T0, TZ, new Executors()).recover();
  assert.deepEqual(telegram.sent.map((s) => s.text), [CARD.unknownReminder]);
});

// 2. /disconnect whatsapp with the link down

test('R4-2: /disconnect whatsapp with the link down says so plainly and still deletes the session and the pairing', async () => {
  const r = waRig({ paired: true, autoOpen: false });
  await r.adapter.start(async () => undefined);
  await settle();
  assert.equal(r.adapter.connected(), false);
  const reply = await r.service.command('/disconnect', ['whatsapp'], tg('/disconnect whatsapp'));
  assert.equal(reply, WA_COMMAND_TEXT.disconnectedLinkDown);
  assert.match(reply, /link was down/);
  assert.match(reply, /Settings, Linked devices/);
  assert.ok(!/is logged out/.test(reply));
  assert.equal(r.backend.sockets.some((s) => s.loggedOut), false);
  assert.equal(existsSync(r.dir), false);
  assert.equal(r.store.getOwner('whatsapp'), undefined);
  assert.equal(r.store.getKv(OWNER_ALT_KEY), undefined);
  r.done();
});

test('R4-2: with the link up it logs out and says so', async () => {
  const r = waRig({ paired: true });
  await r.adapter.start(async () => undefined);
  await settle();
  assert.equal(r.adapter.connected(), true);
  assert.equal(await r.service.command('/disconnect', ['whatsapp'], tg('/disconnect whatsapp')), WA_COMMAND_TEXT.disconnected);
  assert.equal(r.backend.last.loggedOut, true);
  assert.equal(existsSync(r.dir), false);
  assert.equal(r.store.getOwner('whatsapp'), undefined);
  r.done();
});

// 3. Reconnect backoff

test('R4-3: a link that opens and drops at once backs off 5, 10, 20 s ...; only a minute up resets it to 5 s', async () => {
  const r = waRig({ paired: true });
  await r.adapter.start(async () => undefined);
  await settle();
  assert.equal(r.adapter.connected(), true);
  const n0 = r.backend.sockets.length;
  r.backend.last.close('other');
  await settle();
  // Each reconnect opens, then drops straight away: the wait must keep growing.
  for (const [i, s] of [5, 10, 20, 40].entries()) {
    await r.clock.advance(s * 1000 - 1);
    assert.equal(r.backend.sockets.length, n0 + i, `no attempt before ${s} s`);
    await r.clock.advance(1);
    assert.equal(r.backend.sockets.length, n0 + i + 1, `attempt at ${s} s`);
    assert.equal(r.adapter.connected(), true, 'it opened');
    r.backend.last.close('other');
    await settle();
  }
  // Up for less than a minute: still no reset.
  await r.clock.advance(80_000);
  assert.equal(r.adapter.connected(), true);
  await r.clock.advance(STABLE_MS - 1000);
  r.backend.last.close('other');
  await settle();
  let n = r.backend.sockets.length;
  await r.clock.advance(FIRST_RETRY_MS * 2 ** 5 - 1);
  assert.equal(r.backend.sockets.length, n, 'no reset after 59 s up');
  await r.clock.advance(1);
  assert.equal(r.backend.sockets.length, n + 1);
  // Up for a full minute: the next drop waits 5 s again.
  await r.clock.advance(STABLE_MS);
  r.backend.last.close('other');
  await settle();
  n = r.backend.sockets.length;
  await r.clock.advance(FIRST_RETRY_MS);
  assert.equal(r.backend.sockets.length, n + 1);
  r.adapter.stop();
  r.done();
});

// 4. Pairing against strangers

async function pairingTry(r: ReturnType<typeof waRig>): Promise<string> {
  const text = await r.service.command('/pair', ['whatsapp'], tg('/pair whatsapp'));
  const code = /: (\d{6})\n/.exec(text)?.[1];
  assert.ok(code);
  return code;
}

test('R4-4: a stranger\'s wrong codes do not end his try; beyond the limit they are ignored; one notice per try', async () => {
  const r = waRig();
  const code = await pairingTry(r);
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < MAX_WRONG + 4; i++) await r.service.unpaired(waMsg(STRANGER(1), wrong));
  // Even the right code from that chat is ignored now.
  await r.service.unpaired(waMsg(STRANGER(1), code));
  assert.equal(r.store.getOwner('whatsapp'), undefined);
  assert.deepEqual(r.told, [WA_COMMAND_TEXT.wrongCode]);
  assert.ok(r.store.auditRows().some((x) => x.kind === 'drop' && x.detail === 'whatsapp pairing code from a chat out of tries'));
  // He pairs with his own code in the same try.
  await r.service.unpaired(waMsg(OWNER_PN, code));
  assert.equal(r.store.getOwner('whatsapp'), OWNER_PN);
  assert.deepEqual(r.told, [WA_COMMAND_TEXT.wrongCode, WA_COMMAND_TEXT.pairedTelegram]);
  r.done();
});

test('R4-4: many chats guessing end the try after the total limit, still with one notice; a new /pair gives a new try', async () => {
  const r = waRig();
  const code = await pairingTry(r);
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < MAX_WRONG_TOTAL; i++) await r.service.unpaired(waMsg(STRANGER(i), wrong));
  await r.service.unpaired(waMsg(OWNER_PN, code));
  assert.equal(r.store.getOwner('whatsapp'), undefined, 'the try ended');
  assert.deepEqual(r.told, [WA_COMMAND_TEXT.wrongCode]);
  const fresh = await pairingTry(r);
  await r.service.unpaired(waMsg(STRANGER(1), fresh === '000000' ? '111111' : '000000'));
  assert.deepEqual(r.told, [WA_COMMAND_TEXT.wrongCode, WA_COMMAND_TEXT.wrongCode], 'one notice for the new try');
  await r.service.unpaired(waMsg(OWNER_PN, fresh));
  assert.equal(r.store.getOwner('whatsapp'), OWNER_PN);
  r.done();
});

// 5. The data folder on the server, the unit and the install script

test('R4-5a: with AGENT_DATA_DIR set, AGENT_DB from a copied .env is ignored', () => {
  assert.equal(dataPaths({ AGENT_DATA_DIR: '/var/lib/saathi', AGENT_DB: './data/agent.sqlite' }).dbPath, join('/var/lib/saathi', 'agent.sqlite'));
  assert.equal(dataPaths({ AGENT_DATA_DIR: '  ', AGENT_DB: '/x/a.sqlite' }).dbPath, '/x/a.sqlite');
  const saved = { ...process.env };
  try {
    process.env.TELEGRAM_BOT_TOKEN = 't';
    process.env.AGENT_DATA_DIR = '/var/lib/saathi';
    process.env.AGENT_DB = '/opt/saathi/data/agent.sqlite';
    delete process.env.AGENT_DEADMAN_URL;
    assert.equal(loadConfig().dbPath, join('/var/lib/saathi', 'agent.sqlite'));
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

function unitText(): string {
  const text = readFileSync('scripts/install-linux.sh', 'utf8');
  const m = /<<'UNIT'\n([\s\S]*?)\nUNIT\n/.exec(text);
  assert.ok(m);
  return m[1] ?? '';
}

test('R4-5a: the data folder is set on the ExecStart line, where the settings file cannot override it', () => {
  const unit = unitText();
  assert.match(unit, /^ExecStart=\/usr\/bin\/env AGENT_DATA_DIR=\/var\/lib\/saathi \/usr\/bin\/node /m);
  assert.ok(!/^Environment=AGENT_DATA_DIR=/m.test(unit), 'Environment= loses to EnvironmentFile=');
});

test('R4-5b: the unit lets Claude Code write its home files and finds it in ~/.local/bin', () => {
  const unit = unitText();
  assert.match(unit, /^ReadWritePaths=\/var\/lib\/saathi \/home\/saathi$/m);
  assert.match(unit, /^Environment=PATH=\/home\/saathi\/\.local\/bin:\/usr\/local\/bin:\/usr\/bin:\/bin$/m);
  assert.match(unit, /^ProtectSystem=strict$/m);
  assert.match(readFileSync('scripts/install-linux.sh', 'utf8'), /Unverified on a real server/);
});

test('R4-5c: npm never runs as root, and without WhatsApp no optional package and no install script', () => {
  const text = readFileSync('scripts/install-linux.sh', 'utf8');
  const code = text.split('\n').filter((l) => !/^\s*#/.test(l));
  const npmLines = code.filter((l) => /\bnpm\b/.test(l) && !/command -v npm|die '|NPM_(CI|PRUNE)=\(/.test(l));
  assert.ok(npmLines.length >= 3);
  for (const l of npmLines) assert.match(l, /runuser -u "\$NAME" -- env HOME="\$HOME_DIR" npm /, `npm as root: ${l.trim()}`);
  assert.match(text, /NPM_CI=\(ci --omit=optional --ignore-scripts /);
  assert.match(text, /NPM_PRUNE=\(prune --omit=dev --omit=optional --ignore-scripts /);
  assert.match(text, /grep -Eq '\^\[\[:space:\]\]\*WHATSAPP_ENABLED/);
});

test('R4-5: the server guide warns about export and trailing comments, and says how the WhatsApp link moves', () => {
  const doc = readFileSync('docs/SETUP-SERVER.md', 'utf8');
  assert.match(doc, /No `export ` at the start of a line, and no `# comment` after a value/);
  assert.match(doc, /## WhatsApp on the server/);
  assert.match(doc, /\/disconnect whatsapp/);
});

// 6. The sign-in check

function fakeClaude(body: string): { bin: string; pre: string[]; dir: string; done: () => void } {
  const { dir, done } = tempDir('fake-claude-r4-');
  const script = join(dir, 'fake.mjs');
  writeFileSync(script, body);
  return { bin: process.execPath, pre: [script], dir, done };
}

test('R4-6: a claude that ignores SIGTERM is killed and the check answers by its own timer', async () => {
  const fake = fakeClaude(
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify('PIDFILE')}, String(process.pid));\nprocess.on('SIGTERM', () => {});\nsetInterval(() => {}, 1000);`,
  );
  const pidFile = join(fake.dir, 'pid');
  writeFileSync(fake.pre[0]!, readFileSync(fake.pre[0]!, 'utf8').replace('"PIDFILE"', JSON.stringify(pidFile)));
  const started = Date.now();
  const r = await runAuthStatus(fake.bin, fake.pre, 1500);
  assert.ok(Date.now() - started < 5_000, 'answered in time');
  assert.equal(r.code, null);
  await new Promise((res) => setTimeout(res, 200));
  const pid = Number(readFileSync(pidFile, 'utf8'));
  assert.throws(() => process.kill(pid, 0), 'the fake is gone');
  fake.done();
});

test('R4-6: garbage with exit 0 is "could not tell", not signed in', async () => {
  assert.deepEqual(parseAuthStatus(0, 'Segmentation fault? no: just garbage\n', T0), { state: 'unknown' });
  assert.deepEqual(parseAuthStatus(0, '', T0), { state: 'unknown' });
  const fake = fakeClaude(`console.log('%PDF-1.4 something else entirely');`);
  const store = new Store(':memory:');
  store.setOwner('telegram', TG_OWNER, T0);
  const channel = new FakeChannel();
  const watch = new HostWatch(store, channel, { timeZone: TZ, now: () => T0, authStatus: () => runAuthStatus(fake.bin, fake.pre, 10_000) });
  assert.equal((await watch.checkSignIn()).state, 'unknown');
  assert.equal(watch.signedIn(), undefined);
  assert.equal(channel.sent.length, 0);
  assert.ok(!channel.sent.some((s) => s.text === HOST_TEXT.signInMissing));
  fake.done();
});

// 7. Baileys only from the agent's own folder

test('R4-7: baileys is loaded only from the agent\'s own node_modules, never from a parent folder', () => {
  const { dir, done } = tempDir('baileys-root-');
  const planted = join(dir, 'node_modules', 'baileys');
  mkdirSync(planted, { recursive: true });
  writeFileSync(join(planted, 'package.json'), JSON.stringify({ name: 'baileys', version: '7.2.0', main: 'index.js' }));
  writeFileSync(join(planted, 'index.js'), 'export default 1;\n');
  const app = join(dir, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'personal-agent', type: 'module' }));
  assert.equal(baileysEntry(app), undefined, 'a baileys in a parent folder was accepted');
  const own = join(app, 'node_modules', 'baileys');
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, 'package.json'), JSON.stringify({ name: 'baileys', version: '7.2.0', main: 'index.js' }));
  writeFileSync(join(own, 'index.js'), 'export default 2;\n');
  const entry = baileysEntry(app);
  assert.ok(entry?.startsWith(own), `expected inside ${own}, got ${entry}`);
  done();
  // The real one, when installed, resolves inside this repo.
  if (existsSync(join('node_modules', 'baileys', 'package.json'))) {
    const real = baileysEntry();
    assert.ok(real?.includes(join('node_modules', 'baileys')), `real baileys resolved to ${real}`);
    assert.ok(real?.startsWith(process.cwd()), `real baileys resolved outside the repo: ${real}`);
  }
});

// 8. The Windows script and AGENT_DATA_DIR

test('R4-8: agent.ps1 looks for the lock in AGENT_DATA_DIR, from the environment first, else the one .env line', () => {
  const ps1 = readFileSync('scripts/agent.ps1', 'utf8');
  assert.match(ps1, /\$value = \[string\]\$env:AGENT_DATA_DIR/);
  assert.match(ps1, /AGENT_DATA_DIR\\s\*=/);
  assert.match(ps1, /\$LockFile = Join-Path \(Get-AgentDataDir\) 'agent\.lock'/);
  // It never prints what it read.
  assert.ok(!/Say[^\n]*\$(value|v|line)\b/.test(ps1));
  assert.ok(/^[\x00-\x7f]*$/.test(ps1), 'agent.ps1 must stay plain ASCII');
});
