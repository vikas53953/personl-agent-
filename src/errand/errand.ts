import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { Brain, Button } from '../types.js';
import type { Proposal } from '../store.js';
import type { ExecResult, Executor } from '../actions/execute.js';
import type { HostCall, ToolAnswer } from '../agent/hands-host.js';
import { escapeTags } from '../agent/claude-code-brain.js';
import { withLastLine } from '../actions/proposal.js';
import { formatTime } from '../time.js';
import { plain } from '../followups.js';
import { ErrandBrowser, LIMITS, outsideText, type ActResult, type Limits, type TestPages } from './session.js';
import type { RunnerLike } from './runner.js';
import { ERRAND_TEXT, PRESS_CARD, factLines, jigriLine, lineNote, pressCard, requestOf, runnerNote, taskShort, type ErrandRequest } from './texts.js';

/**
 * Sprint 6, milestone 2 (S6-E3 to S6-E8): one errand from start to end.
 *
 * The errand owns its browser (milestone 1's ErrandBrowser, a new profile for every errand) and its runner (the
 * second Claude process, runner.ts). Each tool call of the runner is mapped to the browser here, one at a time.
 * Everything that reaches him goes through ErrandIO, the narrow interface the app gives: send a line, send a
 * photo, send a card, change a card, keep a line in the chat, the status line, Jigri's line, the audit, and the
 * record that survives a restart. The errand waits for his tap and for his next message itself: the app hands
 * them in with tap() and take().
 *
 * Law 5: no code path presses a committing control without his tap. The only call that does (pressApproved) is
 * made in pressFinal(), after a tap on Approve of the card made for that one press; nothing looks at or acts on
 * the page between askFinal() and it. Each card holds one token and is used once.
 * Law 7 seam: what is shown to him or kept from the page comes from the session, which hides every secret.
 */

/** The parts of the browser session the errand uses. ErrandBrowser is one. */
export type ErrandSession = Pick<
  ErrandBrowser,
  'open' | 'look' | 'see' | 'click' | 'type' | 'choose' | 'scroll' | 'back' | 'wait' | 'askFinal' | 'pressApproved' | 'registerSecret' | 'pauseClock' | 'resumeClock' | 'workedMs' | 'over' | 'end' | 'currentHost' | 'currentAddress'
>;

/** Limits of one errand, past those of the browser (S6-B7). Choice 5 and 7. */
export const ERRAND_LIMITS = {
  cards: 3,
  handOvers: 3,
  cardMs: 10 * 60_000,
  handMs: 5 * 60_000,
  /** Working time (waiting for him not counted). The browser checks it at each action; the errand also checks it while the runner only thinks. */
  workMs: LIMITS.workMs,
  /** A hard cap on the runner's tool calls, looks included, so a runner that only looks cannot go on for ever. */
  calls: 150,
  /** After finish, how long the runner may take to end by itself before it is ended. */
  graceMs: 2000,
};
export type ErrandLimits = typeof ERRAND_LIMITS;

/** What the app is given to run errands (src/main.ts). Tests give a scripted runner and a browser on test pages. */
export interface ErrandSetup {
  /** Starts one errand's browser: errandBrowser() under the data folder. */
  browser: (audit: (line: string) => void) => Promise<ErrandSession>;
  runner: RunnerLike;
  /** Writes Jigri's line at the end: the brain with its tools off. Default: the app's text brain. */
  writer?: Brain;
  limits?: Partial<ErrandLimits>;
}

/** The store key of the record that survives a restart (S6-E8). */
export const ERRAND_KEY = 'errand_open';

/** One press he approved that went out. */
export interface Press {
  words: string;
  host: string;
  at: Date;
}

/** What is kept in the store while an errand runs, to say after a restart that it was cut off (S6-E8). */
export interface ErrandRecord {
  what: string;
  startedAt: string;
  presses: { words: string; host: string; at: string }[];
}

