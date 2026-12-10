import type { ChannelAdapter } from './types.js';
import type { Store } from './store.js';
import { briefText, nextDue } from './reminders.js';
import { dayKey, formatWhen, inQuietHours, wall } from './time.js';
import type { GoogleAuth } from './google/oauth.js';
import { googleBrief, type GoogleBrief } from './google/brief.js';

const TICK_MS = 20_000;
const LATE_MS = 120_000;
const BRIEF_LATEST_H = 12;
export const DEFAULT_BRIEF = '07:30';

/**
 * Sends what is due: reminders and the morning brief. It never calls the
 * model, so reminders keep working when the brain is down or the cap is hit.
 */
export class Scheduler {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private lastFailureAt = -Infinity;

  constructor(
    private store: Store,
    private channel: ChannelAdapter,
    private tz: string,
    private now: () => Date = () => new Date(),
    /** When Google is connected the brief adds today's meetings and unread mail. */
    private google?: GoogleAuth,
  ) {}

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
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
        try {
          await this.send(owner, text);
        } catch (e) {
          // It stays pending and is tried again next tick. Other jobs still go out.
          this.noteFailure(e);
          continue;
        }
        if (held) this.store.deleteKv(heldKey);
        if (job.repeat === 'none') this.store.deleteJob(job.id);
        else this.store.setJobDue(job.id, nextDue(job.dueAt, job.repeat, this.tz, now));
      }

      await this.maybeBrief(owner, now, quiet);
    } catch (e) {
      this.store.audit('error', `scheduler: ${e instanceof Error ? e.name : 'error'}`);
    } finally {
      this.running = false;
    }
  }

  /** At most one log line every ten minutes, so a long outage cannot flood the log. */
  private noteFailure(e: unknown): void {
    const t = this.now().getTime();
    if (t - this.lastFailureAt < 600_000) return;
    this.lastFailureAt = t;
    this.store.audit('error', `scheduler: reminder not sent (${e instanceof Error ? e.name : 'error'}), trying again each tick`);
  }

  private async maybeBrief(owner: string, now: Date, quiet: boolean): Promise<void> {
    const at = this.store.getKv('brief_time') ?? DEFAULT_BRIEF;
    if (at === 'off' || quiet) return;
    const today = dayKey(now, this.tz);
    if (this.store.getKv('brief_last') === today) return;
    const [h, mi] = at.split(':').map(Number) as [number, number];
    const w = wall(now, this.tz);
    if (w.h * 60 + w.mi < h * 60 + mi || w.h >= BRIEF_LATEST_H) return;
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

  /** `kept` is what goes in the chat history when it must differ from what was sent. */
  private async send(owner: string, text: string, kept = text): Promise<void> {
    await this.channel.send({ channel: this.channel.channel, to: owner, text });
    this.store.addMessage(this.channel.channel, { role: 'assistant', text: kept }, this.now());
    this.store.audit('job', `${this.channel.channel} ${text.length} chars`);
  }
}
