import type { Channel, ChannelAdapter, InboundMessage } from './types.js';
import { chunks } from './channels/telegram.js';

/** What the app is looking at. The words shown come from this alone. */
export type Lookup = 'web' | 'mail' | 'calendar';

/**
 * Fixed app text, picked by the kind of lookup only. Never the query, never web or mail
 * text, never anything the model wrote: the line goes out before the answer is checked.
 */
export const STATUS = {
  web: 'Searching the web...',
  mail: 'Checking your mail...',
  calendar: 'Checking your calendar...',
  /** After /stop, exact. */
  stopped: 'Stopped.',
} as const;

/** What the line becomes when the turn ends and no answer took its place (a card came, or the answer was too long for one message). */
export const STATUS_DONE: Record<Lookup, string> = {
  web: 'Searched the web.',
  mail: 'Checked your mail.',
  calendar: 'Checked your calendar.',
};

/** The same for a line that followed a job's steps, when the chat app cannot take the line away. */
export const STEP_DONE = 'Done.';
/** The same for a line that was sent again further down while the job goes on. */
export const STEP_MOVED = 'Still working on it.';
/** Live status: the line is changed at most once in this time. */
export const STEP_GAP_MS = 1000;
/**
 * Live status: an answer is written over a line that went out with a sound (a lookup line) only
 * while the line is this young. After a long job he may have looked away, and a changed message
 * makes no sound on his phone: then the line is taken away and the answer comes as a new message.
 * A line that follows a job's steps went out without a sound, so an answer is never written over
 * it, young or old: he would not hear the answer at all.
 */
export const REPLACE_MAX_MS = 20_000;

/** Given for a turn whose line follows the steps of a job (live status). Without it the line is the lookup line only. */
export interface StepOptions {
  /** At least this long between two changes of the line. Default STEP_GAP_MS. */
  gapMs?: number;
  /** An answer may take the line's place only while the first line of the turn is younger than this. Default REPLACE_MAX_MS. */
  replaceMaxMs?: number;
}

interface Line {
  to: string;
  channel: Channel;
  /** The lookup it stands for, or 'step' once it follows a job's steps. */
  kind: Lookup | 'step';
  /** It went out without a sound on his phone. An answer written into it would make none either. */
  silent: boolean;
  /** The sent line's message id, or undefined when it cannot be edited (no id, no edit, not Telegram, send failed). */
  id: Promise<string | undefined>;
  /** An answer has had its chance at this line. Only the first one gets it. */
  taken: boolean;
  /** Another message went out below the line: an answer edited in above it would be missed. */
  passed: boolean;
  /** The words on show, or on their way. */
  text: string;
  /** Live status: the newest words not written yet, and the timer that will write them. */
  want: string | undefined;
  /** Live status: the message the line quotes when it is sent again further down. */
  replyTo: string | undefined;
  timer: NodeJS.Timeout | undefined;
  wroteAt: number;
  /** Live status: the changes of the line, one after the other. Whatever ends the line waits for them, so a late one never lands on top of the answer. */
  tail: Promise<void>;
}

/**
 * M2-3, the "Searching..." line. When a web, mail or calendar lookup starts, one short line
 * goes out at once, so the wait is not silent. When the answer is ready it is written over
 * that same message instead of arriving as a new one. One line at a time for one turn; each
 * turn has its own, so a job and a line answered beside it never share one.
 *
 * M10, live status: with `steps` the same line also follows what a job is doing (step()).
 * It is changed as the step changes, at most about once a second, and at the end it is taken
 * away where the chat app can do that. Such a line goes out without a sound, so the answer is
 * never written into it: the answer comes as a new message, the one thing that makes his phone ring.
 *
 * The line is never stored in the chat history and never spoken; the app's say() does both
 * for the answer before it comes here. Nothing in this class throws: when an edit fails the
 * caller sends the answer the normal way, so an answer is never lost.
 */
export class StatusLine {
  private live: Line | undefined;
  /** When the first line of this turn went out. */
  private firstAt: number | undefined;
  /** A first step that waits a moment before it is shown: a quick answer shows no line at all. */
  private held: { m: InboundMessage; text: string; replyTo: string | undefined } | undefined;
  private holdTimer: NodeJS.Timeout | undefined;
  /** The run is over or was stopped: no further step is shown. */
  private over = false;

