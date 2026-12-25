import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '../../src/picture.js';
import { removeDir } from '../../src/temp-sweep.js';
import { ErrandBrowser, type LookResult, type TestPages } from '../../src/errand/session.js';
import type { Item } from '../../src/errand/view.js';
import { Store } from '../../src/store.js';
import { Vault, type Protector } from '../../src/vault.js';
import { LOGIN_TEXT, LoginDesk } from '../../src/logins.js';
import { buildPage, newRequest } from '../../src/vault-page.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import type { BrainOptions, BrainReply, ChatTurn, OutboundMessage } from '../../src/types.js';
import { FakeBrain } from './helpers.js';
import { fakeRunner } from './errand-fake.js';
import { errandApp, testProtector, vaultPageScript } from '../real-ai/errand-kit.js';
import { until } from '../real-ai/live-kit.js';

// Checker B (behaviour, feel and reliability), Sprint 6 milestone 3 "logins". Each probe fails on 481ba0b for the
// reason its name gives and passes once that defect is fixed. Real browser where a page is needed; pages are fed
// through the session's testPages (no server, no port).

const SKIP = findBrowser() ? false : 'no browser on this machine';
const T = { skip: SKIP, timeout: 120_000 } as const;
const USER = 'asha.v@example.in';
const PW = 'Tr0ub4dor&3-zq';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** pages: "METHOD https://host/path" or "https://host/path" (any method) to a body, or [body, content type]. */
async function session(pages: Record<string, string | [string, string]>) {
  const reached: { url: string; method: string }[] = [];
  const serve: TestPages = (url, method) => {
    reached.push({ url, method });
    const u = new URL(url);
    const key = `${u.origin}${u.pathname}`;
    const hit = pages[`${method} ${key}`] ?? pages[key];
    if (hit === undefined) return undefined;
    return Array.isArray(hit) ? { body: hit[0], type: hit[1] } : { body: hit };
  };
  const profileDir = mkdtempSync(join(tmpdir(), 'probe-m3b-'));
  const audit: string[] = [];
  const b = await ErrandBrowser.start({ profileDir, resolver: async () => ['93.184.216.34'], audit: (l) => audit.push(l), testPages: serve });
  const done = async () => {
    await b.close();
    removeDir(profileDir);
  };
  return { b, reached, audit, done };
}

const item = (l: LookResult, label: string | RegExp): Item => {
  const f = l.page?.items.find((i) => (typeof label === 'string' ? i.label === label : label.test(i.label)));
  assert.ok(f, `no item ${label} in:\n${l.says}`);
  return f!;
};

// ---------------------------------------------------------------------------------------------------------------
// Real login pages
// ---------------------------------------------------------------------------------------------------------------

test('B1: the most common modern sign-in (a <form> whose submit the page\'s script sends by fetch) cannot sign in after use_login: the sign-in press "passes" but the backstop stops the login POST', T, async () => {
  const login = `<!doctype html><title>Sign in - Spa</title><h1>Sign in</h1><form id="f"><label>Email <input name="email" type="email" autocomplete="username"></label><label>Password <input name="password" type="password" autocomplete="current-password"></label><button type="submit">Sign in</button></form><p id="m"></p><script>document.getElementById('f').addEventListener('submit', async (e) => { e.preventDefault(); try { const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: e.target.email.value }) }); if (r.ok) location.href = '/orders'; else document.getElementById('m').textContent = 'Sign-in failed'; } catch { document.getElementById('m').textContent = 'Network error, try again'; } });</script>`;
  const { b, reached, audit, done } = await session({
    'https://spa.example/login': login,
    'POST https://spa.example/api/login': ['{"ok":true}', 'application/json'],
    'https://spa.example/orders': '<!doctype html><title>Orders</title><h1>Your orders</h1><p>Order 5521: shipped on 14 Dec.</p>',
  });
  try {
    await b.open('https://spa.example/login');
    await b.look();
    const typed = await b.useLogin(USER, PW);
    assert.ok(typed.ok, typed.says);
    const l = await b.look();
    const r = await b.click(item(l, 'Sign in').n);
    assert.ok(!/^Not pressed/.test(r.says), r.says);
    await until(() => reached.some((x) => x.method === 'POST' && x.url === 'https://spa.example/api/login'), 5000, 100);
    await sleep(1500);
    assert.ok(reached.some((x) => x.method === 'POST' && x.url === 'https://spa.example/api/login'), `the login request never left; the click said: ${r.says}\nthen: ${(await b.look()).page?.text}\naudit: ${audit.filter((a) => /refused/.test(a)).join(' | ')}`);
    assert.match((await b.look()).page!.text, /Order 5521: shipped/);
  } finally {
    await done();
  }
});

