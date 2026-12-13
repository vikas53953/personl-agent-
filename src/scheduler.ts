import type { ChannelAdapter } from './types.js';
import type { Store } from './store.js';
import { briefText, nextDue } from './reminders.js';
import { dayKey, formatWhen, inQuietHours, wall } from './time.js';
import type { GoogleAuth } from './google/oauth.js';
import { googleBrief, type GoogleBrief } from './google/brief.js';
import type { Brief, BriefWriter } from './brief.js';
import { deliveryChannel } from './channels/whatsapp/service.js';
import type { Friend } from './followups.js';

const TICK_MS = 20_000;
const LATE_MS = 120_000;
const BRIEF_LATEST_H = 12;
export const DEFAULT_BRIEF = '07:30';

/**
 * Sends what is due: reminders and the morning brief. Reminders never wait on
 * the model, so they keep working when the brain is down.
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
        const heldKey = `held:${job.id}`;
        // A one-off reminder is at a time the owner chose himself, so it goes out on time, even at night.
        // Quiet hours hold what the agent sends on its own: repeating reminders and the brief.
        if (quiet && !job.urgent && job.repeat !== 'none') {
          this.store.setKv(heldKey, '1'); // waits until quiet hours end
          continue;
        }
        const lateBy = now.getTime() - job.dueAt.getTime();
        const held = this.store.getKv(heldKey) === '1';
        let text = `Reminder: ${job.text}`;
        if (held) text = `Reminder (held during quiet hours, was due ${formatWhen(job.dueAt, this.tz)}): ${job.text}`;
        else if (lateBy > LATE_MS) text = `Reminder (late, was due ${formatWhen(job.dueAt, this.tz)}): ${job.text}`;
        const sentKey = `${job.id}:${job.dueAt.getTime()}`;
        if (!this.sent.has(sentKey)) {
          try {
            await this.send(owner, text);
          } catch (e) {
            // It stays pending and is tried again next tick. Other jobs still go out.
            this.noteFailure(e);
            continue;
          }
          this.sent.add(sentKey);
        }
        if (held) this.store.deleteKv(heldKey);
        if (job.repeat === 'none') this.store.deleteJob(job.id);
        else this.store.setJobDue(job.id, nextDue(job.dueAt, job.repeat, this.tz, now));
        this.sent.delete(sentKey);
      }

      await this.friend?.tick(now, (text) => this.send(owner, text));
      await this.maybeBrief(owner, now, quiet);
    } catch (e) {
      this.store.audit('error', `scheduler: ${e instanceof Error ? e.name : 'error'}`);
    } finally {
      this.running = false;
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
   */
  private async send(owner: string, text: string, kept = text): Promise<void> {
    let channel = this.channel.channel;
    let to = owner;
    const here = deliveryChannel(this.store);
    const hereOwner = here === channel ? undefined : this.store.getOwner(here);
    let sent = false;
    if (hereOwner) {
      try {
        await this.channel.send({ channel: here, to: hereOwner, text });
        channel = here;
        to = hereOwner;
        sent = true;
      } catch (e) {
        this.noteFailure(e, `${here} delivery`);
      }
    }
    if (!sent) await this.channel.send({ channel, to, text });
    try {
      this.store.addMessage(channel, { role: 'assistant', text: kept }, this.now());
    } catch {
      // It went out. A store that is busy must not make it go out a second time.
    }
    this.store.audit('job', `${channel} ${text.length} chars`);
  }
}
