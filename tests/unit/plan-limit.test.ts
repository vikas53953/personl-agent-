import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentBrain, type HandsRunner } from '../../src/agent/agent-brain.js';
import { claudeEnv } from '../../src/agent/claude-proc.js';
import { App, TEXT } from '../../src/app.js';
import { Errand, type ErrandIO } from '../../src/errand/errand.js';
import { errText } from '../../src/errors.js';
import { FEEL_ON, type Feel } from '../../src/feel.js';
import { PlanLimit, limitLine, limitNote, runError } from '../../src/plan-limit.js';
import { Store } from '../../src/store.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import type { BrainOptions, BrainReply, ChatTurn } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// docs/feel/M13-plan-limit.md. The lines below are what the real Claude Code 2.1.358 printed when a server on this computer
// refused it with a used-up plan's headers (26 Dec 2026); only the times and ids are changed.

const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-26T16:00:00Z'); // Sat 26 Dec, 9:30 pm IST
const at = (iso: string): number => Date.parse(iso) / 1000;
const news = (info: object): string => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info, uuid: 'u', session_id: 's' });
const REFUSED = { status: 'rejected', resetsAt: at('2026-12-26T18:10:00Z'), rateLimitType: 'five_hour', overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false };
const RESULT = { type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: "You've hit your 5-hour limit · resets 11:40pm (Asia/Kolkata)", terminal_reason: 'api_error', stop_reason: 'stop_sequence' };
const out = (...infos: object[]): string => ['{"type":"system","subtype":"init"}', ...infos.map(news), JSON.stringify(RESULT)].join('\n');
const MESSAGE = 'claude -p failed [status 429, end api_error, end stop_sequence, kind plan limit]';
const limitOf = (o: string, r: object = RESULT): PlanLimit['limit'] | undefined => {
  const e = runError(MESSAGE, r, o, T0);
  return e instanceof PlanLimit ? e.limit : undefined;
};
const told = (info: object): string => limitLine(limitOf(out(info))!, T0, TZ);

beforeEach(() => void (process.env.AGENT_PLAN_LIMIT = '1'));
afterEach(() => void delete process.env.AGENT_PLAN_LIMIT);

test('L1: the 5-hour limit is told with the time it ends, in IST', () => {
  assert.equal(told(REFUSED), "My Claude plan's 5-hour limit is used up until 11:40 pm IST. I can't answer before that, so ask me again then. Your reminders still work.");
  assert.match(told({ ...REFUSED, resetsAt: at('2026-12-26T19:30:00Z') }), /until tomorrow 1:00 am IST\./);
});

test('L2: the weekly limit is told with its day', () => {
  for (const rateLimitType of ['seven_day', 'seven_day_opus']) assert.match(told({ ...REFUSED, rateLimitType, resetsAt: at('2026-12-29T03:30:00Z') }), /^My Claude plan's weekly limit is used up until tue 29 dec, 9:00 am IST\./);
});

test('L3: the time is never before the real end, and none is made up', () => {
  assert.match(told({ ...REFUSED, resetsAt: at('2026-12-26T18:10:01Z') }), /until 11:41 pm IST/);
  assert.match(told({ ...REFUSED, resetsAt: at('2026-12-26T18:10:00Z') * 1000 }), /until 11:40 pm IST/, 'milliseconds are read too');
  const unknown = "My Claude plan's 5-hour limit is used up, and I can't see when it ends. Ask me again in a while. Your reminders still work.";
  assert.equal(told({ ...REFUSED, resetsAt: undefined }), unknown);
  assert.equal(told({ ...REFUSED, resetsAt: at('2026-12-26T15:59:00Z') }), unknown, 'an end that has passed');
  assert.equal(told({ ...REFUSED, resetsAt: at('2027-03-01T00:00:00Z') }), unknown, 'an end too far off');
  assert.equal(told({ ...REFUSED, errorCode: 'credits_required' }), unknown, 'paid credits do not come back by waiting');
});

test('L4: only a refusal by the plan counts', () => {
  assert.equal(limitOf(out({ ...REFUSED, status: 'allowed' })), undefined);
  assert.equal(limitOf(out({ ...REFUSED, status: 'allowed_warning' })), undefined);
  assert.equal(limitOf(out(REFUSED, { ...REFUSED, status: 'allowed' })), undefined, 'the last news counts');
  assert.ok(limitOf(out({ ...REFUSED, status: 'allowed' }, REFUSED)));
  assert.equal(limitOf(out()), undefined, 'a busy server, with no news of the plan');
  assert.equal(limitOf(out(REFUSED), { ...RESULT, api_error_status: 500 }), undefined, 'failed for another reason');
  assert.equal(limitOf(`${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: news(REFUSED) }] } })}\n{"type":"rate_limit_event"\n${JSON.stringify(RESULT)}`), undefined, 'the words in a message, and a broken line');
});

test('L10: switched off, the error is the one of before', () => {
  delete process.env.AGENT_PLAN_LIMIT;
  const e = runError(MESSAGE, RESULT, out(REFUSED), T0);
  assert.equal(e instanceof PlanLimit, false);
  assert.equal(e.message, MESSAGE);
});

test('the log gets the limit\'s name and its end, and no text of Claude Code\'s', () => {
  const e = runError(MESSAGE, RESULT, out(REFUSED), T0) as PlanLimit;
  assert.equal(errText(e), `Error: ${MESSAGE}`);
  assert.equal(limitNote(e.limit), 'plan limit: five_hour, ends 2026-12-26T18:10:00.000Z');
  assert.equal(limitNote({ type: 'something he wrote' }), 'plan limit: not named, ends not known');
});

test('Claude Code is not left waiting for hours until the limit ends', () => {
  assert.equal('CLAUDE_CODE_RETRY_WATCHDOG' in claudeEnv({ CLAUDE_CODE_RETRY_WATCHDOG: '1' }), false);
  delete process.env.AGENT_PLAN_LIMIT;
  assert.equal(claudeEnv({ CLAUDE_CODE_RETRY_WATCHDOG: '1' }).CLAUDE_CODE_RETRY_WATCHDOG, '1', 'switched off: as before');
});

test('the brain with tools, and the one without, end in it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-limit-'));
  const script = join(dir, 'fake-claude.cjs');
  const ends = Math.floor(Date.now() / 1000) + 3600;
  writeFileSync(script, `process.stdin.resume().once('data', () => console.log(${JSON.stringify(out({ ...REFUSED, resetsAt: ends }))}));`);
  const brain = new AgentBrain(undefined, 'low', process.execPath, false, undefined, 'high', [script], 1);
  const isIt = (e: unknown): boolean => e instanceof PlanLimit && e.limit.ends?.getTime() === ends * 1000 && /kind plan limit/.test(e.message);
  try {
    await assert.rejects(brain.run([{ role: 'user', text: 'hi' }], { call: async () => 'ok' }), isIt);
    await assert.rejects(brain.reply([{ role: 'user', text: 'hi' }]), isIt);
  } finally {
    brain.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- in the chat ----------

const limited = (): Error => runError(MESSAGE, RESULT, out(REFUSED), T0);
const LINE = "My Claude plan's 5-hour limit is used up until 11:40 pm IST. I can't answer before that, so ask me again then. Your reminders still work.";

class LimitedHands implements HandsRunner {
  runs = 0;
  /** What is done before the refusal. */
  first: ((call: ToolCall) => Promise<unknown>) | undefined;
  refuse = true;
  async run(_history: ChatTurn[], opts: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
    this.runs++;
    await this.first?.(opts.call);
    if (this.refuse) throw limited();
    return { text: 'back again', model: 'fake', inputTokens: 1, outputTokens: 1 };
  }
}

async function paired(hands?: HandsRunner) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  const channel = new FakeChannel();
  const feel: Feel = { ...FEEL_ON, burstMs: 0, bubbleMs: 0 };
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, ...(hands ? { hands, feel } : {}) });
  const code = app.gate.newPairingCode();
  await app.enqueue(msg('1001', '/start'));
  await app.enqueue(msg('1001', code));
  const from = channel.sent.length;
  let id = 100;
  return { store, brain, say: (text: string) => app.enqueue({ ...msg('1001', text), messageId: String(++id) }), texts: () => channel.sent.slice(from).map((m) => m.text) };
}

