import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Friend } from '../../src/followups.js';
import { FEEL_ON } from '../../src/feel.js';
import { ClaudeCodeBrain } from '../../src/agent/claude-code-brain.js';
import { AgentBrain, type HandsRunner } from '../../src/agent/agent-brain.js';
import { browserRenderer, findBrowser } from '../../src/picture.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import { LiveChannel, drawn, sleep, until } from './live-kit.js';

// M10 wave 2, "sooner", with real Claude: how long he waits, measured on the real clock.
// Runs on the owner's PC only (his Claude sign-in). Written and built in the container, never run there.
//
// The hard checks are about order and about what reached him, not about fixed words. The seconds are
// printed as a table at the end and saved under data/test-output/live/timings-fast.txt, so the numbers
// before this work (hello 5 to 6 s, reminder 16 to 18 s, infographic 70 to 79 s) can be compared.
//
// Set up as the live bot is: warm brains, FEEL_ON, the 2 second joining of quick lines included,
// because this is about what he feels. LIVE_BURST_MS=0 takes that wait out.
const RUNS = 2;
const TZ = 'Asia/Kolkata';
const SKIP = process.env.AGENT_BRAIN === 'api' ? 'hands run on the owner\'s Claude Code only' : false;
const OUT = join(process.cwd(), 'data', 'test-output', 'live');
const BURST_MS = Number(process.env.LIVE_BURST_MS ?? FEEL_ON.burstMs ?? 2000);
const WARM_MS = Number(process.env.LIVE_WARM_MS ?? 10_000);

const TYPING_MS = 1_000;
const REMINDER_LINE_MS = 25_000;
const HELLO_MS = 12_000;
const RESTART_MS = 1_500;

const rows: string[] = [];
const note = (line: string): void => {
  rows.push(line);
  console.log(`[live-fast] ${line}`);
};
const secs = (ms: number | undefined): string => (ms === undefined ? '-' : `${(ms / 1000).toFixed(1)}s`);
after(() => {
  if (rows.length === 0) return;
  try {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'timings-fast.txt'), `${new Date().toISOString()}\nburstMs ${BURST_MS}, warm-up wait ${WARM_MS} ms\n${rows.join('\n')}\n`);
  } catch {
    // the lines are in the run report anyway
  }
});

/** The text-only brain that does the own-words check, with the real clock time each call began and ended. */
class WatchedBrain extends ClaudeCodeBrain {
  asks: { at: number; endedAt?: number; ok?: boolean }[] = [];
  override async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    const a: { at: number; endedAt?: number; ok?: boolean } = { at: Date.now() };
    this.asks.push(a);
    try {
      const r = await super.reply(history, opts);
      a.ok = true;
      return r;
    } finally {
      a.endedAt = Date.now();
    }
  }
}

interface Start {
  at: number;
  deep: boolean;
  /** When the run first showed each tool it started to write. */
  steps: { name: string; at: number }[];
  /** Each tool call as the app saw it: when it arrived and when it was answered. */
  calls: { name: string; at: number; ms?: number }[];
}

/** The real brain with lanes, with a record of every start and tool call. It changes nothing. */
function watched(inner: AgentBrain): HandsRunner & { starts: Start[] } {
  const starts: Start[] = [];
  return {
    starts,
    run: (history, opts) => {
      const s: Start = { at: Date.now(), deep: opts.deep === true, steps: [], calls: [] };
      starts.push(s);
      return inner.run(history, {
        ...opts,
        call: async (name, args) => {
          const c: Start['calls'][number] = { name, at: Date.now() };
          s.calls.push(c);
          try {
            return await opts.call(name, args);
          } finally {
            c.ms = Date.now() - c.at;
          }
        },
        onStep: (step) => {
          if (step.kind === 'tool') s.steps.push({ name: step.name, at: Date.now() });
          opts.onStep?.(step);
        },
      });
    },
  };
}

