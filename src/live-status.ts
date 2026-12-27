import type { Step } from './agent/steps.js';

/**
 * Live status: one short line in the chat that says what the brain is doing while a long job
 * runs ("searching the web", "drawing the picture, 40s in"), edited as the steps change and
 * taken away when the answer lands.
 *
 * The words are fixed app text picked by the bare tool name only. Never the tool input, never
 * anything the model wrote, never a tool name as such: the line goes out before any check.
 */

/** What each tool is shown as. A tool not listed here changes nothing. */
const WORDS: Record<string, string> = {
  web_search: 'searching the web',
  recall: 'thinking back',
  send_picture: 'drawing the picture',
  send_file: 'writing the file',
  send_pdf: 'making the pdf',
  read_mail: 'checking your mail',
  read_calendar: 'checking your calendar',
  think_deeper: 'thinking it through',
  think_hard: 'thinking it through',
  reminder: 'on your reminder',
  set_reminder: 'setting the reminder',
  propose_mail: 'drafting the mail',
  propose_event: 'drafting the event',
  use_app: 'working in your app',
  my_apps: 'checking your apps',
  use_skill: 'doing it your way',
};

/**
 * Quick or silent tools: they show nothing and leave the line as it was.
 * react, say, remember, forget, follow_up, ask_choice, stop_job, and anything unknown.
 */

/** A run that never called done() stops keeping its time up to date after this. */
const MAX_REFRESH_MS = 60 * 60_000;

/** Time is shown only once the job has taken longer than this. */
const SHOW_TIME_AFTER_MS = 20_000;

