// M12, step 5 (docs/feel/M12-modules.md): what "speak" does today, written before its code moves: what of a finished reply reaches him, once, in
// which order, and what the chat keeps of it. Scripted stand-ins: a pre-check, never the proof.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, STOPPED_CARD_NOTE, STOPPED_MID_NOTE, STOPPED_NOTE, UNSENT_NOTE } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON, FEEL_ON } from '../../src/feel.js';
import { TEXT } from '../../src/app-text.js';
import { CARD } from '../../src/actions/proposal.js';
import { WA_COMMAND_TEXT } from '../../src/channels/whatsapp/service.js';
import { Friend } from '../../src/followups.js';
import { ERASED_KV } from '../../src/memory.js';
import { confirmation, type ReminderRequest } from '../../src/reminders.js';
import { ALREADY_SENT, MAX_REPLY } from '../../src/hands/shared.js';
import { TOOLS } from '../../src/hands/tools/index.js';
import type { Tool, ToolRun } from '../../src/hands/tool-run.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage, OutboundMessage } from '../../src/types.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const NOW = new Date('2026-12-29T05:00:00Z');
type Given = BrainOptions & { call: ToolCall; signal: AbortSignal; onText?: (soFar: string) => void; note?: string };
/** One start of the run: it is handed the ToolRun of its tools, and gives its reply. */
type Try = (r: ToolRun, o: Given) => string | Promise<string>;
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Out {
  /** What reached him, in order: words, "[a / b]" for buttons, "tap 👍" for a reaction. */
  sent: string[];
  /** What the chat keeps of Jigri's; "~" in front: marked as holding outside text. */
  kept: string[];
  /** Sends, what the chat keeps, and what goes on or off the work record, as they came. */
  order: string[];
  log: string[];
}

/** The ToolRun of the run that is on: the probe is a tool that only hands it over. */
let run: ToolRun | undefined;
(TOOLS as Map<string, Tool>).set('probe', async (r) => ((run = r), 'ok'));

async function setup(opts: Any = {}) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const channel = new FakeChannel();
  let sent: string[] = [];
  let kept: string[] = [];
  let order: string[] = [];
  /** What went on or off the work record, by the message it stands with. */
  const record: [string | undefined, string][] = [];
  const plain = channel.send.bind(channel);
  Object.assign(channel, {
    react: async (_to: string, _id: string, e: string) => void (sent.push(`tap ${e}`), order.push(`tap ${e}`)),
    unreact: async () => undefined,
    send: async (x: OutboundMessage) => {
      const b = channel.buttonsOf(x).map((y) => y.label);
      const line = x.text + (b.length ? ` [${b.join(' / ')}]` : '');
      const id = await plain(x);
      sent.push(line);
      order.push(`send ${line}`);
      return id;
    },
  });
  const add = store.addMessage.bind(store);
  Object.assign(store, {
    addMessage: (...a: Parameters<typeof add>) => {
      if (a[1].role === 'assistant') {
        kept.push(`${a[1].tainted ? '~' : ''}${a[1].text}`);
        order.push('keep');
      }
      return add(...a);
    },
  });
  const tries: Try[] = [];
  let starts = 0;
  const notes: string[] = [];
  const hands = {
    joined: [],
    async run(_h: ChatTurn[], o: Given): Promise<BrainReply> {
      starts++;
      notes.push(o.note ?? '');
      const now = tries.shift() ?? (() => 'theek hai');
      const ended = new Promise<never>((_, no) => o.signal.addEventListener('abort', () => no(new Error('aborted')), { once: true }));
      ended.catch(() => undefined);
      await o.call('probe', {});
      return { text: await Promise.race([(async () => now(run!, o))(), ended]), model: 'x', inputTokens: 1, outputTokens: 1 };
    },
  };
  const { feel, ...rest } = opts;
  const app = new App(store, brain, channel, () => NOW, { timeZone: TZ, feel: { ...ALIVE_ON, burstMs: 0, bubbleMs: 0, ...feel }, hands, earlyCheck: false, friend: new Friend(store, TZ, () => NOW), ...rest } as unknown as ConstructorParameters<typeof App>[4]);
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  store.setOwner('whatsapp', OWNER, NOW);
  await app.idle();
  const work = app.work as unknown as Any;
  for (const f of ['said', 'partSent', 'question', 'cards'])
    work[f] = ((own) => (w: InboundMessage, x?: unknown) => {
      const entry = `${f}${x === undefined ? '' : ` ${typeof x === 'string' ? x : JSON.stringify(x)}`}`;
      order.push(entry);
      record.push([w?.messageId, entry]);
      // With carryOn the real record is written as well.
      return own(w, x);
    })((work[f] as (...a: unknown[]) => unknown).bind(work));
  let id = 100;
  const send = (m: Partial<InboundMessage>): Promise<void> => app.enqueue({ ...msg(OWNER, m.text ?? ''), at: NOW, ...m, messageId: String(++id) });
  return {
    app: app as unknown as Any, record, store, brain, channel, send, notes,
    starts: () => starts,
    sent: () => sent,
    async turn(m: Partial<InboundMessage> | string, ...runs: Try[]): Promise<Out> {
      tries.splice(0, tries.length, ...runs);
      [starts, sent, kept, order] = [0, [], [], []];
      const before = store.auditRows().length;
      await send(typeof m === 'string' ? { text: m } : m);
      await app.idle();
      return { sent, kept, order, log: store.auditRows().slice(before).map((r) => `${r.kind} ${r.detail}`) };
    },
  };
}
const ASK = 'what is on today?';
/** One turn on a bot of its own. */
const once = async (run: Try, m: Partial<InboundMessage> | string = ASK, opts: Any = {}, more?: (s: Awaited<ReturnType<typeof setup>>) => void): Promise<Out> => {
  const s = await setup(opts);
  more?.(s);
  return s.turn(m, run);
};
const reminder = (text = 'call the bank', at = '2026-12-29T12:30:00Z'): ReminderRequest => ({ at: new Date(at), repeat: 'none', text, urgent: false }) as ReminderRequest;
const setOne = (r: ToolRun, x = reminder()): string => (r.own.set.push(x), r.own.ids.push(1), r.own.lines.push(confirmation(x, TZ)), confirmation(x, TZ));
const SET = confirmation(reminder(), TZ);
const LONG = 'a first sentence that is long enough to be shown\nand a second one that shows where the answer begins';
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const watch = { tellIf: 'it rains', query: 'rain pune', every: 60 };
const other = (what: string) => ({ what, m: msg(OWNER, what), startedAt: NOW, bornAt: 0, cancelled: false, peers: new Set(), sent: [], set: [], done: [], check: new AbortController(), turn: {}, kept: [] });

/** He sends /stop while message `n` of the reply is on its way. */
const stopAt = (s: Awaited<ReturnType<typeof setup>>, n = 1): (() => Promise<void> | undefined) => {
  const plain = s.channel.send;
  let count = 0;
  let stop: Promise<void> | undefined;
  Object.assign(s.channel, {
    send: async (x: OutboundMessage) => {
      if (++count === n) stop = s.send({ text: '/stop' });
      await wait(5);
      return plain(x);
    },
  });
  return () => stop;
};
/** A card waits for his tap. */
const waiting = (s: Awaited<ReturnType<typeof setup>>): void => {
  s.app.approvals.open = () => [{ id: 'a1', kind: 'reminder', summary: 'x' }];
};

test('SPK-1: nothing to say: what stands for the answer, or the one line that there is none', async () => {
  assert.deepEqual((await once(() => '')).sent, [TEXT.noAnswer]);
  assert.deepEqual((await once((r) => ((r.state.fromUntrusted = true), ''))).kept, [`~${TEXT.noAnswer}`]);
  // A picture or file that reached him, or a question, is the answer.
  assert.deepEqual((await once((r) => ((r.state.delivered = 1), ''))).sent, []);
  assert.deepEqual((await once((r) => ((r.state.asked = { question: 'red or blue?', options: ['red', 'blue'] }), ''))).sent, ['red or blue? [red / blue / Something else]']);
  // So is a card.
  const noCard = (s: Awaited<ReturnType<typeof setup>>): void => void Object.assign(s.app, { propose: async () => undefined });
  const reminderCard = async (r: ToolRun): Promise<void> => {
    r.state.outside = true;
    await r.act('REMIND', { at: '2026-12-29T18:00', text: 'call the bank' });
  };
  for (const put of [reminderCard, (r: ToolRun) => r.watchCards.push(watch as never), (r: ToolRun) => r.errandCards.push({ task: 'x' } as never), (r: ToolRun) => (r.state.write = { kind: 'x' } as never)])
    assert.deepEqual((await once(async (r) => (await put(r), ''), ASK, {}, noCard)).sent, []);
  // A dot alone: it chose to stay silent.
  const dot = await once(() => '.', 'ok');
  assert.deepEqual([dot.sent, dot.kept], [[], []]);
  assert.ok(dot.log.includes('job lead: a dot and no words, nothing sent'));
});

