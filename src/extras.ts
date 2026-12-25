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
 *   alerts    price alerts he sets in the chat ("Nifty 24,000 tode to batana"). Off: the brain has no tool for them and says
 *             plainly that it cannot set price alerts yet; the morning brief and its news work as before
 * With none on, the brain's prompt, its tools and what the app says are those of the build before them, plus errands.
 */
export const EXTRAS = ['thread', 'else', 'welcome', 'nudge', 'watch', 'receipts', 'pdf', 'alerts'] as const;
export type Extra = (typeof EXTRAS)[number];
export type Extras = Record<Extra, boolean>;

export const ALL_EXTRAS: Extras = { thread: true, else: true, welcome: true, nudge: true, watch: true, receipts: true, pdf: true, alerts: true };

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