test('L1, L5, L6: one line, one run, commands still work, and the next message after the end is answered', async () => {
  const hands = new LimitedHands();
  const k = await paired(hands);
  await k.say('hi');
  assert.deepEqual(k.texts(), [LINE]);
  assert.equal(hands.runs, 1);
  await k.say('/reminders');
  assert.equal(k.texts().length, 2);
  assert.notEqual(k.texts()[1], LINE);
  hands.refuse = false;
  await k.say('hello again');
  assert.equal(k.texts().at(-1), 'back again');
});

test('L7: what was done before the limit hit is told, then the limit', async () => {
  const hands = new LimitedHands();
  hands.first = (call) => call('set_reminder', { at: '2026-12-27T09:00', text: 'check the oven' });
  const k = await paired(hands);
  k.brain.script.push('[[REMIND {"at":"2026-12-27T09:00","text":"check the oven"}]]');
  await k.say('remind me to check the oven tomorrow at 9am');
  assert.equal(k.store.pendingJobs().length, 1);
  assert.equal(k.texts().at(-1), LINE);
  assert.match(k.texts().slice(0, -1).join('\n'), /check the oven/);
});

test('L10: switched off, the chat gets the lines of before, after two tries', async () => {
  delete process.env.AGENT_PLAN_LIMIT;
  const hands = new LimitedHands();
  const k = await paired(hands);
  await k.say('hi');
  assert.deepEqual(k.texts(), [TEXT.brainDown]);
  assert.equal(hands.runs, 2);
});

test('the brain without tools says the same, with no "trying again" before it', async () => {
  const k = await paired();
  let asked = 0;
  k.brain.reply = async () => {
    asked++;
    throw limited();
  };
  await k.say('hi');
  assert.deepEqual(k.texts(), [LINE]);
  assert.equal(asked, 1);
});

test('L8: an errand that the limit ends says so', async () => {
  const sent: string[] = [];
  const io: ErrandIO = {
    send: async (t) => void sent.push(t), photo: async () => 'p1', card: async () => 'm1', edit: async () => undefined,
    keep: () => undefined, status: () => undefined, statusEnd: async () => undefined, write: async () => 'x', audit: () => undefined, save: () => undefined,
  };
  const session = { currentAddress: async () => 'https://pay.test/', see: async () => undefined, end: async () => undefined, signIns: [], over: undefined } as never;
  await new Errand({ task: 'Pay the bill on pay.test', outside: false, io, runner: { run: async () => Promise.reject(limited()) }, browser: async () => session, tz: TZ, now: () => T0 }).start();
  assert.match(sent[0] ?? '', /^The errand stopped: my Claude plan's 5-hour limit is used up until 11:40 pm IST\.\nNothing was sent\./);
});
