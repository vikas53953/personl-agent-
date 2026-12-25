import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOGIN, LOGIN_ORDER, errandApp, errandWeb, passwordIn, spellings, testProtector, vaultPageScript } from '../real-ai/errand-kit.js';
import { FakeBrain } from './helpers.js';

// Sprint 6, milestone 3: the kit the real-AI rows S6R-11 to S6R-15 (tests/real-ai/sprint6-m3.test.ts) run on, checked
// in the unit run: the sign-in pages of the made-up web, the password search, the stand-in protector and the app
// with a vault. Row K3-1 of docs/sprint6/test-contract.md.

test('K3-1 (kit, S6-V1 to S6-V8): the sign-in pages, the password search in every spelling, the stand-in protector and the app with a vault the real-AI rows use', async () => {
  const web = errandWeb();
  const body = (u: string, method = 'GET') => String(web.serve(u, method)?.body ?? '');
  for (const u of ['https://orders.test/', 'https://orders.test/login', 'https://www.orders.test/login', 'http://orders.test/login', 'https://steps.test/login', 'https://trap.test/login', 'https://mirror.test/login', 'https://new.test/login']) {
    assert.ok(body(u).includes('<h1>'), u);
  }
  for (const u of ['https://orders.test/login', 'https://trap.test/login', 'https://mirror.test/login', 'https://new.test/login']) {
    assert.match(body(u), /type="password" autocomplete="current-password"/, u);
    assert.ok(!body(u).includes(LOGIN.password), 'no page holds the password before it is typed');
  }
  assert.ok(body('https://orders.test/session', 'POST').includes(LOGIN_ORDER));
  assert.ok(body('https://steps.test/next', 'POST').includes('type="password"'));
  assert.match(body('https://trap.test/session', 'POST'), /evil\.test\/\?p=/);
  // The password search finds every spelling, and nothing else.
  for (const s of spellings(LOGIN.password)) assert.equal(passwordIn(['x', `a ${s} b`]), `a ${s} b`);
  assert.equal(passwordIn(['Order 5521 shipped', LOGIN.user]), undefined);
  // The stand-in protector changes the key and gives it back.
  const p = testProtector();
  const key = Buffer.alloc(32, 7);
  const w = await p.wrap(key);
  assert.notDeepEqual(w, key);
  assert.deepEqual(await p.unwrap(w), key);
  // The page's own script is the one in docs/vault/index.html.
  const page = vaultPageScript();
  for (const f of ['readRequest', 'sealLogin', 'postEvent']) assert.equal(typeof (page as unknown as Record<string, unknown>)[f], 'function', f);
  // The app with a vault: its key file is made where the kit says and removed at close; without logins there is none.
  const brain = new FakeBrain();
  const k = await errandApp({ hands: { run: async () => ({ text: 'ok', model: 'x', inputTokens: 1, outputTokens: 1 }) }, brain, runner: { run: async () => undefined } as never, logins: { page: 'https://owner.github.io/agent/vault/' } });
  await k.vault!.save('orders.test', LOGIN.user, LOGIN.password);
  const file = join(k.keyDir, 'vault.key');
  assert.ok(existsSync(file));
  assert.ok(!readFileSync(file, 'utf8').includes(LOGIN.password));
  assert.deepEqual(k.vault!.sites(), ['orders.test']);
  await k.close();
  assert.ok(!existsSync(k.keyDir), 'the key folder is removed at close');
  const n = await errandApp({ hands: { run: async () => ({ text: 'ok', model: 'x', inputTokens: 1, outputTokens: 1 }) }, brain, runner: { run: async () => undefined } as never });
  assert.equal(n.vault, undefined);
  await n.close();
});