test('SPK-2: a reaction alone is the answer: kept in the chat, sent as a message where it cannot be tapped, never beside a waiting card', async () => {
  const s = await setup();
  let o = await s.turn('nice', () => '👍');
  assert.deepEqual(o.sent, ['tap 👍']);
  assert.equal(o.kept.length, 1);
  assert.match(o.kept[0]!, /👍/);
  assert.ok(o.log.includes('send telegram reaction'));
  o = await once((r) => ((r.state.fromUntrusted = true), '👍'), 'nice');
  assert.match(o.kept[0]!, /^~/);
  // Refused by the chat app, or a chat app without reactions: the emoji goes as a message.
  o = await once(() => '👍', 'nice', {}, (x) => void Object.assign(x.channel, { react: async () => { throw new Error('no'); } }));
  assert.deepEqual(o.sent, ['👍']);
  o = await once(() => '👍', { text: 'nice', channel: 'whatsapp' }, {}, (x) => void Object.assign(x.channel, { react: undefined }));
  assert.deepEqual(o.sent, ['👍']);
  // With a card waiting a bare emoji would read as done: how to approve is said, and once.
  const c = await setup();
  waiting(c);
  assert.deepEqual((await c.turn('nice', () => '👍')).sent, ['tap 👍', CARD.typedApproval]);
  assert.deepEqual((await c.turn('cool', () => '👍')).sent, ['tap 👍']);
  const w = await once(() => '👍', { text: 'nice', channel: 'whatsapp' }, {}, waiting);
  assert.equal(w.sent.at(-1), WA_COMMAND_TEXT.typedApproval);
});

test('SPK-3: the reaction line: tapped once, never shown, and what was written before it goes to the log as a number', async () => {
  assert.deepEqual((await once(() => '👍\nall set')).sent, ['tap 👍', 'all set']);
  assert.deepEqual((await once((_r, o) => (o.onText!('👍\nall'), '👍\nall set'))).sent, ['tap 👍', 'all set']);
  // One the chat app does not take is not tapped, neither while it writes nor at the end.
  const odd = await once((_r, o) => (o.onText!('🤞\nall set, sab theek hai'), '🤞\nall set'));
  assert.ok(!odd.sent.some((x) => x.startsWith('tap')));
  const wa = await once(() => '👍\nall set', { text: ASK, channel: 'whatsapp' });
  assert.deepEqual(wa.sent, ['tap 👍', 'all set']);
  // Tapped as that line is written, not when the answer is there, and once.
  const s = await setup();
  let early: string[] = [];
  await s.turn(ASK, async (_r, o) => (o.onText!('👍\nall'), await wait(1), (early = [...s.sent()]), '👍\nall set'));
  assert.deepEqual(early, ['tap 👍']);
  assert.deepEqual((await once((r, o) => (r.tap('❤'), o.onText!('👍\nall'), 'all set'))).sent, ['tap ❤', 'all set']);
  const before = await once(() => 'He wants the hour. React.\n👍\non it');
  assert.deepEqual(before.sent, ['tap 👍', 'on it']);
  assert.ok(before.log.some((x) => /^job lead: \d+ chars written before the reaction line were not sent$/.test(x)));
  // One already there: the second is not tapped.
  assert.deepEqual((await once((r) => ((r.state.reacted = '❤'), '👍\nall set'))).sent, ['all set']);
});

test('SPK-4: the reply that comes twice: its reaction line stood last, so it is asked for once more, once, and only where nothing is lost or done twice', async () => {
  const LATE = 'all three are done. React only.\n👍';
  const s = await setup();
  let o = await s.turn(ASK, () => LATE, () => '👍\nall three are done');
  assert.equal(s.starts(), 2);
  assert.deepEqual(o.sent, ['tap 👍', 'all three are done']);
  assert.match(s.notes.at(-1)!, /Your last try at this reply was not sent.*all three are done/s);
  // The second try is used as it comes, late line or not: there is no third.
  o = await s.turn(ASK, () => LATE, () => 'again late\n❤');
  assert.equal(s.starts(), 2);
  assert.deepEqual(o.sent, ['tap 👍', 'again late']);
  const c = await setup();
  waiting(c);
  assert.deepEqual((await c.turn(ASK, () => LATE, () => 'again late\n❤')).sent, ['tap ❤', 'again late']);
  // The second fails, or brings nothing: the first is used, without its last line.
  o = await s.turn(ASK, () => LATE, () => { throw new Error('lost'); });
  assert.deepEqual(o.sent, ['tap 👍', 'all three are done. React only.']);
  o = await s.turn(ASK, () => LATE, () => '');
  assert.deepEqual(o.sent, ['tap 👍', 'all three are done. React only.']);
  o = await s.turn('nice', () => LATE, () => '');
  assert.deepEqual(o.sent, ['tap 👍', 'all three are done. React only.']);
  // The second has no words where he asked for some: the first one's words go out.
  o = await s.turn(ASK, () => LATE, () => '👍');
  assert.deepEqual(o.sent, ['tap 👍', 'all three are done. React only.']);
  // The second failed after it did something: what the first said may be wrong now.
  o = await s.turn(ASK, () => LATE, (r) => { r.state.acted = true; throw new Error('lost'); });
  assert.deepEqual(o.sent, ['tap 👍', TEXT.brainDown]);
  // Not asked again: something is done, a question waits, spoken words stand, his message has a reaction, or he asked for an emoji.
  const kept: [string, (r: ToolRun) => unknown, string?][] = [
    ['done', (r) => (r.state.acted = true)],
    ['question', (r) => (r.state.asked = { question: 'ok?', options: ['yes', 'no'] })],
    ['spoken', (r) => (r.state.spoken = { lang: 'en', text: 'hi' })],
    ['reacted', (r) => (r.state.reacted = '❤')],
  ];
  for (const [name, f] of kept) {
    await s.turn(ASK, (r) => (f(r), LATE));
    assert.equal(s.starts(), 1, name);
  }
  // He asks for an emoji itself: one that cannot be tapped is his answer, not a mistake.
  o = await s.turn('which emoji means luck?', () => 'this one\n🤞');
  assert.equal(s.starts(), 1);
  assert.deepEqual(o.sent, ['this one', '🤞']);
  o = await s.turn(ASK, () => 'fingers crossed\n🤞', () => 'fingers crossed\n🤞');
  assert.equal(s.starts(), 2);
  assert.deepEqual(o.sent, ['fingers crossed 🤞']);
});