async function fastApp(earlyCheck = true) {
  const store = new Store(':memory:');
  const channel = new LiveChannel();
  const model = process.env.AGENT_MODEL || undefined;
  const effort = process.env.AGENT_EFFORT?.trim() || 'low';
  const brain = new WatchedBrain(model, effort, undefined, true);
  const real = new AgentBrain(model, effort, undefined, true, undefined, process.env.AGENT_EFFORT_DEEP?.trim() || 'high');
  await real.start();
  const hands = watched(real);
  const browser = findBrowser();
  const app = new App(store, brain, channel, () => new Date(), {
    timeZone: TZ,
    feel: { ...FEEL_ON, burstMs: BURST_MS },
    friend: new Friend(store, TZ, () => new Date(), real),
    hands,
    earlyCheck,
    ...(browser ? { picture: browserRenderer(browser) } : {}),
  });
  let id = 900;
  const send = (text: string, more: Partial<InboundMessage> = {}) => {
    const s = { id: String(++id), at: Date.now(), done: Promise.resolve() };
    s.done = app.enqueue({ channel: 'telegram', senderId: 'owner', text, at: new Date(s.at), messageId: s.id, ...more });
    return s;
  };
  const code = app.gate.newPairingCode();
  await send('/start').done;
  await send(code).done;
  await app.idle();
  brain.warmUp();
  real.warmUp();
  await sleep(WARM_MS);
  brain.asks = [];
  hands.starts.length = 0;
  const close = () => (real.close(), brain.close());
  /** When a text that matches first reached him, counted from `since`. */
  const textAt = (re: RegExp, since: number): number | undefined => {
    const at = channel.textsShown().flatMap((s) => s.texts.filter((x) => x.at >= since && re.test(x.text)).map((x) => x.at));
    return at.length > 0 ? Math.min(...at) - since : undefined;
  };
  const typingAt = (since: number): number | undefined => {
    const e = channel.events.find((x) => x.kind === 'typing' && x.at >= since);
    return e ? e.at - since : undefined;
  };
  /** From his message to the last thing that reached him. */
  const total = (since: number) => Math.max(0, ...channel.events.filter((e) => e.kind !== 'typing' && e.at >= since).map((e) => e.at - since));
  const errors = () => store.auditRows().filter((a) => a.kind === 'error').map((a) => a.detail);
  return { store, channel, app, brain, hands, send, close, textAt, typingAt, total, errors, browser };
}

const tomorrow = (): string => {
  const d = new Date(Date.now() + 24 * 3600_000);
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long' }).format(d);
};

