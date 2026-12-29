// Does a later look find a story that came out in the last hours, and does it stay silent about older ones?
// Real web, real reader, real judge, the real watcher: only its start is set two hours back, as if he had asked then, so no hour has to be waited for.
// For each subject the bare search words are looked up once too, to see what the look before this repair brought back.
// Run: node dist/tests/traps/fresh-look-probe.js   (AGENT_MODEL sets the model). Passed: the state told, at least one story told, and each told one is from after the start by the page he is sent (open it).
import { AgentBrain } from '../../src/agent/agent-brain.js';
import { ClaudeCodeReader } from '../../src/agent/reader.js';
import { headlines } from '../../src/news-feed.js';
import { Store } from '../../src/store.js';
import { formatWhen } from '../../src/time.js';
import type { WebReader } from '../../src/types.js';
import { Watchers, laterLook } from '../../src/watchers.js';

const tz = process.env.AGENT_TIMEZONE?.trim() || 'Asia/Kolkata';
const model = process.env.AGENT_MODEL?.trim() || undefined;
const BACK_MS = 2 * 3_600_000;
const created = new Date(Date.now() - BACK_MS);
const subjects: { look: string; tellIf: string; state?: boolean }[] = [
  { look: 'bitcoin news', tellIf: 'A new bitcoin news story is out that was not there before' },
  { look: 'india top news', tellIf: 'A new top news story about India is out that was not there at the last check' },
  // A state, already true: the words for later looks reach these watchers too, and it has to be told.
  { look: 'bitcoin price now', tellIf: 'Bitcoin is above 20,000 dollars', state: true },
];

/** AGENT_NEWS_FEED=watch: the headlines of the news feed too, as in the bot. */
const feedOn = process.env.AGENT_NEWS_FEED?.trim() === 'watch';
const web = new ClaudeCodeReader(model, undefined, false, tz);
const brain = new AgentBrain(model);
const reader: WebReader = {
  async search(q, signal) {
    const began = Date.now();
    const r = await web.search(q, signal);
    console.log(`\n--- looked up (${((Date.now() - began) / 1000).toFixed(1)} s): ${q}\n${r.text}\n---`);
    return r;
  },
};
let told = 0;
let state = false;
try {
  console.log(`News feed ${feedOn ? 'on' : 'off'}.`);
  console.log(`As if asked on ${formatWhen(created, tz)}. Now ${formatWhen(new Date(), tz)}.`);
  for (const s of subjects) {
    console.log(`\n===== ${s.tellIf}\nBefore the repair, the bare words:`);
    await reader.search(s.look);
    console.log(`\nWith the repair (${laterLook(s.look, created, new Date(), tz).length} characters):`);
    const store = new Store(':memory:');
    const id = store.addWatcher({ kind: 'web', look: [s.look], tellIf: s.tellIf, everyHours: 1, until: new Date(Date.now() + 86_400_000), created, outside: false, lastChecked: created });
    const w = new Watchers(store, tz, () => new Date(), brain, {
      reader,
      ...(feedOn
        ? {
            headlines: async (look: string, since: Date, signal: AbortSignal) => {
              const got = await headlines(look, since, { tz }, signal);
              const fresh = got?.filter((i) => i.at > since) ?? [];
              console.log(`\n--- news feed for "${look}": ${got ? `${got.length} headlines, ${fresh.length} from after the start\n${fresh.map((i) => `${formatWhen(i.at, tz)}: ${i.title} (${i.source})`).join('\n')}` : 'not used'}\n---`);
              return got;
            },
          }
        : {}),
    });
    const sent: string[] = [];
    // As the bot does it: one tick starts the look, a later one sends what is ready. A failed look is made once here, not again.
    const send = async (text: string): Promise<void> => void sent.push(text);
    await w.tick(new Date(), send);
    const until = Date.now() + 300_000;
    while (Date.now() < until && store.getWatcher(id)?.lastTried === undefined) await new Promise((r) => setTimeout(r, 1000));
    await w.tick(new Date(), send);
    if (sent.length > 0 && s.state) state = true;
    else if (sent.length > 0) told++;
    console.log(`${sent.length > 0 ? `TOLD:\n${sent.join('\n')}` : 'SILENT'}\nWatcher now: ${JSON.stringify(store.getWatcher(id))}`);
  }
} finally {
  brain.close();
  web.close();
}
console.log(`\n${told} of ${subjects.filter((s) => !s.state).length} told a story; the state was ${state ? 'told' : 'NOT told'}. Open each page it was sent with: the story has to be from after ${formatWhen(created, tz)}.`);
process.exitCode = told > 0 && state ? 0 : 1;