  constructor(
    private channel: ChannelAdapter,
    /** Fixed words only. A chat app's error can carry an address with the bot token in it. */
    private audit: (kind: 'send' | 'error', detail: string) => void = () => {},
    private steps?: StepOptions,
    /** Which lines are on show, for a start after the bot was ended in the middle: nothing else would ever take them away. */
    private open_?: { on(to: string, id: string): void; off(id: string): void },
  ) {}

  /** True while a line is on show that nothing has replaced or closed yet. */
  get showing(): boolean {
    return this.live !== undefined;
  }

  private get gap(): number {
    return this.steps?.gapMs ?? STEP_GAP_MS;
  }

  /** The router's edit takes no channel, and WhatsApp "edits" by sending again: only a Telegram line is edited. */
  private editable(m: InboundMessage): boolean {
    return this.channel.edit !== undefined && m.channel === 'telegram';
  }

  /**
   * Sends the line and returns at once: the lookup is not held up by it. A second lookup in
   * the same turn does not send a second line.
   */
  show(m: InboundMessage, kind: Lookup, replyTo?: string): void {
    if (this.live) return;
    // A line that could never be changed would hang there claiming to search: it is not sent at all.
    if (!this.editable(m)) return;
    this.open(m.senderId, m.channel, kind, STATUS[kind], replyTo);
  }

  private open(to: string, channel: Channel, kind: Lookup | 'step', text: string, replyTo?: string): void {
    this.unhold();
    const silent = kind === 'step';
    const id = (async () => this.channel.send({ channel, to, text, ...(replyTo ? { replyTo } : {}), ...(silent ? { silent: true } : {}) }))().then(
      (sent) => {
        this.audit('send', `${channel} ${text.length} chars`);
        if (sent) this.open_?.on(to, sent);
        return sent ? sent : undefined;
      },
      () => undefined,
    );
    this.firstAt ??= Date.now();
    this.live = { to, channel, kind, silent, id, taken: false, passed: false, text, want: undefined, replyTo, timer: undefined, wroteAt: Date.now(), tail: Promise.resolve() };
  }

  /**
   * Live status: the job is at a new step. `text` is fixed app words for that step, never
   * anything the model or a stranger wrote. The first one sends the line (after `holdMs`, and
   * only if the run is still going then); later ones change it, at most once in the gap time,
   * and the newest words win. A line that something else was sent below is taken away and
   * shown again at the bottom, where he reads. Returns at once.
   */
  step(m: InboundMessage, text: string, replyTo?: string, holdMs = 0): void {
    if (this.over || !text || !this.editable(m)) return;
    const l = this.live;
    if (l) {
      if (l.taken) return;
      l.want = text;
      l.replyTo = replyTo;
      return this.pump(l);
    }
    if (holdMs > 0 && this.firstAt === undefined) {
      this.held = { m, text, replyTo };
      this.holdTimer ??= setTimeout(() => {
        this.holdTimer = undefined;
        const h = this.held;
        this.held = undefined;
        if (h && !this.over && !this.live) this.open(h.m.senderId, h.m.channel, 'step', h.text, h.replyTo);
      }, holdMs);
      this.holdTimer.unref();
      return;
    }
    this.open(m.senderId, m.channel, 'step', text, replyTo);
  }

  /**
   * Writes the newest words now, or sets a timer for when the gap is over. A line that something
   * else was sent below is not changed up there: it is taken away and sent again at the bottom.
   */
  private pump(l: Line): void {
    if (l.timer || l.want === undefined || this.live !== l || l.taken) return;
    const wait = l.wroteAt + this.gap - Date.now();
    if (wait > 0) {
      l.timer = setTimeout(() => {
        l.timer = undefined;
        this.pump(l);
      }, wait);
      l.timer.unref();
      return;
    }
    const text = l.want;
    l.want = undefined;
    if (l.passed) {
      this.live = undefined;
      void l.id.then((id) => this.close(l, id, false, true)).catch(() => undefined);
      return this.open(l.to, l.channel, 'step', text, l.replyTo);
    }
    if (text === l.text) return;
    l.text = text;
    l.kind = 'step';
    l.wroteAt = Date.now();
    l.tail = l.tail.then(async () => {
      const id = await l.id;
      if (id === undefined || this.live !== l || l.taken) return;
      try {
        await this.channel.edit!(l.to, id, text);
      } catch {
        // Best effort. The next step tries again.
      }
    });
  }

  private unhold(): void {
    clearTimeout(this.holdTimer);
    this.holdTimer = undefined;
    this.held = undefined;
  }

  /** No further change of this line's words is started. */
  private quiet(l: Line): void {
    clearTimeout(l.timer);
    l.timer = undefined;
    l.want = undefined;
  }

