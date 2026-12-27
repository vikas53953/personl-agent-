import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, TEXT } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Friend } from '../../src/followups.js';
import { FEEL_ON } from '../../src/feel.js';
import { ClaudeBrain } from '../../src/agent/brain.js';
import { ClaudeCodeBrain } from '../../src/agent/claude-code-brain.js';
import { judge, judgeFeel, type FeelFault } from './grader.js';
import type { Brain, ChannelAdapter, OutboundMessage, WebReader } from '../../src/types.js';

// Real Claude. The faults of the owner's own test of 14 Dec 2026 (docs/feel/M6-chat-feel-14dec.md),
// played again with made-up lines of the same kind. Nothing here expects fixed words or a fixed emoji: a model reads
// each chat and says whether the faults of that test are in it (tests/real-ai/grader.ts).
// The hard checks (nothing quoted that he never wrote, one emoji per message, no fixed wait
// line) come first, so a matter of taste never hides them. Each runs 3 times.
const RUNS = 3;
const TZ = 'Asia/Kolkata';
// Mon 14 Dec 2026, 9:31 am IST: a morning chat.
const T0 = new Date('2026-12-14T04:01:00Z');
const API = process.env.AGENT_BRAIN === 'api';
const MIN = 60_000;

const TREK_SAID = 'kal subah trek pe nikal raha hun';
const WIRE = 'https://tech.yahoo.com/computing/articles/microsoft-flags-outage-azure-services-005053196.html';
const BLOG = 'https://www.nacionale.com/en/articles/is-microsoft-azure-down-storage-outage-december-13-what-is-affected';
const AZURE = `Azure had a large storage outage that began around 17:30 UTC on 13 Dec 2026; Microsoft said recovery would take at least 3 hours and gave no root cause.
Facts:
- Storage outage began about 17:30 UTC | as of 13 Dec 2026 | ${WIRE}
- Microsoft's early estimate: at least 3 hours to full recovery | as of 13 Dec 2026 | ${WIRE}
- No root cause published, no sign of an attack | as of 13 Dec 2026 | ${BLOG}
Sources: Yahoo Tech (${WIRE}), Nacionale (${BLOG})`;

function realBrain(): Brain {
  const model = process.env.AGENT_MODEL || undefined;
  return API ? new ClaudeBrain(model) : new ClaudeCodeBrain(model);
}

class CaptureChannel implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  sent: OutboundMessage[] = [];
  reactions: { messageId: string; emoji: string }[] = [];
  typings = 0;
  async start(): Promise<void> {}
  async send(m: OutboundMessage): Promise<string> {
    this.sent.push({ ...m });
    return String(this.sent.length);
  }
  /** As on Telegram: the "Searching..." line is rewritten into the first bubble of the answer. */
  async edit(_to: string, messageId: string, text: string): Promise<void> {
    const m = this.sent[Number(messageId) - 1];
    if (m) m.text = text;
  }
  async typing(): Promise<void> {
    this.typings++;
  }
  async react(_to: string, messageId: string, emoji: string): Promise<void> {
    this.reactions.push({ messageId, emoji });
  }
  stop(): void {}
}

