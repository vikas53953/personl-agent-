import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveStatus, statusText, type LiveClock } from '../../src/live-status.js';
import { handTools } from '../../src/agent/hands-tools.js';
import type { Step } from '../../src/agent/steps.js';

// M10 live: one status line, edited as the brain's steps change.

const T0 = new Date('2026-12-16T23:51:00Z');
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const tool = (name: string): Step => ({ kind: 'tool', name });

test('status text: a short lowercase line for each slow tool, nothing for quiet ones', () => {
  assert.equal(statusText(tool('web_search'), T0, at(1)), 'searching the web');
  assert.equal(statusText(tool('send_picture'), T0, at(5)), 'drawing the picture');
  assert.equal(statusText(tool('send_file'), T0, at(5)), 'writing the file');
  assert.equal(statusText(tool('read_mail'), T0, at(5)), 'checking your mail');
  assert.equal(statusText(tool('read_calendar'), T0, at(5)), 'checking your calendar');
  assert.equal(statusText(tool('think_deeper'), T0, at(5)), 'thinking it through');
  assert.equal(statusText(tool('set_reminder'), T0, at(5)), 'setting the reminder');
  for (const quiet of ['react', 'remember', 'say', 'forget', 'follow_up', 'ask_choice', 'stop_job', 'WebSearch', 'unknown', 'constructor', '__proto__', 'toString']) {
    assert.equal(statusText(tool(quiet), T0, at(5)), undefined, quiet);
  }
  assert.equal(statusText({ kind: 'text' }, T0, at(5)), undefined);
});