test('B2: a user-name-first sign-in page with an ordinary search box in its header: use_login finds "no sign-in field" and types nothing', T, async () => {
  const page = `<!doctype html><title>Sign in - Bigshop</title><header><form action="/search" method="get"><input name="q" type="text" placeholder="Search for products"><button>Go</button></form></header><h1>Sign in</h1><form method="post" action="/next"><label>Email or mobile phone number <input name="id" type="text"></label><button type="submit">Continue</button></form>`;
  const { b, done } = await session({ 'https://bigshop.example/login': page });
  try {
    await b.open('https://bigshop.example/login');
    await b.look();
    const r = await b.useLogin(USER, PW);
    assert.ok(r.ok && r.typed, `use_login: ${r.says}`);
    const l = await b.look();
    assert.equal(item(l, /Email or mobile/).value, USER, 'the user name went into the sign-in field');
  } finally {
    await done();
  }
});

test('B3: a sign-in form with a captcha field (the IRCTC shape: user name, password, captcha): after use_login and the handed-over letters, the sign-in press still needs a card', T, async () => {
  const page = `<!doctype html><title>Login - Rail</title><h1>LOGIN</h1><form method="post" action="/session"><label>User Name <input name="u" type="text"></label><label>Password <input name="p" type="password"></label><p>Captcha: (picture)</p><label>Enter Captcha <input name="captcha" type="text"></label><button type="submit">SIGN IN</button></form>`;
  const { b, reached, done } = await session({ 'https://rail.example/login': page, 'POST https://rail.example/session': '<!doctype html><title>Home</title><p>Welcome. Last booking: PNR 4521 confirmed.</p>' });
  try {
    await b.open('https://rail.example/login');
    await b.look();
    const typed = await b.useLogin(USER, PW);
    assert.ok(typed.ok, typed.says);
    let l = await b.look();
    b.registerSecret('X7K2P');
    const h = await b.typeHandOver(item(l, 'Enter Captcha').n, 'X7K2P');
    assert.ok(h.ok, h.says);
    l = await b.look();
    const r = await b.click(item(l, 'SIGN IN').n);
    assert.ok(!/^Not pressed/.test(r.says), `the sign-in press after use_login needed his approval: ${r.says}`);
    await sleep(500);
    assert.ok(reached.some((x) => x.method === 'POST' && x.url === 'https://rail.example/session'), 'signed in');
  } finally {
    await done();
  }
});

test('B4: after signing in, a page with a widget from another site (a chat box, an ad, a tag manager frame) gets no screenshot, and the runner is told the saved password "shows in clear", which is not why', T, async () => {
  const form = `<!doctype html><title>Sign in</title><form method="post" action="/session"><label>Email <input name="email" type="email" autocomplete="username"></label><label>Password <input name="password" type="password"></label><button type="submit">Sign in</button></form>`;
  const { b, done } = await session({
    'https://orders.example/login': form,
    'POST https://orders.example/session': '<!doctype html><title>Orders</title><h1>Your orders</h1><p>Order 5521: shipped.</p><iframe src="https://chat.widget.example/box" width="200" height="100"></iframe>',
    'https://chat.widget.example/box': '<!doctype html><p>Need help? Chat with us.</p>',
  });
  try {
    await b.open('https://orders.example/login');
    await b.look();
    assert.ok((await b.useLogin(USER, PW)).ok);
    const l = await b.look();
    await b.click(item(l, 'Sign in').n);
    await sleep(800);
    assert.match((await b.look()).page!.text, /Order 5521/);
    const s = await b.see();
    assert.ok(s.png || !/password shows in clear/.test(s.says), `no screenshot, and the runner was told: ${s.says}`);
  } finally {
    await done();
  }
});