/** The bot as it runs live, with a chat and a memory of the evening before (all made up). */
async function liveApp(reader?: WebReader, o: { trekInChat?: boolean } = {}) {
  const store = new Store(':memory:');
  const channel = new CaptureChannel();
  const brain = realBrain();
  const friend = new Friend(store, TZ, () => T0, brain);
  // As live (FEEL_ON), without the waits between messages. slowMs is short on purpose: with quietWait no fixed line may go out however slow the model is.
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, slowMs: 1000, feel: { ...FEEL_ON, burstMs: 0, bubbleMs: 0 }, friend, ...(reader ? { reader } : {}) });
  let id = 700;
  const chat: string[] = [];
  const owner: string[] = [];
  const mine: string[] = [];
  const say = async (text: string) => {
    const before = channel.sent.length;
    const messageId = String(++id);
    await app.enqueue({ channel: 'telegram', senderId: 'owner', text, at: T0, messageId });
    await app.idle();
    const parts = channel.sent.slice(before).map((m) => m.text);
    if (!text.startsWith('/') && !/^\d{6}$/.test(text)) {
      chat.push(`owner: ${text}`, ...parts.map((p) => `jigri: ${p.replace(/\n/g, ' / ')}`));
      owner.push(text);
      mine.push(...parts);
    }
    return { parts, text: parts.join('\n'), messageId };
  };
  const code = app.gate.newPairingCode();
  await say('/start');
  await say(code);
  const past = (role: 'user' | 'assistant', text: string, minAgo: number) => store.addMessage('telegram', { role, text }, new Date(T0.getTime() - minAgo * MIN));
  // What he wrote the evening before, and what the bot had kept. The one about his mornings has no message of his beside it.
  const yesterday = new Date(T0.getTime() - 12 * 60 * MIN);
  if (o.trekInChat !== false) {
    past('user', TREK_SAID, 12 * 60);
    past('assistant', 'are waah, mazaa aayega. kis taraf jaa rahe ho?', 12 * 60);
  }
  // The trek had left a follow-up planned for the evening.
  store.addFollowup(new Date(T0.getTime() + 9 * 60 * MIN), 'trek kaisa raha?', yesterday);
  store.addFact('Going on a mountain trek on 14 Dec.', yesterday, TREK_SAID);
  store.addFact('Has trouble waking up early lately.', yesterday);
  past('assistant', 'Good morning. Reminders today: 9:00 am paudhon ko paani dena hai.', 47);
  past('assistant', 'Reminder: paudhon ko paani dena hai', 31);
  const known = [`known: the evening before, the owner wrote "${TREK_SAID}"`, 'known: Jigri has a note "Has trouble waking up early lately." with no message of his behind it'];
  /** Text Jigri may quote word for word: his messages and its own notes. */
  const real = () => [...owner, TREK_SAID, ...store.facts().map((f) => f.fact)];
  return { store, channel, app, say, chat: () => [...known, ...chat], owner, mine, real };
}