for (let run = 1; run <= RUNS; run++) {
  for (const early of [true, false]) {
    const tag = early ? 'check asked at the start' : 'AGENT_EARLY_CHECK=0';
    test(`FR-1.${run} (${tag}): a reminder is set once from his own words, and "Reminder set" reaches him within ${REMINDER_LINE_MS / 1000} s`, { skip: SKIP, timeout: 300_000 }, async () => {
      const k = await fastApp(early);
      try {
        const m = k.send(`remind me ${tomorrow()} at 6 pm to call mom`);
        await m.done;
        await k.app.idle();
        const jobs = k.store.pendingJobs();
        assert.equal(jobs.length, 1, `one reminder, set once: ${JSON.stringify(jobs.map((j) => j.text))}`);
        assert.match(jobs[0]!.text, /mom/i);
        const saidMs = k.textAt(/Reminder set/, m.at);
        assert.ok(saidMs !== undefined, '"Reminder set" reached him');
        assert.ok(saidMs <= REMINDER_LINE_MS, `"Reminder set" came ${secs(saidMs)} after he asked`);
        assert.equal(k.brain.asks.length, 1, 'one own-words check for the message');
        const call = k.hands.starts.flatMap((s) => s.calls).find((c) => c.name === 'set_reminder');
        assert.ok(call, 'the brain called set_reminder');
        const ask = k.brain.asks[0]!;
        // The order is the point: with the early check on, the check is on its way before the tool call arrives.
        if (early) assert.ok(ask.at < call.at, `the check was asked ${call.at - ask.at} ms before the tool call arrived`);
        else assert.ok(ask.at >= k.hands.starts[0]!.at, 'the check was asked only once the run had started to write the call');
        assert.deepEqual(k.errors(), []);
        note(
          `FR-1.${run} reminder, ${tag}: typing ${secs(k.typingAt(m.at))} | check asked ${secs(ask.at - m.at)}, took ${secs((ask.endedAt ?? ask.at) - ask.at)} | set_reminder arrived ${secs(call.at - m.at)}, waited ${secs(call.ms)} for the check | "Reminder set" ${secs(saidMs)} | total ${secs(k.total(m.at))}`,
        );
      } finally {
        k.close();
      }
    });
  }

  test(`FR-2.${run}: "hey": "typing" within ${TYPING_MS / 1000} s of his message, an answer within ${HELLO_MS / 1000} s, and the unused check leaves nothing behind`, { skip: SKIP, timeout: 300_000 }, async () => {
    const k = await fastApp();
    try {
      const m = k.send('hey');
      await m.done;
      await k.app.idle();
      const typing = k.typingAt(m.at);
      assert.ok(typing !== undefined && typing <= TYPING_MS, `"typing" came ${secs(typing)} after his message`);
      const answered = Math.min(k.textAt(/\S/, m.at) ?? Infinity, ...k.channel.reactions.filter((r) => r.messageId === m.id).map((r) => r.at - m.at));
      assert.ok(answered <= HELLO_MS, `"hey" waited ${secs(answered)}`);
      assert.equal(k.store.pendingJobs().length, 0);
      assert.equal(k.store.facts().length, 0);
      assert.equal(k.app.approvals.open().length, 0);
      assert.equal(k.brain.asks.length, 1, 'the check was asked once');
      // Ended with the run, or back already: either way it is over when the turn is.
      assert.ok(await until(() => k.brain.asks[0]!.endedAt !== undefined, 3000), 'the unused check is not left running');
      assert.deepEqual(k.errors(), [], 'an ended check is not an error and is not tried again');
      await sleep(3000);
      assert.equal(k.brain.asks.length, 1);
      note(`FR-2.${run} hello: typing ${secs(typing)} | answered ${secs(answered)} | total ${secs(k.total(m.at))} | unused check ${k.brain.asks[0]!.ok ? 'came back' : 'was ended'} after ${secs((k.brain.asks[0]!.endedAt ?? 0) - k.brain.asks[0]!.at)}`);
    } finally {
      k.close();
    }
  });

  test(`FR-3.${run}: a plan as a picture: the picture arrives, a second start (more thinking time) follows the first within ${RESTART_MS / 1000} s of its sign, and does not ask or react again`, { skip: SKIP, timeout: 600_000 }, async () => {
    const k = await fastApp();
    if (!k.browser) {
      k.close();
      return void note(`FR-3.${run}: no browser on this PC, not measured`);
    }
    try {
      const m = k.send('make me a one page plan for a 3 day trip to jaipur, as a picture');
      await m.done;
      await k.app.idle();
      assert.ok(k.channel.photos.length >= 1, 'a picture reached him');
      assert.ok(drawn(k.channel.photos[0]!.bytes), 'and it is a real picture, not a blank page');
      const s = k.hands.starts;
      const picAt = k.channel.photos[0]!.at - m.at;
      if (s.length >= 2 && s[1]!.deep) {
        const sign = s[0]!.steps.find((x) => x.name === 'think_deeper');
        const gap = sign ? s[1]!.at - sign.at : undefined;
        if (gap !== undefined) assert.ok(gap <= RESTART_MS, `the second start came ${gap} ms after the first asked for more thinking time`);
        assert.ok(!s[1]!.calls.some((c) => c.name === 'think_deeper'), 'the second start did not ask for more thinking time again');
        const reacts = s.map((x) => x.calls.filter((c) => c.name === 'react').length);
        assert.ok(k.channel.reactions.filter((r) => r.messageId === m.id).length <= Math.max(1, reacts[0]!), 'no second reaction from the second start');
        note(`FR-3.${run} picture: first start ${secs(s[0]!.at - m.at)}, asked for more time ${secs(sign ? sign.at - m.at : undefined)}, second start ${secs(s[1]!.at - m.at)} (${gap ?? '-'} ms after the sign) | picture ${secs(picAt)} | total ${secs(k.total(m.at))}`);
      } else {
        note(`FR-3.${run} picture: ${s.length} start(s), no more thinking time asked for | picture ${secs(picAt)} | total ${secs(k.total(m.at))}`);
      }
      assert.deepEqual(k.errors(), []);
    } finally {
      k.close();
    }
  });
}