/** The narrow interface to the app. Every line goes to the chat the errand was asked in. */
export interface ErrandIO {
  /** A message to him, kept in the chat as written from outside text. */
  send(text: string): Promise<void>;
  /** A photo with an optional caption. Not kept in the chat. */
  photo(png: Uint8Array, caption?: string): Promise<void>;
  /** A card with buttons, kept in the chat as `shown` (marked). Resolves to its message id; throws when it did not go out. */
  card(text: string, buttons: Button[], shown: string): Promise<string | undefined>;
  /** Changes a card's words and takes its buttons away. */
  edit(messageId: string, text: string): Promise<void>;
  /** A line kept in the chat the brain reads, not sent. `user`: in his place (the code he gave). */
  keep(role: 'user' | 'assistant', text: string): void;
  /** The errand's live status line: fixed words of the app's. */
  status(words: string): void;
  statusEnd(stopped: boolean): Promise<void>;
  /** Jigri's line: the brain with its tools off, given this note. Undefined when it could not be written. */
  write(note: string): Promise<string | undefined>;
  audit(line: string): void;
  /** Keeps (or with undefined removes) the record that survives a restart. */
  save(record: ErrandRecord | undefined): void;
}

export interface ErrandParams extends ErrandRequest {
  /** Asked for with text he did not write in view (law 4): Jigri's line is told the task is not his own words. */
  outside: boolean;
  io: ErrandIO;
  runner: RunnerLike;
  /** Starts this errand's browser. */
  browser: (audit: (line: string) => void) => Promise<ErrandSession>;
  tz: string;
  now?: () => Date;
  limits?: Partial<ErrandLimits>;
}

/** What a wait for him ended with. */
type Outcome = { kind: 'approve' | 'cancel' | 'expired' | 'stopped' } | { kind: 'text'; text: string };

interface Waiting {
  kind: 'card' | 'code';
  id: string;
  settle: (o: Outcome) => void;
}

const OVER = 'The errand is over. Stop now and write nothing more.';
const int = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);

/** The production browser of an errand: a new profile under the data folder. `testPages` is for tests only; src/main.ts never sets it. */
export function errandBrowser(o: { profileDir: string; bin?: string; testPages?: TestPages; resolver?: (host: string) => Promise<string[]>; limits?: Partial<Limits> }): (audit: (line: string) => void) => Promise<ErrandSession> {
  return (audit) => {
    mkdirSync(o.profileDir, { recursive: true });
    return ErrandBrowser.start({ profileDir: o.profileDir, audit, ...(o.bin ? { bin: o.bin } : {}), ...(o.testPages ? { testPages: o.testPages } : {}), ...(o.resolver ? { resolver: o.resolver } : {}), ...(o.limits ? { limits: o.limits } : {}) });
  };
}

export class Errand {
  readonly startedAt: Date;
  private readonly limits: ErrandLimits;
  private readonly now: () => Date;
  private session: ErrandSession | undefined;
  private readonly ctl = new AbortController();
  private chain: Promise<unknown> = Promise.resolve();
  private calls = 0;
  private cards = 0;
  private hands = 0;
  private readonly presses: Press[] = [];
  private report: { done: boolean; text: string } | undefined;
  /** Why it ended, when it did not end by finish. */
  private why: string | undefined;
  /** Stopped by him: the browser is closed at once, no last screenshot. */
  private fast = false;
  /** The app is shutting down: nothing more is sent, and the record stays for the restart line. */
  private quiet = false;
  private waiting: Waiting | undefined;
  private words = 'Starting the browser';
  private lastAddress = '';
  private closed = false;
  private running: Promise<void> | undefined;

  constructor(private readonly o: ErrandParams) {
    this.now = o.now ?? (() => new Date());
    this.startedAt = this.now();
    this.limits = { ...ERRAND_LIMITS, ...o.limits };
  }

  /** The task as the app's lines quote it. */
  get what(): string {
    return taskShort(this.o.task);
  }

  /** What the status line says now. */
  get doing(): string {
    return this.words;
  }

  /** It waits for his next message (a code): the app hands that message to take(). */
  get wantsCode(): boolean {
    return this.waiting?.kind === 'code';
  }

  get over(): boolean {
    return this.closed;
  }

  /** Runs the errand to its end, its last lines sent. Called once; later calls get the same promise. */
  start(): Promise<void> {
    return (this.running ??= this.main());
  }

