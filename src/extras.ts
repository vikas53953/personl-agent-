/**
 * The features of Sprints 4 and 5 that change how the chat feels, each behind a switch that is OFF unless named
 * (24 Dec 2026): the owner locked his chat style on the build that has none of them, and asked for errands only.
 * AGENT_EXTRAS in .env names the ones to switch on, separated by commas, or "all":
 *   thread    an answer quotes his message whenever another answer stands between (Sprint 4), a correction ends running work
 *   else      the app's own "Something else" button under every question with buttons (Sprint 4)
 *   welcome   a welcome after pairing and one nudge the next day (Sprint 4)
 *   nudge     one line the next day about a question or card he left open, and his thumbs on such lines (Sprint 5)
 *   watch     "tell me when ..." watchers and the heads-up when two events overlap (Sprint 5)
 *   receipts  a correction when a mail he approved comes back undelivered (Sprint 5)
 *   pdf       long results as a PDF, and the working note about what goes as a picture or PDF (Sprint 5)
 * With none on, the brain's prompt, its tools and what the app says are those of the build before them, plus errands.
 */
export const EXTRAS = ['thread', 'else', 'welcome', 'nudge', 'watch', 'receipts', 'pdf'] as const;
export type Extra = (typeof EXTRAS)[number];
export type Extras = Record<Extra, boolean>;

export const ALL_EXTRAS: Extras = { thread: true, else: true, welcome: true, nudge: true, watch: true, receipts: true, pdf: true };

/** Reads AGENT_EXTRAS. A name it does not know is given back in `unknown`, so the console can say so; it switches nothing on. */
export function extrasFrom(raw: string | undefined): { on: Extras; unknown: string[] } {
  const names = (raw ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const all = names.includes('all');
  const on = Object.fromEntries(EXTRAS.map((e) => [e, all || names.includes(e)])) as Extras;
  return { on, unknown: names.filter((n) => n !== 'all' && !(EXTRAS as readonly string[]).includes(n)) };
}

/** The extras that are off, as the list the brain and its tool server are given. */
export function leftOut(on: Extras): Extra[] {
  return EXTRAS.filter((e) => !on[e]);
}

/** One name for each day of watchers he has allowed. The first ran 28 to 29 Dec 2026. */
const TRIAL_KV = 'watch_trial_from';
/** The second starts only when his yes is in the settings (AGENT_WATCH_TRIAL=2). Once started it runs its 24 hours, with or without the setting. */
const SECOND_KV = 'watch_trial_2_from';
const TRIAL_MS = 24 * 3_600_000;

/**
 * 27 Dec 2026, his choice: watchers, with the headlines of the news feed, are on in the live bot for one day and then off again.
 * The day counts from the first start of a build that has this, kept in the database, so a restart does not begin it anew.
 * Gives the moment it ends, or undefined when it is over or switched off (AGENT_WATCH_TRIAL=0). AGENT_WATCH_TRIAL=2 starts the second day, once.
 */
export function watchTrial(store: { getKv(k: string): string | undefined; setKv(k: string, v: string): void }, now: Date, raw: string | undefined): Date | undefined {
  if (raw?.trim() === '0') return undefined;
  const key = raw?.trim() === '2' || store.getKv(SECOND_KV) !== undefined ? SECOND_KV : TRIAL_KV;
  let from = Date.parse(store.getKv(key) ?? '');
  if (Number.isNaN(from)) {
    from = now.getTime();
    store.setKv(key, now.toISOString());
  }
  const end = from + TRIAL_MS;
  return now.getTime() < end ? new Date(end) : undefined;
}
