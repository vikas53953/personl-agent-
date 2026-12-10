import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, TEXT } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const STRANGER = '6666';

function setup(now: () => Date = () => new Date()) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  const channel = new FakeChannel();
  const app = new App(store, brain, channel, now);
  return { store, brain, channel, app };
}

async function pair(app: App) {
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
}

test('F1-1: pairs only on the code shown on the host', async () => {
  const { app, channel } = setup();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  assert.equal(channel.sent.at(-1)?.text, TEXT.askCode);
  await app.enqueue(msg(OWNER, code === '000000' ? '000001' : '000000'));
  assert.equal(channel.sent.at(-1)?.text, TEXT.wrongCode);
  assert.equal(app.gate.isPaired('telegram'), false);
  await app.enqueue(msg(OWNER, code));
  assert.equal(channel.sent.at(-1)?.text, TEXT.paired);
  assert.equal(app.gate.isOwner('telegram', OWNER), true);
});

test('F1-1: three wrong codes lock pairing for 15 minutes, even for the right code', async () => {
  let t = new Date('2026-12-10T10:00:00Z');
  const { app, channel } = setup(() => t);
  const code = app.gate.newPairingCode();
  const wrong = code === '111111' ? '222222' : '111111';
  await app.enqueue(msg(STRANGER, '/start'));
  for (let i = 0; i < 3; i++) await app.enqueue(msg(STRANGER, wrong));
  assert.equal(channel.sent.at(-1)?.text, TEXT.locked);

  await app.enqueue(msg(OWNER, '/start'));
  assert.equal(channel.sent.at(-1)?.text, TEXT.locked);
  assert.equal(app.gate.tryPair('telegram', OWNER, code), 'locked');

  t = new Date('2026-12-10T10:16:00Z');
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  assert.equal(app.gate.isOwner('telegram', OWNER), true);
});

test('S-1: the owner gets a model-written reply, and it is stored and audited', async () => {
  const { app, channel, brain, store } = setup();
  await pair(app);
  await app.enqueue(msg(OWNER, 'hi'));
  assert.equal(channel.sent.at(-1)?.text, 'echo: hi');
  assert.equal(channel.sent.at(-1)?.to, OWNER);
  assert.equal(brain.calls.length, 1);
  assert.deepEqual(store.recentMessages(10), [
    { role: 'user', text: 'hi' },
    { role: 'assistant', text: 'echo: hi' },
  ]);
  const kinds = store.auditRows().map((r) => r.kind);
  assert.ok(kinds.includes('model') && kinds.includes('send'));
});

test('S-2: a stranger gets no reply and causes no model call; the drop is audited', async () => {
  const { app, channel, brain, store } = setup();
  await pair(app);
  const sentBefore = channel.sent.length;
  await app.enqueue(msg(STRANGER, 'hello, who are you?'));
  await app.enqueue(msg(STRANGER, '/start'));
  assert.equal(channel.sent.length, sentBefore, 'nothing may be sent to a stranger');
  assert.equal(brain.calls.length, 0, 'no model call for a stranger');
  assert.equal(store.auditRows().filter((r) => r.kind === 'drop').length, 2);
  assert.equal(store.recentMessages(10).length, 0, "a stranger's text is not stored");
});

test('S-2: before pairing, anything other than /start is ignored', async () => {
  const { app, channel, brain } = setup();
  app.gate.newPairingCode();
  await app.enqueue(msg(STRANGER, 'hi'));
  await app.enqueue(msg(STRANGER, '123456'));
  assert.equal(channel.sent.length, 0);
  assert.equal(brain.calls.length, 0);
});

test('F1-3: three quick messages are answered in order, none lost', async () => {
  const { app, channel } = setup();
  await pair(app);
  const before = channel.sent.length;
  await Promise.all([app.enqueue(msg(OWNER, 'one')), app.enqueue(msg(OWNER, 'two')), app.enqueue(msg(OWNER, 'three'))]);
  assert.deepEqual(
    channel.sent.slice(before).map((m) => m.text),
    ['echo: one', 'echo: two', 'echo: three'],
  );
});

test('F1-4: when the model fails, the owner is told. Never silence.', async () => {
  const { app, channel, brain, store } = setup();
  await pair(app);
  brain.fail = true;
  const before = channel.sent.length;
  await app.enqueue(msg(OWNER, 'hi'));
  assert.deepEqual(
    channel.sent.slice(before).map((m) => m.text),
    [TEXT.brainRetry, TEXT.brainDown],
  );
  assert.equal(brain.calls.length, 2, 'exactly one retry');
  assert.ok(store.auditRows().some((r) => r.kind === 'error'));
});

test('law 7: the audit log never holds message text or the pairing code', async () => {
  const { app, store } = setup();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  await app.enqueue(msg(OWNER, 'my secret plan'));
  const log = JSON.stringify(store.auditRows());
  assert.ok(!log.includes('my secret plan'));
  assert.ok(!log.includes(code));
});
