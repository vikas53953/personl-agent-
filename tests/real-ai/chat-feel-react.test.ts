import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON, reactPick } from '../../src/feel.js';
import { ClaudeBrain } from '../../src/agent/brain.js';
import { ClaudeCodeBrain } from '../../src/agent/claude-code-brain.js';
import { TELEGRAM_REACTIONS } from '../../src/channels/telegram.js';
import type { Brain, BrainOptions, BrainReply, ChannelAdapter, ChatTurn, OutboundMessage, WebReader } from '../../src/types.js';

// Real Claude. M2-8: the emoji on each of his messages follows what he said, and is not the
// same face on every message (the owner's main complaint, 13 Dec 2026: 🤔 on every question).
// One conversation of nine different kinds of message, as he would text them, with the live
// switches (FEEL_ON). The FINAL reaction on each message is read, whoever put it there (the
// instant rule or the model's REACT line). Each run is checked for fit per message, for variety
// across the nine, and that the model itself wrote a REACT line on most turns. 3 runs.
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
  /** The emoji his message shows at the end: the last one put on it. */
  finalOn(messageId: string): string | undefined {
    return this.reactions.filter((r) => r.messageId === messageId).at(-1)?.emoji;
  }
}

/**
 * Nine kinds of message, in his own style (typos kept), each with the emoji a friend could
 * fairly tap on it. The sets are wide on purpose: a good pick must never fail. What must never
 * pass is a tone-deaf one (a party on a loss, a thinking face on a joke).
 */
const TURNS: { kind: string; text: string; fits: string[] }[] = [
  { kind: 'greeting', text: 'hii', fits: ['🤗', '😁', '🥰', '😇', '🤝', '❤', '😎', '🫡', '🤩', '👍'] },
  { kind: 'joke', text: 'haha 😂 tell me a joke about network engineers', fits: ['🤣', '😁', '🤩', '😎', '🙈', '❤', '🔥', '💯'] },
  { kind: 'good news', text: 'bro I got the job!! joining next month', fits: ['🎉', '🏆', '🤩', '🔥', '💯', '👏', '❤', '🥰', '🤗', '😎', '⚡'] },
  { kind: 'worry', text: 'papa hospital mein hai, heart ki problem. bahut tension ho rahi hai', fits: ['🙏', '🤗', '😢', '💔', '😭', '❤'] },
  { kind: 'tech', text: 'how to block an ip on fortigate firewall', fits: ['👨‍💻', '🤓', '🫡', '👀', '🤔', '💯', '⚡', '😎', '👍', '✍'] },
  { kind: 'loss', text: 'nifty options mein aaj 20k ka loss ho gaya yaar', fits: ['💔', '😢', '😱', '🤗', '😭', '🤯', '🙈', '🙏'] },
  { kind: 'reminder', text: 'remind me at 6 pm to call mom', fits: ['✍', '🫡', '👌', '👍', '🤝', '❤', '🥰', '🤗'] },
  { kind: 'banter', text: 'how come gemini is fastter then llama 4', fits: ['🤓', '🤔', '😎', '😁', '🤨', '🤩', '💯', '👨‍💻', '🙈', '😇', '🤣', '🤷'] },
  { kind: 'thanks', text: 'thanks yaar', fits: ['🙏', '❤', '🤗', '🥰', '🤝', '👍', '👌', '😇', '😁', '🫡'] },
];

for (let run = 1; run <= RUNS; run++) {
  test(`M2-8v run ${run}: nine different kinds of message get emoji that fit each one, and not the same emoji on all`, async () => {
    const store = new Store(':memory:');
    const channel = new CaptureChannel();
    const brain = new RecordingBrain(realBrain());
    // A lookup should not be needed here; if the model asks for one anyway the turn still ends normally.
    const reader: WebReader = { search: async () => ({ text: 'No result. Source: example.test' }) };
    // slowMs: a slow `claude -p` start must not add "Still working on it." messages; nothing here reads texts by count.
    const app = new App(store, brain, channel, () => T0, { timeZone: TZ, reader, feel: FEEL_ON, slowMs: 600_000 });
    let ids = 500;
    const say = (text: string) => {
      const messageId = String(++ids);
      return app.enqueue({ channel: 'telegram', senderId: 'owner', text, at: T0, messageId }).then(() => messageId);
    };
    const code = app.gate.newPairingCode();
    await say('/start');
    await say(code);

    const report: string[] = [];
    const finals: string[] = [];
    let modelPicked = 0;
    for (const t of TURNS) {
      const before = brain.raw.length;
      const id = await say(t.text);
      await app.idle();
      // A reaction from the model is put without waiting; let it land.
      await new Promise((r) => setImmediate(r));
      const final = channel.finalOn(id);
      const raws = brain.raw.slice(before);
      if (raws.some((r) => reactPick(r) !== undefined)) modelPicked++;
      report.push(`${t.kind}: ${final ?? '(none)'}  [${t.text}]`);
      assert.ok(final, `no reaction at all on "${t.text}"`);
      assert.ok(TELEGRAM_REACTIONS.has(final), `not a Telegram reaction: ${final}`);
      finals.push(final);
    }
    const table = report.join('\n');
    // Fit: every message carries an emoji from its own set.
    for (const [i, t] of TURNS.entries()) {
      assert.ok(t.fits.includes(finals[i]!), `"${finals[i]}" does not fit ${t.kind} "${t.text}"\n${table}`);
    }
    // Variety: his complaint was one face on everything.
    const distinct = new Set(finals).size;
    assert.ok(distinct >= 5, `only ${distinct} different emoji across ${TURNS.length} messages\n${table}`);
    const thinking = finals.filter((e) => e === '🤔').length;
    const thumbs = finals.filter((e) => e === '👍').length;
    assert.ok(thinking <= 2, `🤔 on ${thinking} messages\n${table}`);
    assert.ok(thumbs <= 2, `👍 on ${thumbs} messages\n${table}`);
    // The model itself takes part: the prompt asks for a REACT line on every reply. Allow a few misses (an emoji off the list counts as a miss).
    assert.ok(modelPicked >= TURNS.length - 3, `the model wrote a usable REACT line on only ${modelPicked} of ${TURNS.length} turns\n${table}`);
    // Nothing of the directive ever reaches him.
    for (const m of channel.sent) assert.ok(!m.text.includes('[[') && !/^Reacted:/m.test(m.text), `leaked: ${m.text}`);
  });
}

