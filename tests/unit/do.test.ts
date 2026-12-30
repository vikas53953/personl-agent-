// M12, step 5 (docs/feel/M12-modules.md): what "do" does today, written before its code moves: the gate of every tool call, "done" once it is on disk,
// starting again, what other work did meanwhile. Scripted stand-ins: a pre-check, never the proof.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON } from '../../src/feel.js';
import { PlanLimit } from '../../src/plan-limit.js';
import { TEXT } from '../../src/app-text.js';
import { LOST_CALL, LOST_CALL_NOTE } from '../../src/agent/agent-brain.js';
import { TOOLS } from '../../src/hands/tools/index.js';
import type { Tool, ToolRun } from '../../src/hands/tool-run.js';
import type { Step } from '../../src/agent/steps.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const NOW = new Date('2026-12-29T05:00:00Z');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PHOTO: Partial<InboundMessage> = { files: [{ kind: 'image', size: PNG.length, download: async () => PNG }] };
type Given = BrainOptions & { call: ToolCall; onStep: (s: Step) => void; deep?: boolean; hard?: boolean; stall?: boolean; signal: AbortSignal };
/** One start of the run: what the brain does with its tools and what it answers. `use` gives the ToolRun a tool is handed. */
type Try = (o: Given, use: (name: string, f: (r: ToolRun) => Promise<unknown>) => Promise<string>) => Promise<string>;

async function setup(opts: Record<string, unknown> = {}) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const channel = new FakeChannel();
  const files: string[] = [];
  Object.assign(channel, { sendFile: async (_to: string, name: string) => (files.push(name), '1') });
  let step: (r: ToolRun) => Promise<unknown> = async () => 'ok';
  const probe: Tool = async (r) => String(await step(r));
  for (const name of ['probe', 'save_probe']) (TOOLS as Map<string, Tool>).set(name, probe);
  const tries: Try[] = [];
  const starts: Given[] = [];
  const hands = {
    joined: [],
    async run(_h: ChatTurn[], o: Given): Promise<BrainReply> {
      starts.push(o);
      const now = tries.shift() ?? (async () => 'theek hai');
      // The real runner ends when its signal does.
      const ended = new Promise<never>((_, no) => o.signal.addEventListener('abort', () => no(new Error('aborted')), { once: true }));
      ended.catch(() => undefined);
      const text = await Promise.race([now(o, (name, f) => ((step = f), o.call(name, {}))), ended]);
      return { text, model: 'x', inputTokens: 1, outputTokens: 1 };
    },
  };
  const app = new App(store, brain, channel, () => NOW, { timeZone: 'Asia/Kolkata', feel: { ...ALIVE_ON, burstMs: 0, bubbleMs: 0 }, hands, earlyCheck: false, ...opts } as unknown as ConstructorParameters<typeof App>[4]);
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  await app.idle();
  channel.sent.length = 0;
  let id = 100;
  const send = (m: Partial<InboundMessage>): Promise<void> => app.enqueue({ ...msg(OWNER, m.text ?? ''), at: NOW, ...m, messageId: String(++id) });
  return {
    app, store, brain, channel, files, starts, send,
    log: (): string[] => store.auditRows().map((r) => `${r.kind} ${r.detail}`),
    /** One message of his, each start of its run played by the next of `runs`. Gives what he was sent. */
    async turn(m: Partial<InboundMessage>, ...runs: Try[]): Promise<string[]> {
      tries.push(...runs);
      starts.length = 0;
      channel.sent.length = 0;
      await send(m);
      await app.idle();
      return channel.sent.map((x) => (x as { text: string }).text);
    },
  };
}
const said = (p: Promise<unknown>): Promise<string> => p.then(String, (e: Error) => `REFUSED ${e.message}`);
const own: Partial<InboundMessage> = { text: 'what is on today?' };
const STOPPED = 'REFUSED He stopped this. Do nothing more.';
const NOT_ON_DISK = /it is done, but not on disk yet/;
const work = (what: string) => ({ what, startedAt: NOW, bornAt: 0, cancelled: false, peers: new Set(), sent: [], set: [], done: [], check: new AbortController() });