test('status text: every hands tool is covered, and no line holds a tool name or JSON', () => {
  for (const t of handTools(['👍'])) {
    const s = statusText(tool(t.name), T0, at(45));
    if (s === undefined) continue;
    assert.equal(s, s.toLowerCase());
    assert.ok(s.length <= 40, s);
    assert.ok(!/[_{}[\]"<>]/.test(s), s);
    assert.ok(!s.includes(t.name), s);
  }
});

test('status text: time only after 20 s, in steps of 10 s, then minutes', () => {
  assert.equal(statusText(tool('send_picture'), T0, at(20)), 'drawing the picture');
  assert.equal(statusText(tool('send_picture'), T0, at(20.5)), 'drawing the picture, 20s in');
  assert.equal(statusText(tool('send_picture'), T0, at(44)), 'drawing the picture, 40s in');
  assert.equal(statusText(tool('send_picture'), T0, at(61)), 'drawing the picture, 1 min in');
  assert.equal(statusText(tool('web_search'), T0, at(185)), 'searching the web, 3 min in');
});

/** Fake time: timers run only when the test moves the clock. */
class FakeClock implements LiveClock {
  t = T0.getTime();
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  now(): number {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.push({ at: this.t + ms, fn, id });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.timers = this.timers.filter((x) => x.id !== h);
  }
  get pending(): number {
    return this.timers.length;
  }
  /** Moves time on by ms, running due timers in order and letting promises settle between them. */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    for (;;) {
      await flush();
      this.timers.sort((a, b) => a.at - b.at);
      const due = this.timers[0];
      if (!due || due.at > end) break;
      this.timers.shift();
      this.t = due.at;
      due.fn();
    }
    this.t = end;
    await flush();
  }
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function rig(opts: { sendFails?: boolean; editFails?: boolean; noId?: boolean; remove?: boolean; slowSend?: boolean } = {}) {
  const clock = new FakeClock();
  const log: string[] = [];
  let release: (() => void) | undefined;
  const status = new LiveStatus({
    clock,
    send: async (text) => {
      log.push(`send ${text}`);
      if (opts.slowSend) await new Promise<void>((r) => (release = r));
      if (opts.sendFails) throw new Error('telegram down, https://api.telegram.org/botSECRET/');
      return opts.noId ? undefined : '42';
    },
    edit: async (id, text) => {
      log.push(`edit ${id} ${text}`);
      if (opts.editFails) throw new Error('edit failed');
    },
    ...(opts.remove === false ? {} : { remove: async (id: string) => void log.push(`remove ${id}`) }),
  });
  return { clock, log, status, release: () => release?.() };
}

test('live status: a quick answer shows no line at all', async () => {
  const { clock, log, status } = rig();
  status.step(tool('react'));
  status.step(tool('web_search'));
  await clock.advance(2000);
  await status.done();
  await clock.advance(60_000);
  assert.deepEqual(log, []);
  assert.equal(clock.pending, 0);
});

test('live status: the first line goes out at about 2.5 s, then each change is an edit of it', async () => {
  const { clock, log, status } = rig();
  status.step(tool('web_search'));
  await clock.advance(2499);
  assert.deepEqual(log, []);
  await clock.advance(1);
  assert.deepEqual(log, ['send searching the web']);
  await clock.advance(5000);
  status.step(tool('send_picture'));
  await clock.advance(0);
  assert.deepEqual(log, ['send searching the web', 'edit 42 drawing the picture']);
  await status.done();
  assert.deepEqual(log.at(-1), 'remove 42');
});

test('live status: a step that comes late still shows; quiet steps and text leave the line alone', async () => {
  const { clock, log, status } = rig();
  status.step(tool('react'));
  status.step({ kind: 'text' });
  await clock.advance(10_000);
  assert.deepEqual(log, []);
  status.step(tool('send_file'));
  await clock.advance(0);
  assert.deepEqual(log, ['send writing the file']);
  status.step(tool('remember'));
  status.step({ kind: 'text' });
  await clock.advance(5000);
  assert.deepEqual(log, ['send writing the file']);
  await status.done();
});

test('live status: at most one write a second, the latest step wins, the same text is never sent twice', async () => {
  const { clock, log, status } = rig();
  status.step(tool('web_search'));
  await clock.advance(2500);
  assert.deepEqual(log, ['send searching the web']);
  // Within a second of the send: it waits for the second to pass.
  status.step(tool('read_mail'));
  await clock.advance(999);
  assert.deepEqual(log, ['send searching the web']);
  status.step(tool('web_search'));
  await clock.advance(3000);
  assert.deepEqual(log, ['send searching the web']);
  // A burst of steps: the first change shows at once, the last one a second later, those between never.
  status.step(tool('web_search'));
  status.step(tool('read_mail'));
  status.step(tool('read_calendar'));
  status.step(tool('send_picture'));
  await clock.advance(0);
  assert.deepEqual(log, ['send searching the web', 'edit 42 checking your mail']);
  await clock.advance(999);
  assert.equal(log.length, 2);
  await clock.advance(1);
  assert.deepEqual(log, ['send searching the web', 'edit 42 checking your mail', 'edit 42 drawing the picture']);
  // Away and back to the text on show inside the gap: no edit at all.
  status.step(tool('web_search'));
  status.step(tool('send_picture'));
  await clock.advance(5000);
  assert.equal(log.length, 3);
  status.step(tool('web_search'));
  status.step(tool('web_search'));
  await clock.advance(5000);
  assert.deepEqual(log, ['send searching the web', 'edit 42 checking your mail', 'edit 42 drawing the picture', 'edit 42 searching the web']);
  const writes = log.filter((l) => l.startsWith('edit'));
  assert.equal(new Set(writes).size, writes.length);
  await status.done();
});

test('live status: the time keeps up while one long step runs, without an edit every second', async () => {
  const { clock, log, status } = rig();
  status.step(tool('send_picture'));
  await clock.advance(61_000);
  assert.deepEqual(log, ['send drawing the picture', 'edit 42 drawing the picture, 20s in', 'edit 42 drawing the picture, 30s in', 'edit 42 drawing the picture, 40s in', 'edit 42 drawing the picture, 50s in', 'edit 42 drawing the picture, 1 min in']);
  await clock.advance(50_000);
  assert.equal(log.at(-1), 'edit 42 drawing the picture, 1 min in');
  await clock.advance(20_000);
  assert.equal(log.at(-1), 'edit 42 drawing the picture, 2 min in');
  const n = log.length;
  await status.done();
  await clock.advance(600_000);
  assert.deepEqual(log.slice(n), ['remove 42']);
  assert.equal(clock.pending, 0);
});

test('live status: a failed send is swallowed and nothing more is tried', async () => {
  const { clock, log, status } = rig({ sendFails: true });
  status.step(tool('web_search'));
  await clock.advance(3000);
  status.step(tool('send_picture'));
  await clock.advance(60_000);
  await status.done();
  assert.deepEqual(log, ['send searching the web']);
});

test('live status: a send with no id (cannot be edited) is never followed by a second message', async () => {
  const { clock, log, status } = rig({ noId: true });
  status.step(tool('web_search'));
  await clock.advance(3000);
  status.step(tool('send_picture'));
  await clock.advance(60_000);
  await status.done();
  assert.deepEqual(log, ['send searching the web']);
});

test('live status: failed edits are swallowed; a new step still tries again', async () => {
  const { clock, log, status } = rig({ editFails: true });
  status.step(tool('web_search'));
  await clock.advance(3000);
  status.step(tool('send_picture'));
  await clock.advance(1000);
  status.step(tool('read_mail'));
  await clock.advance(1000);
  assert.deepEqual(log, ['send searching the web', 'edit 42 drawing the picture', 'edit 42 checking your mail']);
  await assert.doesNotReject(status.done());
});

test('live status: done() while the first send is on its way still takes that line away', async () => {
  const { clock, log, status, release } = rig({ slowSend: true });
  status.step(tool('web_search'));
  await clock.advance(3000);
  status.step(tool('send_picture'));
  const done = status.done();
  release();
  await done;
  await clock.advance(10_000);
  assert.deepEqual(log, ['send searching the web', 'remove 42']);
});

test('live status: after done() nothing more happens; done() twice is fine', async () => {
  const { clock, log, status } = rig();
  status.step(tool('web_search'));
  await clock.advance(3000);
  await status.done();
  await status.done();
  status.step(tool('send_picture'));
  await clock.advance(60_000);
  assert.deepEqual(log, ['send searching the web', 'remove 42']);
  assert.equal(clock.pending, 0);
});

test('live status: without remove, done() edits in doneText when given, else leaves the line', async () => {
  const clock = new FakeClock();
  const log: string[] = [];
  const a = new LiveStatus({ clock, send: async () => '7', edit: async (id, t) => void log.push(`edit ${id} ${t}`), doneText: 'done' });
  a.step(tool('web_search'));
  await clock.advance(3000);
  await a.done();
  assert.deepEqual(log, ['edit 7 done']);
  const b = new LiveStatus({ clock, send: async () => '8', edit: async (id, t) => void log.push(`edit ${id} ${t}`) });
  b.step(tool('web_search'));
  await clock.advance(3000);
  await b.done();
  assert.deepEqual(log, ['edit 7 done']);
  assert.equal(b.messageId, '8');
});

test('live status: a throwing remove is swallowed', async () => {
  const clock = new FakeClock();
  const s = new LiveStatus({ clock, send: async () => '1', edit: async () => {}, remove: async () => Promise.reject(new Error('gone')) });
  s.step(tool('web_search'));
  await clock.advance(3000);
  await assert.doesNotReject(s.done());
});

test('live status: works on real time too (timers do not keep the process alive)', async () => {
  const sent: string[] = [];
  const s = new LiveStatus({ send: async (t) => (sent.push(t), '1'), edit: async (_i, t) => void sent.push(t), firstAfterMs: 20, minGapMs: 10 });
  s.step(tool('think_deeper'));
  await new Promise((r) => setTimeout(r, 60));
  await s.done();
  assert.deepEqual(sent, ['thinking it through']);
});