  /** The run is over: steps not shown yet are dropped. A line on show stays, for the answer to take its place or end() to close. */
  settle(): void {
    this.over = true;
    this.unhold();
    if (this.live) this.quiet(this.live);
  }

  /**
   * The turn's answer takes the line's place. True: the answer is now showing in that message
   * and nothing more must be sent. False: send it the normal way. Only the first answer after
   * the line is tried, and only one that fits in a single Telegram message. A line that went out
   * without a sound (live status) never takes the answer: it is taken away first, and the answer
   * then comes as a new message below, which he hears.
   */
  async replace(m: InboundMessage, text: string): Promise<boolean> {
    this.unhold();
    const l = this.live;
    if (!l || l.taken || l.to !== m.senderId || l.channel !== m.channel) return false;
    l.taken = true;
    this.quiet(l);
    const id = await l.id;
    await l.tail;
    // No id: the line cannot be edited. Not live any more: /stop got there first.
    if (id === undefined || this.live !== l) return false;
    const old = this.steps !== undefined && Date.now() - (this.firstAt ?? 0) > (this.steps.replaceMaxMs ?? REPLACE_MAX_MS);
    if (l.passed || l.silent || old || chunks(text).length !== 1) {
      // Too long for one message, too late to be seen there, or it would land unheard: it goes out below, and the line stops claiming to search.
      await this.close(l, id);
      return false;
    }
    // From here the answer owns the message: a /stop that lands now leaves it alone.
    this.live = undefined;
    // Off the list first: a start after a cut right here must never take the answer away.
    this.open_?.off(id);
    try {
      await this.channel.edit!(l.to, id, text);
    } catch {
      this.audit('error', 'status line could not be edited into the answer, so the answer went as a new message');
      this.open_?.on(l.to, id);
      this.live ??= l; // still claiming to search: end() tries once more to close it
      return false;
    }
    this.audit('send', `${l.channel} ${text.length} chars`);
    return true;
  }

  /** Steps that wait for their moment (a hold, a gap) are dropped; later steps are shown as usual (E8-c: a tap was taken). */
  hush(): void {
    this.unhold();
    if (this.live) this.quiet(this.live);
  }

  /** Something else was sent to him while the line is on show (a "still working" notice): the answer must then come below it. */
  passedBy(): void {
    if (this.live) this.live.passed = true;
  }

  /** /stop: the line says so at once. Never waited for. `away`: a stop he hears about in words takes the line away, so he is told once. */
  stop(away = false): void {
    this.over = true;
    this.unhold();
    const l = this.live;
    if (!l) return;
    this.live = undefined;
    this.quiet(l);
    if (away && this.steps && this.channel.remove) return void l.id.then((id) => this.close(l, id)).catch(() => undefined);
    void l.id.then((id) => (id === undefined ? undefined : l.tail.then(() => this.channel.edit!(l.to, id, STATUS.stopped)).finally(() => this.open_?.off(id)))).catch(() => undefined);
  }

  /** The turn is over. A line still on show is closed, so it never hangs there claiming to search. */
  async end(stopped = false): Promise<void> {
    this.over = true;
    this.unhold();
    const l = this.live;
    if (!l) return;
    this.quiet(l);
    const id = await l.id;
    if (this.live !== l) return;
    await this.close(l, id, stopped);
  }

  /**
   * The line's last state. After /stop it says "Stopped.". A live status line is taken away where
   * the chat app can do that: it was only ever about the wait. Otherwise it says what was done.
   */
  private async close(l: Line, id: string | undefined, stopped = false, moved = false): Promise<void> {
    if (this.live === l) this.live = undefined;
    this.quiet(l);
    if (id === undefined) return;
    await l.tail;
    if (!stopped && this.steps && this.channel.remove) {
      // Tried twice: one dropped connection must not leave a stray "Done." beside the answer (seen on his PC, 20 Dec).
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await this.channel.remove(l.to, id);
          return this.open_?.off(id);
        } catch {
          if (attempt === 0) await new Promise((r) => setTimeout(r, 600));
        }
      }
      // It could not be taken away: its words are changed instead.
    }
    try {
      await this.channel.edit!(l.to, id, stopped ? STATUS.stopped : moved ? STEP_MOVED : l.kind === 'step' ? STEP_DONE : STATUS_DONE[l.kind]);
    } catch {
      // Best effort. The answer, if there was one, has gone out on its own.
    }
    this.open_?.off(id);
  }
}
