import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pidAlive } from '../../src/lock.js';
import { Store } from '../../src/store.js';
import { Relay, updateLine } from '../staging/relay.js';
import { dataDir, readKey, testEnv } from '../staging/settings.js';

// The test bot's tool (docs/test-bot/goal-and-done.md). First check only: done is seen on his PC in real Telegram.

const KEY = `7000000001:${'A'.repeat(35)}`;
const LIVE = `8000000002:${'B'.repeat(35)}`;

test('T1: the key is read as pasted, and a bad file is refused without showing it', () => {
  for (const raw of [KEY, `${KEY}\r\n`, `\uFEFF${KEY}\n`, `TELEGRAM_BOT_TOKEN=${KEY}`, `TELEGRAM_BOT_TOKEN = "${KEY}"`, `\n  ${KEY}  \n\n`]) assert.equal(readKey(raw), KEY);
  for (const raw of ['', ' \n', 'hello', KEY.slice(0, 20), `${KEY}\n${LIVE}`, `Use this token: ${KEY}`])
    assert.throws(() => readKey(raw), (e: Error) => !e.message.includes('AAAA') && !e.message.includes('hello'));
});

test("T1, T2: the live bot's key is refused, also a renewed one, and so is a run that cannot compare", () => {
  const own = { key: KEY, api: 'http://127.0.0.1:1', data: '/x' };
  const renewed = `7000000001:${'C'.repeat(35)}`;
  assert.throws(() => testEnv({}, { TELEGRAM_BOT_TOKEN: renewed }, own), /live Jigri's key/);
  assert.throws(() => testEnv({ TELEGRAM_BOT_TOKEN: KEY }, { TELEGRAM_BOT_TOKEN: LIVE }, own), /live Jigri's key/);
  assert.throws(() => testEnv({}, {}, own), /\.env/);
});

test("T2: it gets the live bot's model and feel, and nothing that leads to the live bot", () => {
  const env = testEnv(
    { PATH: '/bin', AGENT_MODEL: 'from-shell', AGENT_DB: '/live/a.sqlite', google_client_id: 'g' },
    { TELEGRAM_BOT_TOKEN: LIVE, AGENT_MODEL: 'from-file', AGENT_POKE: '1', VOICE_ENABLED: '1', AGENT_DATA_DIR: '/live', AGENT_DEADMAN_URL: 'https://x', GOOGLE_CLIENT_SECRET: 's', WHATSAPP_ENABLED: '1', AGENT_LOGINS: '1', AGENT_TRIAL_HOUR: '10' },
    { key: KEY, api: 'http://127.0.0.1:1234', data: '/own/data' },
  );
  assert.deepEqual(env, { PATH: '/bin', AGENT_MODEL: 'from-shell', AGENT_POKE: '1', VOICE_ENABLED: '1', TELEGRAM_BOT_TOKEN: KEY, AGENT_TELEGRAM_API: 'http://127.0.0.1:1234', AGENT_DATA_DIR: '/own/data', AGENT_HOST_LABEL: 'Jigri test bot' });
});

test('T2: his real apps are only looked at, unless the run itself asks for the cards', () => {
  const own = { key: KEY, api: 'a', data: 'd' };
  assert.equal(testEnv({}, { TELEGRAM_BOT_TOKEN: LIVE, AGENT_APPS: '1' }, own).AGENT_APPS, 'look');
  assert.equal(testEnv({ AGENT_APPS: '1' }, { TELEGRAM_BOT_TOKEN: LIVE }, own).AGENT_APPS, '1');
  assert.equal(testEnv({}, { TELEGRAM_BOT_TOKEN: LIVE, AGENT_APPS: '0' }, own).AGENT_APPS, '0');
});

test('T6: a record that cannot be written never costs the bot its answer', async () => {
  const tg = new Fake();
  const relay = new Relay(KEY, join(tmpdir(), 'no-such-folder-here', 'x.jsonl'), await tg.start());
  try {
    const res = await fetch(`${await relay.start()}/bot${KEY}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.deepEqual(await res.json(), { ok: true, result: { message_id: 77 } });
    assert.equal(tg.calls.length, 1);
  } finally {
    relay.stop();
    tg.stop();
  }
});

test("T2: its data folder is never the live bot's, inside it or around it", () => {
  const home = resolve('/u/jigri-test-bot');
  assert.equal(dataDir(home, [resolve('/u/agent'), resolve('/u/agent/data')]), join(home, 'data'));
  for (const live of ['/u/jigri-test-bot/data', '/u/jigri-test-bot', '/u', '/u/jigri-test-bot/data/x']) assert.throws(() => dataDir(home, [resolve(live)]));
  assert.throws(() => dataDir(resolve('/u/agent'), []));
});

test('T2: nothing the live bot runs knows the key file or the folder', () => {
  const src = fileURLToPath(new URL('../../../src/', import.meta.url));
  for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' })) if (f.endsWith('.ts')) assert.ok(!readFileSync(join(src, f), 'utf8').includes('jigri-test-bot'), f);
});

test('what he did is written down by kind', () => {
  assert.deepEqual(updateLine({ message: { message_id: 5, date: 9, text: 'hi' } }), { what: 'text', detail: { message_id: 5, sent: 9, text: 'hi' } });
  assert.equal(updateLine({ message: { message_id: 5, voice: { file_id: 'f' } } }).what, 'voice');
  assert.deepEqual(updateLine({ callback_query: { data: 'ok', message: { message_id: 4 } } }), { what: 'tap', detail: { data: 'ok', message_id: 4 } });
});

/** Telegram played by this test: knows one key, answers as Telegram does, notes the calls. */
class Fake {
  calls: { method: string; body: Record<string, unknown> }[] = [];
  updates: { update_id: number; [k: string]: unknown }[] = [];
  private server: Server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => parts.push(d));
    req.on('end', () => {
      const [, key, method] = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? '') ?? [];
      const raw = Buffer.concat(parts).toString();
      const reply = (status: number, o: object): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(o));
      if (key !== KEY || !method) return reply(401, { ok: false, error_code: 401, description: 'Unauthorized' });
      const body = raw.startsWith('{') ? (JSON.parse(raw) as Record<string, unknown>) : {};
      this.calls.push({ method, body });
      if (method === 'getUpdates') {
        const offset = Number(body.offset ?? 0);
        if (offset > 0) this.updates = this.updates.filter((u) => u.update_id >= offset);
        const result = offset < 0 ? this.updates.slice(offset) : this.updates;
        return void setTimeout(() => reply(200, { ok: true, result }), 50);
      }
      if (method === 'setMessageReaction') return reply(400, { ok: false, error_code: 400, description: 'Bad Request: REACTION_INVALID' });
      reply(200, { ok: true, result: method === 'getMe' ? { username: 'a_test_bot' } : { message_id: 77 } });
    });
  });
  async start(): Promise<string> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop(): void {
    this.server.close();
    this.server.closeAllConnections();
  }
}

test("T6: calls pass through unchanged and are written down with Telegram's own error, never the key", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-bot-'));
  const tg = new Fake();
  const file = join(dir, 'telegram.jsonl');
  const relay = new Relay(KEY, file, await tg.start());
  try {
    const api = await relay.start();
    const call = (method: string, body: object, key = KEY): Promise<Response> => fetch(`${api}/bot${key}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const sent = { chat_id: 1, text: `héllo ${KEY}`, reply_markup: { inline_keyboard: [[{ text: 'Yes', callback_data: 'y' }]] } };
    assert.deepEqual(await (await call('sendMessage', sent)).json(), { ok: true, result: { message_id: 77 } });
    assert.deepEqual(tg.calls[0], { method: 'sendMessage', body: sent });
    const bad = await call('setMessageReaction', { message_id: 5 });
    assert.equal(bad.status, 400);
    tg.updates = [{ update_id: 1, message: { message_id: 5, text: 'kya haal' } }];
    await call('getUpdates', { offset: 0 });
    assert.equal((await call('getMe', {}, LIVE)).status, 404);
    const text = readFileSync(file, 'utf8');
    const lines = text.trim().split('\n').map((l) => JSON.parse(l) as { who: string; what: string; ok?: boolean; error?: string; detail: Record<string, unknown> });
    assert.deepEqual(lines.map((l) => [l.who, l.what, l.ok]), [['bot', 'sendMessage', true], ['bot', 'setMessageReaction', false], ['he', 'text', undefined]]);
    assert.equal(lines[1]!.error, '400 Bad Request: REACTION_INVALID');
    assert.equal(lines[0]!.detail.sent_id, 77);
    assert.ok(!text.includes(KEY));
  } finally {
    relay.stop();
    tg.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('T4, T5, T6: the real program runs on its own data, drops old messages, stays his, and leaves nothing running', { timeout: 120_000 }, async () => {
  const user = mkdtempSync(join(tmpdir(), 'test-bot-user-'));
  const live = join(user, 'agent');
  mkdirSync(join(live, 'data'), { recursive: true });
  const settings = `TELEGRAM_BOT_TOKEN=${LIVE}\nAGENT_BRAIN=api\nANTHROPIC_API_KEY=none\n`;
  writeFileSync(join(live, '.env'), settings);
  writeFileSync(join(live, 'data', 'agent.sqlite'), 'the live data');
  const tg = new Fake();
  const api = await tg.start();
  const tool = fileURLToPath(new URL('../staging/test-bot.js', import.meta.url));
  const { TELEGRAM_BOT_TOKEN: _, ...shell } = process.env;
  const go = (...args: string[]): { p: ChildProcess; text: () => string; done: Promise<number | null> } => {
    let out = '';
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', tool, ...args], { cwd: live, env: { ...shell, HOME: user, USERPROFILE: user, TEST_BOT_UPSTREAM: api } });
    p.stdout.on('data', (d: Buffer) => (out += d.toString()));
    p.stderr.on('data', (d: Buffer) => (out += d.toString()));
    return { p, text: () => out, done: new Promise((r) => p.once('close', (c) => r(c))) };
  };
  const until = async (what: () => boolean, why: () => string): Promise<void> => {
    for (let i = 0; i < 300; i++) {
      if (what()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.fail(why());
  };
  const home = join(user, 'jigri-test-bot');
  const say = (id: number, text: string, from = 5): void => void tg.updates.push({ update_id: id, message: { message_id: id, date: 1, text, chat: { id: from, type: 'private' }, from: { id: from } } });
  const sent = (): string[] => tg.calls.filter((c) => c.method === 'sendMessage').map((c) => `${String(c.body.chat_id)} ${String(c.body.text)}`);
  let r = go('check');
  try {
    assert.equal(await r.done, 1);
    assert.match(r.text(), /No key yet/);
    writeFileSync(join(user, 'jigri-test-bot.txt'), `${KEY}\r\n`);
    r = go('check');
    assert.equal(await r.done, 0, r.text());
    assert.match(r.text(), /@a_test_bot/);

    say(10, '/start'); // from before the run: not answered
    r = go('run', '--minutes', '5');
    await until(() => r.text().includes('Agent is running'), r.text);
    const code = /^\s{4}(\d{6})\s*$/m.exec(r.text())![1]!;
    assert.deepEqual(sent(), []);
    say(11, '/start');
    await until(() => sent().length === 1, r.text);
    say(12, code);
    await until(() => sent().some((s) => s.includes('Paired')), r.text);
    const second = go('run');
    assert.equal(await second.done, 1);
    assert.match(second.text(), /already running/);
    const bot = (JSON.parse(readFileSync(join(home, 'run.json'), 'utf8')) as { bot: number }).bot;
    const s = go('stop');
    assert.equal(await s.done, 0, s.text());
    assert.equal(await r.done, 0, r.text());
    assert.match(r.text(), /cleanup done, 1 test bot stopped/);
    assert.ok(!pidAlive(bot));
    let printed = r.text();

    // The next run: empty data, still his, ends at its own time limit. A stranger gets nothing.
    const db = new Store(join(home, 'data', 'agent.sqlite'));
    db.setKv('left', 'from the run before');
    db.close();
    r = go('run', '--minutes', '0.12');
    await until(() => r.text().includes('Agent is running'), r.text);
    assert.match(r.text(), /Paired\. Listening/);
    const n = sent().length;
    say(13, '/start', 6);
    say(14, '/help');
    await until(() => sent().length > n, r.text);
    assert.equal(await r.done, 0, r.text());
    assert.match(r.text(), /minutes are over/);
    assert.ok(sent().every((x) => x.startsWith('5 ')));
    const after = new Store(join(home, 'data', 'agent.sqlite'));
    assert.equal(after.getOwner('telegram'), '5');
    assert.equal(after.getKv('left'), undefined);
    after.close();
    printed += r.text();

    // The live bot's folder is as it was, and the key is in no file and no line of what was printed.
    assert.equal(readFileSync(join(live, '.env'), 'utf8'), settings);
    assert.equal(readFileSync(join(live, 'data', 'agent.sqlite'), 'utf8'), 'the live data');
    assert.deepEqual(readdirSync(live, { recursive: true }).sort(), ['.env', 'data', join('data', 'agent.sqlite')]);
    assert.ok(!printed.includes(KEY) && !printed.includes(LIVE));
    assert.equal(readdirSync(join(home, 'runs')).length, 2);
    for (const f of readdirSync(home, { recursive: true, withFileTypes: true })) if (f.isFile()) assert.ok(!readFileSync(join(f.parentPath, f.name)).includes(KEY), f.name);
    assert.ok(!existsSync(join(home, 'run.json')));
  } finally {
    r.p.kill('SIGINT');
    await r.done;
    tg.stop();
    rmSync(user, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
});