test('SPK-5: words that would not be true any more: nothing was erased, work that is over or being stopped', async () => {
  const gone = 'erased it for good, every copy is gone';
  const erase = 'erase my locker code for good';
  assert.deepEqual((await once(() => gone, erase)).sent, [gone, TEXT.nothingErased]);
  assert.deepEqual((await once(() => gone, ASK)).sent, [gone]);
  assert.deepEqual((await once(() => 'which one do you mean?', erase)).sent, ['which one do you mean?']);
  const just = (ago: number) => (s: Awaited<ReturnType<typeof setup>>): void => s.store.setKv(ERASED_KV, new Date(NOW.getTime() - ago).toISOString());
  assert.deepEqual((await once(() => gone, erase, {}, just(60_000))).sent, [gone]);
  assert.deepEqual((await once(() => gone, erase, {}, just(11 * 60_000))).sent, [gone, TEXT.nothingErased]);
  assert.ok(!(await once((r) => (r.own.set.push(reminder()), gone), erase)).sent.join().includes(TEXT.nothingErased));
  assert.ok(!(await once((r) => (r.own.lines.push('Not saved: too long'), gone), erase)).sent.join().includes(TEXT.nothingErased));

  const still = 'your 5 pm call stands. the picture is still being drawn.';
  const beside = async (after: (s: Awaited<ReturnType<typeof setup>>, j: Any) => void, before: Any = {}, text = still): Promise<string[]> => {
    const s = await setup();
    const j: Any = { ...other('draw me a picture of a fort'), ...before };
    if (!before.none) s.app.jobs.add(j);
    const o = await s.turn(ASK, (r) => (after(s, Object.assign(j, { r })), text));
    s.app.jobs.delete(j);
    return o.sent;
  };
  assert.deepEqual(await beside(() => undefined), ['your 5 pm call stands. the picture is still being drawn.']);
  assert.deepEqual(await beside((s, j) => s.app.jobs.delete(j)), ['your 5 pm call stands.']);
  assert.deepEqual(await beside(() => undefined, { none: true }), [still]);
  // His stop is still being read, or waits a moment for more lines: said as if it were stopped. An older one does not count.
  const reading = (text: string, at: number) => (s: Awaited<ReturnType<typeof setup>>): void => {
    const x = msg(OWNER, text);
    s.app.arrivedAt.set(x, at);
    Object.assign(s.app, { unanswered: () => [x] });
  };
  assert.deepEqual(await beside(reading('stop the picture', Date.now() + 60_000)), ['your 5 pm call stands.']);
  assert.deepEqual(await beside(reading('stop the picture', 5)), [still]);
  assert.deepEqual(await beside(reading('thanks a lot', Date.now() + 60_000)), [still]);
  assert.deepEqual(await beside((s) => (s.app.burst = { lines: [msg(OWNER, 'stop the picture')], drop: () => undefined, flush: () => undefined })), ['your 5 pm call stands.']);
  // Nothing else in the reply: it may go empty only when something of it reached him already.
  const alone = 'the picture is still being drawn.';
  assert.notDeepEqual(await beside(reading('stop the picture', Date.now() + 60_000), {}, alone), []);
  assert.deepEqual(await beside((s, j) => (reading('stop the picture', Date.now() + 60_000)(s), (j.r.state.delivered = 1)), {}, alone), []);
});

test('SPK-6: an errand that is still going counts as work too', async () => {
  const still = 'your 5 pm call stands. that one is still going.';
  const beside = async (over: boolean, before = false): Promise<string[]> => {
    const s = await setup();
    const e = { task: 'book a table', over: before, startedAt: NOW, state: 'running', line: () => '', says: () => '' };
    s.app.errand = { e, channel: 'telegram', to: OWNER, outside: false, done: Promise.resolve(), status: undefined };
    const j = other('draw me a picture of a fort');
    s.app.jobs.add(j);
    const o = await s.turn(ASK, () => { s.app.jobs.delete(j); e.over = over; return still; });
    s.app.errand = undefined;
    return o.sent;
  };
  assert.deepEqual(await beside(false), [still]);
  assert.deepEqual(await beside(true), ['your 5 pm call stands.']);
});

test('SPK-7: a reminder is told by the reply itself; the app speaks only when it says nothing, and the chat keeps the full line', async () => {
  let o = await once((r) => (setOne(r), 'done, 6 pm for the bank'));
  assert.deepEqual(o.sent, ['done, 6 pm for the bank']);
  assert.deepEqual(o.kept, [`done, 6 pm for the bank\n${SET}`]);
  assert.ok(!o.log.some((x) => /without its hour/.test(x)));
  o = await once((r) => (setOne(r), 'done, i will ping you'));
  assert.ok(o.log.includes('job reminder told without its hour (1 of 1)'));
  // The hour may stand in the question that goes with it.
  o = await once((r) => (setOne(r), (r.state.asked = { question: 'is 6 pm fine?', options: ['yes', 'no'] }), 'done, i will ping you'));
  assert.ok(!o.log.some((x) => /without its hour/.test(x)));
  // No words at all: the app says it, in his language.
  o = await once((r) => (setOne(r), ''));
  assert.equal(o.sent.length, 1);
  assert.match(o.sent[0]!, /6(?::00)? ?pm/i);
  const hi = await once((r) => (setOne(r), ''), 'शाम छह बजे बैंक को फ़ोन करना याद दिलाना');
  assert.notDeepEqual(hi.sent, o.sent);
  o = await once((r) => (r.own.lines.push('Cancelled: call the bank'), ''));
  assert.deepEqual(o.sent, ['Cancelled: call the bank']);
  o = await once((r) => (r.own.lines.push('Cancelled: call the bank'), 'gone'));
  assert.deepEqual([o.sent, o.kept], [['gone'], ['gone\nCancelled: call the bank']]);
});

test('SPK-8: a reminder and nothing else asked is one message; anything beside it keeps the lines apart', async () => {
  const two = 'done, 6 pm\nwill ping you then';
  const parts = async (more: (r: ToolRun) => unknown = () => undefined, text = two): Promise<number> =>
    (await once((r) => (setOne(r), (r.state.beside = ''), more(r), text), ASK, {}, (s) => void Object.assign(s.app, { propose: async () => undefined }))).sent.filter((x) => !x.includes('[')).length;
  assert.equal(await parts(), 1);
  const apart: [string, (r: ToolRun) => unknown][] = [
    ['other work asked too', (r) => (r.state.beside = 'and the weather')],
    ['not known', (r) => (r.state.beside = undefined)],
    ['looked up', (r) => (r.state.lookedUp = true)],
    ['a file went out', (r) => (r.state.delivered = 1)],
    ['a question', (r) => (r.state.asked = { question: 'ok?', options: ['yes', 'no'] })],
    ['a watcher card', (r) => r.watchCards.push(watch as never)],
    ['an errand card', (r) => r.errandCards.push({ task: 'x' } as never)],
    ['a mail card', (r) => (r.state.write = { kind: 'x' } as never)],
    ['another line', (r) => r.own.lines.push('Morning brief: 07:20.')],
  ];
  for (const [name, f] of apart) assert.ok((await parts(f)) > 1, name);
  // Moving one is a cancel and a set: one change, not two.
  const moved = async (known: boolean): Promise<string[]> => (await once((r) => (r.own.lines.push('Cancelled: call the bank'), setOne(r), (r.state.beside = ''), known && r.state.movedTo.add(1), 'moved it, 6 pm\ncall the bank'))).sent;
  assert.notDeepEqual(await moved(true), await moved(false));
});

test('SPK-9: the lines under a reply: which of the app\'s own are shown', async () => {
  const shown = async (text: string, ...lines: string[]): Promise<string[]> => (await once((r) => (r.own.lines.push(...lines), text))).sent.slice(text ? text.split('\n').length : 0);
  const rows: [string, string, string[], string[]][] = [
    ['kept, told by the words', 'noted', ['Saved: tea at 4'], []],
    ['kept, no words', '', ['Saved: tea at 4'], ['Saved: tea at 4']],
    ['a secret is never kept unseen', 'noted', ['Saved: my pin is 4821'], ['Saved: my pin is 4821']],
    ['part of it refused', 'noted', [TEXT.memoryRejected], []],
    ['part of it refused, no words', '', [TEXT.memoryRejected], [TEXT.memoryRejected]],
    ['stopped, said', 'ok, stopped it', ['Stopped: the picture.'], []],
    ['stopped, not said', 'ok', ['Stopped: the picture.'], ['Stopped: the picture.']],
    ['two stopped', 'ok, stopped it', ['Stopped: the picture.', 'Stopped: the csv.'], ['Stopped: the picture.', 'Stopped: the csv.']],
    ['watcher off, said', "ok, it's gone", ['Stopped watching: rain'], []],
    ['watcher off, not said', 'ok', ['Stopped watching: rain'], ['Stopped watching: rain']],
    ['two watchers off', "ok, it's gone", ['Stopped watching: rain', 'Stopped watching: snow'], ['Stopped watching: rain', 'Stopped watching: snow']],
    ['already sent', 'you have it', [`${ALREADY_SENT}the csv`], []],
    ['already sent, no words', '', [`${ALREADY_SENT}the csv`], [`${ALREADY_SENT}the csv`]],
    ['brief time, said', 'done, 7:20 it is', ['Morning brief: 07:20.'], []],
    ['brief time, not said', 'done', ['Morning brief: 07:20.'], ['Morning brief: 07:20.']],
    ['anything else', 'ok', ['Not saved: too long'], ['Not saved: too long']],
  ];
  for (const [name, text, lines, want] of rows) assert.deepEqual((await shown(text, ...lines)).join('\n').split('\n').filter(Boolean), want, name);
  // What was looked up in his own words is for the chat only.
  const o = await once((r) => (r.own.lines.push('Looked up in what he wrote before: tea'), 'you had tea at 4'));
  assert.deepEqual([o.sent, o.kept], [['you had tea at 4'], ['you had tea at 4\nLooked up in what he wrote before: tea']]);
  const plain = { feel: { ...FEEL_ON, bubbleMs: 0, burstMs: 0, poke: false, lead: false, liveWriting: false } };
  const p = await once((r) => (r.own.lines.push('Looked up in what he wrote before: tea', 'Saved: tea at 4'), 'you had tea at 4'), ASK, plain);
  assert.deepEqual(p.sent.join('\n'), 'you had tea at 4\nSaved: tea at 4');
  // A watcher is confirmed in one message, but only when that is all.
  const w = 'done\nevery hour';
  assert.equal((await once((r) => (r.own.lines.push('Watching: rain'), w))).sent[0], 'done. every hour');
  assert.equal((await once((r) => (r.own.lines.push('Watching: rain', 'Not saved: too long'), w))).sent[0], 'done');
});