test('DO-1: the gate: a tool that does not exist, one of a run that is over, one after his stop; only a reaction leaves the work unbegun', async () => {
  const s = await setup();
  let out = '';
  let late: ToolCall | undefined;
  const begun: boolean[] = [];
  await s.turn(own, async (o) => {
    out = await said(o.call('no_such_tool', {}));
    late = o.call;
    return 'theek hai';
  });
  assert.equal(out, 'REFUSED There is no such tool.');
  assert.equal(await said(late!('probe', {})), STOPPED);

  await s.turn(own, async (o, use) => {
    const job = [...s.app.jobs][0]!;
    begun.push(job.begun === true);
    await said(o.call('react', { emoji: '👍' }));
    begun.push(job.begun === true);
    await use('probe', async () => 'ok');
    begun.push(job.begun === true);
    return 'theek hai';
  });
  assert.deepEqual(begun, [false, false, true]);

  let after = '';
  let ran = false;
  const texts = await s.turn(own, async (o, use) => {
    await s.send({ text: '/stop' });
    after = await said(use('probe', async () => { ran = true; }));
    return 'never sent';
  });
  assert.equal(after, STOPPED);
  assert.equal(ran, false);
  assert.ok(!texts.includes('never sent'));
});

test('DO-2: a run that another run stopped does nothing more and says nothing', async () => {
  const s = await setup();
  let after = '';
  const texts = await s.turn(own, async (o, use) => {
    await use('probe', async (r) => { r.job.cancelled = true; });
    after = await said(use('probe', async () => 'ok'));
    return 'never sent';
  });
  assert.equal(after, STOPPED);
  assert.deepEqual(texts, []);
});