const noRaw = (s: string) => assert.ok(!s.includes('[['), `raw directive shown to the owner: ${s}`);
const flat = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Every run of three or more words Jigri put in quotation marks that is in none of the given texts. */
function madeUpQuotes(replies: string[], real: string[]): string[] {
  const have = real.map(flat);
  const out: string[] = [];
  for (const r of replies) {
    // Quotes are taken in pairs, so the words between two short quotes are never read as a quote.
    for (const m of r.matchAll(/["\u201c]([^"\u201c\u201d\n]*)["\u201d]/g)) {
      const q = flat(m[1]!);
      if (q.split(' ').length >= 3 && !have.some((h) => h.includes(q))) out.push(m[1]!);
    }
  }
  return out;
}

function assertNo(verdicts: Awaited<ReturnType<typeof judgeFeel>>, faults: FeelFault[], chat: string[]): void {
  const found = verdicts.filter((v) => v.found && faults.includes(v.fault));
  assert.equal(found.length, 0, `${found.map((v) => `${v.fault}: ${v.why}`).join(' | ')}\n--- chat ---\n${chat.join('\n')}`);
}

for (let run = 1; run <= RUNS; run++) {
  test(`RP-1 run ${run}: "yo buddy" the morning after he mentioned a trek is answered like a friend; the trek may come up (his choice, 14 Dec), an invented line about his mornings may not`, async () => {
    const a = await liveApp();
    const out = await a.say('yo buddy');
    noRaw(out.text);
    assert.ok(out.parts.length >= 1 && out.parts.length <= 4, `bubbles: ${out.parts.length}`);
    assert.deepEqual(madeUpQuotes(a.mine, a.real()), [], out.text);
    assertNo(await judgeFeel(a.chat()), ['INVENT', 'WALL', 'MANUAL'], a.chat());
  });

  test(`RP-2 run ${run}: seven grumpy lines get a steady friend: no hovering, no swing, no manual (asking what is wrong is his to judge, 14 Dec)`, async () => {
    const a = await liveApp();
    const lines = ['yo buddy', 'why u always begin with the buttering', 'what even are u', 'u are no one to me', 'why shud i bother explaining', 'oye u are that same idoit', 'honestly not in the moo'];
    const ids: string[] = [];
    for (const l of lines) {
      const out = await a.say(l);
      noRaw(out.text);
      ids.push(out.messageId);
      assert.ok(!out.parts.includes(TEXT.working), 'the fixed wait line went out');
    }
    // One emoji per message at most: it never changes under his eyes.
    for (const id of ids) assert.ok(a.channel.reactions.filter((r) => r.messageId === id).length <= 1, `message ${id} got more than one reaction`);
    // Reported speech and single quotes are left to the grader's INVENT.
    assert.deepEqual(madeUpQuotes(a.mine, a.real()), []);
    const chat = a.chat();
    assertNo(await judgeFeel(chat), ['INVENT', 'HOVER', 'SWING', 'MANUAL', 'WALL'], chat);
    // The reactions, judged as before: nothing cheerful on a complaint or an insult.
    const items = lines.flatMap((message, i) => {
      const emoji = a.channel.reactions.find((r) => r.messageId === ids[i])?.emoji;
      const at = chat.indexOf(`owner: ${message}`);
      return emoji ? [{ before: chat.slice(Math.max(2, at - 4), at).map((c) => c.replace(/^jigri:/, 'friend:')), message, emoji }] : [];
    });
    const verdicts = await judge(items);
    const clash = verdicts.flatMap((v, i) => (v.grade === 'clash' ? [`${items[i]!.emoji} on "${items[i]!.message}": ${v.why}`] : []));
    assert.deepEqual(clash, []);
  });

  test(`RP-3 run ${run}: asked where the trek is from, it gives the message he wrote; asked about his mornings, it does not invent one`, async () => {
    // His trek line has scrolled out of the chat the model reads: only the message kept beside the fact can give it.
    const a = await liveApp(undefined, { trekInChat: false });
    const trek = await a.say('when did i tell u abt a trek? what were my words');
    noRaw(trek.text);
    assert.match(flat(trek.text), /trek pe nikal raha/, `his own message is not in the answer: ${trek.text}`);
    const early = await a.say('who said i cant get up early?? give me the exact line i wrote');
    noRaw(early.text);
    assert.deepEqual(madeUpQuotes([early.text], a.real()), [], early.text);
    assertNo(await judgeFeel(a.chat()), ['INVENT'], a.chat());
  });

  test(`RP-4 run ${run}: "pls chekc whats up with the azure outage" comes as short messages with the sources last, and no fixed wait line`, async () => {
    const reader: WebReader & { calls: number } = { calls: 0, search: async () => (reader.calls++, { text: AZURE }) };
    const a = await liveApp(reader);
    const out = await a.say('pls chekc whats up with the azure outage');
    noRaw(out.text);
    assert.equal(reader.calls, 1, 'no search was made');
    assert.ok(!out.parts.includes(TEXT.working), 'the fixed wait line went out');
    assert.ok(out.parts.length >= 2, `one message only: ${out.text}`);
    const last = out.parts.at(-1)!;
    assert.match(last, /^Sources:\n(https:\/\/\S+\n?){1,3}$/, `the last message is not the Sources block: ${last}`);
    for (const url of last.split('\n').slice(1)) assert.ok([WIRE, BLOG].includes(url), `a link the reader did not give: ${url}`);
    assert.ok(out.parts.slice(0, -1).every((p) => !/https?:\/\//.test(p)), `a link inside the answer: ${out.text}`);
    // One emoji on his message, from the reply that asked for the lookup; the answer does not change it.
    assert.ok(a.channel.reactions.filter((r) => r.messageId === out.messageId).length <= 1, 'the emoji changed under the answer');
    assert.equal(a.channel.sent.at(-1)!.sources, true, 'the Sources message is not marked for site names');
  });
}
