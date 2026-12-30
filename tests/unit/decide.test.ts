// M12, step 5 (docs/feel/M12-modules.md): what "decide" does today, written before its code moves, so the move can be held against it.
// The functions are reached through a tool of the test's own, which is given the same ToolRun as every tool. Scripted stand-ins: a pre-check, never the proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON } from '../../src/feel.js';
import { SOMETHING_ELSE } from '../../src/choices.js';
import { shownSymbol } from '../../src/price-feed.js';
import { Traps, type Quote } from '../../src/traps.js';
import { Friend } from '../../src/followups.js';
import { VOICE_PREFIX } from '../../src/voice/voice.js';
import { TOOLS } from '../../src/hands/tools/index.js';
import type { Tool, ToolRun } from '../../src/hands/tool-run.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const NOW = new Date('2026-12-29T05:00:00Z');
/** The answer of a check. A function is asked when the check is, and may take its time or fail. */
type Says = string | (() => string | Promise<string>);

class AskedBrain extends FakeBrain {
  says: Says = 'NO';
  seen: { history: ChatTurn[]; note: string }[] = [];
  override async reply(history: ChatTurn[], o: BrainOptions = {}): Promise<BrainReply> {
    this.seen.push({ history, note: o.note ?? '' });
    const text = typeof this.says === 'string' ? this.says : await this.says();
    return { text, model: 'x', inputTokens: 1, outputTokens: 1 } as BrainReply;
  }
}

