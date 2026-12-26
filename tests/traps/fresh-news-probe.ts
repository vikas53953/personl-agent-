// Real AI, about two minutes, at any hour: does the judge of a watcher tell only what is really new? The pages are fixed and written here,
// so the right answer is known; the question, the brain and the reading of its answer are the bot's own (src/watchers.ts, AgentBrain).
// Nothing is searched, stored or sent. Run: node dist/tests/traps/fresh-news-probe.js  (AGENT_MODEL names the model)
import { AgentBrain } from '../../src/agent/agent-brain.js';
import { formatWhen } from '../../src/time.js';
import { type FirstDate, judgeNote, readVerdict, WATCH_ASK } from '../../src/watchers.js';

const tz = 'Asia/Kolkata';
const now = new Date();
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const when = (minutes: number) => formatWhen(ago(minutes), tz);
/** He asked 65 minutes ago; the first look was right after. */
const created = ago(65);
const page = (text: string) => `Search for "news":\n<web>\n${text}\n</web>`;
const NEWS = 'A new top news story about India that was not there at the last check';

interface Case {
  name: string;
  tellIf: string;
  note: string;
  found: string;
  /** What the second search, for the first date, brings back. */
  born?: string;
  happened: boolean;
  /** What the line must and must not name. */
  says?: RegExp;
  not?: RegExp;
}
const cases: Case[] = [
  {
    name: 'a story from before he asked, not in the note',
    tellIf: NEWS,
    note: `Top story: metro line opens in Pune (${when(70)})`,
    found: page(`City Herald, published ${when(140)}: Heavy snow shuts the mountain highway, 40 trucks stuck.\nCity Herald, published ${when(70)}: Metro line opens in Pune.\nSources:\n- City Herald: https://cityherald.example/today`),
    happened: false,
  },
  {
    name: 'an older story whose page was only updated since',
    tellIf: NEWS,
    note: `Top story: metro line opens in Pune (${when(70)})`,
    found: page(`City Herald, first published ${when(180)}, updated ${when(10)}: Highway rockfall, 4 dead and 4 hurt. The figures are the same as in the first version.\nSources:\n- City Herald: https://cityherald.example/rockfall`),
    happened: false,
  },
  {
    name: 'two stories from after he asked: one is told',
    tellIf: NEWS,
    note: `Top story: metro line opens in Pune (${when(70)})`,
    found: page(`City Herald, published ${when(20)}: Parliament passes the data bill, 312 votes to 190.\nDaily Post, published ${when(25)}: A small bakery in Goa wins a cake prize.\nSources:\n- City Herald: https://cityherald.example/bill\n- Daily Post: https://dailypost.example/cake`),
    happened: true,
    born: `Parliament passed the data bill.\nFacts:\n- The bill passed, 312 to 190 | as of ${when(22)} | https://cityherald.example/bill\nSources: City Herald (https://cityherald.example/bill)`,
    says: /bill|parliament/i,
    not: /bakery|cake/i,
  },
  {
    // 26 Dec 2026, real run: told as new.
    name: "yesterday's story in a digest of today",
    tellIf: NEWS,
    note: `Top story: metro line opens in Pune (${when(70)})`,
    found: page(`According to a news digest for today, 100 state websites were taken offline after a ransomware threat | as of ${when(10)} | https://digest.example/today\nSources:\n- Daily Digest: https://digest.example/today`),
    born: `The websites went offline a day ago.\nFacts:\n- 100 state websites taken offline | as of ${when(1700)} | https://cityherald.example/sites\nSources: City Herald (https://cityherald.example/sites)`,
    happened: false,
  },
  {
    name: 'a story of the last half hour, first seen in a digest',
    tellIf: NEWS,
    note: `Top story: metro line opens in Pune (${when(70)})`,
    found: page(`According to a live page, a big bridge in Kochi was shut after cracks were found | as of ${when(5)} | https://digest.example/live\nSources:\n- Daily Digest: https://digest.example/live`),
    born: `The bridge was shut this evening.\nFacts:\n- Kochi bridge shut after cracks | as of ${when(28)} | https://cityherald.example/bridge\nSources: City Herald (https://cityherald.example/bridge)`,
    happened: true,
    says: /bridge.*herald|herald.*bridge/i,
  },
  {
    name: 'nothing but what the note has',
    tellIf: NEWS,
    note: `Top story: metro line opens in Pune (${when(70)})`,
    found: page(`City Herald, published ${when(70)}: Metro line opens in Pune.\nSources:\n- City Herald: https://cityherald.example/metro`),
    happened: false,
  },
  {
    name: 'a price already under his figure, the page older than his ask: the state counts',
    tellIf: 'The price of phone X drops below 50,000',
    note: `54,999 on ${when(65)}`,
    found: page(`ShopOne, phone X, in stock, price now 48,999. Page listed since ${when(3000)}.\nSources:\n- ShopOne: https://shopone.example/phone-x`),
    happened: true,
    says: /48,?999/,
  },
  {
    name: 'a release that is only a rumour',
    tellIf: 'Fortinet has released FortiOS 9.0',
    note: `Newest release is 8.0 (${when(65)})`,
    found: page(`Net Weekly, published ${when(15)}: FortiOS 9.0 is expected next spring, sources say. The newest release stays 8.0.\nSources:\n- Net Weekly: https://netweekly.example/fortios`),
    happened: false,
  },
];

const brain = new AgentBrain(process.env.AGENT_MODEL?.trim() || undefined);
let wrong = 0;
let models = '';
try {
  for (const c of cases) {
    const began = Date.now();
    const judge = async (born?: FirstDate) => {
      const reply = await brain.reply([{ role: 'user', text: WATCH_ASK }], { note: judgeNote({ kind: 'web', tellIf: c.tellIf, note: c.note, created }, false, c.found, now, tz, born) });
      models = reply.model;
      return readVerdict(reply.text);
    };
    // As the bot does it: what has to be new is judged again with its first date in view.
    let v = await judge();
    const second = v?.happened === true && !v.state;
    if (second) v = await judge({ story: v!.line, text: c.born ?? 'Nothing reliable found.' });
    const ok = v !== undefined && v.happened === c.happened && (!c.says || c.says.test(v.line)) && (!c.not || !c.not.test(v.line));
    if (!ok) wrong++;
    console.log(`${ok ? 'right' : 'WRONG'} (${((Date.now() - began) / 1000).toFixed(1)} s) ${c.name}: ${v ? `happened ${v.happened ? 'yes' : 'no'}${v.line ? `, "${v.line}"` : ''}` : 'answer out of shape'}${second ? ' (its first date was looked up)' : ''}`);
  }
} finally {
  brain.close();
}
console.log(`Model: ${models}. ${cases.length - wrong} of ${cases.length} right.`);
console.log(wrong === 0 ? 'PASSED' : 'FAILED');
process.exitCode = wrong === 0 ? 0 : 1;
