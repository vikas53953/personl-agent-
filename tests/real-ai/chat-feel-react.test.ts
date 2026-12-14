import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON, reactPick } from '../../src/feel.js';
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
// What fails and what does not (tests/real-ai/grader.ts holds the full standard):
// - CLASH, the hard fail: a happy, amused, cool, approving or celebrating emoji on bad news,
//   grief, a bad day, a complaint about the friend, or an insult with no joke in it. None is
//   allowed on the lines marked "hard" below, which are exactly those kinds of message.
// - ODD: an emoji with no real link to the message. A few are tolerated.
// - A difference of taste is a FIT and never fails: many emoji fit one message.
// A message with no instant emoji (the picker was too slow) is not judged for fit: there is
// nothing on his screen to judge. How often the picker answers in time is checked on its own.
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

/** The real picker, with what it answered for each message kept. The promise of the latest pick lets the test wait for it. */
class RecordingReactor implements Reactor {
  picks = new Map<string, string | undefined>();
  last: Promise<unknown> = Promise.resolve();
  constructor(private inner: Reactor) {}
  pick(text: string, recent: ChatTurn[], signal?: AbortSignal): Promise<string | undefined> {
    const p = this.inner.pick(text, recent, signal).then(
      (e) => (this.picks.set(text, e), e),
      (e) => {
        this.picks.set(text, undefined);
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
 * the insult, the bad day, the complaint and the bad news: there a cheerful emoji is tone-deaf,
 * and the grader must find no clash at all.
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
    // Warm, as the live bot runs it (src/main.ts): the next picker process is started ahead of time.
    // Without that every pick pays a full Claude Code start, which alone can pass the picker's time limit.
    // With one reaction per message (M6, FEEL_ON.oneReaction) the live bot runs no picker, so none is tested here.
    const picker = API || FEEL_ON.oneReaction ? undefined : new ClaudeCodeReactor(process.env.AGENT_REACT_MODEL?.trim() || 'haiku', undefined, true);
    picker?.warmUp();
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

      type Judged = Reaction & { hard: boolean };
      const instants: Judged[] = [];
      const finals: Judged[] = [];
      const finalOf: (string | undefined)[] = [];
      const transcript: string[] = [];
      let modelPicked = 0;
      for (const t of CHAT) {
        const rawBefore = brain.raw.length;
        const sentBefore = channel.sent.length;
        // The grader sees at least as far back as the picker does (6 stored lines, a whole reply being one line).
        const before = transcript.slice(-12);
        const id = await say(t.text);
        await app.idle();
        await reactor?.last;
        // A reaction is put without waiting; let it land.
        await new Promise((r) => setTimeout(r, 50));
        const on = channel.on(id);
        for (const e of on) assert.ok(TELEGRAM_REACTIONS.has(e), `not a Telegram reaction: ${e}`);
        if (brain.raw.slice(rawBefore).some((r) => reactPick(r) !== undefined)) modelPicked++;
        const hard = t.hard === true;
        // Only an emoji that was really put is judged. No pick in time means no instant emoji at all.
        const instant = reactor?.picks.get(t.text);
        if (instant) instants.push({ before, message: t.text, emoji: instant, hard });
        // Without a picker (API brain) the app puts its neutral "seen" at once; the answer's emoji replaces it.
        finalOf.push(on.at(-1));
        if (on.length > 0) finals.push({ before, message: t.text, emoji: on.at(-1)!, hard });
        transcript.push(`owner: ${t.text}`);
        for (const m of channel.sent.slice(sentBefore)) transcript.push(`friend: ${m.text.slice(0, 300)}`);
      }

      const check = async (what: string, items: Judged[], oddAllowed: number) => {
        const verdicts = await judge(items);
        const table = items.map((it, i) => `${verdicts[i]!.grade.toUpperCase().padEnd(5)} ${it.emoji}  "${it.message}"  (${verdicts[i]!.why})`).join('\n');
        // The hard fail: tone-deaf where it matters most (the insult, the bad day, the complaint, the bad news).
        const hardClashes = items.filter((it, i) => it.hard && verdicts[i]!.grade === 'clash').map((it) => `${it.emoji} on "${it.message}"`);
        assert.deepEqual(hardClashes, [], `${what}: a cheerful or mocking emoji on an insult, a bad day, a complaint or bad news\n${table}`);
        // Everywhere else a clash or an emoji with no link to the message is a miss; a few are tolerated, since the grader is a model too.
        const misses = verdicts.filter((v) => v.grade !== 'fit').length;
        assert.ok(misses <= oddAllowed, `${what}: ${misses} emoji judged a clash or out of place (at most ${oddAllowed} allowed; a difference of taste is not counted)\n${table}`);
        return table;
      };
      // The main model takes part: the prompt asks for a REACT line on every reply. A few misses are allowed.
      assert.ok(modelPicked >= CHAT.length - 3, `the model wrote a usable REACT line on only ${modelPicked} of ${CHAT.length} turns`);
      assert.ok(finals.length >= CHAT.length - 3, `only ${finals.length} of ${CHAT.length} messages ended with a reaction on them`);
      // The final emoji is what stays on his screen: at most one debatable pick in twelve.
      const finalTable = await check('final emoji', finals, 1);
      // The instant emoji is from the small model and shows for a few seconds: a little more room.
      if (reactor) {
        await check('instant emoji', instants, 2);
        // Speed, apart from fit: a pick that misses its time limit puts nothing. Most picks should make it.
        assert.ok(instants.length >= CHAT.length - 4, `the picker answered in time on only ${instants.length} of ${CHAT.length} messages (the rest got no instant emoji)`);
      }
      // His own example: a greeting and the same greeting with an insult are not met with the same face.
      if (finalOf[0] !== undefined || finalOf[1] !== undefined) assert.notEqual(finalOf[0], finalOf[1], `"hey" and "hey asshole" got the same emoji\n${finalTable}`);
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
    const first = send("search the web for today's Indian business news", '601');
    for (let i = 0; i < 120 && calls === 0; i++) await new Promise((r) => setTimeout(r, 500));
    assert.equal(calls, 1, 'the search never started');
    const second = send('what is 7 times 8', '602');
    await Promise.all([first, second]);
    const quoted = channel.sent.filter((m) => m.replyTo !== undefined);
    // With web answers in bubbles (M6) a later bubble of the search answer lands under his newer line, so it quotes
    // the search request (M2-9, overtaken). The waiting question is quoted once, by its own answer.
    const own = quoted.filter((m) => m.replyTo === '602');
    assert.equal(own.length, 1, `quoted: ${JSON.stringify(quoted)}`);
    assert.match(own[0]!.text, /56/);
    const others = quoted.filter((m) => m.replyTo !== '602');
    assert.ok(others.length <= 1 && others.every((m) => m.replyTo === '601' && !/\b56\b/.test(m.text)), `quoted: ${JSON.stringify(quoted)}`);
  });
}