test('DO-3: "done" waits for the disk where something was kept, says so when it is slow, and nowhere else', async () => {
  const s = await setup();
  let waits: number[] = [];
  const disk = (soon: boolean): void => void Object.assign(s.store, { savedSoon: async (ms: number) => (waits.push(ms), soon) });
  const answers = async (...f: [string, string][]): Promise<string[]> => {
    const out: string[] = [];
    waits = [];
    await s.turn(own, async (_o, use) => {
      for (const [name, says] of f) out.push(await use(name, async () => says));
      return 'theek hai';
    });
    return out;
  };
  disk(true);
  assert.deepEqual(await answers(['save_probe', 'Saved.'], ['probe', 'Read.']), ['Saved.', 'Read.']);
  assert.deepEqual(waits, [20_000]);
  disk(false);
  const [kept, read, erase] = await answers(['save_probe', 'Saved.'], ['probe', 'Read.'], ['save_probe', TEXT.eraseUnsaved]);
  assert.match(kept!, /^Saved\. \(/);
  assert.match(kept!, NOT_ON_DISK);
  assert.equal(read, 'Read.');
  assert.equal(erase, TEXT.eraseUnsaved);
});

test('DO-4: other work that ends while this run goes on is told with the next tool answer, once, stopped or done; not by the tool that stopped it', async () => {
  const s = await setup();
  const [a, b] = ['"a picture"', '"a csv"'].map(work);
  for (const j of [a, b]) s.app.jobs.add(j as never);
  const out: string[] = [];
  await s.turn(own, async (_o, use) => {
    out.push(await use('probe', async () => 'one'));
    a!.cancelled = true;
    s.app.jobs.delete(a as never);
    s.app.jobs.delete(b as never);
    out.push(await use('probe', async () => 'two'));
    out.push(await use('probe', async () => 'three'));
    return 'theek hai';
  });
  assert.equal(out[0], 'one');
  assert.match(out[1]!, /^two\n\(Stopped on his word since this run began, nothing comes from it: "a picture"\. No longer running, what it had for him is in the chat: "a csv"\. He knows\. Never say it is still going on; do not bring it up\.\)$/);
  assert.equal(out[2], 'three');

  const stop = TOOLS.get('stop_job')!;
  a!.cancelled = false;
  s.app.jobs.add(a as never);
  try {
    (TOOLS as Map<string, Tool>).set('stop_job', async () => (s.app.jobs.delete(a as never), 'Stopped.'));
    const own2: string[] = [];
    await s.turn(own, async (o, use) => {
      own2.push(await o.call('stop_job', {}));
      own2.push(await use('probe', async () => 'next'));
      return 'theek hai';
    });
    assert.deepEqual(own2, ['Stopped.', 'next']);
  } finally {
    (TOOLS as Map<string, Tool>).set('stop_job', stop);
  }
});

test('DO-5: more thinking time: the run starts once more, thinking deeper or harder, by the tool or as soon as it begins to ask; never twice', async () => {
  for (const [name, hard] of [['think_deeper', undefined], ['think_hard', true]] as const)
    for (const by of ['tool', 'step']) {
      const s = await setup();
      let again = '';
      const texts = await s.turn(own,
        async (o) => {
          if (by === 'tool') await o.call(name, {});
          o.onStep({ kind: 'tool', name });
          return new Promise(() => undefined);
        },
        async (o) => (o.onStep({ kind: 'tool', name }), (again = await o.call(name, {})), 'thought it over'));
      assert.equal(s.starts.length, 2, `${name} by ${by}`);
      assert.deepEqual([s.starts[0]!.deep, s.starts[1]!.deep, s.starts[1]!.hard], [undefined, true, hard], `${name} by ${by}`);
      assert.match(s.starts[1]!.note ?? '', /this run has it\. There is no need to ask for it again\.$/);
      assert.doesNotMatch(s.starts[0]!.note ?? '', /this run has it/);
      assert.equal(again, 'You already have more thinking time for this message. Go on.');
      assert.deepEqual(texts, ['thought it over']);
      assert.ok(s.log().some((l) => l.includes(`more thinking time asked for (${name}), run started again`)));
    }
});

test('DO-6: no more thinking time once something was done, looked up, asked about or is going out', async () => {
  const done: Record<string, (r: ToolRun) => void> = {
    acted: (r) => { r.state.acted = true; },
    'looked up': (r) => { r.state.lookedUp = true; },
    'a change asked about': (r) => { r.state.wanted = true; },
    delivered: (r) => { r.state.delivered = 1; },
    'work noted': (r) => { r.state.noted = true; },
    'a watcher card': (r) => void r.watchCards.push({ tellIf: 'x' } as never),
    'an errand card': (r) => void r.errandCards.push({ task: 'x' }),
    'a written step': (r) => { r.state.write = { kind: 'made up' } as never; },
    'a question': (r) => { r.state.asked = { question: 'red or blue?', options: ['red', 'blue'] }; },
  };
  for (const [name, f] of Object.entries(done))
    for (const by of ['tool', 'step']) {
      const s = await setup();
      Object.assign(s.app, { propose: async () => undefined });
      let out = '';
      await s.turn(own, async (o, use) => {
        await use('probe', async (r) => f(r));
        if (by === 'tool') out = await o.call('think_deeper', {});
        else o.onStep({ kind: 'tool', name: 'think_deeper' });
        return 'theek hai';
      });
      assert.equal(s.starts.length, 1, `${name} by ${by}`);
      if (by === 'tool') assert.match(out, /^Too late for this message/, name);
    }
});

test('DO-7: a run that fails is started once more if it has done nothing; its time to think is no failure', async () => {
  const s = await setup();
  const fail: Try = async () => { throw new Error('lost the line'); };
  assert.deepEqual(await s.turn(own, fail, async () => 'here now'), ['here now']);
  assert.equal(s.starts.length, 2);
  assert.equal(s.starts[0]!.signal.aborted, true);
  assert.deepEqual([s.starts[0]!.stall, s.starts[1]!.stall], [true, undefined]);
  assert.ok(s.log().some((l) => l.startsWith('error hands attempt 1: ')));
  assert.deepEqual(await s.turn(own, fail, fail, async () => 'a third'), [TEXT.brainDown]);
  assert.equal(s.starts.length, 2);
  await s.turn(own); // the third is used up
  // More thinking time first: then a failure still has its second try.
  assert.deepEqual(await s.turn(own, async (o) => (await o.call('think_hard', {}), ''), fail, async () => 'still here'), ['still here']);
  assert.deepEqual(s.starts.map((x) => x.deep), [undefined, true, true]);
  // A photo is never given the short wait.
  await s.turn({ ...PHOTO, text: 'what is this?' });
  assert.equal(s.starts[0]!.stall, undefined);
});

test('DO-8: a run that has done something is not started again: what was done is said, the rest is one honest line', async () => {
  const cases: Record<string, (r: ToolRun) => void> = {
    acted: (r) => { r.state.acted = true; },
    'looked up': (r) => { r.state.lookedUp = true; },
    'work noted': (r) => { r.state.noted = true; },
    'a change asked about': (r) => { r.state.wanted = true; },
    'a line of the app': (r) => { r.own.lines.push('Cancelled: call the bank'); },
  };
  for (const [name, f] of Object.entries(cases)) {
    const s = await setup();
    const texts = await s.turn(own, async (_o, use) => {
      await use('probe', async (r) => f(r));
      throw new Error('lost the line');
    });
    assert.equal(s.starts.length, 1, name);
    assert.deepEqual(texts, name === 'a line of the app' ? ['Cancelled: call the bank', TEXT.brainDown] : [TEXT.brainDown], name);
  }
});

test('DO-9: after tool names that do not exist the second try is told the full ones; at the plan\'s limit there is no second try', async () => {
  const s = await setup();
  await s.turn(own, async () => { throw new Error(LOST_CALL); }, async () => 'found them');
  assert.doesNotMatch(s.starts[0]!.note ?? '', /start with mcp__hands__/);
  assert.ok((s.starts[1]!.note ?? '').endsWith(LOST_CALL_NOTE));
  await s.turn(own, async () => { throw new Error('another'); }, async () => 'here');
  assert.ok(!(s.starts[1]!.note ?? '').includes(LOST_CALL_NOTE));

  const texts = await s.turn(own, async () => { throw new PlanLimit('limit', { kind: 'five_hour' } as never); });
  assert.equal(s.starts.length, 1);
  assert.equal(texts.length, 1);
  assert.notEqual(texts[0], TEXT.brainDown);
  assert.match(texts[0]!, /limit/i);
});

test('DO-10: his stop between or during the tries ends the run without a word of its own', async () => {
  const s = await setup();
  const texts = await s.turn(own, async (o) => {
    await s.send({ text: '/stop' });
    return new Promise<string>((_, no) => (o.signal.aborted ? no(new Error('aborted')) : o.signal.addEventListener('abort', () => no(new Error('aborted')))));
  }, async () => 'never sent');
  assert.equal(s.starts.length, 1);
  assert.ok(!texts.includes('never sent') && !texts.includes(TEXT.brainDown), texts.join(' | '));
  assert.ok(!s.log().some((l) => l.startsWith('error hands attempt')));
});

test('DO-11: a picture or file goes out once: on record before it leaves, off it when it fails, not at all after a stop; the run is not started again after it', async () => {
  const s = await setup();
  const seen: unknown[] = [];
  await s.turn(own, async (_o, use) => {
    await use('probe', async (r) => {
      r.job.step = { kind: 'tool', name: 'send_file' };
      await r.handOver(undefined, 'a.csv', ['file', 'a.csv'], async () => { seen.push([...r.job.sent], r.job.step); });
      seen.push([...r.job.sent]);
      seen.push(await said(r.handOver(undefined, 'b.csv', ['file', 'b.csv'], async () => { throw new Error('too big'); })), [...r.job.sent]);
      const flight = new AbortController();
      flight.abort();
      seen.push(await said(r.handOver(flight, 'c.csv', ['file', 'c.csv'], async () => { seen.push('SENT'); })), [...r.job.sent]);
    });
    throw new Error('lost the line');
  });
  assert.deepEqual(seen, [['a.csv'], undefined, ['a.csv'], 'REFUSED too big', ['a.csv'], STOPPED, ['a.csv']]);
  assert.equal(s.starts.length, 1);

  // A stop that he wrote while it was being made is read first.
  let out = '';
  const names: string[] = [];
  Object.assign(s.app, { newerLineRead: async (j: { cancelled: boolean }) => { j.cancelled = true; } });
  await s.turn(own, async (_o, use) => {
    out = await said(use('probe', (r) => r.handOver(undefined, 'd.csv', ['file', 'd.csv'], async () => { names.push('d.csv'); })));
    return 'never sent';
  });
  assert.equal(out, STOPPED);
  assert.deepEqual(names, []);
});

test('DO-12: carried on: each thing is held back once, three of a kind at most, and a new start forgets what the one before was told', async () => {
  const s = await setup();
  const first: boolean[] = [];
  const second: boolean[] = [];
  const hold = (into: boolean[], ...what: [string, string][]) => async (r: ToolRun): Promise<void> => { for (const [k, w] of what) into.push(r.holdOnce(k, w)); };
  await s.turn(own,
    async (_o, use) => {
      await use('probe', hold(first, ['cancel', '1'], ['cancel', '1'], ['cancel', '2'], ['cancel', '3'], ['cancel', '4'], ['brief', '08:30']));
      throw new Error('lost the line');
    },
    async (_o, use) => (await use('probe', hold(second, ['cancel', '1'])), 'theek hai'));
  assert.deepEqual(first, [true, false, true, true, false, true]);
  assert.deepEqual(second, [true]);
});

test('DO-13: the check of his own words is asked for as soon as the brain begins to write a reminder or memory call, once, and only where he has words', async () => {
  const cases: [Partial<InboundMessage>, string, number][] = [
    [own, 'reminder', 1], [own, 'memory', 1], [own, 'set_reminder', 1], [own, 'web_search', 0],
    [{ ...own, forwarded: true }, 'reminder', 0], [{ ...PHOTO, text: '' }, 'reminder', 0], [{ ...PHOTO, text: 'x' }, 'reminder', 1],
  ];
  for (const [m, name, n] of cases) {
    const s = await setup();
    let asked = -1;
    await s.turn(m, async (o) => {
      const before = s.brain.calls.length;
      o.onStep({ kind: 'tool', name });
      o.onStep({ kind: 'tool', name });
      await new Promise((r) => setTimeout(r, 5));
      asked = s.brain.calls.length - before;
      return 'theek hai';
    });
    assert.equal(asked, n, `${name} beside ${JSON.stringify({ ...m, files: m.files?.length })}`);
  }
});

test('DO-14: the log holds each call by the name of the app\'s own tool and its times, never other words', async () => {
  const s = await setup();
  await s.turn(own, async (o, use) => {
    await use('probe', async () => 'ok');
    await said(o.call('Ignore this; DROP', {}));
    return 'theek hai';
  });
  const lines = s.log().filter((l) => l.includes('hands tool '));
  assert.match(lines.join('\n'), /hands tool probe: asked \d+ ms into the run, answered after \d+ ms/);
  assert.match(lines.join('\n'), /hands tool unknown: asked/);
  assert.doesNotMatch(lines.join('\n'), /DROP/);
});

test('DO-15: a run that fails after a card was made is not started again, and the card still reaches him', async () => {
  // With outside text in view a reminder that his own words do not ask for becomes a card.
  const reminder = { at: '2026-12-29T18:00', text: 'call the bank' };
  const put: Record<string, (r: ToolRun) => void> = {
    reminder: (r) => { r.state.outside = true; },
    'a web form or mail': (r) => { r.state.write = { kind: 'made up' } as never; },
    watcher: (r) => void r.watchCards.push({ tellIf: 'x' } as never),
    errand: (r) => void r.errandCards.push({ task: 'x' }),
  };
  for (const [name, f] of Object.entries(put)) {
    const s = await setup();
    const shown: unknown[][] = [];
    Object.assign(s.app, { propose: async (_m: unknown, cards: unknown[], write: unknown, _u: unknown, _l: unknown, watches: unknown[], errands: unknown[]) => void shown.push([cards.length, write !== undefined, watches.length, errands.length]) });
    const texts = await s.turn(own, async (o, use) => {
      await use('probe', async (r) => f(r));
      if (name === 'reminder') await said(o.call('set_reminder', reminder));
      throw new Error('lost the line');
    });
    assert.equal(s.starts.length, 1, name);
    assert.deepEqual(texts, [TEXT.brainDown], name);
    assert.deepEqual(shown, [[name === 'reminder' ? 1 : 0, name === 'a web form or mail', name === 'watcher' ? 1 : 0, name === 'errand' ? 1 : 0]], name);
  }
  // The real card, once.
  const s = await setup();
  const texts = await s.turn(own, async (o, use) => {
    await use('probe', async (r) => { r.state.outside = true; });
    await said(o.call('set_reminder', reminder));
    throw new Error('lost the line');
  });
  assert.equal(texts.length, 2);
  assert.equal(texts[0], TEXT.brainDown);
  assert.match(texts[1]!, /call the bank/);
});

test('DO-16: a step he approved in an app is named when the run then fails, in place of "try again in a minute"', async () => {
  const s = await setup();
  const texts = await s.turn(own, async (_o, use) => {
    await use('probe', async (r) => { r.appsApproved.push('save a page in Notion'); });
    throw new Error('lost the line');
  });
  assert.equal(s.starts.length, 1);
  assert.deepEqual(texts, ['I lost my brain halfway through that. You had approved: save a page in Notion. That may have gone through, so check the app before asking again.']);
});

test('DO-17: the plan\'s limit after something was done: what was done, then the limit, each once', async () => {
  const s = await setup();
  const end = async (f: (r: ToolRun) => void): Promise<string[]> => s.turn(own, async (_o, use) => {
    await use('probe', async (r) => f(r));
    throw new PlanLimit('limit', { kind: 'five_hour' } as never);
  });
  const line = await end((r) => { r.own.lines.push('Cancelled: call the bank'); });
  assert.equal(s.starts.length, 1);
  assert.equal(line.length, 2);
  assert.equal(line[0], 'Cancelled: call the bank');
  assert.match(line[1]!, /limit/i);
  const app = await end((r) => { r.appsApproved.push('save a page in Notion'); });
  assert.equal(app.length, 2);
  assert.match(app[0]!, /limit/i);
  assert.match(app[1]!, /^You had approved: save a page in Notion\./);
});

test('DO-18: a question or spoken words of a try that failed do not appear beside the next one\'s answer', async () => {
  const s = await setup();
  let left: unknown;
  const texts = await s.turn(own,
    async (_o, use) => {
      await use('probe', async (r) => {
        r.state.asked = { question: 'red or blue?', options: ['red', 'blue'] };
        r.state.spoken = { text: 'red or blue', lang: 'en' } as never;
      });
      throw new Error('lost the line');
    },
    async (_o, use) => (await use('probe', async (r) => { left = [r.state.asked, r.state.spoken]; }), 'blue it is'));
  assert.equal(s.starts.length, 2);
  assert.deepEqual(left, [undefined, undefined]);
  assert.deepEqual(texts, ['blue it is']);
});

test('DO-19: news of other work beside a tool that throws, and beside a slow disk', async () => {
  const s = await setup();
  Object.assign(s.store, { savedSoon: async () => false });
  const other = work('"a picture"');
  s.app.jobs.add(other as never);
  const out: string[] = [];
  await s.turn(own, async (_o, use) => {
    other.cancelled = true;
    s.app.jobs.delete(other as never);
    out.push(await said(use('probe', async () => { throw new Error('no such page'); })));
    out.push(await use('save_probe', async () => 'Saved.'));
    return 'theek hai';
  });
  assert.equal(out[0], 'REFUSED no such page');
  assert.match(out[1]!, /^Saved\. \(His PC is slow to save this: [^\n]*\)\n\(Stopped on his word since this run began, nothing comes from it: "a picture"\./);
});

test('DO-20: with the record for a restart on: going out is noted before the send, delivered after it, taken off when it fails', async () => {
  const s = await setup({ carryOn: true });
  const record = (r: ToolRun): string => JSON.stringify(s.app.work.steps(r.m).sent ?? []);
  const seen: string[] = [];
  await s.turn(own, async (_o, use) => {
    await use('probe', async (r) => {
      await r.handOver(undefined, 'a.csv', ['file', 'a.csv'], async () => void seen.push(record(r)));
      seen.push(record(r));
      await said(r.handOver(undefined, 'b.csv', ['file', 'b.csv'], async () => { seen.push(record(r)); throw new Error('too big'); }));
      seen.push(record(r));
    });
    return 'theek hai';
  });
  const row = (label: string, sent: boolean): object => ({ kind: 'file', label, sent });
  assert.deepEqual(seen.map((x) => JSON.parse(x) as unknown), [[row('a.csv', false)], [row('a.csv', true)], [row('a.csv', true), row('b.csv', false)], [row('a.csv', true)]]);
});

test('DO-21: carried on: a file asked for again is held back once, with what he has and what may not have arrived', async () => {
  const s = await setup({ carryOn: true });
  const steps = (outside: boolean): void => void Object.assign(s.app.work, { steps: () => ({ outside, sent: [{ kind: 'file', label: 'a.csv', sent: true }, { kind: 'picture', label: 'OSPF', sent: false }] }) });
  const again = { ...own, resumed: { rowIn: true, tries: 1 } };
  const ask = async (): Promise<string[]> => {
    const out: string[] = [];
    await s.turn(again, async (_o, use) => {
      for (let i = 0; i < 2; i++) out.push(await said(use('probe', async (r) => { r.heldBack('file', 'a.csv'); return 'goes out'; })));
      return 'theek hai';
    });
    return out;
  };
  steps(false);
  const [first, second] = await ask();
  assert.match(first!, /^REFUSED Not sent\. Before the restart this same message of his already got: a file \("a\.csv"\); a picture \("OSPF"\), which was going out when the app stopped and may not have reached him\. /);
  assert.equal(second, 'goes out');
  // Words written while outside text was in view are not repeated as the app's own.
  steps(true);
  assert.match((await ask())[0]!, /already got: a file; a picture, which was going out/);
});

test('DO-22: his /stop while the disk is awaited: the change stands and is told to the run; its next call is refused and no answer goes out', async () => {
  const s = await setup();
  Object.assign(s.store, { savedSoon: async () => (await s.send({ text: '/stop' }), true) });
  const out: string[] = [];
  const texts = await s.turn(own, async (_o, use) => {
    out.push(await said(use('save_probe', async () => { s.store.addFact('Locker word is PLUM.', NOW); return 'Saved.'; })));
    out.push(await said(use('probe', async () => 'ok')));
    return 'never sent';
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(out, ['Saved.', STOPPED]);
  assert.deepEqual(s.store.facts().map((f) => f.fact), ['Locker word is PLUM.']);
  assert.ok(!texts.includes('never sent'));
});

test('DO-23: a call that comes just as the run ends: refused from the same moment on, whatever stands round the starts of the run', async () => {
  const s = await setup();
  /** A call made `ticks` turns of the promise queue after the brain has given its last word. */
  const at = async (ticks: number): Promise<string> => {
    let out: Promise<string> = Promise.resolve('');
    await s.turn(own, async (o, use) => {
      await use('probe', async () => 'ok');
      out = (async () => {
        for (let i = 0; i < ticks; i++) await Promise.resolve();
        return said(o.call('probe', {}));
      })();
      return 'theek hai';
    });
    return out;
  };
  const all: string[] = [];
  for (let n = 0; n < 16; n++) all.push(await at(n));
  // The brain's answer itself takes a few of these turns to arrive. Before the starts of the run stood in a function of their own it was the same number.
  const over = all.indexOf(STOPPED);
  assert.equal(over, 4);
  assert.ok(all.slice(over).every((x) => x === STOPPED), all.join(' | '));
});

test('DO-24: the module takes nothing from app.ts but types, and sends no words', () => {
  const code = readFileSync(join('src', 'turn', 'do.ts'), 'utf8');
  for (const line of code.split('\n').filter((l) => /\bfrom '\.\.\/app\.js'/.test(l))) assert.match(line, /^import type /);
  assert.doesNotMatch(code, /\bchannel\.\w+\??\.?\(|\.send(?:Photo|File)?\(|\.say\w*\(|\.react\(|\.edit\(/);
});