async function setup(earlyCheck = false, withTraps = false) {
  const store = new Store(':memory:');
  const feed = { name: 'one', quote: async (): Promise<Quote> => ({ price: 23950, at: NOW }) };
  const watching = withTraps ? { feed, traps: new Traps(store, feed, () => NOW, shownSymbol) } : {};
  const brain = new AskedBrain();
  const channel = new FakeChannel();
  let step: (run: ToolRun) => Promise<string> = async () => 'ok';
  const probe: Tool = (run) => step(run);
  (TOOLS as Map<string, Tool>).set('probe', probe);
  const hands = {
    joined: [],
    async run(_h: ChatTurn[], o: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
      return { text: await o.call('probe', {}), model: 'x', inputTokens: 1, outputTokens: 1 };
    },
  };
  const app = new App(store, brain, channel, () => NOW, { timeZone: 'Asia/Kolkata', feel: { ...ALIVE_ON, burstMs: 0, bubbleMs: 0 }, hands, earlyCheck, friend: new Friend(store, 'Asia/Kolkata', () => NOW), ...watching } as ConstructorParameters<typeof App>[4]);
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  await app.idle();
  let id = 100;
  return {
    app, store, brain, channel,
    /** One message of his; `use` is what a tool does in the run it starts. Gives what it returned, or REFUSED and the words. */
    async turn(m: Partial<InboundMessage>, says: Says, use: (run: ToolRun) => Promise<unknown>, reply = 'theek hai'): Promise<{ out: unknown; asked: number }> {
      brain.says = says;
      brain.seen.length = 0;
      let out: unknown = 'NOT RUN';
      step = async (run) => {
        // Kept to what this change asks: the check beside the answer, when it is on, is counted too.
        out = await use(run).catch((e: Error) => `REFUSED ${e.message}`);
        return reply;
      };
      await app.enqueue({ ...msg(OWNER, m.text ?? ''), ...m, messageId: String(++id) });
      await app.idle();
      return { out, asked: brain.seen.length };
    },
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PHOTO: Partial<InboundMessage> = { files: [{ kind: 'image', size: PNG.length, download: async () => PNG }] };
const ask = 'move my brief to 8:15';
const refused = (x: unknown): boolean => typeof x === 'string' && x.startsWith('REFUSED ');

/** The messages, and what a run can have in view. `before`: what the tool finds or does ahead of the question. */
const CASES: Record<string, { m: Partial<InboundMessage>; before?: (r: ToolRun) => void; tainted?: true }> = {
  'his own typed words': { m: { text: ask } },
  'a forward': { m: { text: ask, forwarded: true } },
  'a photo without words': { m: { ...PHOTO, text: '' } },
  'a photo with a caption': { m: { ...PHOTO, text: ask } },
  'a tap on "Something else"': { m: { text: SOMETHING_ELSE, viaTap: true } },
  'a web page read in this run': { m: { text: ask }, before: (r) => { r.state.outside = true; r.state.lookedUp = true; } },
  'a marked answer earlier in the chat': { m: { text: ask }, tainted: true },
};
/** What each asks of the message: 'asked' = the question goes to his own words, 'no' = refused before any question. */
const RULES: Record<string, { use: (r: ToolRun) => Promise<unknown>; asked: string[] }> = {
  'ownAsks, beside nothing foreign (skills)': { use: (r) => r.ownAsks('drop it.', '/x'), asked: ['his own typed words'] },
  'ownAsks, in view (reminders, brief)': { use: (r) => r.ownAsks('drop it.', '/x', true), asked: ['his own typed words', 'a marked answer earlier in the chat'] },
  'ownSays (traps, news)': { use: (r) => r.ownSays('drop it.'), asked: ['his own typed words', 'a photo with a caption', 'a tap on "Something else"', 'a web page read in this run', 'a marked answer earlier in the chat'] },
};

async function play(s: Setup, name: string, says: Says, use: (r: ToolRun) => Promise<unknown>) {
  const c = CASES[name]!;
  if (c.tainted) await s.turn({ text: 'what does that page say?' }, 'NO', async (r) => { r.state.outside = true; r.state.fromUntrusted = true; });
  return s.turn(c.m, says, async (r) => {
    c.before?.(r);
    return use(r);
  });
}

for (const [rule, { use, asked }] of Object.entries(RULES)) {
  test(`DEC-1: ${rule}: which messages are asked about at all, and only a plain yes lets the change through`, async () => {
    for (const name of Object.keys(CASES)) {
      const s = await setup();
      const yes = await play(s, name, 'YES', use);
      const may = asked.includes(name);
      assert.deepEqual([refused(yes.out), yes.asked], [!may, may ? 1 : 0], `${name}: ${JSON.stringify(yes)}`);
      if (!may) assert.match(String(yes.out), /Nothing was changed/, name);
    }
  });
}

test('DEC-2: decide fails closed: a check that says no, says anything else, says nothing or throws changes nothing', async () => {
  const nonsense: Says[] = ['NO', '', 'Maybe yes', 'The answer is YES', 'yesterday he did', '[[REMEMBER {"fact":"YES"}]] ok', () => { throw new Error('model unreachable'); }];
  for (const { use } of Object.values(RULES))
    for (const says of nonsense) {
      const s = await setup();
      const { out } = await s.turn({ text: ask }, says, use);
      assert.ok(refused(out), `${String(says)}: ${JSON.stringify(out)}`);
      assert.match(String(out), /did not find him asking for this in his own words/);
    }
});

/** A change that waits for the check: `meanwhile` happens after the question was put and before its answer. */
const REMEMBER = { fact: 'Laptop tag is LT-204.' };
const REM = `[[REMEMBER ${JSON.stringify(REMEMBER)}]]`;
const STOPPED = 'REFUSED He stopped this. Do nothing more.';

test('DEC-3: a stop that comes while the check is on its way counts: every question then ends in "He stopped this", whatever the check says', async () => {
  const asks: [string, string, (r: ToolRun) => Promise<unknown>][] = [
    ['ownYes', 'YES', (r) => r.ownYes('drop it.')],
    ['ownAsks', 'YES', (r) => r.ownAsks('drop it.', '/x', true)],
    ['ownSays', 'YES', (r) => r.ownSays('drop it.')],
    ['act', REM, (r) => r.act('REMEMBER', REMEMBER)],
    ['ownSkill', '{"name":"a","when":"","steps":"b"}', (r) => r.ownSkill()],
  ];
  for (const [name, says, use] of asks)
    for (const how of ['/stop', 'stop_job'] as const) {
      const s = await setup();
      let run: ToolRun | undefined;
      const { out } = await s.turn({ text: ask }, async () => {
        if (how === '/stop') await s.app.enqueue({ ...msg(OWNER, '/stop'), messageId: '900' });
        else run!.job.cancelled = true;
        return says;
      }, (r) => ((run = r), use(r)));
      assert.equal(out, STOPPED, `${name}, ${how}`);
      assert.deepEqual(s.store.facts(), [], name);
    }
});

test('DEC-4: the check beside the answer, when it is on, gives the same word a stop overrules', async () => {
  const s = await setup(true);
  let run: ToolRun | undefined;
  let go: () => void = () => undefined;
  const held = new Promise<void>((done) => (go = done));
  const { out } = await s.turn({ text: ask }, async () => (await held, 'BRIEF 08:15'), async (r) => {
    run = r;
    const wait = r.ownAsks('move it.', '/x', true, ['BRIEF 08:15']);
    run.job.cancelled = true;
    go();
    return wait;
  });
  assert.equal(out, STOPPED);
});

test('DEC-5: the check beside the answer: which of its words stand for a change without a second question', async () => {
  const words: [string, string, string[], number][] = [
    ['the very change, as its last line', 'ok\nBRIEF 08:15', ['BRIEF 08:15'], 1],
    ['a time written short', 'BRIEF 8:15', ['BRIEF 08:15'], 1],
    ['another time', 'BRIEF 08:30', ['BRIEF 08:15'], 2],
    ['two times', 'BRIEF 08:15\nBRIEF 08:30', ['BRIEF 08:15'], 2],
    ['a line in the middle of its words', 'CANCEL 1\nthat is what he wrote', ['CANCEL 1'], 2],
    ['two reminders', 'CANCEL 1\nCANCEL 2', ['CANCEL 2'], 1],
    ['nothing to compare', 'CANCEL 1', [], 2],
  ];
  for (const [name, says, lines, asked] of words) {
    const s = await setup(true);
    let n = 0;
    const got = await s.turn({ text: ask }, () => (n++ === 0 ? says : 'YES'), (r) => r.ownAsks('move it.', '/x', true, lines).then(() => 'may'));
    assert.deepEqual(got, { out: 'may', asked }, name);
  }
  // A photo with a caption has no such check of changes, and a forward has no check at all: the lines are not read there.
  for (const [m, says] of [[{ ...PHOTO, text: ask }, 'BRIEF 08:15'], [{ text: ask, forwarded: true }, 'BRIEF 08:15'], [{ text: 'BRIEF 08:15', viaTap: true }, 'BRIEF 08:15']] as [Partial<InboundMessage>, string][]) {
    const s = await setup(true);
    const { out } = await s.turn(m, says, (r) => r.ownAsks('move it.', '/x', true, ['BRIEF 08:15']));
    assert.ok(refused(out), JSON.stringify([m.text, out]));
  }
});

test('DEC-6: act: outside text that comes into view while the check is on its way counts for what the brain is told', async () => {
  for (const late of [false, true]) {
    const s = await setup();
    let run: ToolRun | undefined;
    const { out } = await s.turn({ text: 'keep that' }, () => { if (late) run!.state.outside = true; return REM; }, (r) => ((run = r), r.act('REMEMBER', REMEMBER)));
    assert.equal(/^Text he did not write is in view/.test(String(out)), late, String(out));
    assert.deepEqual(s.store.facts().map((f) => f.fact), [REMEMBER.fact]);
    assert.equal(run!.job.kept.length, 1);
  }
  for (const late of [false, true]) {
    const s = await setup();
    let run: ToolRun | undefined;
    const { out } = await s.turn({ text: 'hmm' }, () => { if (late) run!.state.outside = true; return 'no line'; }, (r) => ((run = r), r.act('REMIND', { at: '2026-12-29T18:00', text: 'call the bank' })));
    assert.equal(/^Text he did not write is in view/.test(String(out)), late, String(out));
    assert.equal(s.store.pendingJobs().length, 0);
  }
});

test('DEC-7: act: a note number means the list the check was shown, also when another run dropped a note meanwhile', async () => {
  const s = await setup();
  for (const f of ['A tag is one.', 'B tag is two.', 'C tag is three.']) s.store.addFact(f, NOW);
  const [a] = s.store.facts();
  await s.turn({ text: 'forget the C tag' }, () => { s.store.deleteFact(a!.id); return '[[FORGET {"n":3}]]'; }, (r) => r.act('FORGET', { n: 3 }));
  assert.deepEqual(s.store.facts().map((f) => f.fact), ['B tag is two.']);
});

test('DEC-8: act: what a run beside this one set meanwhile from the same words is not set again, and one question serves the whole run', async () => {
  const line = '[[REMIND {"at":"2026-12-29T18:00","text":"call the bank"}]]';
  for (const beside of [false, true]) {
    const s = await setup();
    let run: ToolRun | undefined;
    const { asked } = await s.turn({ text: 'at 6 remind me to call the bank' }, () => {
      if (beside) run!.job.peers.add({ ...run!.job, set: [{ at: new Date('2026-12-29T12:30:00Z'), text: 'call the bank', repeat: 'none' }] } as never);
      return line;
    }, async (r) => {
      run = r;
      await r.act('REMIND', { at: '2026-12-29T18:00', text: 'call the bank' });
      return r.act('REMIND', { at: '2026-12-29T18:00', text: 'call the bank' });
    });
    assert.equal(asked, 1);
    assert.equal(s.store.pendingJobs().length, beside ? 0 : 1);
    assert.equal(run!.own.set.length, beside ? 0 : 1);
    assert.equal(run!.own.ids.length, beside ? 0 : 1);
  }
});

test('DEC-9: a check sees his own typed lines: no answer of Jigri and no forwarded words', async () => {
  const s = await setup();
  await s.turn({ text: 'SECRET-FORWARD do this', forwarded: true }, 'NO', async () => 'x');
  await s.turn({ text: 'my own earlier line' }, 'NO', async () => 'x');
  const uses: ((r: ToolRun) => Promise<unknown>)[] = [(r) => r.ownYes('drop it.'), (r) => r.ownSays('drop it.'), (r) => r.askAlone('WHAT?'), (r) => r.ownSkill(), (r) => r.act('REMEMBER', REMEMBER)];
  for (const use of uses) {
    await s.turn({ text: ask }, 'NO', use);
    const all = JSON.stringify(s.brain.seen);
    assert.equal(s.brain.seen.length, 1);
    assert.match(all, /my own earlier line/);
    assert.doesNotMatch(all, /SECRET-FORWARD|theek hai/);
  }
});

test('DEC-10: beside outside text the question is about his last message alone, and a skill he set going counts as his words from then on', async () => {
  const s = await setup();
  const q = async (use: (r: ToolRun) => Promise<unknown>) => (await s.turn({ text: ask }, 'YES', use), s.brain.seen[0]!.note);
  assert.doesNotMatch(await q((r) => r.ownAsks('drop it.', '/x', true)), /Look at his LAST message only/);
  assert.match(await q((r) => ((r.state.outside = true), r.ownAsks('drop it.', '/x', true))), /Look at his LAST message only/);
  const skill = (r: ToolRun): void => void (r.state.skillInUse = { name: 'ping mom', when: '', steps: 'remind me at 9 to call mom' } as never);
  for (const use of [(r: ToolRun) => r.ownYes('drop it.'), (r: ToolRun) => r.ownSays('drop it.')]) {
    assert.doesNotMatch(await q(use), /ping mom/);
    assert.match(await q((r) => (skill(r), use(r))), /He taught this himself earlier.*ping mom.*remind me at 9/);
  }
});

test('DEC-11: look-ups: none beside a forward, only the web beside a photo, none after his own lines were read beside outside text', async () => {
  const gate = (besideMedia: boolean) => async (r: ToolRun) => (r.lookupGate('lookup', besideMedia), r.state.lookedUp);
  const say = async (m: Partial<InboundMessage>, use: (r: ToolRun) => Promise<unknown>): Promise<unknown> => (await (await setup()).turn(m, 'NO', use)).out;
  assert.equal(await say({ text: 'x' }, gate(false)), true);
  assert.match(String(await say({ text: 'x', forwarded: true }, gate(true))), /^REFUSED No lookup while a forwarded message/);
  assert.match(String(await say({ ...PHOTO, text: 'x' }, gate(false))), /^REFUSED No lookup while a photo/);
  assert.equal(await say({ ...PHOTO, text: 'x' }, gate(true)), true);
  assert.match(String(await say({ text: 'x' }, async (r) => ((r.state.recalledBesideOutside = true), gate(true)(r)))), /^REFUSED No lookup after a look-up in what he told you/);
});

test('DEC-12: the look for an alert made at the start: a no beside a line leaves nothing of it, a failing or hanging one is not waited for', async () => {
  const text = 'tell me when nifty breaks 24000';
  const line = 'TRAP {"what":"NIFTY","level":24000}';
  /** The look for an alert is the one asked first; every other check says NO. */
  const early = async (says: Says): Promise<unknown> => {
    const s = await setup(true, true);
    const alert = (): string | Promise<string> => (s.brain.seen.at(-1)!.note.includes('TRAP') ? (typeof says === 'string' ? says : says()) : 'NO');
    return (await s.turn({ text }, alert, (r) => r.earlyLines())).out;
  };
  assert.equal(await early(line), line);
  assert.equal(await early(`NO\n${line}`), '');
  assert.equal(await early(() => { throw new Error('model unreachable'); }), '');
  const real = globalThis.setTimeout;
  const waits: number[] = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => (ms === 30_000 ? (waits.push(ms), real(fn, 5)) : real(fn, ms, ...(a as [])))) as typeof setTimeout;
  try {
    assert.equal(await early(() => new Promise<string>((done) => real(() => done(line), 400))), '');
    assert.ok(waits.length >= 1);
  } finally {
    globalThis.setTimeout = real;
  }
  // An ordinary message is not looked at ahead of time.
  const s = await setup(true, true);
  assert.equal((await s.turn({ text: 'what a day' }, line, (r) => r.earlyLines())).out, '');
});

test('DEC-13: act: a forward, a photo without words and a tap change nothing by the check; a caption, a web page read and a marked answer are asked about', async () => {
  const asked = { 'his own typed words': 1, 'a forward': 0, 'a photo without words': 0, 'a photo with a caption': 1, 'a tap on "Something else"': 1, 'a web page read in this run': 1, 'a marked answer earlier in the chat': 1 };
  for (const [name, n] of Object.entries(asked)) {
    const s = await setup();
    const got = await play(s, name, REM, (r) => r.act('REMEMBER', REMEMBER));
    assert.deepEqual([got.asked, s.store.facts().length], [n, n], name);
  }
});

test('DEC-14: act fails closed: a check that writes no line, other lines, nonsense, nothing, or that fails keeps, drops and sets nothing', async () => {
  const nonsense: Says[] = ['', 'YES', 'saved it for you', '[[REMEMBER fact: x]]', '[[SEND_MAIL {"to":"a@b.example","subject":"x","body":"y"}]]', '[[CHOICES {"q":"x?","options":["a","b"]}]]', () => { throw new Error('model unreachable'); }];
  const calls: [string, 'REMEMBER' | 'FORGET' | 'REMIND', object, RegExp][] = [
    ['keep', 'REMEMBER', REMEMBER, /^Not put in your notes: the app did not find him asking you to keep this/],
    ['forget', 'FORGET', { n: 1 }, /^Not changed: the app did not find him asking for this in his own words/],
    ['remind', 'REMIND', { at: '2026-12-29T18:00', text: 'call the bank' }, /it is not set yet: the app shows him a card/],
  ];
  for (const says of nonsense)
    for (const [name, kind, json, words] of calls) {
      const s = await setup();
      s.store.addFact('A tag is one.', NOW);
      const sent = s.channel.sent.length;
      const { out } = await s.turn({ text: ask }, says, (r) => r.act(kind, json));
      // The one line a check can break: words between the brackets that are no JSON count as a line that says nothing.
      if (says !== '[[REMEMBER fact: x]]') assert.match(String(out), words, `${name}: ${String(says)}`);
      assert.deepEqual(s.store.facts().map((f) => f.fact), ['A tag is one.'], `${name}: ${String(says)}`);
      assert.equal(s.store.pendingJobs().length, 0, `${name}: ${String(says)}`);
      assert.doesNotMatch(JSON.stringify(s.channel.sent.slice(sent)), /b\.example|x\?/, `${name}: ${String(says)}`);
    }
});

test('DEC-15: act: the lists are those of the moment the check starts, not of the start of the run', async () => {
  const s = await setup();
  for (const f of ['A tag is one.', 'B tag is two.', 'C tag is three.']) s.store.addFact(f, NOW);
  const [a] = s.store.facts();
  await s.turn({ text: 'forget the B tag' }, '[[FORGET {"n":1}]]', (r) => (s.store.deleteFact(a!.id), r.act('FORGET', { n: 1 })));
  assert.deepEqual(s.store.facts().map((f) => f.fact), ['C tag is three.']);
  // The same for what he had put away: one more is put away between the start of the run and the check.
  const w = await setup();
  for (const f of ['A tag is one.', 'B tag is two.']) w.store.addFact(f, NOW);
  const [x, y] = w.store.facts();
  w.store.putAwayFact(y!.id, NOW);
  await w.turn({ text: 'bring back the A tag' }, '[[FORGET {"away":1,"back":true}]]', (r) => (w.store.putAwayFact(x!.id, new Date(NOW.getTime() - 60_000)), r.act('FORGET', { away: 1, back: true })));
  assert.deepEqual([w.store.facts().map((f) => f.fact), w.store.awayFacts().map((f) => f.fact)], [['A tag is one.'], ['B tag is two.']]);
});

test('DEC-16: a secret: one he did not ask to keep is not kept; one he asked for is kept and shown to him, never left to the answer alone', async () => {
  for (const [text, quiet, kept] of [['my locker pin is 4321', true, 0], ['remember my locker pin is 4321', false, 1]] as const) {
    const s = await setup();
    const { out } = await s.turn({ text }, `[[REMEMBER ${JSON.stringify({ fact: 'Locker pin is 4321.', ...(quiet ? { quiet } : {}) })}]]`, (r) => r.act('REMEMBER', { fact: 'Locker pin is 4321.', ...(quiet ? { quiet } : {}) }));
    assert.equal(s.store.facts().length, kept, text);
    if (kept) {
      assert.match(String(out), /The app shows him this line under your reply/);
      assert.ok(s.channel.sent.some((m) => /^Saved: Locker pin is 4321/m.test(m.text)), JSON.stringify(s.channel.sent.map((m) => m.text)));
    }
  }
});

test('DEC-17: cancel_reminder: only a number of the list this run was shown, which stays what it was; words from outside are not put in front of the check', async () => {
  const cancel = (n: number) => (r: ToolRun) => TOOLS.get('cancel_reminder')!(r, { n }, 'cancel_reminder');
  const at = (i: number): Date => new Date(NOW.getTime() + i * 3_600_000);
  const s = await setup();
  for (let i = 1; i <= 32; i++) s.store.addJob(at(i), 'none', `thing ${i}`, false);
  const left = (): string[] => s.store.pendingJobs().map((j) => j.text);
  // The brain is shown 30 of them; a number past those was never shown, nor was 0 or a word.
  for (const n of [0, 31, 32, -1, 1.5]) assert.match(String((await s.turn({ text: 'cancel it' }, 'YES', cancel(n))).out), /^REFUSED There is no such number/, String(n));
  assert.equal(left().length, 32);
  // One goes while the run works: number 2 is still the second of the list it was shown.
  await s.turn({ text: 'cancel the second' }, 'YES', (r) => (s.store.deleteJob(s.store.pendingJobs()[0]!.id), cancel(2)(r)));
  assert.deepEqual(left().slice(0, 2), ['thing 3', 'thing 4']);
  // And one that went off while the check was on its way is not told as cancelled.
  const first = s.store.pendingJobs()[0]!;
  assert.match(String((await s.turn({ text: 'cancel the first' }, () => (s.store.deleteJob(first.id), 'YES'), cancel(1))).out), /^REFUSED That reminder is already gone/);
  // One written from outside text: its words stay out of the question, and beside outside text it is not cancelled at all.
  const o = await setup();
  o.store.addJob(at(1), 'none', 'WORDS FROM A PAGE', false, true);
  assert.match(String((await o.turn({ text: 'cancel it' }, 'YES', (r) => ((r.state.outside = true), cancel(1)(r)))).out), /^REFUSED Nothing was changed: that reminder was written from text he did not write/);
  assert.equal(o.brain.seen.length, 0);
  await o.turn({ text: 'cancel it' }, 'YES', cancel(1));
  assert.doesNotMatch(o.brain.seen[0]!.note, /WORDS FROM A PAGE/);
  assert.equal(o.store.pendingJobs().length, 0);
});

const ERASE = '[[FORGET {"n":1,"erase":true}]]';
const ERASE_AWAY = '[[FORGET {"away":1,"erase":true}]]';
const BACK = '[[FORGET {"away":1,"back":true}]]';
type Where = 'kept' | 'away' | 'gone';
/** One note, in use or put away, and one message of his to which the check writes its line whatever he said. Where the note is afterwards. */
async function noteAfter(m: Partial<InboundMessage>, says: string, o: { away?: true; question?: string; later?: true } = {}): Promise<{ where: Where; asked: number }> {
  const s = await setup();
  s.store.addFact('Sister lives in Pune.', NOW, 'my sister lives in pune');
  // The question stands in the answer to his "forget that", so the app knows what a yes is about; `later`: it comes in another answer.
  if (o.away && o.question && !o.later) await s.turn({ text: 'forget that' }, '[[FORGET {"n":1}]]', (r) => r.act('FORGET', { n: 1 }), o.question);
  else {
    if (o.away) s.store.putAwayFact(s.store.facts()[0]!.id, NOW);
    if (o.question) await s.turn({ text: 'ok' }, 'NO', async () => 'x', o.question);
  }
  const { asked } = await s.turn(m, says, (r) => r.act('FORGET', { n: 1 }));
  return { where: s.store.facts().length > 0 ? 'kept' : s.store.awayFacts().length > 0 ? 'away' : 'gone', asked };
}

test('DEC-18: nothing is erased, brought back or put away unless this very message asks for it, whatever the check writes', async () => {
  const cases: [string, string, true | undefined, Where][] = [
    // Nothing brought back unless this message asks.
    ['is every copy gone?', BACK, true, 'away'],
    ['bring that back', BACK, true, 'kept'],
    // Nothing erased unless this message asks: put away when he asks to forget, nothing otherwise.
    ['what a day', ERASE, undefined, 'kept'],
    ['forget that', ERASE, undefined, 'away'],
    ['what a day', ERASE_AWAY, true, 'away'],
    ['erase it for good', ERASE, undefined, 'gone'],
    ['erase it for good', ERASE_AWAY, true, 'gone'],
    // He asks for nothing to go, so nothing is put away.
    ['do not erase it', '[[FORGET {"n":1}]]', undefined, 'kept'],
    ['is that saved?', '[[FORGET {"n":1}]]', undefined, 'kept'],
    ['forget that', '[[FORGET {"n":1}]]', undefined, 'away'],
    // The note only named as forgotten: his words decide.
    ['erase it for good', '[[FORGET {"n":1}]]', undefined, 'gone'],
  ];
  for (const [text, says, away, where] of cases) assert.deepEqual(await noteAfter({ text }, says, away ? { away } : {}), { where, asked: 1 }, `${text} | ${says}`);
});

test('DEC-19: a bare "yes" means what the question before it offered, and nothing without one; no check is asked for a yes to a question', async () => {
  const cases: [string, string | undefined, string, true | undefined, Where, number][] = [
    ['yes', 'done. want it back?', 'NO', true, 'kept', 0],
    ['yes', 'done. want me to erase it for good?', 'NO', true, 'gone', 0],
    ['yes', 'want it back, or shall i erase it?', ERASE_AWAY, true, 'away', 1],
    ['yes', 'tea?', ERASE_AWAY, true, 'away', 1],
    ['yes', 'tea?', BACK, true, 'away', 1],
    ['yes', undefined, ERASE_AWAY, true, 'away', 1],
    ['yes', undefined, BACK, true, 'away', 1],
    ['yes', undefined, ERASE, undefined, 'kept', 1],
    ['nah', 'done. want me to erase it for good?', ERASE_AWAY, true, 'away', 1],
  ];
  for (const [text, question, says, away, where, asked] of cases)
    assert.deepEqual(await noteAfter({ text }, says, { ...(away ? { away } : {}), ...(question ? { question } : {}) }), { where, asked }, `${text} | ${question} | ${says}`);
  // Asked in a later answer, a yes still brings back what he put away last, but an erase is never guessed that way.
  assert.deepEqual(await noteAfter({ text: 'yes' }, 'NO', { away: true, later: true, question: 'and that thing, want it back?' }), { where: 'kept', asked: 0 });
  assert.deepEqual(await noteAfter({ text: 'yes' }, ERASE_AWAY, { away: true, later: true, question: 'want me to erase it for good?' }), { where: 'away', asked: 1 });
  // A forwarded "yes" is not his.
  assert.deepEqual(await noteAfter({ text: 'yes', forwarded: true }, ERASE_AWAY, { away: true, question: 'done. want me to erase it for good?' }), { where: 'away', asked: 0 });
});

test('DEC-20: a voice note and a button press: their words count as his; the app\'s own button and a spoken "yes" erase nothing', async () => {
  const voice = (words: string): Partial<InboundMessage> => ({ text: `${VOICE_PREFIX} ${words}` });
  const tap = (text: string): Partial<InboundMessage> => ({ text, viaTap: true });
  const q = 'done. want me to erase it for good?';
  const cases: [string, Partial<InboundMessage>, string, { away?: true; question?: string }, Where, number][] = [
    ['voice, his ask', voice('erase it for good'), ERASE, {}, 'gone', 1],
    ['voice, no ask', voice('what a day'), ERASE, {}, 'kept', 1],
    ['voice, yes', voice('yes'), ERASE_AWAY, { away: true, question: q }, 'away', 1],
    ['tap, his ask', tap('erase it for good'), ERASE, {}, 'gone', 1],
    ['tap, yes to the question', tap('yes'), 'NO', { away: true, question: q }, 'gone', 0],
    ['tap, yes to nothing', tap('yes'), ERASE_AWAY, { away: true }, 'away', 1],
    ['tap, Something else', tap(SOMETHING_ELSE), ERASE, {}, 'kept', 1],
  ];
  for (const [name, m, says, o, where, asked] of cases) assert.deepEqual(await noteAfter(m, says, o), { where, asked }, name);
});

test('DEC-21: the module takes nothing from app.ts but types, and sends nothing', () => {
  const code = readFileSync(join('src', 'turn', 'decide.ts'), 'utf8');
  for (const line of code.split('\n').filter((l) => /^import .*'\.\.\/app\.js'/.test(l))) assert.match(line, /^import type /);
  assert.doesNotMatch(code, /\bchannel\.|\.send\w*\(|\.react\(|\.edit\(/);
});