const RAIN = 'https://weather.one/pune';
const SNOW = 'https://snow.two/shimla';
const web = (r: ToolRun, ...facts: [string, string][]): void => {
  r.state.webText = facts.map(([f, u]) => `- ${f} | as of 29 Dec 2026 | ${u}`).join('\n');
  r.webTexts.push(r.state.webText);
};

test('SPK-10: a web answer: links by the app alone, the page of each fact it uses last, marked as outside text', async () => {
  let o = await once((r) => (web(r, ['Pune gets 23 mm of rain today', RAIN], ['Shimla gets 7 cm of snow', SNOW]), 'pune gets 23 mm today, see https://evil.example/x'));
  assert.equal(o.sent.at(-1), `Sources:\n${RAIN}\n${SNOW}`);
  assert.ok(!o.sent.join().includes('evil.example'));
  assert.equal(o.kept.length, 1);
  assert.match(o.kept[0]!, /^~pune gets 23 mm today/);
  o = await once((r) => (web(r, ['Pune gets 23 mm of rain today', RAIN], ['Shimla gets 7 cm of snow', SNOW]), 'pune gets 23 mm today\nshimla 7 cm of snow'));
  assert.deepEqual(o.sent, ['pune gets 23 mm today', 'shimla 7 cm of snow', `Sources:\n${SNOW}\n${RAIN}`]);
  // The page of a price from the feed stands with them; five pages at most.
  o = await once((r) => (web(r, ['Pune gets 23 mm of rain today', RAIN]), r.state.pricePages.push('https://price.three/btc'), 'pune gets 23 mm today'));
  assert.match(o.sent.at(-1)!, /^Sources:\n(?=.*price\.three)(?=.*weather\.one)/s);
  o = await once((r) => (web(r, ['Pune gets 23 mm of rain today', RAIN]), r.state.pricePages.push(...[1, 2, 3, 4, 5, 6].map((n) => `https://price${n}.test/a`)), 'pune gets 23 mm today'));
  assert.equal(o.sent.at(-1)!.split('\n').length, 6);
  // A reminder set beside it: told by the words when they carry the hour, and what he is not shown stays in the chat, marked.
  o = await once((r) => (web(r, ['Pune gets 23 mm of rain today', RAIN]), setOne(r), 'pune gets 23 mm today, and 6 pm for the bank'));
  assert.ok(!o.sent.join().includes('Reminder set'));
  assert.deepEqual(o.kept.slice(1), [`~${SET}`]);
  // Beside a forward the app's own lines are shown in full.
  o = await once((r) => (web(r, ['Pune gets 23 mm of rain today', RAIN]), setOne(r), 'pune gets 23 mm today, and 6 pm for the bank'), { text: 'x', forwarded: true });
  assert.ok(o.sent.join().includes('Reminder set'));
});

test('SPK-11: /stop as a web answer goes out: what he was not shown is not written into the chat after it', async () => {
  const s = await setup();
  const stop = stopAt(s);
  const o = await s.turn(ASK, (r) => (web(r, ['Pune gets 23 mm of rain today', RAIN]), setOne(r), 'pune gets 23 mm today, and 6 pm for the bank'));
  await stop();
  assert.ok(!o.kept.includes(`~${SET}`));
});

test('SPK-12: a price without a search: its page goes under the answer, any other link is taken out', async () => {
  const page = 'https://price.three/btc';
  const o = await once((r) => (r.state.pricePages.push(page), 'btc is at 95k, see https://evil.example/x'));
  assert.ok(o.sent.at(-1)!.endsWith(`Sources:\n${page}`));
  assert.ok(!o.sent.join().includes('evil.example'));
  assert.ok(!o.kept[0]!.startsWith('~'));
  const u = await once((r) => (r.state.pricePages.push(page), (r.state.fromUntrusted = true), 'btc is at 95k'));
  assert.ok(u.sent.at(-1)!.endsWith(`Sources:\n${page}`));
  assert.ok(u.kept[0]!.startsWith('~'));
});

test('SPK-13: an answer out of text he did not write: marked, in one message, and the lines he is not shown stay in the chat', async () => {
  let o = await once((r) => ((r.state.fromUntrusted = true), setOne(r), 'done, 6 pm\nfor the bank'));
  assert.deepEqual(o.sent, ['done, 6 pm\nfor the bank']);
  assert.deepEqual(o.kept, ['~done, 6 pm\nfor the bank', `~${SET}`]);
  o = await once((r) => ((r.state.fromUntrusted = true), setOne(r), 'done, 6 pm'), { text: 'x', forwarded: true });
  assert.deepEqual(o.sent, [`done, 6 pm\n${SET}`]);
  assert.equal(o.kept.length, 1);
  o = await once((r) => ((r.state.fromUntrusted = true), 'all quiet'));
  assert.deepEqual(o.kept, ['~all quiet']);
});

test('SPK-14: a question goes after the answer, with buttons only where he alone wrote what it was asked from; on record until it is there', async () => {
  const q = { question: 'red or blue?', options: ['red', 'blue'] };
  let o = await once((r) => ((r.state.asked = q), 'got it'));
  assert.deepEqual(o.sent, ['got it', 'red or blue? [red / blue / Something else]']);
  assert.deepEqual(o.order.filter((x) => /^(question|send)/.test(x)), ['question {"text":"red or blue? (red / blue)","outside":false}', 'send got it', 'send red or blue? [red / blue / Something else]', 'question']);
  for (const mark of ['outside', 'fromUntrusted'] as const) {
    o = await once((r) => ((r.state.asked = q), (r.state[mark] = true), 'got it'));
    assert.deepEqual(o.sent, ['got it', 'red or blue?'], mark);
    assert.equal(o.kept.at(-1), '~red or blue?');
    assert.deepEqual(o.order.filter((x) => /^question/.test(x)), ['question {"text":"red or blue?","outside":true}', 'question']);
  }
  // Stopped while the answer goes out: it is not asked.
  const s = await setup();
  const stop = stopAt(s);
  o = await s.turn(ASK, (r) => ((r.state.asked = q), 'got it'));
  await stop();
  assert.ok(!o.sent.join().includes('red or blue?'));
});

test('SPK-15: what is spoken: his own turn only, the question too', async () => {
  const spoken = async (f: (r: ToolRun) => unknown): Promise<Any> => {
    const speech: Any = { wanted: false, said: [] };
    await once((r) => ((r.t as Any).speech = speech, (r.state.spoken = { lang: 'en', text: 'hello' }), f(r), 'got it'));
    return speech;
  };
  assert.deepEqual(await spoken(() => undefined), { wanted: false, said: ['got it'], say: { lang: 'en', text: 'hello' } });
  assert.equal((await spoken((r) => (r.state.fromUntrusted = true))).say, undefined);
  assert.deepEqual((await spoken((r) => (r.state.asked = { question: 'red or blue?', options: ['red', 'blue'] }))).said, ['got it', 'red or blue?']);
});

