import type { Button, Channel, ChannelAdapter } from './types.js';
import type { Job, Store } from './store.js';
import { briefText, nextDue } from './reminders.js';
import { dayKey, formatWhen, inQuietHours, wall } from './time.js';
import type { GoogleAuth } from './google/oauth.js';
import { googleBrief, type GoogleBrief } from './google/brief.js';
import type { Brief, BriefWriter } from './brief.js';
import { deliveryChannel } from './channels/whatsapp/service.js';
import { ONE_MESSAGE, aboutKey, dropFired, expireFired, expireUndo, firedButtons, newToken, noteFired, noteFiredMessage } from './reminder-taps.js';
import type { Friend } from './followups.js';
import type { Watchers } from './watchers.js';
import type { Receipts } from './receipts.js';
import type { ErrandMail } from './errand-mail.js';
import { BRIEF_MARK, EVENING_MARK, type Dash, type Dashboard } from './dashboard.js';
import type { TrapWatch } from './trap-watch.js';
import { addWaited, clearWaited, defaultEvening, EVENING_TIME } from './poll.js';

const TICK_MS = 20_000;
const SECOND_MS = 1_000;
const ON_TIME_MS = TICK_MS + 5_000;
/** A reminder waits this long at most for its mark to be on disk. A reminder that may come twice is better than one that comes much later. */
const MARK_WAIT_MS = 10_000;
const LATE_MS = 120_000;
const BRIEF_LATEST_H = 12;
export const DEFAULT_BRIEF = '07:30';
/** The last day whose brief had nothing in it, so none was sent. `brief_last` holds that day too: nothing is tried again. */
export const BRIEF_EMPTY = 'brief_empty';
/** The same two for his evening brief. */
export const EVENING_LAST = 'evening_last';
export const EVENING_EMPTY = 'evening_empty';

/**
 * His two briefs of the day. `lastStart`: none is started from this minute of the day on (for the evening: two hours after
 * its time, as a brief at midnight is of no use); `lastSend`: one already written is not sent any more from this one on.
 */
type Slot = 'morning' | 'evening';
const SLOTS: Record<Slot, { time: string; def: () => string; last: string; empty: string; mark: string; lastStart: (at: number) => number; lastSend: number }> = {
  morning: { time: 'brief_time', def: () => DEFAULT_BRIEF, last: 'brief_last', empty: BRIEF_EMPTY, mark: BRIEF_MARK, lastStart: () => BRIEF_LATEST_H * 60, lastSend: (BRIEF_LATEST_H + 1) * 60 },
  evening: { time: EVENING_TIME, def: defaultEvening, last: EVENING_LAST, empty: EVENING_EMPTY, mark: EVENING_MARK, lastStart: (at) => at + 120, lastSend: 24 * 60 },
};

export interface SchedulerOptions {
  /** M3: a reminder that goes out on Telegram carries [Done] [10 min] [1 hour]. Off by default, on in src/main.ts. */
  buttons?: boolean;
  /** From how much on a reminder says that it is late. With AGENT_CARRY_ON=1 a minute (PC run, 25 Dec: one that came 73 s late after a restart did not say so). */
  lateMs?: number;
  /**
   * Page v10, C4 (trap and poll): Jigri texts first only for a trap he set (and his own reminders). A follow-up
   * that comes due is not sent: it waits for the morning brief. Off by default, on in src/main.ts.
   */
  poll?: boolean;
  /** Page v10, G16: his price traps, checked on every tick. */
  traps?: TrapWatch;
  /** Page v10, G14: the morning brief as one dashboard picture. Without one the brief is written as before. */
  dashboard?: Dashboard;
  /** The dashboard is started this long before its time, so it is drawn when the time comes. */
  dashAheadMs?: number;
}

/** One firing of one job: a repeating job fires many times. */
const jobKey = (j: Job): string => `${j.id}:${j.dueAt.getTime()}`;

const DASH_AHEAD_MS = 6 * 60_000;

