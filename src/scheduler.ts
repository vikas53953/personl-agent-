import type { Button, Channel, ChannelAdapter } from './types.js';
import type { Job, Store } from './store.js';
import { briefText, nextDue } from './reminders.js';
import { dayKey, formatWhen, inQuietHours, wall } from './time.js';
import type { GoogleAuth } from './google/oauth.js';
import { googleBrief, type GoogleBrief } from './google/brief.js';
import type { Brief, BriefWriter } from './brief.js';
import { deliveryChannel } from './channels/whatsapp/service.js';
import { ONE_MESSAGE, dropFired, expireFired, expireUndo, firedButtons, newToken, noteFired, noteFiredMessage } from './reminder-taps.js';
import type { Friend } from './followups.js';
import { BRIEF_MARK, type Dash, type Dashboard } from './dashboard.js';
import type { TrapWatch } from './trap-watch.js';
import { addWaited, clearWaited } from './poll.js';

const TICK_MS = 20_000;
const LATE_MS = 120_000;
const BRIEF_LATEST_H = 12;
export const DEFAULT_BRIEF = '07:30';

export interface SchedulerOptions {
  /** M3: a reminder that goes out on Telegram carries [Done] [10 min] [1 hour]. Off by default, on in src/main.ts. */
  buttons?: boolean;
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
  private dash: { day: string; made: Dash | undefined; from: Date } | undefined;
  private dashFails = 0;
  /** Reminders that went out but whose store update failed, so they are not sent twice. */
  private sent = new Set<string>();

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
  ) {}

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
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

      for (const job of this.store.dueJobs(now)) {
        // Every reminder is at a time the owner chose himself, one-off or repeating, so it goes out
        // on time, even at night. Nothing is held for quiet hours any more.
        const lateBy = now.getTime() - job.dueAt.getTime();
        let text = `Reminder: ${job.text}`;
        if (lateBy > LATE_MS) text = `Reminder (late, was due ${formatWhen(job.dueAt, this.tz)}): ${job.text}`;
        const sentKey = `${job.id}:${job.dueAt.getTime()}`;
        if (!this.sent.has(sentKey)) {
          try {
            await this.remind(owner, text, job, now);
          } catch (e) {
            // It stays pending and is tried again next tick. Other jobs still go out.
            this.noteFailure(e);
            continue;
          }
          this.sent.add(sentKey);
        }
        // Left by a version that held repeating reminders at night. Harmless when there is none.
        this.store.deleteKv(`held:${job.id}`);
        if (job.repeat === 'none') this.store.deleteJob(job.id);
        else this.store.setJobDue(job.id, nextDue(job.dueAt, job.repeat, this.tz, now));
        this.sent.delete(sentKey);
      }

      if (this.opts.buttons) await this.expireButtons(owner, now);
      // A trap he set goes out the moment it fires. Not waited for: a slow price page must not hold a reminder.
      void this.opts.traps?.tick(async (text) => void (await this.send(owner, text)));
      await this.friend?.tick(now, this.opts.poll ? async (text) => addWaited(this.store, text, now) : async (text) => void (await this.send(owner, text)));
      if (this.opts.dashboard) await this.maybeDash(owner, now, quiet, this.opts.dashboard);
      else await this.maybeBrief(owner, now, quiet);
    } catch (e) {
      this.store.audit('error', `scheduler: ${e instanceof Error ? e.name : 'error'}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * One reminder goes out. With buttons on it carries [Done] [10 min] [1 hour] when it lands
   * on Telegram, and what the tap needs is kept in kv: a one-off job is deleted right after
   * this, and a repeating one fires many times, so each firing gets its own name.
   */
  private async remind(owner: string, text: string, job: Job, now: Date): Promise<void> {
    // A text too long for one message goes out as before: buttons can only sit under one message.
    if (!this.opts.buttons || text.length > ONE_MESSAGE) {
      await this.send(owner, text);
      return;
    }
    const token = newToken();
    // Written before it goes out, so a tap can never arrive ahead of its record.
    noteFired(this.store, token, { text: job.text, shown: text, at: now.getTime(), urgent: job.urgent, ...(job.outside ? { outside: true } : {}), state: 'open' });
    let went: { channel: Channel; id: string | undefined; buttons: boolean };
    try {
      went = await this.send(owner, text, text, firedButtons(token));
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
    await this.send(owner, briefText(jobs, now, this.tz, extra?.text), briefText(jobs, now, this.tz, extra?.kept));
    this.store.setKv('brief_last', today); // only after it really went out
  }

  /**
   * The dashboard brief. It is written and drawn a few minutes ahead, so it lands at its time and he never
   * waits for it. A morning with nothing to tell sends nothing. A failed send is tried again each tick with
   * the same picture.
   */
  private async maybeDash(owner: string, now: Date, quiet: boolean, board: Dashboard): Promise<void> {
    const at = this.store.getKv('brief_time') ?? DEFAULT_BRIEF;
    if (at === 'off') return;
    const today = dayKey(now, this.tz);
    if (this.store.getKv('brief_last') === today) return;
    const [h, mi] = at.split(':').map(Number) as [number, number];
    const w = wall(now, this.tz);
    const mins = w.h * 60 + w.mi;
    const ahead = Math.ceil((this.opts.dashAheadMs ?? DASH_AHEAD_MS) / 60_000);
    if (mins < h * 60 + mi - ahead) return;
    if (this.dash?.day !== today) {
      // The 12:00 cut-off stops a brief from being started, never one already written or being written:
      // a brief set for 11:59 that took minutes to write still goes (until 13:00).
      if (this.briefing || w.h >= BRIEF_LATEST_H) return;
      const from = now;
      this.briefing = board
        .compose()
        .then((made) => void (this.dash = { day: today, made, from }))
        .catch((e) => this.noteFailure(e, 'brief'))
        .finally(() => (this.briefing = undefined));
      return;
    }
    if (w.h > BRIEF_LATEST_H) {
      this.dash = undefined;
      return;
    }
    if (mins < h * 60 + mi || quiet) return;
    const made = this.dash.made;
    try {
      if (made) await this.sendDash(owner, made);
      this.store.setKv('brief_last', today); // only after it really went out, or when there was nothing to send
      board.sent(this.dash.from);
      clearWaited(this.store, this.dash.from);
      this.dash = undefined;
    } catch (e) {
      this.noteFailure(e, 'brief');
    }
  }

  /** As a picture with its caption where the chat app takes one (Telegram), as text anywhere else. */
  private async sendDash(owner: string, made: Dash): Promise<void> {
    // Kept in the chat as written from outside text (law 4): he can ask about it, and nothing in it can act.
    const kept = `${BRIEF_MARK}\n${made.text}`;
    const here = deliveryChannel(this.store);
    // A picture the chat app has turned down three times goes as text instead: the brief is not lost to an upload.
    if (made.png && this.dashFails < 3 && this.channel.sendPhoto && this.channel.channel === 'telegram' && (here === 'telegram' || !this.store.getOwner(here))) {
      try {
        await this.channel.sendPhoto(owner, made.png, made.caption || undefined, 'telegram');
      } catch (e) {
        this.dashFails++;
        throw e;
      }
      this.dashFails = 0;
      try {
        this.store.addMessage('telegram', { role: 'assistant', text: kept, tainted: true }, this.now());
      } catch {
        // It went out. A store that is busy must not make it go out a second time.
      }
      this.store.audit('job', `telegram brief picture ${made.png.length} bytes`);
      return;
    }
    await this.send(owner, made.text, kept, undefined, true);
    this.dashFails = 0;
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
      await this.send(owner, brief.text, brief.kept);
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
   */
  private async send(owner: string, text: string, kept = text, rows?: Button[][], tainted = false): Promise<{ channel: Channel; id: string | undefined; buttons: boolean }> {
    let channel = this.channel.channel;
    let to = owner;
    const here = deliveryChannel(this.store);
    const hereOwner = here === channel ? undefined : this.store.getOwner(here);
    let sent = false;
    let id: string | undefined;
    if (hereOwner) {
      try {
        id = await this.channel.send({ channel: here, to: hereOwner, text });
        channel = here;
        to = hereOwner;
        sent = true;
      } catch (e) {
        this.noteFailure(e, `${here} delivery`);
      }
    }
    const buttons = !sent && channel === 'telegram' && rows !== undefined;
    if (!sent) id = await this.channel.send({ channel, to, text, ...(buttons ? { buttonRows: rows } : {}) });
    try {
      this.store.addMessage(channel, { role: 'assistant', text: kept, ...(tainted ? { tainted: true } : {}) }, this.now());
    } catch {
      // It went out. A store that is busy must not make it go out a second time.
    }
    this.store.audit('job', `${channel} ${text.length} chars`);
    return { channel, id, buttons };
  }
}
