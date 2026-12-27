import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { takeLock } from '../../src/lock.js';
import { dataPaths, deadmanUrl, hostLabel, loadConfig } from '../../src/config.js';
import { GoogleAuth } from '../../src/google/oauth.js';
import {
  CONFLICT_LOG,
  DeadMan,
  HOST_TEXT,
  HostWatch,
  parseAuthStatus,
  runAuthStatus,
  SIGN_IN_EVERY_MS,
  statusText,
  type HostInfo,
} from '../../src/host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const TZ = 'Asia/Kolkata';

function tempDir(prefix: string): { dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

function listing(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

// S2-H1

test('S2-H1: with AGENT_DATA_DIR set, the database and lock are made there and nothing in the working folder', () => {
  const { dir, done } = tempDir('agent-data-');
  const before = { cwd: listing('.'), data: listing('./data') };
  const p = dataPaths({ AGENT_DATA_DIR: join(dir, 'state') });
  assert.equal(p.dataDir, join(dir, 'state'));
  assert.equal(p.dbPath, join(dir, 'state', 'agent.sqlite'));
  assert.equal(p.lockPath, join(dir, 'state', 'agent.lock'));
  assert.equal(p.whatsappDir, join(dir, 'state', 'whatsapp'));
  const lock = takeLock(p.lockPath, 4242, () => true, () => 0);
  assert.equal(lock.ok, true);
  const store = new Store(p.dbPath);
  store.setKv('x', '1');
  store.close();
  assert.deepEqual(listing(join(dir, 'state')), ['agent.lock', 'agent.sqlite']);
  assert.deepEqual(listing('.'), before.cwd);
  assert.deepEqual(listing('./data'), before.data);
  if (lock.ok) lock.release();
  done();
});

test('S2-H1: the default stays ./data, so the Windows script keeps working; AGENT_DB counts only without AGENT_DATA_DIR', () => {
  assert.deepEqual(dataPaths({}), {
    dataDir: './data',
    dbPath: join('./data', 'agent.sqlite'),
    lockPath: join('./data', 'agent.lock'),
    whatsappDir: join('./data', 'whatsapp'),
  });
  assert.equal(dataPaths({ AGENT_DATA_DIR: '/srv/x', AGENT_DB: '/elsewhere/a.sqlite' }).dbPath, join('/srv/x', 'agent.sqlite'));
  assert.equal(dataPaths({ AGENT_DB: '/elsewhere/a.sqlite' }).dbPath, '/elsewhere/a.sqlite');
  const ps1 = readFileSync('scripts/agent.ps1', 'utf8');
  assert.match(ps1, /\$LockFile = Join-Path \(Get-AgentDataDir\) 'agent\.lock'/);
  assert.match(ps1, /\$DataDir  = Join-Path \$Root 'data'/);
});

test('S2-H1: main.ts takes no hard-coded data path', () => {
  const main = readFileSync('src/main.ts', 'utf8');
  assert.ok(!/['"]\.\/data/.test(main), 'main.ts names ./data');
  assert.match(main, /takeLock\(dataPaths\(\)\.lockPath\)/);
});

// S2-H2, S2-H3, S2-H6: the install script and the unit

const SCRIPT = 'scripts/install-linux.sh';

function specUnit(): string {
  const spec = readFileSync('docs/sprint2/spec.md', 'utf8');
  const m = /Unit \(written by the install script\):\n```\n([\s\S]*?)```/.exec(spec);
  assert.ok(m, 'unit block not found in the spec');
  return m[1] ?? '';
}

function scriptUnit(): string {
  const text = readFileSync(SCRIPT, 'utf8');
  const m = /<<'UNIT'\n([\s\S]*?)\nUNIT\n/.exec(text);
  assert.ok(m, 'unit heredoc not found in the install script');
  return `${m[1]}\n`;
}

test('S2-H3: the unit the install script writes equals the spec, word for word', () => {
  assert.equal(scriptUnit(), specUnit());
  const unit = scriptUnit();
  assert.match(unit, /^Restart=always$/m);
  assert.match(unit, /^RestartSec=10$/m);
  assert.match(unit, /^WantedBy=multi-user\.target$/m);
});

test('S2-H3: systemd-analyze verify passes on the unit (where systemd-analyze exists)', (t) => {
  const has = spawnSync('systemd-analyze', ['--version'], { encoding: 'utf8' });
  if (has.error || has.status !== 0) return t.skip('systemd-analyze is not on this machine');
  const { dir, done } = tempDir('agent-unit-');
  // /usr/bin/node may be missing on the test machine; everything else is checked as written.
  const path = join(dir, 'saathi.service');
  writeFileSync(path, scriptUnit().replace('/usr/bin/node', process.execPath));
  const r = spawnSync('systemd-analyze', ['verify', path], { encoding: 'utf8' });
  done();
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

test('S2-H2: the install script uses the names and modes the spec gives, and is valid bash', (t) => {
  const text = readFileSync(SCRIPT, 'utf8');
  assert.match(text, /^NAME=saathi$/m);
  assert.match(text, /^APP_DIR=\/opt\/saathi$/m);
  assert.match(text, /^DATA_DIR=\/var\/lib\/saathi$/m);
  assert.match(text, /^ENV_FILE=\/etc\/saathi\/env$/m);
  assert.match(text, /install -d -m 0700 -o "\$NAME" -g "\$NAME" "\$DATA_DIR"/);
  assert.match(text, /install -m 0600 -o root -g root \/dev\/null "\$ENV_FILE"/);
  assert.match(text, /say 'Installed\. Next: sign in Claude Code as saathi\.'$/m);
  // It changes nothing else: no packages, no firewall, no other services, never shows the settings file.
  for (const banned of [/\bapt(-get)?\b/, /\bcurl\b/, /\bwget\b/, /\bufw\b/, /\biptables\b/, /^\s*sudo\b/m, /cat\s+"?\$ENV_FILE/, /systemctl (start|restart)/]) {
    assert.ok(!banned.test(text.replace(/^#.*$/gm, '')), `install script matches ${banned}`);
  }
  // An existing settings file is never overwritten.
  assert.match(text, /if \[ -f "\$ENV_FILE" \]; then/);
  const bash = spawnSync('bash', ['-n', SCRIPT], { encoding: 'utf8' });
  if (bash.error) return t.skip('bash is not on this machine');
  assert.equal(bash.status, 0, bash.stderr);
});

test('S2-H6: the Linux entry point opens no port: the unit has no socket and the service runs the same main.js', () => {
  const unit = scriptUnit();
  assert.ok(!/Listen|Socket|Port/i.test(unit), 'unit mentions a socket');
  assert.match(unit, /^ExecStart=\/usr\/bin\/env AGENT_DATA_DIR=\/var\/lib\/saathi \/usr\/bin\/node --disable-warning=ExperimentalWarning dist\/src\/main\.js$/m);
  const script = readFileSync(SCRIPT, 'utf8');
  assert.ok(!/\.socket\b|ListenStream|\bnc\b|socat/.test(script));
});

// S2-H4

class FakeChannelFailing extends FakeChannel {
  fail = false;
  override async send(m: Parameters<FakeChannel['send']>[0]): Promise<string | undefined> {
    if (this.fail) throw new Error('down');
    return super.send(m);
  }
}

function watchSetup(now: () => Date, auth?: () => Promise<{ code: number | null; out: string }>) {
  const store = new Store(':memory:');
  store.setOwner('telegram', OWNER, new Date());
  const channel = new FakeChannelFailing();
  const watch = new HostWatch(store, channel, { timeZone: TZ, now, authStatus: auth });
  return { store, channel, watch };
}

test('S2-H4: the lock lives in the data folder', () => {
  const p = dataPaths({ AGENT_DATA_DIR: '/var/lib/saathi' });
  assert.equal(p.lockPath, join('/var/lib/saathi', 'agent.lock'));
});

test('S2-H4: a Telegram 409 tells the owner once a day that another copy runs', async () => {
  let t = new Date('2026-12-10T05:00:00Z');
  const { channel, watch } = watchSetup(() => t);
  const line = `${CONFLICT_LOG}, so messages may go to it. Stop the other copy. Trying again in 60 s.`;
  watch.onTelegramLog('telegram poll failed, retrying in 5 s: x');
  await watch.otherCopy().then(() => undefined); // direct call is the same path as the log line
  assert.equal(channel.sent.length, 1);
  assert.equal(channel.sent[0]?.text, HOST_TEXT.otherCopy);
  assert.equal(channel.sent[0]?.to, OWNER);
  watch.onTelegramLog(line);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(channel.sent.length, 1, 'told twice the same day');
  t = new Date('2026-12-10T19:00:00Z'); // 12:30 am on the next day in India
  watch.onTelegramLog(line);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(channel.sent.length, 2);
});

test('S2-H4: a notice that could not be sent is tried again on the next 409', async () => {
  const { channel, watch } = watchSetup(() => new Date('2026-12-10T05:00:00Z'));
  channel.fail = true;
  await watch.otherCopy();
  channel.fail = false;
  await watch.otherCopy();
  assert.equal(channel.sent.length, 1);
});

test('S2-H4: the Telegram adapter logs the 409 line the watch listens for', () => {
  const src = readFileSync('src/channels/telegram.ts', 'utf8');
  assert.ok(src.includes(`this.log('${CONFLICT_LOG}`), 'telegram.ts no longer logs the 409 line HostWatch matches');
});

// S2-H5

const NOW = new Date('2026-12-10T06:00:00Z');
const inDays = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString().slice(0, 10);
const endsLine = (n: number) => `Sign-in ends: between ${inDays(n)} and ${inDays(n + 3)} (${inDays(n + 3)}T17:04:11.000Z)`;

test('S2-H5: claude auth status outputs make the right answer', () => {
  assert.deepEqual(parseAuthStatus(0, 'Login method: Claude Max account\nOrganization: x\n', NOW), { state: 'ok' });
  assert.deepEqual(parseAuthStatus(1, 'Not logged in. Run claude auth login\n', NOW), { state: 'missing' });
  assert.deepEqual(parseAuthStatus(0, 'Not logged in\n', NOW), { state: 'missing' });
  assert.deepEqual(parseAuthStatus(0, `Login method: Claude Max account\n${endsLine(9)}\n`, NOW), { state: 'ending', date: 'Sat 19 Dec 2026' });
  assert.deepEqual(parseAuthStatus(0, `Login method: Claude Max account\n${endsLine(11)}\n`, NOW), { state: 'ok' });
  assert.deepEqual(parseAuthStatus(0, 'Sign-in ends: any day now\n', NOW), { state: 'ending', date: 'Thu 10 Dec 2026' });
  assert.deepEqual(parseAuthStatus(0, 'Sign-in ends: may have ended (2026-12-01T00:00:00.000Z)\n', NOW), { state: 'ending', date: 'Tue 1 Dec 2026' });
  assert.deepEqual(parseAuthStatus(null, '', NOW), { state: 'unknown' });
});

function fakeClaude(body: string): { bin: string; pre: string[]; done: () => void } {
  const { dir, done } = tempDir('fake-claude-auth-');
  const script = join(dir, 'fake.mjs');
  writeFileSync(script, body);
  return { bin: process.execPath, pre: [script], done };
}

const FAKES: [string, string, string | undefined][] = [
  ['signed in', `console.log('Login method: Claude Max account');`, undefined],
  ['missing', `console.log('Not logged in. Run claude auth login'); process.exit(1);`, HOST_TEXT.signInMissing],
  ['ends in 9 days', `console.log('Login method: Claude Max account'); console.log(${JSON.stringify(endsLine(9))});`, HOST_TEXT.signInEnds('Sat 19 Dec 2026')],
  ['ends in 11 days', `console.log('Login method: Claude Max account'); console.log(${JSON.stringify(endsLine(11))});`, undefined],
  ['old output without the line', `console.log('Logged in with Claude account');`, undefined],
];

for (const [name, body, expected] of FAKES) {
  test(`S2-H5: fake claude auth status, ${name}: ${expected ? 'tells the owner' : 'says nothing'}`, async () => {
    const fake = fakeClaude(`if (process.argv.slice(2).join(' ') !== 'auth status --text') process.exit(9);\n${body}`);
    const { channel, watch } = watchSetup(() => NOW, () => runAuthStatus(fake.bin, fake.pre, 10_000));
    await watch.checkSignIn();
    fake.done();
    assert.deepEqual(channel.sent.map((s) => s.text), expected ? [expected] : []);
    assert.equal(watch.signedIn(), name !== 'missing');
  });
}

test('S2-H5: Claude Code not installed counts as not signed in', async () => {
  const r = await runAuthStatus(join(tmpdir(), 'no-such-claude-binary'), [], 5_000);
  assert.equal(parseAuthStatus(r.code, r.out, NOW).state, 'missing');
});

test('S2-H5: the same notice goes at most once per 6 hours, also across a restart', async () => {
  let t = NOW;
  const auth = async () => ({ code: 1, out: 'Not logged in' });
  const first = watchSetup(() => t, auth);
  await first.watch.checkSignIn();
  await first.watch.checkSignIn(); // a crash loop restarting every 10 s
  const again = new HostWatch(first.store, first.channel, { timeZone: TZ, now: () => t, authStatus: auth });
  await again.checkSignIn();
  assert.equal(first.channel.sent.length, 1);
  t = new Date(NOW.getTime() + SIGN_IN_EVERY_MS);
  await again.checkSignIn();
  assert.equal(first.channel.sent.length, 2);
});

test('S2-H5: an ending date that changes is told at once; with an API brain nothing is checked', async () => {
  let out = `x\n${endsLine(9)}`;
  const { channel, watch } = watchSetup(() => NOW, async () => ({ code: 0, out }));
  await watch.checkSignIn();
  out = 'Not logged in';
  await watch.checkSignIn();
  assert.deepEqual(channel.sent.map((s) => s.text), [HOST_TEXT.signInEnds('Sat 19 Dec 2026'), HOST_TEXT.signInMissing]);
  const api = watchSetup(() => NOW);
  api.watch.start();
  api.watch.stop();
  assert.equal((await api.watch.checkSignIn()).state, 'unknown');
  assert.equal(api.channel.sent.length, 0);
});

test('S2-H5: a sign-in that ends soon is told once a day and never at night, also when the printed date moves', async () => {
  let t = new Date('2026-12-25T23:47:00Z'); // 05:17 on 26 Dec in IST
  let day = 29;
  const auth = async () => ({ code: 0, out: `Login method: Claude Max account\nSign-in ends: between 2026-12-${day} and 2026-12-30` });
  const { store, channel, watch } = watchSetup(() => t, auth);
  await watch.checkSignIn();
  assert.equal(channel.sent.length, 0, 'nothing at night');
  t = new Date('2026-12-26T04:54:00Z'); // 10:24
  await watch.checkSignIn();
  assert.equal(channel.sent.length, 1);
  day = 28; // the range moved
  t = new Date('2026-12-26T11:51:00Z'); // 17:21, after a restart
  const again = new HostWatch(store, channel, { timeZone: TZ, now: () => t, authStatus: auth });
  await again.checkSignIn();
  assert.equal(channel.sent.length, 1, 'not twice in one day');
  t = new Date('2026-12-27T04:54:00Z');
  await again.checkSignIn();
  assert.deepEqual(channel.sent.map((s) => s.text), [HOST_TEXT.signInEnds('Tue 29 Dec 2026'), HOST_TEXT.signInEnds('Mon 28 Dec 2026')]);
});

test('S2-H5: a check that times out says nothing and leaves the answer unknown', async () => {
  const fake = fakeClaude(`setTimeout(() => {}, 60_000);`);
  const { channel, watch } = watchSetup(() => NOW, () => runAuthStatus(fake.bin, fake.pre, 300));
  await watch.checkSignIn();
  fake.done();
  assert.equal(channel.sent.length, 0);
  assert.equal(watch.signedIn(), undefined);
});

// S2-H7

function appWith(host: HostInfo | undefined, google?: (s: Store) => GoogleAuth) {
  const store = new Store(':memory:');
  const channel = new FakeChannel();
  const app = new App(store, new FakeBrain(), channel, () => new Date('2026-12-10T06:00:00Z'), {
    timeZone: TZ,
    host,
    google: google?.(store),
  });
  return { store, channel, app };
}

async function pairAndAsk(a: ReturnType<typeof appWith>, text = '/status'): Promise<string> {
  const code = a.app.gate.newPairingCode();
  await a.app.enqueue(msg(OWNER, '/start'));
  await a.app.enqueue(msg(OWNER, code));
  await a.app.enqueue(msg(OWNER, text));
  return a.channel.sent.at(-1)?.text ?? '';
}

test('S2-H7: /status with every field on', async () => {
  const a = appWith(
    { label: 'gharwala', upSince: new Date('2026-12-09T03:30:00Z'), brainSignedIn: () => true, whatsappLinked: () => true },
    (s) => {
      s.setKv('google_refresh', 'r');
      return new GoogleAuth(s, 'id', 'secret');
    },
  );
  assert.equal(
    await pairAndAsk(a),
    ['Host: gharwala', 'Up since: Wed 9 Dec, 9:00 am IST', 'Brain signed in: yes', 'Google: connected', 'WhatsApp linked: yes'].join('\n'),
  );
  assert.equal(a.store.auditRows().filter((r) => r.kind === 'model').length, 0, '/status called the model');
});

test('S2-H7: /status with every field off', async () => {
  const a = appWith({ label: undefined, upSince: new Date('2026-12-10T05:00:00Z'), brainSignedIn: () => false }, (s) => new GoogleAuth(s, 'id', 'secret'));
  const text = await pairAndAsk(a, '/status@my_bot');
  assert.equal(
    text,
    [
      'Host: no name set (put AGENT_HOST_LABEL in .env)',
      'Up since: Thu 10 Dec, 10:30 am IST',
      'Brain signed in: no',
      'Google: not connected',
      'WhatsApp linked: no',
    ].join('\n'),
  );
  const none = appWith({ label: 'x', upSince: new Date(), brainSignedIn: () => undefined });
  assert.match(await pairAndAsk(none), /Brain signed in: not checked yet\nGoogle: not set up\n/);
  const api = statusText({ label: 'x', upSince: new Date(), brainSignedIn: () => 'api' }, 'not set up', TZ);
  assert.match(api, /Brain signed in: API key, no sign-in needed/);
});

test('S2-H7: /status works without host info, a stranger gets nothing, and /help lists it', async () => {
  const a = appWith(undefined);
  assert.match(await pairAndAsk(a), /^Host: no name set/);
  const before = a.channel.sent.length;
  await a.app.enqueue(msg('6666', '/status'));
  assert.equal(a.channel.sent.length, before);
  await a.app.enqueue(msg(OWNER, '/help'));
  assert.match(a.channel.sent.at(-1)?.text ?? '', /\/status/);
  assert.ok(a.store.auditRows().some((r) => r.kind === 'command' && r.detail === '/status'));
});

test('S2-H7: the host label is read from .env settings and kept to one short line', () => {
  const saved = { ...process.env };
  try {
    process.env.TELEGRAM_BOT_TOKEN = 't';
    process.env.AGENT_HOST_LABEL = '  my\nbox  ';
    process.env.AGENT_DATA_DIR = '/var/lib/saathi';
    delete process.env.AGENT_DB;
    delete process.env.AGENT_DEADMAN_URL;
    const c = loadConfig();
    assert.equal(c.hostLabel, 'my box');
    assert.equal(c.dataDir, '/var/lib/saathi');
    assert.equal(c.dbPath, join('/var/lib/saathi', 'agent.sqlite'));
    assert.equal(c.deadmanUrl, undefined);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
  assert.equal(hostLabel(undefined), undefined);
  assert.equal(hostLabel('   '), undefined);
  assert.equal(hostLabel('x'.repeat(100))?.length, 40);
  // No label of a real machine is in the repo: only the placeholder text.
  assert.ok(!/AGENT_HOST_LABEL=\S/.test(readFileSync('README.md', 'utf8')));
});

// S2-H8

test('S2-H8: a database made on one path opens on another with pairing, memory and reminders intact', () => {
  const a = tempDir('agent-pc-');
  const b = tempDir('agent-server-');
  const from = join(a.dir, 'data', 'agent.sqlite');
  const store = new Store(from);
  store.setOwner('telegram', OWNER, new Date('2026-12-01T00:00:00Z'));
  store.addFact('Lives in Pune', new Date('2026-12-02T00:00:00Z'));
  store.addJob(new Date('2026-12-20T04:00:00Z'), 'none', 'call Sharma ji', false);
  store.setKv('brief_time', '08:00');
  store.close();
  const to = dataPaths({ AGENT_DATA_DIR: join(b.dir, 'var', 'lib', 'saathi') }).dbPath;
  mkdirSync(join(b.dir, 'var', 'lib', 'saathi'), { recursive: true });
  copyFileSync(from, to);
  const moved = new Store(to);
  assert.equal(moved.getOwner('telegram'), OWNER);
  assert.deepEqual(moved.facts().map((f) => f.fact), ['Lives in Pune']);
  assert.deepEqual(moved.pendingJobs().map((j) => j.text), ['call Sharma ji']);
  assert.equal(moved.getKv('brief_time'), '08:00');
  moved.close();
  a.done();
  b.done();
});

// S2-H9

test('S2-H9: the dead-man ping is off by default: no outbound call at all', async () => {
  const calls: string[] = [];
  const d = new DeadMan(undefined, async (u) => calls.push(u), 5);
  d.start();
  await new Promise((r) => setTimeout(r, 30));
  d.stop();
  assert.equal(calls.length, 0);
});

test('S2-H9: with a URL it is one GET per period, and it stops on stop', async () => {
  const calls: string[] = [];
  const d = new DeadMan('https://check.example/abc', async (u) => calls.push(u), 20);
  d.start();
  d.start(); // a second start does not double the pings
  assert.equal(calls.length, 1);
  await new Promise((r) => setTimeout(r, 70));
  d.stop();
  const n = calls.length;
  assert.ok(n >= 3 && n <= 5, `pinged ${n} times`);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls.length, n);
  assert.ok(calls.every((u) => u === 'https://check.example/abc'));
});

test('S2-H9: a failing ping is ignored, and only an https address is accepted', async () => {
  const d = new DeadMan('https://check.example/abc', async () => {
    throw new Error('offline');
  }, 1000);
  d.start();
  d.stop();
  assert.equal(deadmanUrl(undefined), undefined);
  assert.equal(deadmanUrl('  '), undefined);
  assert.equal(deadmanUrl('https://hc.example/ping/x'), 'https://hc.example/ping/x');
  assert.throws(() => deadmanUrl('http://hc.example/ping/x'), /https/);
  assert.throws(() => deadmanUrl('not a url'), /web address/);
});