  /**
   * Ends the errand (S6-E8): /stop, stop_job, a limit, shutdown. The runner is ended and an open card closed
   * at once. `fast`: he stopped it, the browser closes now. `quiet`: shutdown, nothing more is sent.
   */
  stop(reason: string, how: { fast?: boolean; quiet?: boolean } = {}): Promise<void> {
    this.why ??= reason;
    if (how.fast) this.fast = true;
    if (how.quiet) this.quiet = true;
    this.waiting?.settle({ kind: 'stopped' });
    this.ctl.abort();
    if ((how.fast || how.quiet) && this.session) void this.session.end(reason).catch(() => undefined);
    return this.start();
  }

  /** His tap on a press card. True when it was this errand's open card. */
  tap(id: string, approve: boolean): boolean {
    const w = this.waiting;
    if (!w || w.kind !== 'card' || w.id !== id) return false;
    w.settle({ kind: approve ? 'approve' : 'cancel' });
    return true;
  }

  /** His next plain message while a hand-over waits (S6-E6). True when it was taken: it reaches no brain. */
  take(text: string): boolean {
    const w = this.waiting;
    if (!w || w.kind !== 'code') return false;
    w.settle({ kind: 'text', text });
    return true;
  }

  private record(): ErrandRecord {
    return { what: this.what, startedAt: this.startedAt.toISOString(), presses: this.presses.map((p) => ({ words: p.words, host: p.host, at: p.at.toISOString() })) };
  }

  private status(doing: string, host?: string): void {
    this.words = host ? `On ${host}, ${doing}` : `${doing.charAt(0).toUpperCase()}${doing.slice(1)}`;
    try {
      this.o.io.status(this.words);
    } catch {
      // the line is a nicety
    }
  }

  private async main(): Promise<void> {
    this.o.io.save(this.record());
    this.status('starting the browser');
    try {
      this.session = await this.o.browser((l) => this.o.io.audit(l));
    } catch {
      this.why ??= 'the browser did not start';
      return this.close();
    }
    if (this.why) return this.close();
    const watch = setInterval(() => this.watch(), 2000);
    watch.unref();
    // The longest the runner may take: its working time and every wait for him, and a little more.
    const wallMs = this.limits.workMs + this.limits.cards * this.limits.cardMs + this.limits.handOvers * this.limits.handMs + 5 * 60_000;
    try {
      await this.o.runner.run(this.o.task, this.o.site, (n, a) => this.call(n, a), this.ctl.signal, wallMs);
    } catch (e) {
      if (!this.report && !this.why) this.why = e instanceof Error && /timed out/.test(e.message) ? 'it took too long' : 'the helper that works the browser stopped';
    } finally {
      clearInterval(watch);
    }
    if (!this.report && !this.why) this.why = 'it ended without saying what it found';
    await this.chain.catch(() => undefined);
    return this.close();
  }

  /** While the runner only thinks, the working time is still counted (the browser counts it only at an action). */
  private watch(): void {
    const s = this.session;
    if (!s || this.waiting || this.closed || this.why) return;
    if (s.workedMs() > this.limits.workMs) void this.stop(`it worked for more than ${Math.round(this.limits.workMs / 60_000)} minutes`);
  }

  /** The runner's tool calls, one at a time in the order they came. */
  private call: HostCall = (name, a) => {
    const next = this.chain.then(() => this.one(name, a));
    this.chain = next.catch(() => undefined);
    return next;
  };

