import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, STOPPED_NOTE, TEXT } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON } from '../../src/feel.js';
import { STATUS } from '../../src/status-line.js';
import { listText } from '../../src/reminders.js';
import { ClaudeBrain } from '../../src/agent/brain.js';
import { ClaudeCodeBrain } from '../../src/agent/claude-code-brain.js';
import type { Brain, ChannelAdapter, OutboundMessage, WebReader } from '../../src/types.js';

// Real Claude. M2 part A (docs/feel/M2-part-a.md): burst reading, the "Searching..." line and
// /stop that names what it stopped, with the switches as the live bot has them (FEEL_ON).
// Only what the app decides is asserted, never the model's wording. Each runs 3 times in a row.
const RUNS = 3;
const TZ = 'Asia/Kolkata';
// Thu 10 Dec 2026, 3:00 pm IST, as in the other real-AI suites.
const T0 = new Date('2026-12-10T09:30:00Z');
const API = process.env.AGENT_BRAIN === 'api';

function realBrain(): Brain {
  const model = process.env.AGENT_MODEL || undefined;
  return API ? new ClaudeBrain(model) : new ClaudeCodeBrain(model);
}

class CaptureChannel implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  sent: OutboundMessage[] = [];
  edits: { messageId: string; text: string }[] = [];
  reactions: { messageId: string; emoji: string }[] = [];
  async start(): Promise<void> {}
  /** The id of a sent message is its place in `sent`, from 1. */
  async send(m: OutboundMessage): Promise<string> {
    this.sent.push(m);
    return String(this.sent.length);
  }
  async edit(_to: string, messageId: string, text: string): Promise<void> {
    this.edits.push({ messageId, text });
  }
  async react(_to: string, messageId: string, emoji: string): Promise<void> {
    this.reactions.push({ messageId, emoji });
  }
  stop(): void {}
  /** The chat as the owner sees it from message `from` on: each message with its latest edit applied. */
  screen(from = 0): string[] {
    return this.sent.map((m, i) => this.edits.findLast((e) => e.messageId === String(i + 1))?.text ?? m.text).slice(from);
  }
}

const WEATHER = 'Delhi weather now: 18 C, haze, humidity 60 percent, light wind. Source: example-weather.test';
const NEWS = 'Markets: Sensex closed Friday at 84,605, up 808 points. Nifty at 25,922. Source: example-markets.test';

/** The slow-reply notices are app text that may or may not show, depending on how fast the model is. */
const NOTICES: readonly string[] = [TEXT.working, TEXT.brainRetry];
const withoutNotices = (texts: string[]) => texts.filter((t) => !NOTICES.includes(t));

async function pairedApp(page = NEWS, readerDelayMs = 0) {
  const store = new Store(':memory:');
  const channel = new CaptureChannel();
  const reader: WebReader & { calls: number } = {
    calls: 0,
    async search(_q, signal) {
      reader.calls++;
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, readerDelayMs);
        signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new Error('stopped'));
        });
      });
      return { text: page };
    },
  };
  const app = new App(store, realBrain(), channel, () => T0, { timeZone: TZ, reader, feel: FEEL_ON, slowMs: 600_000 });
  let ids = 100;
  const send = (text: string) => app.enqueue({ channel: 'telegram', senderId: 'owner', text, at: T0, messageId: String(++ids) });
  /** Everything new the owner saw for one message, as it reads at the end (edits applied). */
  const say = async (text: string) => {
    const before = channel.sent.length;
    await send(text);
    await new Promise((r) => setImmediate(r));
    return channel.screen(before);
  };
  const code = app.gate.newPairingCode();
  await say('/start');
  await say(code);
  return { store, channel, say, send, reader, app };
}

const modelCalls = (store: Store) => store.auditRows().filter((r) => r.kind === 'model').length;