/** "40s" under a minute (in steps of 10 s, so the line does not change every second), then "2 min". */
function elapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${Math.floor(s / 10) * 10}s`;
  return `${Math.floor(s / 60)} min`;
}

/**
 * The status line for a step, in a friend's voice, or undefined for no change (text being
 * written, a quiet tool, an unknown tool). The time is added once the job is over 20 s old.
 */
export function statusText(step: Step, startedAt: Date, now: Date): string | undefined {
  if (step.kind !== 'tool') return undefined;
  const words = Object.prototype.hasOwnProperty.call(WORDS, step.name) ? WORDS[step.name] : undefined;
  if (!words) return undefined;
  const ms = now.getTime() - startedAt.getTime();
  return ms > SHOW_TIME_AFTER_MS ? `${words}, ${elapsed(ms)} in` : words;
}

/** A clock and timers, so tests can run on fake time. */
export interface LiveClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: LiveClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

export interface LiveStatusOptions {
  /** Sends the line; resolves to its message id, or undefined when it cannot be edited. */
  send(text: string): Promise<string | undefined>;
  /** Changes the sent line. */
  edit(id: string, text: string): Promise<void>;
  /** Takes the line away. Without it, done() edits the line to `doneText` when given, else leaves it. */
  remove?(id: string): Promise<void>;
  /** What the line becomes at the end when it cannot be taken away. */
  doneText?: string;
  clock?: LiveClock;
  /** No line before the job is this old: a quick answer shows none. */
  firstAfterMs?: number;
  /** At most one send or edit in this time. */
  minGapMs?: number;
  /** How often the shown time is brought up to date while nothing else happens. */
  refreshMs?: number;
}

/**
 * One status line for one run. Feed it every step; call done() when the run is over.
 *
 * - The first line goes out only if the job is still running after about 2.5 s.
 * - At most one send or edit a second; the same text is never sent twice.
 * - A failed send or edit is swallowed: the status never breaks the run.
 * - After done() it does nothing more.
 */
export class LiveStatus {
  private readonly clock: LiveClock;
  private readonly startedAt: number;
  private readonly firstAfterMs: number;
  private readonly minGapMs: number;
  private readonly refreshMs: number;
  /** The step the line should show now. */
  private current: Step | undefined;
  /** The text last sent or edited in (or tried). */
  private shown: string | undefined;
  /** The sent line's id, once known. */
  private id: string | undefined;
  /** True once a send was tried: there is never a second message. */
  private sent = false;
  /** The line cannot be changed (the send failed or gave no id). */
  private dead = false;
  private lastWriteAt = -Infinity;
  /** A send or edit on its way. */
  private busy: Promise<void> | undefined;
  private timer: unknown;
  private timerAt = Infinity;
  private over = false;

  constructor(private readonly io: LiveStatusOptions) {
    this.clock = io.clock ?? realClock;
    this.startedAt = this.clock.now();
    this.firstAfterMs = io.firstAfterMs ?? 2_500;
    this.minGapMs = io.minGapMs ?? 1_000;
    this.refreshMs = io.refreshMs ?? 10_000;
  }

  /** The id of the line on show, if any. */
  get messageId(): string | undefined {
    return this.id;
  }

  /** A new step of the run. One that shows nothing leaves the line as it was. */
  step(s: Step): void {
    if (this.over || this.dead) return;
    if (this.textFor(s) === undefined) return;
    this.current = s;
    this.flush();
  }

  /**
   * The run is over: the line is taken away (or set to doneText), and nothing more happens.
   * Waits for a send still on its way, so its line is not left behind. Never throws.
   */
  async done(): Promise<void> {
    if (this.over) return;
    this.over = true;
    this.unwake();
    try {
      await this.busy;
    } catch {
      // swallowed below anyway
    }
    const id = this.id;
    if (id === undefined) return;
    try {
      if (this.io.remove) await this.io.remove(id);
      else if (this.io.doneText !== undefined && this.io.doneText !== this.shown) await this.io.edit(id, this.io.doneText);
    } catch {
      // Best effort.
    }
  }

  private textFor(s: Step): string | undefined {
    return statusText(s, new Date(this.startedAt), new Date(this.clock.now()));
  }

  /** Shows the current step now if it may, or sets a timer for when it may. */
  private flush(): void {
    if (this.over || this.dead || !this.current) return;
    const now = this.clock.now();
    const firstAt = this.startedAt + this.firstAfterMs;
    if (!this.sent && now < firstAt) return this.wake(firstAt);
    if (this.busy) return; // the write on its way calls flush again when it is done
    const text = this.textFor(this.current);
    if (text !== undefined && text !== this.shown) {
      const gapAt = this.lastWriteAt + this.minGapMs;
      if (now < gapAt) return this.wake(gapAt);
      this.write(text);
      return;
    }
    // Nothing new to show: look again later, so the shown time keeps up.
    // Woken just past each whole step of refreshMs, when the shown time can change.
    const age = now - this.startedAt;
    if (age < MAX_REFRESH_MS) this.wake(this.startedAt + (Math.floor(age / this.refreshMs) + 1) * this.refreshMs + 1);
  }

  private write(text: string): void {
    this.shown = text;
    this.lastWriteAt = this.clock.now();
    const first = !this.sent;
    this.sent = true;
    const job = (async () => {
      try {
        if (first) {
          const id = await this.io.send(text);
          if (id === undefined) this.dead = true;
          else this.id = id;
        } else if (this.id !== undefined) {
          await this.io.edit(this.id, text);
        }
      } catch {
        // A line that could not be sent is not tried again; a failed edit waits for the next change.
        if (first) this.dead = true;
      }
    })();
    this.busy = job;
    void job.then(() => {
      if (this.busy === job) this.busy = undefined;
      this.flush();
    });
  }

  private wake(at: number): void {
    if (this.over) return;
    if (this.timer !== undefined && this.timerAt <= at) return;
    this.unwake();
    this.timerAt = at;
    this.timer = this.clock.setTimeout(() => {
      this.timer = undefined;
      this.timerAt = Infinity;
      this.flush();
    }, Math.max(0, at - this.clock.now()));
  }

  private unwake(): void {
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    this.timerAt = Infinity;
  }
}
