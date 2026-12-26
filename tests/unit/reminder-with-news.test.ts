// A reminder and a news question answered in one turn: the reminder's time is said once (real Telegram, 26 Dec 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { POKE_ON } from '../../src/feel.js';
import type { BrainOptions, BrainReply, ChatTurn } from '../../src/types.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const T0 = new Date('2026-12-26T09:22:00Z');
for (const [answer, form] of [
  ["oven at 11:40 pm, done\nrepo's at 6.00%, rbi hiked it on 4 dec", false],
  ["oven at 11:40, done\nrepo's at 6.00% after a 50 bps hike at the december policy, around 4 dec per taxguru\nthat's 75 bps of hikes since october, so loans are going to cost more", false],
  ["oven is set\nrepo's at 6.00%, rbi hiked it on 4 dec", true],
  ["oven at 11:20 pm, done\nrepo's at 6.00%", true],
] as const)
  test(`a news answer with a reminder in it, "${answer.split('\n')[0]!}": ${form ? "the app's line is shown" : 'no second line'}`, async () => {
    const store = new Store(':memory:');
    const brain = new FakeBrain();
    const channel = new FakeChannel();
    const hands = {
      async run(_h: ChatTurn[], o: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
        await o.call('set_reminder', { at: '2026-12-26T23:40', text: 'check the oven' });
        await o.call('web_search', { queries: ['rbi repo rate'] });
        return { text: answer, model: 'x', inputTokens: 1, outputTokens: 1 };
      },
    };
    const reader = { search: async () => ({ text: 'Repo rate is 6.00% (4 Dec 2026).\nSources:\nhttps://www.rbi.org.in/x' }) };
    const app = new App(store, brain, channel, () => T0, { timeZone: 'Asia/Kolkata', feel: { ...POKE_ON, sources: true, burstMs: 0, bubbleMs: 0 }, hands, reader } as ConstructorParameters<typeof App>[4]);
    await app.start();
    const code = app.gate.newPairingCode();
    await app.enqueue(msg(OWNER, '/start'));
    await app.enqueue(msg(OWNER, code));
    const before = channel.sent.length;
    brain.script.push('[[REMIND {"at":"2026-12-26T23:40","text":"check the oven"}]]');
    await app.enqueue({ ...msg(OWNER, "remind me at 11:40 pm to check the oven\nwhat's the latest on the repo rate?"), messageId: '77' });
    const out = channel.sent.slice(before).map((m) => m.text).join('\n');
    assert.match(out, /rbi\.org\.in/);
    assert.equal((out.match(/11:40/gi) ?? []).length, 1, out);
    assert.doesNotMatch(out, /Reminder set:/);
    assert.ok(store.recentMessages(20).some((r) => /Reminder set: .*11:40 pm/.test(r.text)), 'the chat the model reads keeps the full line');
  });
