import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { TelegramAdapter, telegramApi } from '../../src/channels/telegram.js';
import { errAt } from '../../src/errors.js';

/** A chat-app stand-in on this computer that cuts the first `drops` uploads off. */
async function standIn(drops: number): Promise<{ api: string; hits: () => number; close: () => Promise<void> }> {
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    if (hits <= drops) return void req.socket.destroy();
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, result: { message_id: 77 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { api: telegramApi(`http://127.0.0.1:${port}`), hits: () => hits, close: () => new Promise((r) => server.close(() => r())) };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

test('UR-1: a picture whose first upload lost its connection is sent by the second try', async () => {
  const s = await standIn(1);
  try {
    const t = new TelegramAdapter('1:made-up', undefined, undefined, s.api);
    assert.equal(await t.sendPhoto('5', PNG, 'look'), '77');
    assert.equal(s.hits(), 2);
  } finally {
    await s.close();
  }
});

test('UR-2: two lost connections end in the fixed phrase, with no address or token in it', async () => {
  const s = await standIn(5);
  try {
    const t = new TelegramAdapter('1:made-up', undefined, undefined, s.api);
    await assert.rejects(t.sendPhoto('5', PNG), (e: Error) => e.message === 'telegram sendPhoto failed');
    assert.equal(s.hits(), 2);
  } finally {
    await s.close();
  }
});

test('UR-3: the place of an error is a file name and a line, never its message', () => {
  const at = errAt(new TypeError('secret words of the chat'));
  assert.match(at, /^ at [\w.-]+\.js:\d+$/);
  assert.ok(!at.includes('secret'));
  assert.equal(errAt('text'), '');
});