/**
 * Sends what is due: reminders and the morning brief. Reminders never wait on
 * the model, so they keep working when the brain is down.
 * A reminder the owner set goes out at its time, day or night (his decision of 13 Dec 2026).
 * Quiet hours hold only what the agent sends on its own: the morning brief.
 * With a BriefWriter the brief is written by the model, off to the side: a
 * tick does not wait for it, and later ticks keep sending reminders.
 */
export class Scheduler {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private lastFailureAt = -Infinity;
  /** The brief being written or sent now, so two never run at once. */
  private briefing: Promise<void> | undefined;
  /** A brief that was written but not yet sent, so a failed send does not pay for a second model call. */
  private ready: (Brief & { day: string }) | undefined;
  /** The dashboard brief of a day, written and drawn (or found empty) and waiting for its time. */
  private dash: Partial<Record<Slot, { day: string; made: Dash | undefined; from: Date; fails: number }>> = {};
  /** Reminders that went out but whose store update failed, so they are not sent twice. */
  private sent = new Set<string>();
  /** Reminders this run of the bot marked as on their way. */
  private going = new Set<string>();
  /** Reminders whose send failed: the next try is the 20 s tick's, not the next second's. */
  private tried = new Set<string>();
  /** The pass over the due reminders going on now. */
  private reminding: Promise<void> | undefined;
  private second: NodeJS.Timeout | undefined;