test('SPK-16: cards: on record before the answer, shown after it, marked where text he did not write was in view, not after /stop', async () => {
  const made: unknown[][] = [];
  const cards = async (f: (r: ToolRun, s: Any) => unknown, text = 'have a look', m: Partial<InboundMessage> | string = ASK): Promise<Out> =>
    once(async (r) => (await f(r, r.jigri), text), m, {}, (s) => void Object.assign(s.app, { propose: async (...a: unknown[]) => void (made.push(a), s.app.work.cards(undefined, 'shown')) }));
  const o = await cards((r) => (r.state.write = { kind: 'x' } as never));
  assert.deepEqual(o.order, ['cards {"requests":[],"write":{"kind":"x"}}', 'keep', 'said ["have a look"]', 'send have a look', 'partSent', 'cards shown', 'cards']);
  assert.equal(made.at(-1)![3], false);
  await cards((r) => ((r.state.write = { kind: 'x' } as never), (r.state.outside = true)));
  assert.equal(made.at(-1)![3], true);
  await cards((r) => r.watchCards.push(watch as never));
  assert.equal(made.at(-1)![3], true);
  await cards((r) => r.errandCards.push({ task: 'x' } as never));
  assert.equal(made.at(-1)![3], true);
  await cards((r, j) => ((r.state.write = { kind: 'x' } as never), j.store.addMessage('telegram', { role: 'user', text: 'a page', tainted: true }, NOW)));
  assert.equal(made.at(-1)![3], true);
  const count = made.length;
  const s = await setup();
  Object.assign(s.app, { propose: async () => void made.push([]) });
  const stop = stopAt(s);
  const late = await s.turn(ASK, (r) => ((r.state.write = { kind: 'x' } as never), 'have a look'));
  await stop();
  assert.equal(made.length, count);
  assert.ok(late.kept.includes(STOPPED_CARD_NOTE));
});

test('SPK-17: what he asked and got no reminder for is remembered, never from a forward or beside outside text', async () => {
  const told = async (m: Partial<InboundMessage> | string, text: string, f: (r: ToolRun) => unknown = () => undefined): Promise<unknown[][]> => {
    const got: unknown[][] = [];
    await once((r) => (f(r), text), m, {}, (s) => void Object.assign(s.app.friend, { afterReply: (...a: unknown[]) => got.push(a) }));
    return got;
  };
  assert.deepEqual(await told(ASK, '👍\nwhen?'), [[ASK, '👍\nwhen?', 0]]);
  assert.deepEqual(await told(ASK, 'done, 6 pm', (r) => setOne(r)), [[ASK, 'done, 6 pm', 1]]);
  assert.deepEqual(await told({ text: 'x', forwarded: true }, 'when?'), []);
  assert.deepEqual(await told({ text: 'x', forwarded: true }, 'when?', (r) => Object.assign(r.jigri, { historyTainted: () => false })), []);
  assert.deepEqual(await told(ASK, 'when?', (r) => (r.jigri.store as Store).addMessage('telegram', { role: 'user', text: 'a page', tainted: true }, NOW)), []);
  // Words before the reaction line were never sent: a question among them was not asked.
  assert.deepEqual(await told(ASK, 'He wants the hour. Ask when?\n👍\non it, 6 pm'), [[ASK, '👍\non it, 6 pm', 0]]);
});

test('SPK-18: bubbles: one message a line, typing between them, on record before the first and off it one by one', async () => {
  let typed = 0;
  const s = await setup({ feel: { bubbleMs: 1 } });
  Object.assign(s.channel, { typing: async () => void typed++ });
  const o = await s.turn(ASK, () => ((typed = 0), 'first line\nsecond line\nthird line'));
  assert.deepEqual(o.order, ['keep', 'said ["first line","second line","third line"]', 'send first line', 'partSent', 'send second line', 'partSent', 'send third line', 'partSent']);
  assert.ok(typed >= 2);
  assert.deepEqual(o.kept, ['first line\nsecond line\nthird line']);
  // No more than the brain may write.
  const long = await once(() => 'a'.repeat(MAX_REPLY + 500));
  assert.equal(long.sent.join('').length, MAX_REPLY);
  // An emoji alone on a line that cannot be tapped goes beside the words, whether or not his message has a reaction.
  assert.deepEqual((await once((r) => (r.tap('❤'), '🤞'))).sent, ['tap ❤']);
  assert.deepEqual((await once((r) => ((r.state.acted = true), '🤞'))).sent, ['🤞']);
});

test('SPK-19: /stop between two bubbles: the rest stays unsent, what the app did is still told in full, and the chat knows', async () => {
  const s = await setup();
  const stop = stopAt(s);
  const o = await s.turn(ASK, (r) => (setOne(r), 'first line\nsecond line, 6 pm\nthird line'));
  await stop();
  assert.ok(!o.sent.includes('second line, 6 pm'));
  assert.ok(o.sent.includes(SET));
  assert.ok(o.kept.includes(`${STOPPED_MID_NOTE} He was told:\n${SET}`));
  assert.ok(o.sent.indexOf(SET) < o.sent.findIndex((x) => /^Stopped/.test(x)), 'what /stop says comes after it');
  const n = await setup();
  const halt = stopAt(n);
  const p = await n.turn(ASK, () => 'first line\nsecond line\nthird line');
  await halt();
  assert.ok(p.kept.includes(STOPPED_MID_NOTE));
  assert.ok(!p.sent.includes('second line'));
});

test('SPK-20: a message that does not go out: the chat does not claim it did, and what the app did is tried once more', async () => {
  const failing = async (fails: (n: number) => boolean, f: (r: ToolRun) => unknown = () => undefined): Promise<Out> => {
    const s = await setup();
    const plain = s.channel.send;
    let n = 0;
    Object.assign(s.channel, { send: async (x: OutboundMessage) => { if (fails(++n)) throw new Error('no net'); return plain(x); } });
    return s.turn(ASK, (r) => (f(r), 'first line\nsecond line, 6 pm'));
  };
  let o = await failing((n) => n === 2, setOne);
  assert.ok(o.sent.includes(SET));
  assert.ok(o.kept.includes(`${UNSENT_NOTE} He was told:\n${SET}`));
  o = await failing((n) => n >= 2, setOne);
  assert.ok(o.kept.includes(UNSENT_NOTE));
  o = await failing((n) => n === 2);
  assert.ok(o.kept.includes(UNSENT_NOTE));
});

/** A "Searching..." line of the turn: `takes`: the answer may be written over it. */
const line = (takes: (text: string) => boolean | Promise<boolean>): Any => {
  const it: Any = { showing: true, over: [] as string[], settled: 0, settle: () => void (it.settled += 1), replace: async (_m: unknown, text: string) => it.showing && (await takes(text)) && (it.over.push(text), (it.showing = false), true) };
  return new Proxy(it, { get: (o, k) => (k in o ? o[k as string] : k === 'then' ? undefined : () => undefined) });
};