  private async one(name: string, a: Record<string, unknown>): Promise<string | ToolAnswer> {
    const s = this.session;
    if (!s || this.closed || this.why || this.report) return OVER;
    if (++this.calls > this.limits.calls) {
      void this.stop(`it took more than ${this.limits.calls} steps`);
      return OVER;
    }
    let r: ActResult;
    let doing = 'reading the page';
    switch (name) {
      case 'open':
        doing = 'opening a page';
        r = await s.open(typeof a.address === 'string' ? a.address.slice(0, 2000) : '');
        break;
      case 'look':
        r = await s.look();
        break;
      case 'see': {
        const shot = await s.see();
        await this.after(shot, doing);
        if (shot.over) return OVER;
        return shot.png ? { text: shot.says, image: { data: Buffer.from(shot.png).toString('base64'), mimeType: 'image/png' } } : shot.says;
      }
      case 'click':
        doing = 'clicking through';
        r = int(a.n) === undefined ? { ok: false, says: 'Give a number from the last look.' } : await s.click(int(a.n)!);
        break;
      case 'type':
        doing = 'filling the form';
        r = int(a.n) === undefined || typeof a.text !== 'string' ? { ok: false, says: 'Give a field number and the text.' } : await s.type(int(a.n)!, a.text, { enter: a.enter === true });
        break;
      case 'choose':
        doing = 'filling the form';
        r = int(a.n) === undefined ? { ok: false, says: 'Give a number from the last look.' } : await s.choose(int(a.n)!, String(a.option ?? ''));
        break;
      case 'scroll':
        r = await s.scroll(a.direction === 'up' ? 'up' : 'down');
        break;
      case 'back':
        doing = 'opening a page';
        r = await s.back();
        break;
      case 'wait':
        r = await s.wait(typeof a.seconds === 'number' ? a.seconds : 2);
        break;
      case 'press_final':
        return this.pressFinal(s, a);
      case 'hand_over':
        return this.handOver(s, a);
      case 'finish':
        return this.finish(a);
      default:
        return 'There is no such tool.';
    }
    await this.after(r, doing);
    if (r.over) return `${r.says}\n${OVER}`;
    return r.changed && r.changed !== 'none' ? `${r.says}\n(The page changed: ${r.changed}.)` : r.says;
  }

  /** After an action: the errand ends when the browser says it is over; the status line and the last address follow the page. */
  private async after(r: ActResult, doing: string): Promise<void> {
    const s = this.session!;
    if (r.over || s.over) {
      void this.stop(s.over && s.over !== 'closed' ? s.over : 'its limits ran out');
      return;
    }
    const address = await s.currentAddress().catch(() => '');
    if (address) this.lastAddress = address;
    const host = await s.currentHost().catch(() => '');
    this.status(doing, host || undefined);
  }

  /** Waits for his tap on card `id`, or his next message, at most `ms`. */
  private wait(kind: Waiting['kind'], id: string, ms: number): Promise<Outcome> {
    return new Promise<Outcome>((resolve) => {
      const w: Waiting = {
        kind,
        id,
        settle: (o) => {
          if (this.waiting !== w) return;
          this.waiting = undefined;
          clearTimeout(timer);
          resolve(o);
        },
      };
      const timer = setTimeout(() => w.settle({ kind: 'expired' }), ms);
      this.waiting = w;
      if (this.why) w.settle({ kind: 'stopped' });
    });
  }

