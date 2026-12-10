import type { ChannelAdapter } from './types.js';
import type { Store } from './store.js';
import { briefText, nextDue } from './reminders.js';
import { dayKey, formatWhen, inQuietHours, wall } from './time.js';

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

  constructor(
    private store: Store,
    private channel: ChannelAdapter,
    private tz: string,
    private now: () => Date = () => new Date(),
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
        if (quiet && !job.urgent) continue; // held until quiet hours end
        const lateBy = now.getTime() - job.dueAt.getTime();
        let text = `Reminder: ${job.text}`;
        if (lateBy > LATE_MS) {
          const held = !job.urgent && inQuietHours(job.dueAt, this.tz);
          text = held
            ? `Reminder (held during quiet hours, was due ${formatWhen(job.dueAt, this.tz)}): ${job.text}`
            : `Reminder (late, was due ${formatWhen(job.dueAt, this.tz)}): ${job.text}`;
        }
        await this.send(owner, text);
        if (job.repeat === 'none') this.store.deleteJob(job.id);
        else this.store.setJobDue(job.id, nextDue(job.dueAt, job.repeat, this.tz, now));
      }

      await this.maybeBrief(owner, now, quiet);
    } catch (e) {
      this.store.audit('error', `scheduler: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.running = false;
    }
  }

  private async maybeBrief(owner: string, now: Date, quiet: boolean): Promise<void> {
    const at = this.store.getKv('brief_time') ?? DEFAULT_BRIEF;
    if (at === 'off' || quiet) return;
    const today = dayKey(now, this.tz);
    if (this.store.getKv('brief_last') === today) return;
    const [h, mi] = at.split(':').map(Number) as [number, number];
    const w = wall(now, this.tz);
    if (w.h * 60 + w.mi < h * 60 + mi || w.h >= BRIEF_LATEST_H) return;
    this.store.setKv('brief_last', today);
    await this.send(owner, briefText(this.store.pendingJobs(), now, this.tz));
  }

  private async send(owner: string, text: string): Promise<void> {
    await this.channel.send({ channel: this.channel.channel, to: owner, text });
    this.store.addMessage(this.channel.channel, { role: 'assistant', text }, this.now());
    this.store.audit('job', `${this.channel.channel} ${text.length} chars`);
  }
}