  constructor(
    private store: Store,
    private channel: ChannelAdapter,
    private tz: string,
    private now: () => Date = () => new Date(),
    /** When Google is connected the brief adds today's meetings and unread mail. */
    private google?: GoogleAuth,
    /** With one, the brief is written by the model. Without, it is plain code, as before. */
    private writer?: BriefWriter,
    private opts: SchedulerOptions = {},
    /** M5: follow-ups and the daily check-in. Without one, nothing here changes. */
    private friend?: Friend,
    /** Sprint 5 (CR-9): watchers and calendar clash flags. Without one, nothing here changes. */
    private watchers?: Watchers,
    /** Sprint 5 (CR-10, S5-R2): the bounce checks after a mail went out. Without one, nothing here changes. */
    private receipts?: Receipts,
    /** Sprint 6 (CR-14, S6-A4): new mail at Jigri's own address, looked for every 30 minutes. Without one, nothing here changes. */
    private errandMail?: ErrandMail,
  ) {}

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    this.second = setInterval(() => void this.onTheDot(), SECOND_MS);
    this.second.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.second) clearInterval(this.second);
  }

  /** Resolves when no brief is being written or sent. For tests and shutdown. */
  async briefDone(): Promise<void> {
    await this.briefing;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const owner = this.store.getOwner(this.channel.channel);
      if (!owner) return;
      const now = this.now();
      const quiet = inQuietHours(now, this.tz);

      await this.remindDue(owner, true);

      if (this.opts.buttons) await this.expireButtons(owner, now);
      // A trap he set goes out the moment it fires. Not waited for: a slow price page must not hold a reminder.
      void this.opts.traps?.tick(async (text) => void (await this.send(owner, text, text, undefined, { what: 'alert' })));
      // The id of the message on Telegram, so his thumbs on a line sent on its own can find it (S5-F5). With the poll on, the line waits for his brief instead.
      await this.friend?.tick(
        now,
        this.opts.poll
          ? async (text) => {
              addWaited(this.store, text, now);
              return undefined;
            }
          : async (text) => {
              const went = await this.send(owner, text, text, undefined, { what: 'follow-up' });
              return went.channel === 'telegram' ? went.id : undefined;
            },
      );
      // S5-W9: the checks themselves run off to the side and are never waited for here; this only starts them
      // and sends the lines that are ready. An alert is kept in the chat marked as written from outside text.
      await this.watchers?.tick(now, async (text, how) => {
        await this.send(owner, text, how?.kept ?? text, undefined, { ...how, what: 'watcher' });
      });
      // S5-R2: the same way: the inbox checks run off to the side; a correction that is ready goes out, kept in the chat as an app line,
      // marked as written from outside text when the mail's card was (it carries that card's address).
      await this.receipts?.tick(now, async (text, how) => {
        await this.send(owner, text, text, undefined, { ...(how?.outside ? { outside: true } : {}), what: 'receipt' });
      });
      // S6-A4: the look for new mail at its own address runs off to the side; a line that is ready goes out in the app's own words,
      // kept in the chat marked as written from outside text (a sender and a subject are other people's words), so it never acts.
      await this.errandMail?.tick(now, async (text) => {
        await this.send(owner, text, text, undefined, { outside: true, what: 'errand mail' });
      });
      if (this.opts.dashboard) {
        await this.maybeDash(owner, now, quiet, this.opts.dashboard, 'morning');
        // His own chosen hour, so the quiet hours do not hold it, as with a reminder.
        await this.maybeDash(owner, now, false, this.opts.dashboard, 'evening');
      } else await this.maybeBrief(owner, now, quiet);
    } catch (e) {
      this.store.audit('error', `scheduler: ${e instanceof Error ? e.name : 'error'}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * Looked at every second, so a reminder goes out in the second it is due and not up to 20 s later. It only reads the
   * store, and it leaves anything that could not be sent, or has been due for longer than a tick, to the 20 s tick.
   */
  async onTheDot(): Promise<void> {
    if (this.reminding) return;
    try {
      const now = this.now();
      if (!this.store.dueJobs(now).some((j) => now.getTime() - j.dueAt.getTime() < ON_TIME_MS && !this.tried.has(jobKey(j)))) return;
      const owner = this.store.getOwner(this.channel.channel);
      if (owner) await this.remindDue(owner, false);
    } catch (e) {
      this.noteFailure(e);
    }
  }

  /** The reminders that are due go out. One pass at a time: a second caller waits for the one under way, so none goes out twice. */
  private remindDue(owner: string, retry: boolean): Promise<void> {
    this.reminding ??= this.sendReminders(owner, retry).finally(() => (this.reminding = undefined));
    return this.reminding;
  }

  private async sendReminders(owner: string, retry: boolean): Promise<void> {
    const now = this.now();
    for (const job of this.store.dueJobs(now)) {
      // One that could not be sent waits for the tick, also when a new one comes due in between.
      if (!retry && this.tried.has(jobKey(job))) continue;
      // He may have cancelled or moved it while the one before it was being sent.
      if (!this.store.dueJobs(now).some((j) => jobKey(j) === jobKey(job))) continue;
      // Every reminder is at a time the owner chose himself, one-off or repeating, so it goes out
      // on time, even at night. Nothing is held for quiet hours any more.
      const lateBy = now.getTime() - job.dueAt.getTime();
      let text = `Reminder: ${job.text}`;
      // On its way when the bot was stopped: the chat app may or may not have taken it. Sent, and said so.
      const going = `going:${job.id}`;
      const cut = !this.going.has(jobKey(job)) && this.store.getKv(going) === job.dueAt.toISOString();
      if (lateBy > (this.opts.lateMs ?? LATE_MS)) text = `Reminder (late, was due ${formatWhen(job.dueAt, this.tz)}): ${job.text}`;
      if (cut) text = `Reminder (I restarted while sending it, so you may have it already): ${job.text}`;
      const sentKey = jobKey(job);
      if (!this.sent.has(sentKey)) {
        try {
          this.going.add(sentKey);
          this.store.setKv(going, job.dueAt.toISOString());
          // On disk before it goes out, so that a stop in the middle never sends it a second time as if it were new.
          const marked = await this.store.savedSoon(MARK_WAIT_MS);
          // Cancelled or moved by him during that wait: it does not go out.
          if (!this.store.dueJobs(now).some((j) => jobKey(j) === sentKey)) {
            this.store.deleteKv(going);
            this.going.delete(sentKey);
            continue;
          }
          await this.remind(owner, marked ? text : `${text}\n(My PC is slow to save right now. If it restarts, this may come once more.)`, job, now);
        } catch (e) {
          // It stays pending and is tried again next tick. Other jobs still go out.
          this.store.deleteKv(going);
          this.tried.add(sentKey);
          this.noteFailure(e);
          continue;
        }
        this.sent.add(sentKey);
      }
      // Left by a version that held repeating reminders at night. Harmless when there is none.
      this.store.deleteKv(`held:${job.id}`);
      this.store.deleteKv(going);
      this.going.delete(sentKey);
      if (job.repeat === 'none') {
        this.store.deleteJob(job.id);
        this.store.deleteKv(aboutKey(job.id));
      } else this.store.setJobDue(job.id, nextDue(job.dueAt, job.repeat, this.tz, now));
      this.sent.delete(sentKey);
      this.tried.delete(sentKey);
    }
  }

  /**
   * One reminder goes out. With buttons on it carries [Done] [10 min] [1 hour] when it lands
   * on Telegram, and what the tap needs is kept in kv: a one-off job is deleted right after
   * this, and a repeating one fires many times, so each firing gets its own name.
   */
  private async remind(owner: string, text: string, job: Job, now: Date): Promise<void> {
    const about = this.store.getKv(aboutKey(job.id));
    // A text too long for one message goes out as before: buttons can only sit under one message.
    if (!this.opts.buttons || text.length > ONE_MESSAGE) {
      await this.send(owner, text, text, undefined, { about, what: 'reminder' });
      return;
    }
    const token = newToken();
    // Written before it goes out, so a tap can never arrive ahead of its record.
    noteFired(this.store, token, { text: job.text, shown: text, at: now.getTime(), urgent: job.urgent, ...(job.outside ? { outside: true } : {}), ...(about ? { about } : {}), state: 'open' });
    let went: { channel: Channel; id: string | undefined; buttons: boolean };
    try {
      went = await this.send(owner, text, text, firedButtons(token), { about, what: 'reminder' });
    } catch (e) {
      dropFired(this.store, token);
      throw e;
    }
    try {
      // WhatsApp and iMessage have no buttons: there he answers a reminder in typed words.
      if (went.buttons) noteFiredMessage(this.store, token, went.id);
      else dropFired(this.store, token);
    } catch {
      // It went out. A store that is busy must not make it go out a second time.
    }
  }

  /** Fired reminders older than 48 hours are forgotten, and the buttons nobody tapped are taken off. Best effort. */
  private async expireButtons(owner: string, now: Date): Promise<void> {
    try {
      for (const old of expireFired(this.store, now)) {
        if (old.messageId === undefined || !this.channel.edit) continue;
        await this.channel.edit(owner, old.messageId, old.shown).catch(() => undefined);
      }
      // Undo works for 15 minutes; after that its button goes too, so nothing on screen looks live when it is not.
      for (const old of expireUndo(this.store, now)) {
        if (this.channel.edit) await this.channel.edit(owner, old.messageId, old.text).catch(() => undefined);
      }
    } catch (e) {
      this.store.audit('error', `scheduler: old reminder buttons not cleared (${e instanceof Error ? e.name : 'error'})`);
    }
  }

  /** At most one log line every ten minutes, so a long outage cannot flood the log. */
  private noteFailure(e: unknown, what = 'reminder'): void {
    const t = this.now().getTime();
    if (t - this.lastFailureAt < 600_000) return;
    this.lastFailureAt = t;
    this.store.audit('error', `scheduler: ${what} not sent (${e instanceof Error ? e.name : 'error'}), trying again each tick`);
  }

  private async maybeBrief(owner: string, now: Date, quiet: boolean): Promise<void> {
    const at = this.store.getKv('brief_time') ?? DEFAULT_BRIEF;
    if (at === 'off' || quiet) return;
    const today = dayKey(now, this.tz);
    if (this.store.getKv('brief_last') === today) return;
    const [h, mi] = at.split(':').map(Number) as [number, number];
    const w = wall(now, this.tz);
    if (w.h * 60 + w.mi < h * 60 + mi || w.h >= BRIEF_LATEST_H) return;
    if (this.writer) {
      // Not awaited: the model can take a minute, and reminders must not wait for it.
      if (this.briefing) return;
      this.briefing = this.writtenBrief(owner, today, this.writer).finally(() => (this.briefing = undefined));
      return;
    }
    let extra: GoogleBrief | undefined;
    if (this.google?.connected()) {
      try {
        extra = await googleBrief(this.google, now, this.tz);
      } catch (e) {
        // Google being down must not cost the owner his reminders.
        this.store.audit('error', `scheduler: google not read, brief sent without it (${e instanceof Error ? e.name : 'error'})`);
      }
    }
    const jobs = this.store.pendingJobs();
    const text = briefText(jobs, now, this.tz, extra?.text);
    if (this.emptyDay(text, today)) return;
    await this.send(owner, text, briefText(jobs, now, this.tz, extra?.kept), undefined, { what: 'brief' });
    this.store.setKv('brief_last', today); // only after it really went out
  }

  /**
   * The dashboard brief. It is written and drawn a few minutes ahead, so it lands at its time and he never
   * waits for it. A morning with nothing to tell sends nothing. A failed send is tried again each tick with
   * the same picture.
   */
  private async maybeDash(owner: string, now: Date, quiet: boolean, board: Dashboard, slot: Slot): Promise<void> {
    const kind = SLOTS[slot];
    const at = this.store.getKv(kind.time) ?? kind.def();
    if (at === 'off') return;
    const today = dayKey(now, this.tz);
    if (this.store.getKv(kind.last) === today) return;
    const [h, mi] = at.split(':').map(Number) as [number, number];
    const w = wall(now, this.tz);
    const mins = w.h * 60 + w.mi;
    const due = h * 60 + mi;
    const ahead = Math.ceil((this.opts.dashAheadMs ?? DASH_AHEAD_MS) / 60_000);
    if (mins < due - ahead) return;
    const ready = this.dash[slot];
    if (ready?.day !== today) {
      // The 12:00 cut-off stops a brief from being started, never one already written or being written:
      // a brief set for 11:59 that took minutes to write still goes (until 13:00).
      if (this.briefing || mins >= kind.lastStart(due)) return;
      const from = now;
      this.briefing = board
        .compose(undefined, { evening: slot === 'evening' })
        .then((made) => void (this.dash[slot] = { day: today, made, from, fails: 0 }))
        .catch((e) => this.noteFailure(e, 'brief'))
        .finally(() => (this.briefing = undefined));
      return;
    }
    if (mins >= kind.lastSend) return void delete this.dash[slot];
    if (mins < due || quiet) return;
    try {
      if (ready.made) await this.sendDash(owner, ready.made, ready, kind.mark);
      else this.store.setKv(kind.empty, today);
      this.store.setKv(kind.last, today); // only after it really went out, or when there was nothing to send
      board.sent(ready.from);
      clearWaited(this.store, ready.from);
      delete this.dash[slot];
    } catch (e) {
      this.noteFailure(e, 'brief');
    }
  }

  /** As a picture with its caption where the chat app takes one (Telegram), as text anywhere else. */
  private async sendDash(owner: string, made: Dash, tries: { fails: number }, mark: string): Promise<void> {
    // Kept in the chat as written from outside text (law 4): he can ask about it, and nothing in it can act.
    const kept = `${mark}\n${made.text}`;
    const here = deliveryChannel(this.store);
    // A picture the chat app has turned down three times goes as text instead: the brief is not lost to an upload.
    if (made.png && tries.fails < 3 && this.channel.sendPhoto && this.channel.channel === 'telegram' && (here === 'telegram' || !this.store.getOwner(here))) {
      try {
        await this.channel.sendPhoto(owner, made.png, made.caption || undefined, 'telegram');
      } catch (e) {
        tries.fails++;
        throw e;
      }
      try {
        this.store.addMessage('telegram', { role: 'assistant', text: kept, tainted: true }, this.now());
      } catch {
        // It went out. A store that is busy must not make it go out a second time.
      }
      this.store.audit('job', `telegram brief picture ${made.png.length} bytes`);
      return;
    }
    await this.send(owner, made.text, kept, undefined, { outside: true, what: 'brief' });
  }

  /**
   * 25 Dec 2026 (his word of 18 Dec: no empty "Good morning. No reminders today."): a brief with nothing in it is not sent,
   * from whichever path it came, the plain fallback included. The day is marked, so nothing is tried again and a reminder
   * he sets later today does not bring a late brief. Nothing to show means nothing is sent.
   */
  private emptyDay(text: string, today: string): boolean {
    if (text.trim() !== '') return false;
    this.store.setKv('brief_last', today);
    this.store.setKv(BRIEF_EMPTY, today);
    this.store.audit('job', 'brief: nothing to show today, nothing sent');
    return true;
  }

  /** compose() never throws, but if anything else fails the plain reminders still go out. */
  private async writtenBrief(owner: string, today: string, writer: BriefWriter): Promise<void> {
    try {
      let brief = this.ready?.day === today ? this.ready : undefined;
      if (!brief) {
        let made: Brief;
        try {
          made = await writer.compose();
        } catch (e) {
          this.store.audit('error', `scheduler: brief not written (${e instanceof Error ? e.name : 'error'}), plain one sent`);
          const text = briefText(this.store.pendingJobs(), this.now(), this.tz);
          made = { text, kept: text, how: 'plain' };
        }
        brief = { ...made, day: today };
        this.ready = brief;
      }
      if (this.emptyDay(brief.text, today)) return void (this.ready = undefined);
      await this.send(owner, brief.text, brief.kept, undefined, { what: 'brief' });
      this.store.setKv('brief_last', today); // only after it really went out
      this.ready = undefined;
    } catch (e) {
      // Not sent. The same text is tried again next tick.
      this.noteFailure(e, 'brief');
    }
  }

  /**
   * `kept` is what goes in the chat history when it must differ from what was sent.
   * It goes where /here points (S2-W11, Telegram by default). When WhatsApp is down it
   * falls back to the main channel, so a reminder never waits on WhatsApp.
   * `rows` are buttons for Telegram only: on any other channel the message goes out without them.
   * Returns where it went, the id of the message there, and whether it carried the buttons.
   * `how` (Sprint 5, a watcher's lines): `outside` keeps it in the chat marked as written from text he did not
   * write (law 4), `sources` says the text is the app's own Sources block, `unkept` leaves it out of the chat, `about` is his Telegram message it answers.
   */
  private async send(
    owner: string,
    text: string,
    kept = text,
    rows?: Button[][],
    /** How it is kept; `true` alone means written from outside text. */
    mark: { outside?: boolean; sources?: boolean; unkept?: boolean; about?: string; what?: string } | boolean = {},
  ): Promise<{ channel: Channel; id: string | undefined; buttons: boolean }> {
    const how = typeof mark === 'boolean' ? { outside: mark, what: undefined } : mark;
    let channel = this.channel.channel;
    let to = owner;
    const here = deliveryChannel(this.store);
    const hereOwner = here === channel ? undefined : this.store.getOwner(here);
    let sent = false;
    let id: string | undefined;
    if (hereOwner) {
      try {
        id = await this.channel.send({ channel: here, to: hereOwner, text, ...(how.sources ? { sources: true } : {}) });
        channel = here;
        to = hereOwner;
        sent = true;
      } catch (e) {
        this.noteFailure(e, `${here} delivery`);
      }
    }
    const buttons = !sent && channel === 'telegram' && rows !== undefined;
    if (!sent) id = await this.channel.send({ channel, to, text, ...(buttons ? { buttonRows: rows } : {}), ...(how.about && channel === 'telegram' ? { replyTo: how.about } : {}), ...(how.sources ? { sources: true } : {}) });
    try {
      if (!how.unkept) this.store.addMessage(channel, { role: 'assistant', text: kept, ...(how.outside ? { tainted: true } : {}) }, this.now());
    } catch {
      // It went out. A store that is busy must not make it go out a second time.
    }
    this.store.audit('job', `${channel} ${text.length} chars${how.what ? ` (${how.what})` : ''}`);
    return { channel, id, buttons };
  }
}