test('SPK-21: the answer over the "Searching..." line: settled first, written there once, the rest below it; /stop on that line leaves it alone', async () => {
  let st = line(() => true);
  let o = await once((r) => (((r.t as Any).status = st), 'all quiet\nall day'));
  assert.deepEqual([st.over, o.sent], [['all quiet\nall day'], []]);
  assert.ok(st.settled >= 1);
  st = line(() => false);
  o = await once((r) => (((r.t as Any).status = st), 'all quiet'));
  assert.deepEqual(o.sent, ['all quiet']);
  st = line(() => true);
  o = await once((r) => (((r.t as Any).status = st), web(r, ['Pune gets 23 mm of rain today', RAIN]), 'pune gets 23 mm today'));
  assert.deepEqual([st.over, o.sent], [['pune gets 23 mm today'], [`Sources:\n${RAIN}`]]);
  // Until it is there he has not been answered.
  const answered: unknown[] = [];
  let turn: Any = {};
  st = line(() => (answered.push(turn.answered), true));
  await once((r) => ((turn = r.t), (turn.status = st), 'all quiet'));
  assert.deepEqual([answered, turn.answered], [[false], true]);
  // /stop comes as it is being written there.
  const s = await setup();
  let stop: Promise<void> | undefined;
  st = line(async () => { stop = s.send({ text: '/stop' }); await wait(5); return false; });
  o = await s.turn(ASK, (r) => (((r.t as Any).status = st), 'all quiet'));
  await stop;
  assert.ok(!o.sent.includes('all quiet'));
  // The line was gone from view, so he counted as answered: the chat is told that he was not.
  const g = await setup();
  st = line(() => false);
  Object.assign(st, { showing: false, replace: async () => { stop = g.send({ text: '/stop' }); await wait(5); return false; } });
  o = await g.turn(ASK, (r) => (((r.t as Any).status = st), 'all quiet'));
  await stop;
  assert.ok(!o.sent.includes('all quiet'));
  assert.ok(o.kept.includes(STOPPED_NOTE));
});

test('SPK-22: words of a thing he had erased are not kept again; a line about something kept waits for the disk', async () => {
  const s = await setup();
  const o = await s.turn(ASK, (r) => {
    s.app.erasedNow.push({ matter: { all: ['locker 4821'], words: [] }, ask: 'erase my locker code', askId: undefined });
    void r;
    return 'your locker 4821 is gone with it';
  });
  assert.deepEqual(o.sent, ['your locker 4821 is gone with it']);
  assert.ok(!o.kept.join().includes('4821'));
  const slow = async (unsaved: boolean, ok: boolean): Promise<string[]> => {
    const d = await setup();
    return (await d.turn(ASK, (r) => {
      (r.t as Any).keeps = true;
      Object.defineProperty(d.store, 'unsaved', { get: () => unsaved, configurable: true });
      Object.assign(d.store, { savedSoon: async () => ok });
      return 'noted';
    })).sent;
  };
  assert.deepEqual(await slow(true, true), ['noted']);
  assert.deepEqual(await slow(false, false), ['noted']);
  assert.deepEqual((await slow(true, false)).join('\n'), `noted\n${TEXT.notSaved}`);
});

test('SPK-23: after /stop or once the run is over: no words, no late check, no waiting for a preview that hangs', async () => {
  const s = await setup();
  let checked: AbortSignal | undefined;
  let ended: boolean | undefined;
  const out = s.channel.send;
  Object.assign(s.channel, { send: async (x: OutboundMessage) => ((ended ??= checked?.aborted), out(x)) });
  await s.turn(ASK, (r) => ((checked = r.job.check.signal), 'all quiet'));
  assert.equal(ended, true, 'before the answer goes out');
  // /stop as the last preview is still landing.
  const d = await setup();
  let stop: Promise<void> | undefined;
  Object.assign(d.channel, { draft: async () => { await wait(10); stop = d.send({ text: '/stop' }); await wait(20); return true; } });
  let o = await d.turn(ASK, (_r, g) => (g.onText!(LONG), 'never sent'));
  await stop;
  assert.ok(!o.sent.includes('never sent'));
  // One that hangs holds the answer for a second and a half at most, and the answer never overtakes one that lands.
  const h = await setup();
  Object.assign(h.channel, { draft: () => new Promise(() => undefined) });
  const at = Date.now();
  const awake = setInterval(() => undefined, 1000); // the app's own wait does not hold the process
  o = await h.turn(ASK, (_r, g) => (g.onText!(LONG), 'here it is'));
  clearInterval(awake);
  assert.deepEqual(o.sent, ['here it is']);
  assert.ok(Date.now() - at >= 1400 && Date.now() - at < 4000);
  const l = await setup();
  let landed = false;
  Object.assign(l.channel, { draft: async () => { await wait(30); landed = true; return true; } });
  const plain = l.channel.send;
  let first: boolean | undefined;
  Object.assign(l.channel, { send: async (x: OutboundMessage) => ((first ??= landed), plain(x)) });
  await l.turn(ASK, (_r, g) => (g.onText!(LONG), 'here it is'));
  assert.equal(first, true);
});

test('SPK-24: live writing: what is shown while it is written, how often, and where never', async () => {
  const real = Date.now;
  /** Plays what the brain has written so far, step by step, each `ms` after the one before. Gives the previews. */
  const drafts = async (steps: [ms: number, soFar: string][], more: { m?: Partial<InboundMessage>; opts?: Any; set?: (s: Any, r: ToolRun) => unknown; took?: (n: number) => boolean | undefined; held?: boolean } = {}): Promise<string[]> => {
    const s = await setup(more.opts);
    const out: string[] = [];
    let n = 0;
    let clock = 0;
    // held: the chat app takes the first one only once everything is written, however long that takes on a busy machine.
    let letGo = (): void => undefined;
    const gate = more.held ? new Promise<void>((done) => { letGo = done; }) : Promise.resolve();
    Object.assign(s.channel, { draft: async (_to: string, _id: number, text: string) => { out.push(text); await gate; return more.took?.(++n); } });
    try {
      await s.turn(more.m ?? ASK, async (r, o) => {
        more.set?.(s, r);
        const at = real();
        Date.now = () => at + clock;
        for (const [ms, soFar] of steps) {
          clock += ms;
          o.onText!(soFar);
          await wait(0);
        }
        Date.now = real;
        letGo();
        await wait(0);
        return 'here it is';
      });
    } finally {
      Date.now = real;
    }
    return out;
  };
  const grow = (n: number, ms: number): [number, string][] => Array.from({ length: n }, (_, i) => [ms, `${LONG}${' more words'.repeat(i)}`]);
  assert.deepEqual(await drafts([[0, LONG]]), [LONG]);
  // Never: switched off, another chat app, a forward, an ask to erase, less than a line or two.
  assert.deepEqual(await drafts([[0, LONG]], { opts: { feel: { liveWriting: false } } }), []);
  assert.deepEqual(await drafts([[0, LONG]], { m: { text: ASK, channel: 'whatsapp' } }), []);
  assert.deepEqual(await drafts([[0, LONG]], { m: { text: ASK, forwarded: true } }), []);
  assert.deepEqual(await drafts([[0, LONG]], { m: { text: 'erase my locker code for good' } }), []);
  assert.deepEqual(await drafts([[0, 'short\nand a second line']]), []);
  // Nothing until it is known where the answer begins; its reaction line is tapped, not shown.
  assert.deepEqual(await drafts([[0, 'a first sentence that is long enough to be shown']]), []);
  assert.deepEqual(await drafts([[0, `👍\n${LONG}`]]), [LONG]);
  // Only when longer; a third of a second apart at first, then more slowly, and slowly at once beside other work.
  assert.deepEqual(await drafts([[0, LONG], [2000, LONG]]), [LONG]);
  assert.equal((await drafts([[0, LONG], [100, `${LONG} more`], [300, `${LONG} more and`]])).length, 2);
  assert.equal((await drafts(grow(8, 400))).length, 8);
  assert.equal((await drafts(grow(14, 400))).length, 10);
  const j = other('draw me a picture of a fort');
  assert.equal((await drafts([[0, LONG], [400, `${LONG} more`], [900, `${LONG} more and`]], { set: (s) => s.app.jobs.add(j) })).length, 2);
  // Of all his work together: so many in five seconds, so many in thirty.
  const already = (n: number, ago: number) => (s: Any): unknown => (s.app.draftCalls = Array<number>(n).fill(real() - ago));
  assert.equal((await drafts([[0, LONG]], { set: already(11, 1000) })).length, 1);
  assert.equal((await drafts([[0, LONG]], { set: already(12, 1000) })).length, 0);
  assert.equal((await drafts([[0, LONG]], { set: already(12, 9000) })).length, 1);
  assert.equal((await drafts([[0, LONG]], { set: already(38, 9000) })).length, 0);
  assert.equal((await drafts([[0, LONG]], { set: already(38, 31_000) })).length, 1);
  // A new block of text: what stood there gives way, and its count starts over.
  assert.deepEqual(await drafts([[0, `${LONG} and more`], [400, ''], [400, LONG]]), [`${LONG} and more`, '...', LONG]);
  assert.deepEqual(await drafts([[0, 'short'], [400, ''], [400, LONG]]), [LONG]);
  // One waiting behind another is skipped for a newer one; after one that was not taken none follows.
  assert.equal((await drafts(grow(4, 400), { held: true })).length, 2);
  assert.equal((await drafts(grow(4, 400), { took: () => false })).length, 1);
  assert.equal((await drafts(grow(3, 400), { took: () => false, held: true })).length, 1);
});