for (let run = 1; run <= RUNS; run++) {
  test(`FLOW-1 run ${run} (M2-1a, M2-1c): "hii" then "hi" inside the burst window gets one answer, not two`, async () => {
    const { send, store, channel } = await pairedApp();
    const before = channel.sent.length;
    const a = send('hii');
    const b = send('hi');
    await Promise.all([a, b]);
    const out = channel.screen(before);
    assert.equal(out.length, 1, `expected one reply to the two lines, got: ${out.join(' | ')}`);
    assert.ok(out[0]!.trim().length > 0);
    assert.ok(!out[0]!.includes('[['), `a directive leaked: ${out[0]}`);
    assert.equal(modelCalls(store), 1, 'the two lines were not one model call');
    const users = store.recentMessages(10).filter((t) => t.role === 'user');
    assert.deepEqual(users.map((t) => t.text), ['hii\nhi']);
    // Each line got its reaction, on its own message.
    // /start and the pairing code took ids 101 and 102, so the two lines are 103 and 104.
    const ids = channel.reactions.map((r) => r.messageId);
    assert.deepEqual(ids.slice(0, 2), ['103', '104']);
    // The answer's own emoji, when the model writes one, goes on the last line only.
    assert.ok(ids.length <= 3 && ids.slice(2).every((id) => id === '104'), JSON.stringify(channel.reactions));
  });

  test(`FLOW-2 run ${run} (M2-1e): a command sent right after a line is answered in order and neither is lost`, async () => {
    const { send, channel } = await pairedApp();
    const before = channel.sent.length;
    const a = send('hii');
    const b = send('/reminders');
    await Promise.all([a, b]);
    const out = channel.screen(before);
    assert.equal(out.length, 2, out.join(' | '));
    assert.notEqual(out[0], listText([], TZ), 'the command was answered before the line sent ahead of it');
    assert.equal(out[1], listText([], TZ));
  });

  test(`FLOW-3 run ${run} (M2-3a, M2-3b): a weather question shows "Searching the web..." and the answer arrives in that same message`, async () => {
    const { send, store, channel, reader } = await pairedApp(WEATHER);
    const before = channel.sent.length;
    await send('search the web: what is the weather in Delhi right now?');
    assert.equal(reader.calls, 1, 'the web lookup did not run');
    // The only new message besides a slow-reply notice is the status line; the answer is an edit of it.
    const fresh = channel.sent.slice(before).map((m) => m.text);
    assert.deepEqual(withoutNotices(fresh), [STATUS.web], `new messages: ${fresh.join(' | ')}`);
    const statusId = String(before + 1 + fresh.indexOf(STATUS.web));
    const edits = channel.edits.filter((e) => e.messageId === statusId);
    assert.equal(edits.length, 1, `expected one edit of the status line, got ${JSON.stringify(channel.edits)}`);
    const answer = edits[0]!.text;
    assert.ok(answer.trim().length > 0 && answer !== STATUS.web);
    assert.ok(!answer.includes('[[') && !/<\/?web>/.test(answer), `directive or tag text leaked: ${answer}`);
    // The chat the model reads next time holds the answer as shown, and never the status line.
    const chat = store.recentMessages(10);
    assert.equal(chat.at(-1)?.text, answer);
    assert.ok(!chat.some((t) => t.text === STATUS.web));
  });

  test(`FLOW-4 run ${run} (M2-3l, M2-4a): /stop during a slow search names the request and the status line becomes "Stopped."`, async () => {
    const { say, send, store, reader, channel } = await pairedApp(NEWS, 15_000);
    const before = channel.sent.length;
    const running = send("search the web for today's business news");
    // Long enough for the burst window and for the model to ask for the search, which then hangs until /stop.
    for (let i = 0; i < 120 && reader.calls === 0; i++) await new Promise((r) => setTimeout(r, 500));
    assert.equal(reader.calls, 1, 'the search never started');
    const stop = await say('/stop');
    await running;
    assert.deepEqual(stop, ["Stopped: search the web for today's business news."]);
    assert.deepEqual(withoutNotices(channel.screen(before)), ['Stopped.', "Stopped: search the web for today's business news."]);
    assert.ok(store.recentMessages(10).some((t) => t.text === STOPPED_NOTE));
    // The stopped search stays stopped: the next "hi" is one short reply and no new lookup.
    const hi = await say('hi');
    assert.equal(hi.length, 1, `more than one reply to "hi": ${hi.join(' | ')}`);
    assert.equal(reader.calls, 1, 'the stopped search ran again');
    assert.ok(!hi.includes(STATUS.web));
  });

  test(`FLOW-5 run ${run} (M2-1b): with every switch on, messages sent one after another each get their own reply`, async () => {
    const { say } = await pairedApp();
    for (const t of ['hello', 'what is 7 times 8', 'ki haal chaal?']) {
      const out = await say(t);
      assert.ok(out.length >= 1 && out[0]!.trim().length > 0, `no reply to "${t}"`);
      assert.ok(!out.join('\n').includes('[['), out.join(' | '));
    }
  });
}