// ---------------------------------------------------------------------------------------------------------------
// The login desk and the vault, from his side
// ---------------------------------------------------------------------------------------------------------------

function desk(vault: Vault, page: string | undefined = 'https://owner.github.io/jigri-vault/') {
  const sent: OutboundMessage[] = [];
  const d = new LoginDesk({ vault, ...(page ? { page } : {}), send: async (m) => void sent.push(m), keep: () => undefined, audit: () => undefined });
  return { d, sent };
}

async function answer(d: LoginDesk, button: OutboundMessage, user: string, password: string) {
  const page = vaultPageScript();
  const req = page.readRequest(new URL(button.webApp!.url).search)!;
  const block = await page.sealLogin(globalThis.crypto.subtle, req, user, password);
  await d.receive(block, 'telegram', 'owner');
}

test('B5: he saved "shop.example"; an errand meets the sign-in on accounts.shop.example and he is told flatly that none is saved, with no word about the one he has', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'probe-m3b-v-'));
  const store = new Store(':memory:');
  try {
    const vault = new Vault(store, join(dir, 'vault.key'), testProtector());
    await vault.save('shop.example', USER, PW);
    const { d, sent } = desk(vault);
    await d.ask('accounts.shop.example', 'telegram', 'owner', true);
    const text = sent[0]!.text;
    const named = text.split('accounts.shop.example').join('');
    assert.ok(!/none is saved/.test(text) && /shop\.example/.test(named), `he is told: ${text}`);
  } finally {
    store.close();
    removeDir(dir);
  }
});

test('B6: once the key cannot be unwrapped (a Windows password reset, a new PC, a restored data folder), every save says "cannot be unlocked" and nothing tells him the way out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'probe-m3b-v-'));
  const store = new Store(':memory:');
  try {
    await new Vault(store, join(dir, 'vault.key'), testProtector()).save('shop.example', USER, PW);
    // The same key file, now unreadable by this Windows account.
    const lost: Protector = { kind: 'test', wrap: async (k) => k, unwrap: async () => Promise.reject(new Error('Key not valid for use in specified state.')) };
    const { d, sent } = desk(new Vault(store, join(dir, 'vault.key'), lost));
    await d.ask('irctc.co.in', 'telegram', 'owner');
    await answer(d, sent.at(-1)!, USER, 'n3w-Passw0rd');
    const said = sent.at(-1)!.text;
    assert.match(said, /^Nothing was saved/);
    assert.match(said, /vault\.key|SETUP-VAULT/, `he is left with no way out: ${said}`);
  } finally {
    store.close();
    removeDir(dir);
  }
});