  /**
   * S6-E5. The screenshot is taken first; then askFinal gives the words, the host, what was filled and a token;
   * nothing looks at or acts on the page from there to pressApproved, which is called only after his tap on
   * Approve of this card. Cancel, the end of the card's 10 minutes, or a stop press nothing and end the errand.
   */
  private async pressFinal(s: ErrandSession, a: Record<string, unknown>): Promise<string> {
    if (this.cards >= this.limits.cards) return `No more approval cards in this errand (${this.limits.cards} at most). Finish and say what is left to do.`;
    const n = int(a.n);
    if (n === undefined) return 'Give the number of the control from the last look.';
    const shot = await s.see();
    const ask = await s.askFinal(n, { enter: a.enter === true });
    if (ask.ok === false && (s.over || (ask as ActResult).over)) {
      void this.stop(s.over && s.over !== 'closed' ? s.over : 'its limits ran out');
      return OVER;
    }
    if (!ask.ok || !ask.token) return ask.says;
    this.cards++;
    const id = randomBytes(6).toString('hex');
    const card = pressCard({ words: ask.words ?? 'unnamed', host: ask.host ?? '', filled: ask.filled ?? [] }, runnerNote(outsideText(String(a.what ?? ''))), new Date(this.now().getTime() + this.limits.cardMs), this.o.tz);
    const host = ask.host || undefined;
    this.status('waiting for your tap', host);
    this.o.io.audit(`errand: card for "${ask.words}" on ${ask.host}`);
    let mid: string | undefined;
    let got: Outcome;
    s.pauseClock();
    try {
      if (shot.png) await this.o.io.photo(shot.png).catch(() => undefined);
      try {
        mid = await this.o.io.card(card, [{ label: PRESS_CARD.approve, data: `er:${id}:a` }, { label: PRESS_CARD.cancel, data: `er:${id}:c` }], `Card shown: errand press "${ask.words}" on ${ask.host}`);
      } catch {
        void this.stop('the app could not show the approval card');
        return OVER;
      }
      got = await this.wait('card', id, this.limits.cardMs);
    } finally {
      s.resumeClock();
    }
    const edit = (line: string) => (mid ? this.o.io.edit(mid, withLastLine(card, line)).catch(() => undefined) : Promise.resolve());
    if (got.kind !== 'approve') {
      const [line, result, reason] =
        got.kind === 'cancel' ? [PRESS_CARD.cancelled, 'cancelled', 'you tapped Cancel'] : got.kind === 'expired' ? [PRESS_CARD.expired, 'expired', 'the card ran out after 10 minutes'] : [PRESS_CARD.stopped, 'stopped', undefined];
      await edit(line);
      this.o.io.keep('assistant', `Card result: ${result}`);
      this.o.io.audit(`errand: card ${result}, nothing pressed`);
      if (reason) void this.stop(reason);
      return `Nothing was pressed. ${OVER}`;
    }
    // His tap on Approve of this one card: the app presses, once, if the page and the control are as they were.
    await edit(PRESS_CARD.pressing);
    const r = await s.pressApproved(ask.token);
    if (r.ok) {
      const at = this.now();
      this.presses.push({ words: ask.words ?? 'unnamed', host: ask.host ?? '', at });
      this.o.io.save(this.record());
      await edit(PRESS_CARD.pressed(formatTime(at, this.o.tz)));
      this.o.io.keep('assistant', 'Card result: pressed');
    } else {
      await edit(PRESS_CARD.notPressed);
      this.o.io.keep('assistant', 'Card result: not pressed');
    }
    await this.after(r, 'reading the page');
    if (r.over) return OVER;
    return r.ok ? `He approved, and the app pressed it. ${r.says} Look at the page to see what came.` : `He approved, but ${r.says.charAt(0).toLowerCase()}${r.says.slice(1)}`;
  }

  /**
   * S6-E6. The app asks him in its own frame; his next plain message within 5 minutes is typed into field n by
   * the app. The runner is never told it: the code is registered as a secret first, so the session hides it in
   * every answer and refuses a screenshot while it shows. The chat keeps "[code given to the errand]" (app.ts).
   */
  private async handOver(s: ErrandSession, a: Record<string, unknown>): Promise<string> {
    if (this.hands >= this.limits.handOvers) return `No more hand-overs in this errand (${this.limits.handOvers} at most). Finish and say what is left to do.`;
    const kind = a.kind === 'code' || a.kind === 'captcha' ? a.kind : undefined;
    const n = int(a.n);
    if (!kind || n === undefined) return 'Give the kind (code or captcha), the question and the number of the field.';
    const note = runnerNote(outsideText(String(a.question ?? '')));
    const host = (await s.currentHost().catch(() => '')) || undefined;
    let shot: Uint8Array | undefined;
    if (kind === 'captcha') {
      const r = await s.see();
      if (!r.png) return 'No screenshot could be taken, so he was not asked. Finish and say the site wants letters read off a picture.';
      shot = r.png;
    }
    this.hands++;
    const ask = [kind === 'code' ? ERRAND_TEXT.code : ERRAND_TEXT.captcha, ...(note ? [`Jigri's note: "${note}"`] : [])].join('\n');
    this.status('waiting for you', host);
    this.o.io.audit(`errand: hand-over (${kind})`);
    let got: Outcome;
    s.pauseClock();
    try {
      if (shot) await this.o.io.photo(shot, ask);
      else await this.o.io.send(ask);
      got = await this.wait('code', randomBytes(6).toString('hex'), this.limits.handMs);
    } catch {
      got = { kind: 'stopped' };
    } finally {
      s.resumeClock();
    }
    if (got.kind === 'stopped') return OVER;
    if (got.kind === 'expired') {
      await this.o.io.send(ERRAND_TEXT.codeLate).catch(() => undefined);
      return 'He did not answer within 5 minutes. Finish and say the site needed it.';
    }
    const text = got.kind === 'text' ? got.text.trim().slice(0, 200) : '';
    if (!text || /^skip\.?$/i.test(text)) return 'He skipped it. Finish and say the site needed it.';
    s.registerSecret(text);
    const r = await s.type(n, text);
    await this.after(r, 'filling the form');
    if (r.over) return OVER;
    return `He gave it, and the app typed it into field ${n}. ${r.says}`;
  }