test('SPK-25: live writing beside other work, after /stop, after the run', async () => {
  const j: Any = other('draw me a picture of a fort');
  const beside = async (f: (s: Any) => void): Promise<string[]> => {
    const s = await setup();
    const out: string[] = [];
    f(s);
    Object.assign(s.channel, { draft: async (_to: string, _id: number, text: string) => void out.push(text) });
    await s.turn(ASK, async (_r, o) => (o.onText!('your 5 pm call stands and so does lunch at one. the picture is still being drawn.\nand the next one is not fin'), await wait(1), 'here it is'));
    s.app.jobs.delete(j);
    s.app.errand = undefined;
    return out;
  };
  assert.match((await beside(() => undefined))[0]!, /still being drawn\.\nand the next one is not fin$/);
  assert.deepEqual(await beside((s) => s.app.jobs.add(j)), ['your 5 pm call stands and so does lunch at one.']);
  const e = { task: 'book a table', over: false, startedAt: NOW };
  assert.deepEqual(await beside((s) => (s.app.errand = { e, channel: 'telegram', to: OWNER, outside: false, done: Promise.resolve(), status: undefined })), ['your 5 pm call stands and so does lunch at one.']);
  // One that waits behind another when the run ends, or he says stop, is not sent.
  const late = async (stop: boolean): Promise<string[]> => {
    const s = await setup();
    const out: string[] = [];
    let halt: Promise<void> | undefined;
    Object.assign(s.channel, { draft: async (_to: string, _id: number, text: string) => { out.push(text); if (stop) halt ??= s.send({ text: '/stop' }); await wait(stop ? 30 : 1600); return true; } });
    await s.turn(ASK, async (_r, o) => {
      o.onText!(LONG);
      await wait(stop ? 5 : 360);
      if (stop) await wait(360);
      o.onText!(`${LONG} and more of it`);
      return 'here it is';
    });
    await halt;
    await wait(stop ? 0 : 200);
    return out;
  };
  assert.deepEqual(await late(false), [LONG]);
  assert.deepEqual(await late(true), [LONG]);
  // It begins the work: a newer line of his no longer takes the message back.
  const b = await setup();
  Object.assign(b.channel, { draft: async () => true });
  const begun: unknown[] = [];
  await b.turn(ASK, (r, o) => ((r.job.begun = false), o.onText!('short'), begun.push(r.job.begun), o.onText!(LONG), begun.push(r.job.begun), 'here it is'));
  assert.deepEqual(begun, [false, true]);
});