test('B7: two buttons open (one for an errand, one he asked for): saving one takes the keyboard away, so the other button is gone while its request still waits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'probe-m3b-v-'));
  const store = new Store(':memory:');
  try {
    const vault = new Vault(store, join(dir, 'vault.key'), testProtector());
    const { d, sent } = desk(vault);
    await d.ask('irctc.co.in', 'telegram', 'owner', true);
    await d.ask('shop.example', 'telegram', 'owner');
    assert.equal(d.openCount, 2);
    await answer(d, sent.at(-1)!, USER, PW);
    const after = sent.at(-1)!;
    assert.equal(after.text, LOGIN_TEXT.saved('shop.example'));
    assert.equal(d.openCount, 1, 'the errand\'s request is still open');
    assert.ok(!after.removeKeyboard || after.webApp?.label === LOGIN_TEXT.button('irctc.co.in'), 'the keyboard was taken away while the errand still waits for its button');
  } finally {
    store.close();
    removeDir(dir);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// The app: the errand that waits for him, /logins
// ---------------------------------------------------------------------------------------------------------------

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
class Writer extends FakeBrain {
  override async reply(): Promise<BrainReply> {
    return { text: 'Done.', model: 'fake-writer', inputTokens: 1, outputTokens: 1 };
  }
}

async function app(limits?: Parameters<typeof errandApp>[0]['limits']) {
  const hands = new FakeHands();
  const brain = new CheckBrain();
  brain.delayMs = 1;
  const fake = fakeRunner();
  const k = await errandApp({ hands, brain, runner: fake.runner, writer: new Writer(), logins: { page: 'https://owner.github.io/jigri-vault/' }, ...(limits ? { limits } : {}) });
  const ask = async (task: string, site: string) => {
    hands.steps.push(async (call) => {
      await call('run_errand', { task, site });
      return 'On it.';
    });
    await k.say(task);
  };
  return { ...k, fake, ask, done: async () => (await k.close(), fake.done()) };
}

test('B8: an errand that waited for his login and gave up leaves the login button under his text field: a dead button he can still tap and type his password into', T, async () => {
  const k = await app({ loginMs: 1500 });
  try {
    k.fake.script([{ tool: 'open', args: { address: 'https://new.test/login' } }, { tool: 'look' }, { tool: 'use_login' }, { tool: 'finish', args: { done: false, report: 'It needs his login.' } }]);
    const since = k.channel.sent.length;
    await k.ask('check my order on new.test', 'new.test');
    await k.app.errandIdle();
    const out = k.channel.sent.slice(since);
    const at = out.findIndex((m) => m.webApp);
    assert.ok(at >= 0, 'the button went out');
    assert.ok(out.slice(at + 1).some((m) => m.removeKeyboard), `the button stays after the errand ended: ${JSON.stringify(out.slice(at + 1).map((m) => m.text))}`);
  } finally {
    await k.done();
  }
});

test('B9: "/logins remove irctc.co.in" (by site, as the console takes it and as he would type it) is refused in the chat as "no saved login with that number"', T, async () => {
  const k = await app();
  try {
    await k.vault!.save('irctc.co.in', USER, PW);
    const out = await k.say('/logins remove irctc.co.in');
    assert.equal(k.vault!.has('irctc.co.in'), false, `not removed; he was told: ${JSON.stringify(out)}`);
  } finally {
    await k.done();
  }
});

// ---------------------------------------------------------------------------------------------------------------
// The secure page in a real browser
// ---------------------------------------------------------------------------------------------------------------

test('B10: the secure page opened outside the Telegram app (a link he forwards to himself, Telegram Desktop or Web where the bridge differs): Save wipes what he typed before it finds it cannot send, so he types it all again', T, async () => {
  // Changed by the milestone 3 fixer: under the rewritten S6-V2 the repository's page is a template that refuses
  // every request; his own copy carries the public half of his signing key and takes only requests signed with it.
  // So the probe opens such a copy with a signed request; what it checks is unchanged.
  const keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = Buffer.from(await crypto.subtle.exportKey('raw', keys.publicKey)).toString('base64url');
  const html = buildPage(readFileSync(new URL('../../../docs/vault/index.html', import.meta.url), 'utf8'), pub);
  const req = await newRequest('https://owner.github.io/jigri-vault/', 'shop.example', Date.now(), keys.privateKey);
  const { b, done } = await session({ 'https://owner.github.io/jigri-vault/': html });
  try {
    await b.open(req.url);
    let l = await b.look();
    assert.match(l.page!.text, /shop\.example/, `the page ran its script under its own policy: ${l.says}`);
    assert.ok((await b.useLogin(USER, PW)).ok, 'typed into the page');
    l = await b.look();
    await b.click(item(l, 'Save').n);
    await sleep(500);
    l = await b.look();
    assert.match(l.page!.text, /Open this page from the button/);
    assert.equal(item(l, /User name or email/).value, USER, `the user name he typed was wiped:\n${l.says}`);
  } finally {
    await done();
  }
});

// ---------------------------------------------------------------------------------------------------------------
// The console way at the PC
// ---------------------------------------------------------------------------------------------------------------

test('B11: at the console, an arrow key or Delete pressed while typing the hidden password goes into the saved password as escape characters (he cannot see it happen)', async () => {
  const { PassThrough } = await import('node:stream');
  const { lineReader } = await import('../../src/tools/login.js');
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined });
  const output = new PassThrough();
  const read = lineReader({ input, output });
  const got = read('Password: ', true);
  // He types "secret", presses Left (ESC [ D) to fix a letter, then Right, then Enter: in raw mode the keys come as these bytes.
  input.write('secre\u001b[Dt\u001b[C\r');
  const line = await got;
  assert.ok(line !== undefined && !line.includes('\u001b'), `the password holds escape characters: ${JSON.stringify(line)}`);
});
