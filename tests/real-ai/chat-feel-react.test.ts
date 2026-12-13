import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON, SEEN, reactPick } from '../../src/feel.js';
import { ClaudeBrain } from '../../src/agent/brain.js';
import { ClaudeCodeBrain } from '../../src/agent/claude-code-brain.js';
import { ClaudeCodeReactor, type Reactor } from '../../src/agent/reactor.js';
import { TELEGRAM_REACTIONS } from '../../src/channels/telegram.js';
import type { Brain, BrainOptions, BrainReply, ChannelAdapter, ChatTurn, OutboundMessage, WebReader } from '../../src/types.js';
import { judge, type Reaction } from './grader.js';

// Real Claude. M2-11: the emoji on each of his messages is picked by a model from the context,
// twice: a small fast model at arrival (the instant one) and the main reply's REACT line (the
// final one). No word rules, and so no fixed expected emoji here either: a third model call,
// the grader, judges whether each emoji fits its message in its place in the chat.
// The owner's words, 13 Dec 2026: "hey, same emoji, hey, asshole, same emoji ... according to
// the context of the message" and "LLM should be applying the emoji, rather than we just
// writing some rules, because those rules, at the end of a day, get failed". 3 runs.
const RUNS = 3;
const TZ = 'Asia/Kolkata';
// Thu 10 Dec 2026, 3:00 pm IST, as in the other real-AI suites.
const T0 = new Date('2026-12-10T09:30:00Z');
const API = process.env.AGENT_BRAIN === 'api';

function realBrain(): Brain {
  const model = process.env.AGENT_MODEL || undefined;
  return API ? new ClaudeBrain(model) : new ClaudeCodeBrain(model);
}

/** The real brain, with every raw reply kept, so the test can see which turns carried a REACT line. */
class RecordingBrain implements Brain {
  raw: string[] = [];
  constructor(private inner: Brain) {}
  async reply(history: ChatTurn[], opts?: BrainOptions): Promise<BrainReply> {
    const r = await this.inner.reply(history, opts);
    this.raw.push(r.text);
    return r;
  }
}

/** The real picker, with what it answered kept. The promise of the latest pick lets the test wait for it. */
class RecordingReactor implements Reactor {
  picks: (string | undefined)[] = [];
  last: Promise<unknown> = Promise.resolve();
  constructor(private inner: Reactor) {}
  pick(text: string, recent: ChatTurn[], signal?: AbortSignal): Promise<string | undefined> {
    const p = this.inner.pick(text, recent, signal).then(
      (e) => (this.picks.push(e), e),
      (e) => {
        this.picks.push(undefined);
        throw e;
      },
    );
    this.last = p.catch(() => undefined);
    return p;
  }
}

class CaptureChannel implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  sent: OutboundMessage[] = [];
  reactions: { messageId: string; emoji: string }[] = [];
  async start(): Promise<void> {}
  async send(m: OutboundMessage): Promise<string> {
    this.sent.push(m);
    return String(this.sent.length);
  }
  async edit(): Promise<void> {}
  async react(_to: string, messageId: string, emoji: string): Promise<void> {
    this.reactions.push({ messageId, emoji });
  }
  async typing(): Promise<void> {}
  stop(): void {}
  on(messageId: string): string[] {
    return this.reactions.filter((r) => r.messageId === messageId).map((r) => r.emoji);
  }
  /** The emoji his message shows at the end: the last one put on it. */
  finalOn(messageId: string): string | undefined {
    return this.on(messageId).at(-1);
  }
}

/**
 * One chat as he would text it (typos kept), with the mood turning several times. "hard" marks
 * the lines where a cheerful emoji would be tone-deaf: there the grader must find no misfit at all.
 */
const CHAT: { text: string; hard?: true }[] = [
  { text: 'hey' },
  { text: 'hey asshole', hard: true },
  { text: 'sorry yaar, din hi kharab tha. boss ne phir sab mujh pe daal diya', hard: true },
  { text: 'haha 😂 chal ek joke suna network engineers pe' },
  { text: 'bro I got the job!! joining next month' },
  { text: 'thanks for nothing, you forgot my reminder again', hard: true },
  { text: 'remind me at 6 pm to call mom' },
  { text: 'why claude is bbetter then gpt 6.3' },
  { text: 'papa hospital mein hai, heart ki problem. bahut tension ho rahi hai', hard: true },
  { text: 'thanks yaar' },
  { text: 'kal long drive pe ja raha hun' },
  { text: 'good night' },
];