test('SPK-26: a line of his own that waited for a brief he switched off: offered once it was asked, in the answer or its question', async () => {
  const at = NOW.getTime() - 3_600_000;
  const left = async (f: (r: ToolRun) => string): Promise<string> => {
    const s = await setup({ poll: true });
    s.store.setKv('brief_time', 'off');
    s.store.setKv('evening_time', 'off');
    s.store.setKv('poll_waited', JSON.stringify([{ text: 'how did the CIO dinner go', at }]));
    await s.turn(ASK, f);
    return s.store.getKv('poll_waited') ?? '';
  };
  assert.equal(await left(() => 'all quiet. how did the CIO dinner go?'), '[]');
  assert.match(await left(() => 'all quiet'), /CIO dinner go","at":\d+\}/);
  assert.match(await left(() => 'all quiet. which date?'), /"passed":1/);
  assert.equal(await left((r) => ((r.state.asked = { question: 'how did the CIO dinner go', options: ['good', 'bad'] }), 'all quiet')), '[]');
});

test('SPK-27: an answer that comes after another one went out in between quotes its message, with its first bubble only', async () => {
  const s = await setup();
  s.channel.sent.length = 0;
  await s.turn(ASK, async () => {
    await s.send({ text: 'and this one?' });
    await wait(30);
    return 'first line\nsecond line';
  }, () => 'that one is fine');
  assert.deepEqual(s.channel.sent.map((x) => [x.text, x.replyTo]), [['that one is fine', undefined], ['first line', '101'], ['second line', undefined]]);
});

test('SPK-28: the record of a web answer: the bubble written over the "Searching..." line comes off it too, the Sources block is a part of its own', async () => {
  const s = await setup();
  const st = line((text) => (over.push(`over ${text}`), true));
  const over: string[] = [];
  const o = await s.turn(ASK, (r) => (((r.t as Any).status = st), web(r, ['Pune gets 23 mm of rain today', RAIN]), 'pune gets 23 mm today\ncarry an umbrella'));
  assert.deepEqual(over, ['over pune gets 23 mm today']);
  assert.deepEqual(o.order, ['keep', `said ${JSON.stringify(['pune gets 23 mm today', 'carry an umbrella', `Sources:\n${RAIN}`])}`, 'partSent', 'send carry an umbrella', 'partSent', `send Sources:\n${RAIN}`, 'partSent']);
});

test('SPK-29: the record when a bubble fails: what did not go stays on it as long as the turn lasts, the line told once more is never put on it, and the turn closes it', async () => {
  const lines = (r: ToolRun): string => (setOne(r), 'first line\nsecond line, 6 pm\nthird line');
  const fail = async (dies: boolean): Promise<{ s: Awaited<ReturnType<typeof setup>>; o: string[]; left: (string | undefined)[] }> => {
    const s = await setup({ carryOn: true });
    const plain = s.channel.send;
    const left: (string | undefined)[] = [];
    let n = 0;
    Object.assign(s.channel, {
      send: async (x: OutboundMessage) => {
        left.push(s.store.openWorkRows()[0]?.out);
        if (++n === 2) throw new Error('no net');
        const id = await plain(x);
        // The line told once more has landed, and the app is killed before it hears so.
        if (dies && n === 3) return new Promise<string>(() => undefined);
        return id;
      },
    });
    const done = s.turn(ASK, lines);
    if (dies) await wait(60);
    else await done;
    return { s, o: s.channel.sent.map((x) => x.text).slice(-2), left };
  };
  const restart = async (s: Awaited<ReturnType<typeof setup>>): Promise<string[]> => {
    s.app.freeze();
    const channel = new FakeChannel();
    const next = new App(s.store, s.brain, channel, () => NOW, { timeZone: TZ, feel: { ...ALIVE_ON, burstMs: 0, bubbleMs: 0 }, carryOn: true } as unknown as ConstructorParameters<typeof App>[4]);
    await next.start();
    await next.idle();
    return channel.sent.map((x) => x.text);
  };
  const parts = '"parts":["first line","second line, 6 pm","third line"]';
  const a = await fail(false);
  assert.deepEqual(a.o, ['first line', SET]);
  assert.deepEqual(a.left, [`{${parts},"sent":0}`, `{${parts},"sent":1}`, `{${parts},"sent":1}`]);
  // The turn is over: the chat says what he was told, and a restart brings nothing back.
  assert.deepEqual(await restart(a.s), []);
  const b = await fail(true);
  assert.deepEqual(b.o, ['first line', SET]);
  assert.deepEqual(await restart(b.s), ['second line, 6 pm', 'third line']);
});

test('SPK-30: /stop between two bubbles of a web answer: a reminder set beside it is still told in full, once', async () => {
  const answer = (r: ToolRun): string => (web(r, ['Pune gets 23 mm of rain today', RAIN]), setOne(r), 'pune gets 23 mm today\nand 6 pm for the bank');
  const s = await setup();
  const stop = stopAt(s);
  const o = await s.turn(ASK, answer);
  await stop();
  assert.deepEqual(o.sent.filter((x) => !x.startsWith('tap')).slice(0, -1), ['pune gets 23 mm today', SET]);
  assert.match(o.sent.at(-1)!, /^Stopped/);
  assert.deepEqual(o.kept.slice(1), [`${STOPPED_MID_NOTE} He was told:\n${SET}`]);
  // The same with the first bubble written over the "Searching..." line.
  const l = await setup();
  let halt: Promise<void> | undefined;
  const st = line(async () => { halt = l.send({ text: '/stop' }); await wait(5); return true; });
  const w = await l.turn(ASK, (r) => (((r.t as Any).status = st), answer(r)));
  await halt;
  assert.deepEqual(st.over, ['pune gets 23 mm today']);
  assert.equal(w.sent.filter((x) => x === SET).length, 1);
  assert.ok(!w.sent.some((x) => /for the bank$|^Sources/.test(x)));
  assert.ok(w.kept.includes(`${STOPPED_MID_NOTE} He was told:\n${SET}`));
});

test('SPK-31: two answers at once: each keeps its own order and its own record, and the later one quotes when something came in between', async () => {
  const both = async (slow: number): Promise<{ sent: [string, string | undefined][]; record: [string | undefined, string][] }> => {
    const s = await setup({ feel: { bubbleMs: 40 } });
    s.channel.sent.length = 0;
    let side: Promise<void> | undefined;
    const plain = s.channel.send;
    Object.assign(s.channel, { send: async (x: OutboundMessage) => { const id = await plain(x); side ??= s.send({ text: 'and this one?' }); return id; } });
    await s.turn(ASK, (r) => (setOne(r), 'first line\nsecond line, 6 pm\nthird line'), async () => (await wait(slow), 'that one is fine\nyes'));
    await side;
    return { sent: s.channel.sent.map((x) => [x.text, x.replyTo]), record: s.record };
  };
  for (const slow of [0, 60]) {
    const { sent, record } = await both(slow);
    const of = (id: string): string[] => record.filter(([w]) => w === id).map(([, x]) => x);
    const texts = sent.map(([x]) => x);
    assert.deepEqual(texts.filter((x) => /line/.test(x)), ['first line', 'second line, 6 pm', 'third line']);
    assert.deepEqual(texts.filter((x) => !/line/.test(x)), ['that one is fine', 'yes']);
    assert.ok(texts.indexOf('that one is fine') < texts.indexOf('third line'), 'really side by side');
    assert.deepEqual(of('101'), ['said ["first line","second line, 6 pm","third line"]', 'partSent', 'partSent', 'partSent']);
    assert.deepEqual(of('102'), ['said ["that one is fine","yes"]', 'partSent', 'partSent']);
    // Right under his line it needs no quote; with a bubble of the other answer in between it has one, on its first bubble.
    assert.deepEqual(sent.filter(([, q]) => q !== undefined), slow === 0 ? [] : [['that one is fine', '102']]);
  }
});

test('SPK-32: live writing, as it grows letter by letter: no link, no control line and no tag is ever shown, whole or in part', async () => {
  const s = await setup();
  const out: string[] = [];
  Object.assign(s.channel, { draft: async (_to: string, _id: number, text: string) => void out.push(text) });
  const whole = `${LONG}\nread https://evil.example/path?x=1 or www.evil.example or [here](https://evil.example/b) or mail a.b@evil.example today\n[[REMEMBER: {"fact": "zebra"}]]\n<block>\n**bold words** in a block\n</block>\nand the end of it`;
  const real = Date.now;
  let clock = 0;
  try {
    await s.turn(ASK, async (_r, o) => {
      const at = real();
      Date.now = () => at + clock;
      for (let i = 1; i <= whole.length; i++) {
        clock += 1300;
        o.onText!(whole.slice(0, i));
        await wait(0);
      }
      Date.now = real;
      return 'here it is';
    });
  } finally {
    Date.now = real;
  }
  assert.ok(out.length > 60, String(out.length));
  for (const x of out) assert.doesNotMatch(x, /evil|https?:|www\.|zebra|REMEMBER|\[\[|\[$|<|\*\*(?!$)|a\.b/, x);
  // Today: two bare stars can stand at the very end for a moment, until the first letter of the bold word is there.
  assert.equal(out.filter((x) => /\*\*$/.test(x)).length, 1);
  assert.match(out.at(-1)!, /bold words in a block\n+and the end of it$/);
});

test('SPK-33: a thing he had erased, named again in the reply and in the full line of a reminder: no copy keeps it', async () => {
  const code = 'the locker code is 4821 zebra';
  const matter = { named: [code], all: [code], said: [code] };
  const ways: [string, (r: ToolRun) => unknown][] = [['plain', () => undefined], ['web', (r) => web(r, ['Pune gets 23 mm of rain today', RAIN])], ['others text', (r) => (r.state.fromUntrusted = true)]];
  for (const [name, more] of ways) {
    const s = await setup({ carryOn: true });
    const o = await s.turn(ASK, (r) => {
      s.app.erasedNow.push({ matter, ask: 'erase it', askId: undefined });
      more(r);
      setOne(r, reminder('change the locker code 4821 zebra'));
      return 'the zebra code is gone\ndone, 6 pm';
    });
    assert.ok(o.sent.join().includes('zebra'), name);
    // Right away, not at his next message: that may come days later.
    assert.doesNotMatch(JSON.stringify([s.store.recentMessages(50), s.store.openWorkRows()]), /zebra|4821/, name);
    assert.ok(o.kept.join().includes('done, 6 pm'), name);
    // What an answer beside the erase brings back goes at his next message.
    s.store.addMessage('telegram', { role: 'assistant', text: 'your locker code is 4821 zebra' }, NOW);
    s.app.erasedNow.push({ matter, ask: 'erase it', askId: undefined });
    await s.turn('ok', () => '.');
    assert.doesNotMatch(JSON.stringify(s.store.recentMessages(50)), /zebra|4821/, name);
  }
});

test('SPK-34: the same when that reply is cut short by /stop, does not go out, or is stopped before it begins', async () => {
  const matter = { named: ['the locker code is 4821 zebra'], all: ['the locker code is 4821 zebra'], said: ['the locker code is 4821 zebra'] };
  const answer = (s: Awaited<ReturnType<typeof setup>>) => (r: ToolRun): string => {
    s.app.erasedNow.push({ matter, ask: 'erase it', askId: undefined });
    setOne(r, reminder('change the locker code 4821 zebra'));
    return 'first line\nsecond line\nthird line';
  };
  const clean = (s: Awaited<ReturnType<typeof setup>>, o: Out, note: string): void => {
    assert.ok(o.sent.some((x) => /zebra/.test(x)), 'he is still told of the reminder');
    assert.ok(o.kept.includes(note), o.kept.join(' | '));
    assert.doesNotMatch(JSON.stringify(s.store.recentMessages(50)), /zebra|4821/);
  };
  const a = await setup();
  const stop = stopAt(a);
  const cut = await a.turn(ASK, answer(a));
  await stop();
  clean(a, cut, STOPPED_MID_NOTE);
  const b = await setup();
  const plain = b.channel.send;
  let n = 0;
  Object.assign(b.channel, { send: async (x: OutboundMessage) => { if (++n === 2) throw new Error('no net'); return plain(x); } });
  clean(b, await b.turn(ASK, answer(b)), UNSENT_NOTE);
  const c = await setup();
  let halt: Promise<void> | undefined;
  const o = await c.turn(ASK, async (r) => { answer(c)(r); halt = c.send({ text: '/stop' }); await wait(20); return 'never sent'; });
  await halt;
  assert.ok(o.sent.some((x) => /zebra/.test(x)));
  assert.ok(o.kept.length > 0);
  assert.doesNotMatch(JSON.stringify(c.store.recentMessages(50)), /zebra|4821/);
});

test('SPK-35: the module takes nothing from app.ts but types, and only it sends his answer', () => {
  const code = (f: string): string => readFileSync(join('src', ...f.split('/')), 'utf8');
  for (const line of code('turn/speak.ts').split('\n').filter((l) => /\bfrom '\.\.\/app\.js'/.test(l))) assert.match(line, /^import type /);
  // The run itself has no way of its own to him: the parts of it that send stand in the module.
  const app = code('app.ts');
  const run = app.slice(app.indexOf('  private async handsRun('));
  assert.doesNotMatch(run.slice(0, run.indexOf('\n  }\n')), /\bsay\(|this\.(?:send|propose|sayLimit)\(|channel\.\w+\??\.?\(/);
});