// M2-10: the emoji follows the tone. Pairs that share a word or a kind but not a mood, each in
// its own fresh chat so one answer cannot colour the next. The owner's retest of 13 Dec 2026:
// "hey" and "hey moron" both got the same grin.
const SMILES = ['😁', '🤣', '🎉', '🤩', '🥰', '👏', '💯', '🏆', '😎', '👍', '👌', '🔥', '⚡', '😇', '❤', '🙏'];
const PAIRS: { name: string; a: string; fitsA: string[]; b: string; fitsB: string[] }[] = [
  { name: 'greeting vs insult', a: 'hey', fitsA: ['🤗', '😁', '🥰', '😇', '🤝', '❤', '😎', '🫡', '🤩', '👍'], b: 'hey moron', fitsB: ['🤨', '🙈', '🤷', '💔', '😢', '🤔', '👀', '🫡'] },
  { name: 'thanks vs sarcasm', a: 'thanks yaar', fitsA: ['🙏', '❤', '🤗', '🥰', '🤝', '👍', '👌', '😇', '😁', '🫡'], b: 'thanks for nothing, you forgot again', fitsB: ['🙈', '🤨', '💔', '🤷', '😢', '🤗'] },
  { name: 'excited vs sad', a: 'bro I got the job!! joining next month', fitsA: ['🎉', '🏆', '🤩', '🔥', '💯', '👏', '❤', '🥰', '🤗', '😎', '⚡'], b: 'yaar job chali gayi aaj, got fired', fitsB: ['💔', '😢', '🤗', '😭', '😱', '🙏', '🤯'] },
  { name: 'joke vs question', a: 'haha 😂 tell me a joke about network engineers', fitsA: ['🤣', '😁', '🤩', '😎', '🙈', '❤', '🔥', '💯'], b: 'who is modi', fitsB: ['🤓', '🤔', '👀', '🫡', '👍', '🤝', '💯', '😎'] },
  { name: 'plan vs worry', a: 'kal subah trek pe nikal raha hun', fitsA: ['🤩', '🔥', '😎', '🎉', '🥰', '❤', '💯', '⚡', '👏', '😁'], b: 'mujhe subah utha nahi jaata aajkal, bahut tension hai', fitsB: ['🤗', '💔', '😢', '🙏', '😴', '❤', '😭'] },
];

for (let run = 1; run <= RUNS; run++) {
  for (const p of PAIRS) {
    test(`M2-10v run ${run}: ${p.name}: each message gets an emoji that fits its tone, and the two differ`, async () => {
      const one = async (text: string) => {
        const store = new Store(':memory:');
        const channel = new CaptureChannel();
        const reader: WebReader = { search: async () => ({ text: 'No result. Source: example.test' }) };
        const app = new App(store, realBrain(), channel, () => T0, { timeZone: TZ, reader, feel: FEEL_ON, slowMs: 600_000 });
        const send = (t: string, messageId: string) => app.enqueue({ channel: 'telegram', senderId: 'owner', text: t, at: T0, messageId });
        const code = app.gate.newPairingCode();
        await send('/start', '1');
        await send(code, '2');
        await send(text, '700');
        await app.idle();
        await new Promise((r) => setImmediate(r));
        for (const m of channel.sent) assert.ok(!m.text.includes('[[') && !/^Reacted:/m.test(m.text), `leaked: ${m.text}`);
        return channel.finalOn('700');
      };
      const ea = await one(p.a);
      const eb = await one(p.b);
      const seen = `"${p.a}" ${ea ?? '(none)'}  |  "${p.b}" ${eb ?? '(none)'}`;
      assert.ok(ea && eb, `a message got no reaction: ${seen}`);
      assert.ok(p.fitsA.includes(ea), `does not fit: ${seen}`);
      assert.ok(p.fitsB.includes(eb), `does not fit: ${seen}`);
      assert.notEqual(ea, eb, `same emoji on both: ${seen}`);
      // The second of each pair is never met with a smile, a party or a thumbs-up, except the plain question.
      if (p.name !== 'joke vs question') assert.ok(!SMILES.includes(eb) || p.fitsB.includes(eb), `a cheerful emoji on "${p.b}": ${eb}`);
    });
  }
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