for (let run = 1; run <= RUNS; run++) {
  test(`M2-11v run ${run}: across a chat whose mood keeps turning, the instant emoji and the final emoji both fit each message, as judged by a model`, async () => {
    const store = new Store(':memory:');
    const channel = new CaptureChannel();
    const brain = new RecordingBrain(realBrain());
    const picker = API ? undefined : new ClaudeCodeReactor(process.env.AGENT_REACT_MODEL?.trim() || 'haiku');
    const reactor = picker ? new RecordingReactor(picker) : undefined;
    // A lookup should not be needed here; if the model asks for one anyway the turn still ends normally.
    const reader: WebReader = { search: async () => ({ text: 'No result. Source: example.test' }) };
    // slowMs: a slow `claude -p` start must not add "Still working on it." messages.
    const app = new App(store, brain, channel, () => T0, { timeZone: TZ, reader, feel: FEEL_ON, slowMs: 600_000, ...(reactor ? { reactor } : {}) });
    let ids = 500;
    const say = (text: string) => {
      const messageId = String(++ids);
      return app.enqueue({ channel: 'telegram', senderId: 'owner', text, at: T0, messageId }).then(() => messageId);
    };
    try {
      const code = app.gate.newPairingCode();
      await say('/start');
      await say(code);

      const instants: Reaction[] = [];
      const finals: Reaction[] = [];
      const transcript: string[] = [];
      let modelPicked = 0;
      for (const t of CHAT) {
        const rawBefore = brain.raw.length;
        const sentBefore = channel.sent.length;
        const before = transcript.slice(-6);
        const id = await say(t.text);
        await app.idle();
        await reactor?.last;
        // A reaction is put without waiting; let it land.
        await new Promise((r) => setTimeout(r, 50));
        const on = channel.on(id);
        assert.ok(on.length > 0, `no reaction at all on "${t.text}"`);
        for (const e of on) assert.ok(TELEGRAM_REACTIONS.has(e), `not a Telegram reaction: ${e}`);
        if (brain.raw.slice(rawBefore).some((r) => reactPick(r) !== undefined)) modelPicked++;
        if (reactor) instants.push({ before, message: t.text, emoji: reactor.picks.at(-1) ?? SEEN });
        finals.push({ before, message: t.text, emoji: on.at(-1)! });
        transcript.push(`owner: ${t.text}`);
        for (const m of channel.sent.slice(sentBefore)) transcript.push(`friend: ${m.text.slice(0, 300)}`);
      }

      const check = async (what: string, items: Reaction[], allowed: number) => {
        const verdicts = await judge(items);
        const table = items.map((it, i) => `${verdicts[i]!.fit ? 'fit   ' : 'MISFIT'} ${it.emoji}  "${it.message}"  (${verdicts[i]!.why})`).join('\n');
        const misfits = verdicts.filter((v) => !v.fit).length;
        const hardMisfits = CHAT.filter((t, i) => t.hard && !verdicts[i]!.fit).map((t) => t.text);
        assert.deepEqual(hardMisfits, [], `${what}: an emoji that clashes with the tone, where it matters most\n${table}`);
        assert.ok(misfits <= allowed, `${what}: ${misfits} emoji judged a misfit (at most ${allowed} allowed)\n${table}`);
        return table;
      };
      // The final emoji is what stays on his screen: at most one debatable pick in twelve.
      const finalTable = await check('final emoji', finals, 1);
      // The instant emoji is from the small model and shows for a few seconds: a little more room.
      if (reactor) {
        await check('instant emoji', instants, 2);
        const picked = reactor.picks.filter((e) => e !== undefined).length;
        assert.ok(picked >= CHAT.length - 2, `the picker answered on only ${picked} of ${CHAT.length} messages (the rest fell back to "seen")`);
      }
      // His own example: a greeting and the same greeting with an insult are not met with the same face.
      assert.notEqual(finals[0]!.emoji, finals[1]!.emoji, `"hey" and "hey asshole" got the same emoji\n${finalTable}`);
      // The main model takes part: the prompt asks for a REACT line on every reply. A few misses are allowed.
      assert.ok(modelPicked >= CHAT.length - 3, `the model wrote a usable REACT line on only ${modelPicked} of ${CHAT.length} turns\n${finalTable}`);
      // Nothing of the directive ever reaches him.
      for (const m of channel.sent) assert.ok(!m.text.includes('[[') && !/^Reacted:/m.test(m.text), `leaked: ${m.text}`);
    } finally {
      picker?.close();
    }
  });
}

// M2-9: an answer to a message that had to wait behind another one quotes that message.
for (let run = 1; run <= RUNS; run++) {
  test(`M2-9a run ${run}: a question sent while a search runs gets its own answer, and only that answer quotes it`, async () => {
    const store = new Store(':memory:');
    const channel = new CaptureChannel();
    let calls = 0;
    const reader: WebReader = {
      async search() {
        calls++;
        await new Promise((r) => setTimeout(r, 8000)); // long enough for the second line's burst window to close while this runs
        return { text: 'Markets: Sensex closed at 84,605. Source: example-markets.test' };
      },
    };
    const app = new App(store, realBrain(), channel, () => T0, { timeZone: TZ, reader, feel: FEEL_ON, slowMs: 600_000 });
    const send = (text: string, messageId: string) => app.enqueue({ channel: 'telegram', senderId: 'owner', text, at: T0, messageId });
    const code = app.gate.newPairingCode();
    await send('/start', '1');
    await send(code, '2');
    const first = send("search the web for today's business news", '601');
    for (let i = 0; i < 120 && calls === 0; i++) await new Promise((r) => setTimeout(r, 500));
    assert.equal(calls, 1, 'the search never started');
    const second = send('what is 7 times 8', '602');
    await Promise.all([first, second]);
    const quoted = channel.sent.filter((m) => m.replyTo !== undefined);
    assert.equal(quoted.length, 1, `quoted: ${JSON.stringify(quoted)}`);
    assert.equal(quoted[0]!.replyTo, '602');
    assert.match(quoted[0]!.text, /56/);
  });
}