  private finish(a: Record<string, unknown>): string {
    this.report = { done: a.done === true, text: outsideText(typeof a.report === 'string' ? a.report.slice(0, 1500) : '') };
    // The runner ends by itself now; if it does not, it is ended.
    setTimeout(() => this.ctl.abort(), this.limits.graceMs).unref();
    return 'Noted. The errand is over: stop now and write nothing more.';
  }

  /** S6-E7: the end, however it came. The last page is read before the browser closes; then the lines go out in order. */
  private async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.waiting?.settle({ kind: 'stopped' });
    const s = this.session;
    let shot: Uint8Array | undefined;
    let address = this.lastAddress;
    if (s && !this.fast && !this.quiet && !s.over) {
      address = (await s.currentAddress().catch(() => '')) || address;
      shot = (await s.see().catch(() => undefined))?.png;
    }
    if (s) await s.end(this.why ?? 'finished').catch(() => undefined);
    await this.o.io.statusEnd(this.fast).catch(() => undefined);
    this.o.io.audit(`errand: ended (${this.why ?? (this.report?.done ? 'done' : 'finished, not done')})`);
    if (this.quiet) return;
    const fact = factLines(this.presses, address, this.o.tz);
    try {
      if (this.why || !this.report) {
        await this.o.io.send([ERRAND_TEXT.stopped(this.why ?? 'it ended without saying what it found'), ...fact].join('\n'));
      } else {
        const r = this.report;
        const written = await this.o.io.write(lineNote(this.o.task, this.o.outside, r.done, r.text, escapeTags)).catch(() => undefined);
        await this.o.io.send(jigriLine(written) ?? (r.done ? ERRAND_TEXT.doneFallback : ERRAND_TEXT.notDoneFallback));
        await this.o.io.send(fact.join('\n'));
      }
      if (shot) await this.o.io.photo(shot);
    } catch {
      this.o.io.audit('errand: its last lines could not all be sent');
    }
    this.o.io.save(undefined);
  }
}

/** S6-E8: the one line after a restart, from what was kept. */
export function restartLine(raw: string | undefined, tz: string): string | undefined {
  if (!raw) return undefined;
  try {
    const r = JSON.parse(raw) as Partial<ErrandRecord>;
    const what = typeof r.what === 'string' ? plain(r.what).slice(0, 130) : 'an errand';
    const presses = (Array.isArray(r.presses) ? r.presses : [])
      .filter((p) => p && typeof p.words === 'string' && typeof p.host === 'string' && typeof p.at === 'string')
      .map((p) => ERRAND_TEXT.submitted(plain(p.words).slice(0, 130), plain(p.host).slice(0, 200), formatTime(new Date(p.at), tz)));
    return ERRAND_TEXT.restart(what, presses);
  } catch {
    return ERRAND_TEXT.restart('an errand', []);
  }
}

/** S6-E2: an errand asked for with outside text in view becomes a card; his tap on Approve starts it. */
export class ErrandExecutor implements Executor {
  readonly kind = 'errand' as const;
  /** `begin` starts it and gives the app's start line, or undefined when it cannot start now (one at a time). */
  constructor(private begin: (r: ErrandRequest, p: Proposal) => string | undefined) {}
  async run(p: Proposal, payload: unknown, now: Date): Promise<ExecResult> {
    const r = requestOf(payload);
    if (!r) return { ok: false, why: 'google' };
    const line = this.begin(r, p);
    return line ? { ok: true, at: now, line } : { ok: false, why: 'cap' };
  }
}
