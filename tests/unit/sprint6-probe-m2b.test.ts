import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '../../src/picture.js';
import { ErrandBrowser } from '../../src/errand/session.js';
import { ERRAND_KEY, restartLine } from '../../src/errand/errand.js';
import { ERRAND_TEXT, jigriLine } from '../../src/errand/texts.js';
import { removeDir, sweepTemp } from '../../src/temp-sweep.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import type { BrainOptions, BrainReply, ChatTurn, OutboundMessage } from '../../src/types.js';
import { FakeBrain } from './helpers.js';
import { fakeRunner, type FakeStep } from './errand-fake.js';
import { errandApp } from '../real-ai/errand-kit.js';
import { until } from '../real-ai/live-kit.js';

// Sprint 6, milestone 2, independent review (checker B: behaviour, feel and reliability). Each probe fails on 048c2e4
// for the reason in its name and passes once the defect is fixed. Same set-up as sprint6-m2-errand.test.ts: the real
// browser on the made-up web through its request interception (no server, no port), scripted models.

const SKIP = findBrowser() ? false : 'no browser on this machine';
const T = { skip: SKIP, timeout: 120_000 } as const;

type Step = (call: ToolCall, history: ChatTurn[], opts: BrainOptions) => Promise<string>;
class FakeHands implements HandsRunner {
  steps: Step[] = [];
  runs: { history: ChatTurn[]; note: string | undefined }[] = [];
  async run(history: ChatTurn[], opts: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
    this.runs.push({ history, note: opts.note });
    const step = this.steps.shift() ?? (async () => 'ok');
    return { text: await step(opts.call, history, opts), model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
}
class CheckBrain extends FakeBrain {
  override async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    if (opts.note?.includes('Answer with one word, YES or NO')) return { text: 'YES', model: 'fake', inputTokens: 1, outputTokens: 1 };
    return super.reply(history, opts);
  }
}
class Writer extends FakeBrain {
  line = 'Done, the table is yours.';
  override async reply(): Promise<BrainReply> {
    return { text: this.line, model: 'fake-writer', inputTokens: 1, outputTokens: 1 };
  }
}

async function kit(o: Partial<Parameters<typeof errandApp>[0]> = {}) {
  const hands = new FakeHands();
  const brain = new CheckBrain();
  brain.delayMs = 1;
  const writer = new Writer();
  const fake = fakeRunner();
  const k = await errandApp({ hands, brain, runner: fake.runner, writer, ...o });
  const ask = async (text: string, args: Record<string, unknown>) => {
    hands.steps.push(async (call) => {
      await call('run_errand', args);
      return 'On it.';
    });
    return k.say(text);
  };
  const done = async () => {
    await k.close();
    fake.done();
  };
  return { ...k, hands, writer, fake, ask, done };
}

const BOOK_TASK = 'Book a table at Spice Garden on book.test for 2 people on 20 Dec 2026 at 20:00, name Vikas, phone 9876543210.';
const BOOK_STEPS: FakeStep[] = [
  { tool: 'open', args: { address: 'https://book.test/' } },
  { tool: 'look' },
  { tool: 'type', args: { n: { label: 'Name' }, text: 'Vikas' } },
  { tool: 'type', args: { n: { label: 'Phone' }, text: '9876543210' } },
  { tool: 'type', args: { n: { label: 'Date' }, text: '2026-12-20' } },
  { tool: 'choose', args: { n: { label: 'Time' }, option: '20:00' } },
  { tool: 'choose', args: { n: { label: 'Guests' }, option: '2' } },
  { tool: 'look' },
  { tool: 'press_final', args: { n: { label: 'Book now' }, what: 'books the table' } },
  { tool: 'look' },
  { tool: 'finish', args: { done: true, report: 'Booked, confirmation BK-48213.' } },
];
const CODE_STEPS: FakeStep[] = [
  { tool: 'open', args: { address: 'https://acct.test/' } },
  { tool: 'look' },
  { tool: 'type', args: { n: { label: 'Order number' }, text: '7781' } },
  { tool: 'look' },
  { tool: 'click', args: { n: { label: 'Continue' } } },
  { tool: 'look' },
  { tool: 'hand_over', args: { kind: 'code', question: 'The page asks for the code sent to his phone.', n: { label: 'One-time code' } } },
];
const ORDER_TASK = 'Check the status of order 7781 on acct.test';
/** The hand-over question, as S6-E6 now words it: "{host} asks for a one-time code. ..." (was a fixed line). */
const CODE_ASKED = ERRAND_TEXT.code('').trim().split('.')[0]!;
const posted = (k: { web: { reached: { method: string; url: string }[] } }, url: string) => k.web.reached.some((r) => r.method === 'POST' && r.url === url);

test('B1 truth: he approved, the app pressed "Book now" and the booking reached the site, he sends /stop while the page settles: he is told "Nothing was submitted."', T, async () => {
  const k = await kit();
  try {
    k.fake.script(BOOK_STEPS);
    const since = k.channel.sent.length;
    await k.ask('book it', { task: BOOK_TASK });
    const card = await k.waitPressCard(since);
    assert.ok(card);
    await k.tapPress(card!, 'approve');
    // The moment the booking reaches the site (the click went out), he stops the errand.
    assert.ok(await until(() => posted(k, 'https://book.test/book'), 20_000, 2));
    void k.app.enqueue(k.inbound('/stop'));
    await k.app.errandIdle();
    const end = k.texts(since).find((t) => t.startsWith('The errand stopped:'));
    assert.ok(end, JSON.stringify(k.texts(since)));
    assert.ok(posted(k, 'https://book.test/book'), 'the booking went to the site');
    assert.doesNotMatch(end!, /Nothing was (submitted|sent)\./, `the booking went out, but he was told: ${end}`);
  } finally {
    await k.done();
  }
});

test('B2 truth after a restart: shutdown while an approved press settles keeps a record with no press, so the restart line says "Nothing was submitted."', T, async () => {
  const k = await kit();
  try {
    k.fake.script(BOOK_STEPS);
    const since = k.channel.sent.length;
    await k.ask('book it', { task: BOOK_TASK });
    const card = await k.waitPressCard(since);
    assert.ok(card);
    await k.tapPress(card!, 'approve');
    assert.ok(await until(() => posted(k, 'https://book.test/book'), 20_000, 2));
    await k.app.stopErrand();
    await k.app.errandIdle();
    const line = restartLine(k.store.getKv(ERRAND_KEY), 'Asia/Kolkata');
    assert.ok(line, 'a record is kept for the restart line');
    assert.doesNotMatch(line!, /Nothing was (submitted|sent)\./, `the booking went out, but after the restart he would read: ${line}`);
  } finally {
    await k.done();
  }
});

test('B3 the hand-over runs out: he is told the errand "goes on without it" while the runner is told to finish', T, async () => {
  const k = await kit({ limits: { handMs: 1500 } });
  try {
    k.fake.script([...CODE_STEPS, { tool: 'finish', args: { done: false, report: 'No code.' } }]);
    const since = k.channel.sent.length;
    await k.ask('check my order', { task: ORDER_TASK });
    await k.app.errandIdle();
    const told = k.fake.log().find((l) => l.tool === 'hand_over')!.text!;
    const him = k.texts(since).find((t) => t.startsWith('No code came'));
    assert.ok(him, JSON.stringify(k.texts(since)));
    const runnerEnds = /Finish/.test(told);
    const himGoesOn = /goes on/.test(him!);
    assert.ok(!(runnerEnds && himGoesOn), `he reads "${him}" while the runner reads "${told}"`);
  } finally {
    await k.done();
  }
});

test('B4 Telegram fails to send the hand-over question: the runner is told the errand is over, but it is not, and he gets a false reason', T, async () => {
  const k = await kit();
  try {
    const orig = k.channel.send.bind(k.channel);
    let failed = false;
    k.channel.send = async (m: OutboundMessage) => {
      if (!failed && m.text.includes(CODE_ASKED)) {
        failed = true;
        throw new Error('network down');
      }
      return orig(m);
    };
    k.fake.script([...CODE_STEPS, { tool: 'look' }, { exit: true }]);
    const since = k.channel.sent.length;
    await k.ask('check my order', { task: ORDER_TASK });
    await k.app.errandIdle();
    assert.ok(failed);
    const hand = k.fake.log().find((l) => l.tool === 'hand_over')!.text!;
    assert.match(hand, /The errand is over/);
    const next = k.fake.log().filter((l) => l.tool === 'look').at(-1)!.text!;
    const end = k.texts(since).find((t) => t.startsWith('The errand stopped:'))!;
    const wrong: string[] = [];
    if (!/over/i.test(next)) wrong.push(`after being told it is over, the next look still works: ${next.slice(0, 60)}`);
    if (/it ended without saying what it found/.test(end)) wrong.push(`the reason he is given is not what happened: ${end}`);
    assert.deepEqual(wrong, []);
  } finally {
    await k.done();
  }
});

test('B5 Telegram fails once on the closing line: the result of the errand (here a submitted booking) is never told, and no record is left for later', T, async () => {
  const k = await kit();
  try {
    const orig = k.channel.send.bind(k.channel);
    let failed = false;
    k.channel.send = async (m: OutboundMessage) => {
      if (!failed && m.text === 'Done, the table is yours.') {
        failed = true;
        throw new Error('network blip');
      }
      return orig(m);
    };
    k.fake.script(BOOK_STEPS);
    const since = k.channel.sent.length;
    await k.ask('book it', { task: BOOK_TASK });
    const card = await k.waitPressCard(since);
    await k.tapPress(card!, 'approve');
    await k.app.errandIdle();
    assert.ok(failed && posted(k, 'https://book.test/book'));
    // 25 Dec: the card's last line is where the app says the press once.
    const told = k.texts(since).some((t) => /^Pressed "Book now"/m.test(t)) || k.channel.edits.some((e) => /Approved and pressed at .*; it was sent to book\.test\.$/.test(e.text));
    const kept = k.store.getKv(ERRAND_KEY) !== undefined;
    assert.ok(told || kept, `the booking went out; he was told: ${JSON.stringify(k.texts(since).slice(-3))}`);
  } finally {
    await k.done();
  }
});

test('B6 Jigri\'s closing line falls back to "could not get this done" for ordinary result words: PIN code, OTP, UPI, Rs.54,999', () => {
  const lines = [
    'I could not finish: the site needs the PIN code of the delivery address.',
    'The site wanted an OTP and none came, so it stopped there.',
    'It takes only UPI on that page, so I stopped before paying.',
    'Phone X is Rs.54,999 there, in stock.',
  ];
  assert.deepEqual(lines.filter((l) => jigriLine(l) !== l), [], 'these lines fall back to the fixed words');
});

test('B7 a hand-over waits for a code and he asks "how is it going?": the question is typed into the site as the code and he gets no answer', T, async () => {
  const k = await kit();
  try {
    k.fake.script([...CODE_STEPS, { tool: 'look' }, { tool: 'finish', args: { done: false, report: 'Code wrong.' } }]);
    const since = k.channel.sent.length;
    await k.ask('check my order', { task: ORDER_TASK });
    assert.ok(await until(() => k.texts(since).some((t) => t.includes(CODE_ASKED)), 30_000));
    const runs = k.hands.runs.length;
    k.hands.steps.push(async () => 'It is waiting for the code from your phone.');
    const out = await k.say('how is it going?');
    // S6-E6 now: the hand-over keeps waiting for a code after his ordinary message; "skip" ends the wait.
    await k.say('skip');
    await k.app.errandIdle();
    assert.ok(k.hands.runs.length > runs || out.length > 0, `his question went into the site as a code, and nothing answered him: ${JSON.stringify(k.fake.log().find((l) => l.tool === 'hand_over')?.text)}`);
  } finally {
    await k.done();
  }
});

test('B8 the restart line reads "Submitted before that: Submitted: ..."', () => {
  const raw = JSON.stringify({ what: 'Book a table', startedAt: new Date().toISOString(), presses: [{ words: 'Book now', host: 'book.test', at: new Date().toISOString() }] });
  const line = restartLine(raw, 'Asia/Kolkata')!;
  assert.doesNotMatch(line, /Submitted before that: Submitted:/, line);
});

test('B9 the press card is not tied to its screenshot: the card is not sent as a reply to the photo', T, async () => {
  const k = await kit();
  try {
    k.fake.script(BOOK_STEPS);
    const since = k.channel.sent.length;
    const photos = k.channel.photos.length;
    await k.ask('book it', { task: BOOK_TASK });
    const card = await k.waitPressCard(since);
    assert.ok(card && k.channel.photos.length === photos + 1);
    const photoId = `p${photos + 1}`;
    await k.tapPress(card!, 'cancel');
    await k.app.errandIdle();
    assert.equal(card!.replyTo, photoId, 'the card stands on its own, apart from the picture it is about');
  } finally {
    await k.done();
  }
});

test('B10 a page that opens its new tab 700 ms after the click: the click says "Nothing changed on the page." (the wait for a new tab is a fixed 350 ms)', T, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'probe-m2b-'));
  const html = (b: string) => `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>${b}</body></html>`;
  const pages: Record<string, string> = {
    'https://pop.test/': html('<h1>Results</h1><button onclick="setTimeout(() => window.open(\'/deal\'), 700)">View deal</button>'),
    'https://pop.test/deal': html('<h1>The deal page</h1><p>Rs 999</p>'),
  };
  const b = await ErrandBrowser.start({ profileDir: dir, audit: () => undefined, testPages: (url) => (pages[url] ? { body: pages[url]! } : undefined), resolver: async () => ['93.184.216.34'] });
  try {
    await b.open('https://pop.test/');
    const look = await b.look();
    const m = /\[(\d+)\][^\n]*View deal/.exec(look.says);
    assert.ok(m, look.says);
    const r = await b.click(Number(m![1]));
    await new Promise((go) => setTimeout(go, 1500));
    const after = await b.look();
    assert.match(after.says, /The deal page/, 'the new tab did become the page in view');
    assert.doesNotMatch(r.says, /Nothing changed on the page/, `the click reported: ${r.says}`);
  } finally {
    await b.close();
    removeDir(dir);
  }
});

test('B11 Windows: a runner working folder left behind (agent-errand-*, kept busy on Windows when it is removed) is never swept by later starts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'probe-m2b-sweep-'));
  try {
    const left = join(dir, 'agent-errand-Ab12Cd');
    mkdirSync(left);
    const old = (Date.now() - 3 * 24 * 60 * 60_000) / 1000;
    utimesSync(left, old, old);
    assert.equal(sweepTemp(dir), 1, 'the old errand folder is left in the temp folder for good');
  } finally {
    removeDir(dir);
  }
});
