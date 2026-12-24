import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelRouter } from '../../src/channels/router.js';
import { TelegramAdapter, telegramApi } from '../../src/channels/telegram.js';
import type { ChannelAdapter } from '../../src/types.js';

// Root cause found on 18 Dec 2026: the live bot gives the app a ChannelRouter, and the router had no `unreact`
// and no `draft`. So on the live bot the "seen" eyes could never come off and live writing never ran, while
// every test built the app on a test channel and passed. These rows hold the router to the adapter it carries.

test('RW-1: everything the Telegram adapter can do, the router the live bot uses can do too', () => {
  const own = (o: object): string[] => Object.getOwnPropertyNames(o).filter((n) => n !== 'constructor');
  const isPublic = (n: string): boolean => !['loop', 'call', 'retrying', 'upload', 'download', 'filesOf', 'soundOf', 'log', 'inbound'].includes(n);
  const router = new Set(own(ChannelRouter.prototype));
  const missing = own(TelegramAdapter.prototype).filter(isPublic).filter((n) => !router.has(n));
  assert.deepEqual(missing, [], `the router does not pass on: ${missing.join(', ')}`);
});

test('RW-2: a reaction taken off, and a live-writing preview, reach the main channel through the router', async () => {
  const calls: string[] = [];
  const main = {
    channel: 'telegram',
    start: async () => undefined,
    stop: () => undefined,
    send: async () => '1',
    unreact: async (to: string, id: string) => void calls.push(`unreact ${to} ${id}`),
    draft: async (to: string, draftId: number, text: string) => void calls.push(`draft ${to} ${draftId} ${text}`),
  } as unknown as ChannelAdapter;
  const r = new ChannelRouter(main);
  await r.unreact('7', '42');
  await r.draft('7', 5, 'so far');
  assert.deepEqual(calls, ['unreact 7 42', 'draft 7 5 so far']);
});

test('RW-3: a channel without reactions is skipped quietly', async () => {
  const main = { channel: 'telegram', start: async () => undefined, stop: () => undefined, send: async () => '1' } as unknown as ChannelAdapter;
  const r = new ChannelRouter(main);
  await r.unreact('7', '42');
  await r.draft('7', 5, 'x');
});

test('RW-4: the Bot API address is Telegram itself, or the recorder on this computer and nothing else', () => {
  assert.equal(telegramApi(undefined), 'https://api.telegram.org');
  assert.equal(telegramApi('  '), 'https://api.telegram.org');
  assert.equal(telegramApi('http://127.0.0.1:5123'), 'http://127.0.0.1:5123');
  for (const bad of ['https://evil.example', 'http://127.0.0.1.evil.example:80', 'http://localhost:80', 'http://127.0.0.1:80/x', 'http://127.0.0.1:80@evil.example']) assert.throws(() => telegramApi(bad));
});
