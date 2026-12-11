import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TelegramAdapter, parseTapData } from '../../src/channels/telegram.js';
import type { InboundMessage } from '../../src/types.js';

// Sprint 2 build item 1: buttons, taps, edits and answers on Telegram, against a scripted
// Telegram. [unverified] against the live Bot API until the build's first real check.

interface Sent {
  method: string;
  body: Record<string, unknown>;
}

async function withTelegram(answer: (call: Sent, n: number) => unknown, fn: (calls: Sent[]) => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  const calls: Sent[] = [];
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown; signal?: AbortSignal }) => {
    const call = { method: String(url).split('/').pop() ?? '', body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> };
    calls.push(call);
    const a = answer(call, calls.length);
    if (a === 'hang') {
      await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    return { status: 200, json: async () => a } as Response;
  }) as typeof fetch;
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = real;
  }
}

test('telegram: getUpdates names message and callback_query every time; taps come through with chat and answer id', async () => {
  const got: InboundMessage[] = [];
  const id = 'AbCdEfGhIjKlMnOp';
  await withTelegram(
    (c, n) => {
      if (c.method === 'getMe') return { ok: true, result: {} };
      if (n === 2) {
        return {
          ok: true,
          result: [
            { update_id: 1, callback_query: { id: 'q1', from: { id: 5 }, message: { message_id: 9, chat: { id: 5, type: 'private' } }, data: `ap:${id}` } },
            { update_id: 2, callback_query: { id: 'q2', from: { id: 5 }, message: { message_id: 9, chat: { id: -100, type: 'supergroup' } }, data: `cx:${id}` } },
            { update_id: 3, callback_query: { id: 'q3', from: { id: 7 }, data: 'something else' } },
          ],
        };
      }
      return 'hang';
    },
    async (calls) => {
      const t = new TelegramAdapter('TEST-TOKEN');
      await t.start(async (m) => {
        got.push(m);
      });
      await new Promise((r) => setTimeout(r, 50));
      t.stop();
      assert.deepEqual(calls[1]?.body.allowed_updates, ['message', 'callback_query']);
      assert.deepEqual(calls[2]?.body.allowed_updates, ['message', 'callback_query']);
      assert.deepEqual(
        got.map((m) => [m.senderId, m.chatId, m.text, m.tap]),
        [
          ['5', '5', '', { proposalId: id, choice: 'approve', ackId: 'q1' }],
          ['5', undefined, '', { proposalId: id, choice: 'cancel', ackId: 'q2' }],
          ['7', undefined, '', { proposalId: '', choice: 'cancel', ackId: 'q3' }],
        ],
      );
      assert.equal(calls.filter((c) => c.method === 'answerCallbackQuery').length, 0, 'the adapter answered a tap by itself');
    },
  );
});

test('telegram: a card is one message with its buttons, send returns its id, edit drops the buttons, ack carries the toast', async () => {
  await withTelegram(
    (c, n) => ({ ok: true, result: c.method === 'sendMessage' ? { message_id: 40 + n } : true }),
    async (calls) => {
      const t = new TelegramAdapter('TEST-TOKEN');
      const buttons = [
        { label: 'Approve', data: 'ap:x' },
        { label: 'Cancel', data: 'cx:x' },
      ];
      // A card must be one message: split in two, the buttons could sit under text that hides who it goes to.
      await assert.rejects(t.send({ channel: 'telegram', to: '5', text: `${'word '.repeat(1000)}end`, buttons }), /card too long/);
      assert.equal(calls.length, 0);
      await t.send({ channel: 'telegram', to: '5', text: 'first' });
      const id = await t.send({ channel: 'telegram', to: '5', text: 'Send this email?', buttons });
      assert.equal(calls[0]!.body.reply_markup, undefined);
      assert.deepEqual(calls[1]!.body.reply_markup, {
        inline_keyboard: [
          [
            { text: 'Approve', callback_data: 'ap:x' },
            { text: 'Cancel', callback_data: 'cx:x' },
          ],
        ],
      });
      assert.equal(id, '42');
      assert.equal(await t.send({ channel: 'telegram', to: '5', text: 'plain' }), '43');
      assert.equal(calls[2]!.body.reply_markup, undefined);

      await t.edit('5', '42', 'Set this reminder?\nReminder set.');
      assert.deepEqual(calls[3], {
        method: 'editMessageText',
        body: { chat_id: '5', message_id: 42, text: 'Set this reminder?\nReminder set.', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: [] } },
      });
      await t.ack('q1', 'Already done.');
      await t.ack('q2');
      assert.deepEqual(calls.slice(4), [
        { method: 'answerCallbackQuery', body: { callback_query_id: 'q1', text: 'Already done.' } },
        { method: 'answerCallbackQuery', body: { callback_query_id: 'q2' } },
      ]);
    },
  );
});

test('telegram: tap data is ap: or cx: and at most 64 bytes is read; anything else names no card', () => {
  assert.deepEqual(parseTapData('ap:AbCdEfGhIjKlMnOp'), { proposalId: 'AbCdEfGhIjKlMnOp', choice: 'approve' });
  assert.deepEqual(parseTapData('cx:AbCdEfGhIjKlMnOp'), { proposalId: 'AbCdEfGhIjKlMnOp', choice: 'cancel' });
  assert.deepEqual(parseTapData(`ap:${'A'.repeat(200)}`), { proposalId: '', choice: 'cancel' });
  assert.deepEqual(parseTapData(undefined), { proposalId: '', choice: 'cancel' });
  assert.deepEqual(parseTapData('AP:x'), { proposalId: '', choice: 'cancel' });
});
