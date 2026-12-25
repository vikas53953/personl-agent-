// The shared real-bot player's recorder (tests/golden/standin.ts): a card's buttons can be tapped as the owner taps them.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { OWNER_ID, Standin } from '../golden/standin.js';

const call = async (api: string, method: string, body: unknown): Promise<unknown> => {
  const r = await fetch(`${api}/bot1:x/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return ((await r.json()) as { result: unknown }).result;
};

test('GT-1: a tap on a card button reaches the bot as Telegram hands it over, with the data of that button', async () => {
  const tg = new Standin(mkdtempSync(join(tmpdir(), 'gt-')));
  const api = await tg.start();
  try {
    tg.say('save a draft');
    await call(api, 'getUpdates', { offset: 2, timeout: 0 });
    assert.equal(tg.hasButton(), false);
    assert.equal(tg.tap('Approve'), false, 'no button yet, nothing to tap');
    const sent = (await call(api, 'sendMessage', { chat_id: OWNER_ID, text: 'Do this?', reply_markup: { inline_keyboard: [[{ text: 'Approve', callback_data: 'ap:7' }, { text: 'Cancel', callback_data: 'cx:7' }]] } })) as { message_id: number };
    assert.equal(tg.hasButton('approve'), true);
    assert.equal(tg.tap('Cancel'), true);
    const updates = (await call(api, 'getUpdates', { offset: 2, timeout: 0 })) as { callback_query?: { data: string; from: { id: number }; message: { message_id: number; chat: { type: string } } } }[];
    const q = updates.at(-1)!.callback_query!;
    assert.equal(q.data, 'cx:7');
    assert.equal(q.from.id, OWNER_ID);
    assert.equal(q.message.message_id, sent.message_id);
    assert.equal(q.message.chat.type, 'private');
    assert.ok(tg.events.some((e) => e.kind === 'state' && /taps the button "Cancel"/.test(e.text)));
    assert.equal(tg.events.filter((e) => e.who === 'owner').length, 1, 'a tap is not counted as a message of his');
  } finally {
    tg.stop();
  }
});

test('GT-2: a card that was edited to its outcome has no buttons left; a link button is noted and sends nothing', async () => {
  const tg = new Standin(mkdtempSync(join(tmpdir(), 'gt-')));
  const api = await tg.start();
  try {
    tg.say('connect slack');
    const card = (await call(api, 'sendMessage', { chat_id: OWNER_ID, text: 'Do this?', reply_markup: { inline_keyboard: [[{ text: 'Approve', callback_data: 'ap:1' }]] } })) as { message_id: number };
    await call(api, 'editMessageText', { chat_id: OWNER_ID, message_id: card.message_id, text: 'Expired. Nothing was done.' });
    assert.equal(tg.hasButton('Approve'), false);
    assert.equal(tg.tap('Approve'), false);
    await call(api, 'sendMessage', { chat_id: OWNER_ID, text: 'Open this', reply_markup: { inline_keyboard: [[{ text: 'Open my connectors', url: 'https://claude.ai/customize/connectors' }]] } });
    assert.equal(tg.tap('Open my connectors'), false);
    const updates = (await call(api, 'getUpdates', { offset: 0, timeout: 0 })) as { callback_query?: unknown }[];
    assert.equal(updates.some((u) => u.callback_query), false);
    assert.ok(tg.events.some((e) => /opens https:\/\/claude\.ai\/customize\/connectors/.test(e.text)));
  } finally {
    tg.stop();
  }
});

test('GT-3: an edit that only takes the buttons off is not a second message in the record', async () => {
  const tg = new Standin(mkdtempSync(join(tmpdir(), 'gt-')));
  const api = await tg.start();
  try {
    tg.say('is every copy gone?');
    const q = (await call(api, 'sendMessage', { chat_id: OWNER_ID, text: 'want me to erase it?', reply_markup: { inline_keyboard: [[{ text: 'yes', callback_data: 'q:1' }]] } })) as { message_id: number };
    await call(api, 'editMessageText', { chat_id: OWNER_ID, message_id: q.message_id, text: 'want me to erase it?' });
    assert.equal(tg.hasButton('yes'), false);
    const asked = tg.events.filter((e) => e.who === 'agent' && e.text.startsWith('want me to erase it?'));
    assert.deepEqual(asked.map((e) => [e.kind, e.removed ?? false]), [['text', false]]);
  } finally {
    tg.stop();
  }
});
