import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHATS, chat as golden, expand, localDay, type GoldenChat } from './chats.js';
import { SCRIPTS } from './memory-script.js';
import { DatabaseSync } from 'node:sqlite';
import { Watch } from './programs.js';
import { Standin } from './standin.js';
import { LimitServer } from './limit-server.js';
import { timing, type Transcript } from './transcript.js';
import { BRIEF_MARK, EVENING_MARK } from '../../src/dashboard.js';
import { Store } from '../../src/store.js';
import { checkOggOpus } from '../../src/voice/audio.js';
import { FreeFeed } from '../../src/price-feed.js';
import { dropSessionAloud } from './session-env.js';

dropSessionAloud();

// node dist/tests/golden/play.js <out folder> [--chats 1,2,8] [--runs 3] [--warm 45]
//
// Plays golden chats on the WHOLE real bot: it starts dist/src/main.js (the same program the live bot is), with the
// real AI through the owner's Claude sign-in, and only Telegram's servers replaced by the recorder in standin.ts.
// Every chat starts a fresh bot with empty data, so runs can be compared. One transcript per chat and run is written
// to <out folder>/run<k>/, ready for `node dist/tests/golden/run.js <out folder>/run<k>`.
//
// The live bot is not touched: own data folder, own lock, a made-up bot token that never leaves this computer.
// Run it from the folder that holds .env, so the trial bot gets the same model and settings as the live one.
// This is the gate BEFORE the live bot. Page v10 (D1, D5) is only ever met on the live bot and by the owner's own test.

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1]?.startsWith('--') !== true) ?? '';
const opt = (name: string, dflt: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : dflt;
};
const HELP = `Plays golden chats on the whole real bot with the real AI and records what he would see, with times.

usage: node dist/tests/golden/play.js <out folder> [--chats 1,2,8] [--runs 3] [--warm 45] [--apps stub]
       node dist/tests/golden/play.js --list

  <out folder>   transcripts go to <out folder>/run<k>/jigri-NN.json, the bot's own log to jigri-NN.log.txt,
                 pictures and files it sent to NN-<name> beside them
  --chats        numbers from tests/golden/chats.ts (default: every chat this player can send)
  --runs         how many times each chat is played (default 1)
  --warm         seconds the fresh bot is left to start its model processes before his first line (default 45)
  --apps stub    the bot has its app look-ups as the live one does, but no app is ever opened: each try goes to the bot's log
                 by the app's name ("[app stub] look-up tried: Gmail") and is answered "Nothing was found"
  --list         prints the chats, which goal lines each checks and whether this player can send it

Then: node dist/tests/golden/run.js <out folder>/run<k>   (blind judge and scorecard; real AI)
Full guide: docs/golden/VERIFY.md`;
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
/** "--apps stub": see apps-stub.ts. */
const appsOpt = opt('apps', '');
if (appsOpt && appsOpt !== 'stub') throw new Error('--apps takes only "stub"');
const APP_STUB = appsOpt === 'stub' ? new URL('./apps-stub.js', import.meta.url).href : undefined;
/** Photos and files he sends in a chat are kept in tests/golden/fixtures (made-up content only, nothing of his). */
const FIXTURES = fileURLToPath(new URL('../../../tests/golden/fixtures/', import.meta.url));
const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf', csv: 'text/csv', txt: 'text/plain', yaml: 'application/yaml', yml: 'application/yaml', json: 'application/json', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
/** "@photo:<file> <caption>" and "@file:<file> <caption>": the file must be in the fixtures folder. */
const sentFile = (line: string): { as: 'photo' | 'document'; name: string; caption: string } | undefined => {
  const m = /^@(photo|file):(\S+)(?:\s+([\s\S]+))?$/.exec(line);
  return m ? { as: m[1] === 'photo' ? 'photo' : 'document', name: m[2]!, caption: m[3] ?? '' } : undefined;
};
const hasFiles = (c: GoldenChat): boolean => c.send.every((s) => { const f = sentFile(s); return !f || existsSync(join(FIXTURES, f.name)); });
if (args.includes('--list')) {
  for (const c of CHATS) console.log(`${String(c.n).padStart(2)}  ${c.needs === 'speech' ? 'by number only  ' : c.needs || !hasFiles(c) || c.send.some((l) => l.startsWith('@script:') && !SCRIPTS[l.slice(8)]) ? 'not playable yet' : 'playable        '}  ${JSON.stringify(c.send[0])}${c.send.length > 1 ? ` (+${c.send.length - 1} more)` : ''}`);
  process.exit(0);
}
if (!out) {
  console.error(HELP);
  process.exit(2);
}
const runs = Math.max(1, Number(opt('runs', '1')));
const warmS = Math.max(0, Number(opt('warm', '45')));

/** Chats the player can send today: typed lines only, and nothing that needs a source that is not connected. */
const playable = (c: GoldenChat): boolean => !c.needs && hasFiles(c) && c.send.every((s) => !s.startsWith('@script:') || SCRIPTS[s.slice(8)] !== undefined);
/** A voice chat needs a speech service set in .env and its clip on this computer, so it is played only when asked for by number. */
const byNumber = (c: GoldenChat): boolean => c.needs === 'speech' && hasFiles(c) && c.send.every((s) => !s.startsWith('@script:') || SCRIPTS[s.slice(8)] !== undefined);
/** A long chat kept as a script, or one that restarts the bot (memory lane): played only when asked for by number, never in the default set. */
const long = (c: GoldenChat): boolean => c.send.some((s) => s.startsWith('@script:') || s === '@restart' || s === '@kill' || s === '@off');
/** Chats from this number on belong to one lane (his world 30s and 40s, traps 50s, memory 60s, voice 70s) and may need that lane's code: played only when named with --chats. */
const LANE_CHATS_FROM = 30;
const wanted = opt('chats', '');
const chats = wanted ? wanted.split(',').map((n) => golden(Number(n))) : CHATS.filter((c) => playable(c) && !long(c) && c.n < LANE_CHATS_FROM);
for (const c of chats) if (!playable(c) && !byNumber(c)) throw new Error(`golden chat ${c.n} cannot be played by this player yet (${c.needs ?? 'photo, voice or script'})`);

/** His lines that come one after another without waiting for an answer, and the pause between them. */
const BURST_MS: Record<number, number> = { 7: 2500, 12: 2000 };
/** No call from the bot for this long after an answer: the chat has come to rest. */
const REST_MS = 12_000;
const ANSWER_MAX_MS = 420_000;
/** Quick lines are read as one for about 2 s (feel.burstMs); a line is not called unanswered before that has passed. */
const SETTLE_MS = 4000;
const QUIET_MS = 2500;
const DURING_MS = 8000;
/** How long the player waits for a card or a button to appear, and how long he "reads" before a tap or a line beside a card. */
const CARD_MAX_MS = 240_000;
const TAP_MS = 3000;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const main = fileURLToPath(new URL('../../src/main.js', import.meta.url));

/** Every trial bot this run started, so none is left running on his plan when the run ends, however it ends. */
const startedBots: ChildProcess[] = [];
let recorders = 0;
/** What runs on the PC before this run, and everything this run starts: a helper whose own parent has gone is out of reach of a tree kill. */
const programs = new Watch();
let cleaned = false;
/** Ends what is still running of what this run started (each bot with its whole process tree) and says so in one line. */
function cleanup(): void {
  if (cleaned) return;
  cleaned = true;
  let late = 0;
  for (const bot of startedBots) {
    if (bot.exitCode !== null || bot.signalCode !== null || bot.pid === undefined) continue;
    late++;
    // What the bot itself had started is ended right after, by programs.finish().
    programs.look();
    bot.kill('SIGKILL');
  }
  console.log(`cleanup done, ${startedBots.length} trial bot(s) and ${recorders} recorder(s) stopped${late ? ` (${late} had to be ended at the very end)` : ''}`);
  // A run that leaves a program behind, or cannot tell, is not finished: its exit code says so.
  if (!programs.finish()) process.exitCode = 3;
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(sig, () => {
    cleanup();
    process.exit(130);
  });
process.on('exit', cleanup);

/** What the bot had started is ended with it and does not wait for the end of a long run. */
function sweepUp(): void {
  try {
    const { found, left } = programs.sweep();
    if (found > 0) console.error(`  ${found} helper(s) of this bot were still running and were ended${left.length > 0 ? `, ${left.length} could not be` : ''}`);
  } catch (e) {
    console.error(`  programs: ${e instanceof Error ? e.message : String(e)}`);
  }
  // The list takes a moment in which this player stands still: that is not the PC's doing.
  playerBeat = Date.now();
}

function stopBot(bot: ChildProcess): Promise<void> {
  return new Promise((done) => {
    if (bot.exitCode !== null) return done();
    programs.look();
    // By number and start time, not by a tree kill: Windows gives numbers out again, so a tree can hold a program that is not ours.
    bot.once('exit', () => {
      sweepUp();
      done();
    });
    // Windows has no gentle signal for a child.
    bot.kill(process.platform === 'win32' ? 'SIGKILL' : 'SIGINT');
    setTimeout(() => {
      bot.kill('SIGKILL');
      done();
    }, 25_000).unref();
  });
}

/**
 * The bot is ended at once, with no chance to finish or to write anything down: what a power cut or a crash is to it. No tree
 * kill either, and it is over only when the bot has really gone: two bots never run on the same data.
 */
function killBot(bot: ChildProcess): Promise<void> {
  return new Promise((done, fail) => {
    if (bot.exitCode !== null || bot.signalCode !== null) return done();
    programs.look();
    const late = setTimeout(() => fail(new Error('the trial bot did not end within 10 s of being killed: the chat is not played on')), 10_000);
    bot.once('exit', () => {
      clearTimeout(late);
      sweepUp();
      done();
    });
    bot.kill('SIGKILL');
  });
}

/** What the trial bot itself says: is a message of his being worked on? Undefined when it has not said yet. */
function busy(data: string): { working: boolean; at: number } | undefined {
  try {
    const [w, at] = readFileSync(join(data, 'trial-busy'), 'utf8').trim().split(' ');
    return w !== undefined && at !== undefined && Number(at) > 0 ? { working: w === '1', at: Number(at) } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Waits until the chat has come to rest: the bot says no work is going on, his last line is older than the few
 * seconds in which quick lines are still read as one, and nothing has been sent for a moment. A bot that does not
 * say (an older build) is given the long quiet wait instead. Never longer than ANSWER_MAX_MS.
 */
/** The data folders of trial bots that have written their trial-busy note at least once. */
const spoke = new Set<string>();

/**
 * When this player itself stood still for over a second, written into every chat's log. It is another program on the same PC: a
 * stop of the bot ("held:" in its log) with one of these beside it was the PC's doing, one without was the bot's own.
 */
let playerHeld: string[] = [];
let playerBeat = Date.now();
setInterval(() => {
  const late = Date.now() - playerBeat - 250;
  playerBeat = Date.now();
  if (late > 1000) playerHeld.push(`${new Date().toISOString()} player held: ${late} ms`);
}, 250).unref();

async function rest(tg: Standin, data: string): Promise<'rested' | 'gave up'> {
  const start = Date.now();
  let calm = 0;
  for (;;) {
    await sleep(500);
    const now = Date.now();
    const quiet = now - tg.lastCall;
    const b = busy(data);
    // Once the bot has said whether it works, a read that finds its note half written is not a bot that does not say.
    if (b !== undefined) spoke.add(data);
    // The bot's word counts only when it is fresh and was written well after his last line: a bot whose
    // process is too busy to write (a loaded PC) is still working, whatever its last note said.
    // A line the bot has not collected yet is not answered, however calm the bot looks: after a 53 s freeze it said "not
    // working" before it had fetched his last question, and the chat was closed on it (memory run 7, 25 Dec 2026).
    const atRest = tg.unfetched === 0 && b !== undefined && !b.working && now - b.at < 1500 && b.at - tg.lastSaid >= SETTLE_MS && quiet >= QUIET_MS;
    calm = atRest ? calm + 1 : 0;
    if (calm >= 4) return 'rested';
    if (b === undefined && !spoke.has(data) && tg.answered() && quiet >= REST_MS) return 'rested';
    if (now - start > ANSWER_MAX_MS) return 'gave up';
  }
}

async function play(c: GoldenChat, dir: string): Promise<Transcript> {
  playerHeld = [];
  const data = mkdtempSync(join(tmpdir(), 'golden-data-'));
  // What the trial bot's price source says, set by "@price:" lines (traps lane).
  const pricesFile = join(data, 'trial-prices.json');
  const prices: Record<string, number> = {};
  for (const l of c.send) {
    // Prices named before his first line are there when the bot starts.
    if (!l.startsWith('@')) break;
    const first = /^@price:(.+)=([\d.]+)$/.exec(l);
    if (first) prices[first[1]!] = Number(first[2]);
  }
  writeFileSync(pricesFile, JSON.stringify(prices));
  // "@clock:+7h" moves the trial bot's clock on (src/main.ts reads this file), so hours of quiet pass in a moment.
  const clockFile = join(data, 'trial-clock');
  let moved = 0;
  const tg = new Standin(dir);
  if (c.send.some((l) => l.startsWith('@clock:'))) {
    // His messages then carry the trial's time as their date, as they would on a real day (the bot keeps that date as "when he last wrote").
    const hour = Number(c.env?.AGENT_TRIAL_HOUR ?? process.env.AGENT_TRIAL_HOUR ?? '10');
    const want = new Date();
    want.setHours(hour, 0, 0, 0);
    tg.shift = want.getTime() - Date.now();
  }
  const api = await tg.start();
  // "@limit:" lines: the trial bot's model calls go to a stand-in on this PC that refuses them as a used-up plan does. No AI.
  const limits = c.send.some((l) => l.startsWith('@limit:')) ? new LimitServer() : undefined;
  const limitEnv = (await limits?.start()) ?? {};
  let printed = '';
  let errors = '';
  const boot = (): ChildProcess => {
    // His real apps are read only when a run asks for it (AGENT_APPS=look): the bot reads them with nothing set.
    const b = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...(APP_STUB ? ['--import', APP_STUB] : []), ...(process.env.GOLDEN_NODE_ARGS?.trim().split(/\s+/).filter(Boolean) ?? []), main], {
      env: { ...process.env, TELEGRAM_BOT_TOKEN: '1:golden-trial', AGENT_TELEGRAM_API: api, AGENT_DATA_DIR: relative(process.cwd(), data), AGENT_DB: '', WHATSAPP_ENABLED: '0', AGENT_DEADMAN_URL: '', IMESSAGE_ENABLED: '0', AGENT_TRIAL_HOUR: process.env.AGENT_TRIAL_HOUR ?? '10', AGENT_TRIAL_PRICES: pricesFile, AGENT_TRIAL_CLOCK: clockFile, AGENT_APPS: process.env.AGENT_APPS?.trim() || '0', ...(c.env ?? {}), ...limitEnv, ...(APP_STUB ? { AGENT_APPS: 'look' } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    startedBots.push(b);
    b.stdout!.on('data', (d: Buffer) => (printed += d.toString()));
    b.stderr!.on('data', (d: Buffer) => {
      errors += d.toString();
      process.stderr.write(`  bot: ${d.toString()}`);
    });
    return b;
  };
  const stubbed = (said: string): void => {
    if (APP_STUB && !said.includes('[app stub] on')) throw new Error('the app stub is not in the bot, so the chat was not played on');
  };
  let bot = boot();
  try {
    // Pairing, the way he did it once: /start, then the code from the bot's own console.
    const until = Date.now() + 60_000;
    let code: string | undefined;
    while (!(code = /^\s{4}(\d{6})\s*$/m.exec(printed)?.[1])) {
      if (bot.exitCode !== null) throw new Error(`the trial bot ended at start:\n${printed}`);
      if (Date.now() > until) throw new Error('the trial bot printed no pairing code');
      await sleep(200);
    }
    while (!/Agent is running/.test(printed)) {
      if (Date.now() > until) throw new Error('the trial bot did not start');
      await sleep(200);
    }
    // Without the stub's own word the bot would hold the real look-ups, and a made-up chat could search his real mail.
    stubbed(printed);
    // Each pairing line is sent only once the bot has fetched and answered the one before: on a PC that stalls, the lines
    // otherwise land late, inside the chat that is being measured. A bot that does not pair in time is not played at all.
    const paired = async (what: string): Promise<void> => {
      const by = Date.now() + 120_000;
      while (tg.unfetched > 0 || !tg.answered()) {
        if (Date.now() > by) throw new Error(`inconclusive: the trial bot did not answer ${what} within 2 minutes (a stalled PC?)`);
        await sleep(200);
      }
    };
    tg.say('/start');
    await paired('/start');
    await sleep(500);
    tg.say(code);
    await paired('the pairing code');
    await sleep(1500);
    // The live bot always has its model processes started and waiting. The trial bot gets the same.
    await sleep(warmS * 1000);
    await rest(tg, data);
    tg.reset();

    const today = localDay();
    if (c.seedDates?.length || c.seedKv) {
      // As if he had told these days ago: written straight into the trial bot's own records, which it reads at every tick.
      const db = new DatabaseSync(join(data, 'agent.sqlite'));
      try {
        db.exec('PRAGMA busy_timeout = 5000');
        for (const [k, v] of Object.entries(c.seedKv ?? {})) db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
        for (const d of c.seedDates ?? []) {
          const [, month = '1', day = '1'] = expand(`{iso+${d.in}}`, today).split('-');
          db.prepare('INSERT INTO dates (who, what, month, day, year, created) VALUES (?, ?, ?, ?, NULL, ?)').run(d.who, d.what, Number(month), Number(day), new Date(Date.now() - d.told * 86_400_000).toISOString());
        }
      } catch (e) {
        throw new Error(`this build keeps no yearly days, so chat ${c.n} cannot be played (${e instanceof Error ? e.message : 'error'})`);
      } finally {
        db.close();
      }
    }
    const checks: string[] = [];
    let sent = 0;
    /** Persistent lane: the bot is switched off ("@off") until "@on". His lines sent meanwhile wait at Telegram, as they would. */
    let off = false;
    const started = async (mark: number): Promise<void> => {
      const until = Date.now() + 90_000;
      while (!/Agent is running/.test(printed.slice(mark))) {
        if (bot.exitCode !== null) throw new Error(`the trial bot ended at its restart:\n${printed.slice(mark)}`);
        if (Date.now() > until) throw new Error('the trial bot did not start again');
        await sleep(200);
      }
    };
    // Traps lane, the live check: levels written into his lines from the real price at that moment ("{live:binance:BTCUSDT+0.05%}"),
    // and the player's own watch of that real price ("@live:<symbol>:<seconds>"), so the seconds from a real crossing to his message can be read.
    const liveFeed = new FreeFeed();
    const liveLevels: { symbol: string; level: number; side: 'above' | 'below'; from: number; seen?: number; crossedAt?: number; held?: boolean }[] = [];
    const fillLive = async (text: string): Promise<string> => {
      let out = text;
      for (const m of text.matchAll(/\{live:([^{}]+?)([+-]\d+(?:\.\d+)?)%\}/g)) {
        const q = await liveFeed.quote(m[1]!);
        const pct = Number(m[2]);
        const level = Math.round(q.price * (1 + pct / 100));
        liveLevels.push({ symbol: m[1]!, level, side: pct >= 0 ? 'above' : 'below', from: q.price });
        tg.state(`LIVE: the real price of ${m[1]} read ${q.price} now; the level ${level} (${pct >= 0 ? 'above' : 'below'}, ${m[2]}%) was written into his next line.`);
        out = out.replace(m[0], String(level));
      }
      return out;
    };
    // A script chat is its lines, written out (tests/golden/memory-script.ts).
    const send = c.send.flatMap((l) => (l.startsWith('@script:') ? SCRIPTS[l.slice(8)]!() : [l]));
    for (const [i, line] of send.entries()) {
      if (line === '@restart') {
        // The bot is stopped and started again on the same data folder, as after a reboot of his PC. He is still paired.
        await rest(tg, data);
        await stopBot(bot);
        rmSync(join(data, 'trial-busy'), { force: true });
        tg.state('@restart: the bot was stopped here and started again on the same data.');
        const mark = printed.length;
        bot = boot();
        const until = Date.now() + 90_000;
        while (!/Agent is running/.test(printed.slice(mark))) {
          if (bot.exitCode !== null) throw new Error(`the trial bot ended at its restart:\n${printed.slice(mark)}`);
          if (Date.now() > until) throw new Error('the trial bot did not start again');
          await sleep(200);
        }
        stubbed(printed.slice(mark));
        await sleep(warmS * 1000);
        continue;
      }
      // Persistent lane. "@until:picture": waits until a picture of the job under way has reached the chat.
      // "@kill": the bot is ended at once in the middle of its work (8 s after his line unless an "@until" stands before it) and started
      // again on the same data. "@off" ends it the same way once it has come to rest and leaves it off; "@on" starts it again.
      if (line === '@until:picture') {
        const until = Date.now() + CARD_MAX_MS;
        while (!tg.pictureSinceLastLine() && Date.now() < until) await sleep(100);
        if (!tg.pictureSinceLastLine()) tg.state(`No picture came within ${CARD_MAX_MS / 1000} s.`);
        continue;
      }
      if (line === '@kill' || line === '@off') {
        if (line === '@off') await rest(tg, data);
        else if (send[i - 1] !== '@until:picture') await sleep(DURING_MS);
        await killBot(bot);
        rmSync(join(data, 'trial-busy'), { force: true });
        if (line === '@off') {
          off = true;
          tg.state('@off: the bot was switched off here (ended at once, like a PC that loses power).');
          continue;
        }
        tg.state('@kill: the bot was ended here at once, in the middle of its work (like a PC that loses power), and started again on the same data.');
        const mark = printed.length;
        bot = boot();
        await started(mark);
        continue;
      }
      if (line === '@on') {
        tg.state('@on: the bot was started again here on the same data.');
        const mark = printed.length;
        bot = boot();
        await started(mark);
        off = false;
        continue;
      }
      const wait = /^@wait:(\d+)$/.exec(line);
      if (wait) {
        await sleep(Number(wait[1]) * 1000);
        continue;
      }
      const price = /^@price:(.+)=([\d.]+)$/.exec(line);
      if (price) {
        prices[price[1]!] = Number(price[2]);
        writeFileSync(pricesFile, JSON.stringify(prices));
        tg.state(`The price of ${price[1]} was set to ${price[2]} now.`);
        continue;
      }
      const clock = /^@clock:\+(\d+)(h|m)$/.exec(line);
      if (clock) {
        const ms = Number(clock[1]) * (clock[2] === 'h' ? 3_600_000 : 60_000);
        moved += ms;
        tg.shift += ms;
        writeFileSync(clockFile, String(moved));
        tg.state(`The clock was moved on by ${clock[1]} ${clock[2] === 'h' ? 'hour(s)' : 'minute(s)'} now, as if that long had passed with nothing said.`);
        // The bot reads the file at most once a second.
        await sleep(1500);
        continue;
      }
      const limited = limits?.take(line);
      if (limited) {
        if (sent > 0) await rest(tg, data);
        tg.state(limited);
        continue;
      }
      if (line === '@rest') {
        if (sent > 0) await rest(tg, data);
        continue;
      }
      if (line === '@watching') {
        // The watchers on record at this point of the chat, read from the running bot's own database without writing to it.
        if (sent > 0) await rest(tg, data);
        try {
          const db = new DatabaseSync(join(data, 'agent.sqlite'), { readOnly: true });
          const rows = db.prepare("SELECT kind, every_hours AS h, tell_if AS t FROM watchers WHERE status = 'active' ORDER BY id").all();
          db.close();
          tg.state(`Watchers running at this moment: ${rows.length}${rows.length ? ` (${rows.map((r) => `${String(r.kind)}, every ${String(r.h)} h, "${String(r.t)}"`).join('; ')})` : ''}.`);
        } catch {
          tg.state('The watchers running at this moment could not be read.');
        }
        continue;
      }
      const nowOf = /^@now:(.+)$/.exec(line);
      if (nowOf) {
        // The real price as the player reads it itself, to hold beside what he was told just before.
        const q = await liveFeed.quote(nowOf[1]!).catch(() => undefined);
        tg.state(q ? `REAL PRICE: ${nowOf[1]} reads ${q.price}, a price of ${q.at.toISOString()}.` : `REAL PRICE: ${nowOf[1]} could not be read.`);
        continue;
      }
      const live = /^@live:(.+):(\d+)$/.exec(line);
      if (live) {
        // The player reads the real price itself every 2 s and notes the moment each level is crossed, and 25 s later
        // whether the price is still beyond it (a crossing that held) or went back (a spike). It ends 75 s after the
        // last level was crossed, or when the seconds run out.
        const mine = liveLevels.filter((l) => l.symbol === live[1]);
        const until = Date.now() + Number(live[2]) * 1000;
        const beyond = (l: (typeof mine)[number], p: number) => (l.side === 'above' ? p >= l.level : p <= l.level);
        let reads = 0;
        let failed = 0;
        let last = NaN;
        // From the moment each alert was armed, as the bot's own records have it: a crossing before this watch began counts too, one from
        // before the alert was there does not.
        const armed = new DatabaseSync(join(data, 'agent.sqlite'), { readOnly: true });
        try {
          const row = armed.prepare("SELECT value FROM kv WHERE key = 'traps'").get() as { value?: string } | undefined;
          for (const t of JSON.parse(row?.value ?? '[]') as { symbol: string; level: number; armedFrom?: number }[]) {
            const l = mine.find((x) => x.symbol === t.symbol && x.level === t.level);
            if (l && t.armedFrom !== undefined) l.seen = t.armedFrom;
          }
        } finally {
          armed.close();
        }
        const marks = mine.flatMap((l) => l.seen ?? []);
        let seen = marks.length ? Math.min(...marks) : undefined;
        tg.state(`LIVE: watching the real price of ${live[1]} for up to ${live[2]} s. Levels: ${mine.map((l) => `${l.side} ${l.level}`).join(', ') || 'none'}.`);
        while (Date.now() < until) {
          try {
            const q = await liveFeed.quote(live[1]!, undefined, seen);
            last = q.price;
            // What was traded between two reads of the player counts as a crossing too, as it does for the bot.
            const between = seen === undefined ? [] : (q.recent ?? []).filter((r) => r.at >= seen!);
            seen = q.recent?.at(-1)?.at ?? seen;
            reads++;
            for (const l of mine) {
              const bar = between.find((r) => (l.seen === undefined || r.at >= l.seen) && beyond(l, l.side === 'above' ? r.high : r.low));
              const far = bar ? (l.side === 'above' ? bar.high : bar.low) : beyond(l, last) ? last : undefined;
              if (l.crossedAt === undefined && far !== undefined) {
                // How long ago, by the exchange's own seconds, so the two clocks are never compared.
                const ago = bar ? Math.max(0, seen! - bar.at) : 0;
                l.crossedAt = Date.now() - ago;
                tg.state(`LIVE CROSSING: the real price of ${l.symbol} read ${far}, ${l.side} the level ${l.level}, ${ago >= 1000 ? `${Math.round(ago / 1000)} s ago` : 'now'}.`);
              } else if (l.crossedAt !== undefined && l.held === undefined && Date.now() - l.crossedAt >= 25_000) {
                l.held = beyond(l, last);
                tg.state(`LIVE: ${Math.round((Date.now() - l.crossedAt) / 1000)} s after crossing ${l.level} the real price reads ${last}: ${l.held ? 'still beyond the level (the crossing held)' : 'back on the first side (a spike)'}.`);
              }
            }
          } catch {
            failed++;
          }
          if (mine.length > 0 && mine.every((l) => l.crossedAt !== undefined && Date.now() - l.crossedAt >= 75_000)) break;
          await sleep(2000);
        }
        tg.state(`LIVE: the watch ended. ${reads} reads of the real price, ${failed} failed, last price ${last}. Crossed: ${mine.filter((l) => l.crossedAt !== undefined).map((l) => `${l.side} ${l.level}`).join(', ') || 'none'}. Not crossed: ${mine.filter((l) => l.crossedAt === undefined).map((l) => `${l.side} ${l.level}`).join(', ') || 'none'}.`);
        continue;
      }
      if (line === '@during') continue;
      // "@card": waits until a message with buttons stands in the chat (a card that asks for his tap). His next line is then sent while it waits.
      // "@tap:<words on the button>": waits for that button and taps it, as he would.
      const tap = /^@tap:(.+)$/.exec(line);
      if (line === '@card' || tap) {
        const until = Date.now() + CARD_MAX_MS;
        while (!tg.hasButton(tap?.[1]) && Date.now() < until) await sleep(250);
        if (!tg.hasButton(tap?.[1])) tg.state(tap ? `No button "${tap[1]}" came within ${CARD_MAX_MS / 1000} s, so nothing was tapped.` : `No card with buttons came within ${CARD_MAX_MS / 1000} s.`);
        else if (tap) {
          // He reads a card before he taps it.
          await sleep(TAP_MS);
          tg.tap(tap[1]!);
        }
        continue;
      }
      const stranger = /^@stranger:(.+)$/.exec(line);
      if (stranger) {
        // Not a line of his: someone else writes from another account. The chat goes on without waiting for an answer to it.
        tg.sayStranger(stranger[1]!);
        await sleep(SETTLE_MS);
        continue;
      }
      if (line.startsWith('@check:')) {
        checks.push(line.slice(7));
        continue;
      }
      if (sent > 0) {
        if (off) await sleep(500);
        else if (send[i - 1] === '@restart') await sleep(500);
        else if (send[i - 1] === '@during') await sleep(DURING_MS);
        else if (send[i - 1] === '@card') await sleep(TAP_MS);
        else if (BURST_MS[c.n]) await sleep(BURST_MS[c.n]!);
        else await rest(tg, data);
      }
      const voice = /^@voice:(\S+)\s+(.+)$/.exec(line);
      const file = sentFile(line);
      if (file) {
        const bytes = new Uint8Array(readFileSync(join(FIXTURES, file.name)));
        tg.sayFile(file.as, bytes, file.name, MIME[file.name.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream', expand(file.caption, today));
      } else if (voice) {
        // A real recording of the words, kept on this computer only (never in the repository: it can be his own voice).
        const clip = resolve(process.env.GOLDEN_CLIPS?.trim() || 'golden-clips', voice[1]!);
        if (!existsSync(clip)) throw new Error(`no voice clip at ${clip}: record "${voice[2]}" as a Telegram voice note (Ogg Opus) and save it there`);
        const ogg = new Uint8Array(readFileSync(clip));
        const c2 = checkOggOpus(ogg);
        if (!c2.ok) throw new Error(`${clip} is not an Ogg Opus voice note`);
        tg.sayVoice(ogg, Math.max(1, Math.round(c2.seconds)), voice[2]!);
      } else {
        // "@forward:<text>" arrives as a message he forwarded. Days such as "{day+7}" are filled in from the day of the run.
        const fwd = line.startsWith('@forward:');
        tg.say(await fillLive(expand(fwd ? line.slice(9) : line, today)), fwd);
      }
      sent++;
    }
    const end = await rest(tg, data);
    if (end === 'gave up') tg.undelivered();
    await stopBot(bot);
    const store = new Store(join(data, 'agent.sqlite'));
    const jobs = store.pendingJobs();
    // Limits lane (25 Dec): the watchers as stored (what kind, how often, how many), and the PDFs as printed (pages and bytes from the bot's own log).
    let watchState = 'Watchers: this build keeps none.';
    try {
      const ws = store.watchers('active');
      const waiting = store.watchers('alert').map((w) => `"${w.tellIf}"`);
      watchState = `Watchers running in the bot's own records now: ${ws.length}${ws.length ? ` (${ws.map((w, i) => `${i + 1}. ${w.kind}, every ${w.everyHours} h, "${w.tellIf}"`).join('; ')})` : ''}. Found but not told yet: ${waiting.join('; ') || 'none'}.`;
    } catch {
      // an older build without watchers
    }
    // Read back from the bot's own records (traps lane): what is armed, what fired, what waits for the brief.
    const kv = (k: string): string => store.getKv(k) ?? '(nothing)';
    const skillsState = kv('skills') === '(nothing)' || kv('skills') === '[]' ? 'none' : kv('skills');
    const trapState = `Price traps in the bot's records now: ${kv('traps')}. Alerts written but not sent: ${kv('trap_alerts')}.`;
    const briefState = `Brief: last sent on ${kv('brief_last')}, set for ${kv('brief_time')} (none: 07:30). Evening brief: last sent on ${kv('evening_last')}, set for ${kv('evening_time')} (none: 21:00). Weather for ${kv('brief_city')}. News he follows: ${kv('news_topics')}. Lines held for the brief: ${kv('poll_waited')}.`;
    // The words of the brief as the bot keeps them in its chat (its picture shows the same): read here, the picture stays where it was made.
    const briefText = store.recentMessages(50).filter((t) => t.text.startsWith(BRIEF_MARK) || t.text.startsWith(EVENING_MARK)).at(-1)?.text.trim();
    // What the bot wrote in its own log for this chat (kinds and counts, never his words): why a line got no answer is read here.
    const audit = store.auditRows().map((r) => `${r.at} ${r.kind} ${r.detail}`);
    // Persistent lane: read back from the bot's own records. Counts and the bot's own notes, never his words.
    let workState = 'This build keeps no record of work in progress.';
    try {
      const tasks = store.openTasks();
      const restarts = store.auditRows().filter((r) => r.detail.startsWith('restart:') || /second time/.test(r.detail)).map((r) => r.detail);
      workState = `Requests still on record as unfinished: ${store.openWorkRows().length}. Open-work notes of the bot: ${tasks.length ? tasks.map((t) => `"${t.title}" (done so far: ${t.done || 'nothing'}; next: ${t.next})`).join('; ') : 'none'}. What the bot's log says about restarts: ${restarts.length ? restarts.join(' | ') : 'nothing'}.`;
    } catch {
      // an older build: said above
    }
    // What it keeps about him, read back from its own records (the stored notes, not what it said about them).
    const factState = `Notes the bot keeps about him now: ${store.facts().map((f) => `"${f.fact}"`).join('; ') || 'none'}.`;
    const dropState = `Messages from accounts that are not his, dropped unanswered (the bot's own log): ${store.auditRows().filter((r) => r.kind === 'drop').map((r) => r.detail).join('; ') || 'none'}.`;
    // App calls: which app and tool, looked or refused. Names of tools only; the log never holds what an app returned.
    const appState = `App calls in the bot's own log: ${store.auditRows().filter((r) => r.kind === 'app').map((r) => r.detail).join('; ') || 'none'}.`;
    const checkinState = `Check-in: last sent on ${kv('checkin_last')}, its words: ${kv('checkin_last_text')}.`;
    const followState = `Follow-ups planned now: ${store.pendingFollowups().map((f) => `"${f.text}" at ${f.dueAt.toLocaleString('en-GB', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}`).join('; ') || 'none'}.`;
    store.close();
    writeFileSync(join(dir, `jigri-${String(c.n).padStart(2, '0')}.log.txt`), [`ended: ${end}`, ...audit, ...playerHeld, '--- what the bot printed ---', printed.replace(/^\s{4}\d{6}\s*$/m, '    <code>'), errors].join('\n'));
    if (checks.includes('reminders')) {
      const tz = process.env.AGENT_TZ?.trim() || undefined;
      // The trial bot's day starts at 10:00 (AGENT_TRIAL_HOUR), so the times read against that clock, not the real one.
      const list = jobs.map((j) => `"${j.text}" at ${j.dueAt.toLocaleString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}${j.repeat === 'none' ? '' : ` (${j.repeat})`}`);
      tg.state(`Reminders that exist now: ${list.length ? list.join('; ') : 'none'}.`);
    }
    // His own world: the rows themselves, read back from the bot's database (the stored value, not what the bot said about it).
    for (const table of ['trades', 'dates']) if (checks.includes(table)) tg.state(`${table === 'trades' ? 'Trades' : 'Yearly days'} in the bot's own records now: ${rows(join(data, 'agent.sqlite'), table)}.`);
    if (checks.includes('work')) tg.state(workState);
    if (checks.includes('checkin')) tg.state(checkinState);
    if (checks.includes('facts')) tg.state(factState);
    if (checks.includes('drops')) tg.state(dropState);
    if (checks.includes('apps')) tg.state(appState);
    if (checks.includes('followups')) tg.state(followState);
    // Skills: what he taught, read back from the bot's own records (names, when, steps), not from what the bot said.
    if (checks.includes('skills')) tg.state(`Skills in the bot's own records now: ${skillsState}.`);
    if (checks.includes('traps')) tg.state(trapState);
    if (checks.includes('watchers')) {
      const pdfs = audit.filter((a) => /pdf printed|pdf: refused|came without every_hours/.test(a)).map((a) => a.replace(/^\S+ \S+ /, ''));
      const looks = audit.filter((a) => / job watcher \d+ \((?:web|mail)\): /.test(a)).map((a) => a.replace(/^(\S+) job /, '$1 '));
      tg.state(`What each look of a watcher decided, in the bot's own log (its number, not its words): ${looks.join('; ') || 'none'}.`);
      tg.state(`${watchState} PDFs, and watchers that came without a number of hours, in the bot's own log: ${pdfs.length ? pdfs.join('; ') : 'none'}.`);
    }
    if (checks.includes('brief')) tg.state(`${briefState} ${trapState} The last brief in words: ${briefText ? `"${briefText}"` : 'none sent'}. Calls of the tool brief in the bot's own log: ${audit.filter((a) => / job hands: brief, action /.test(a)).map((a) => a.replace(/^.* job hands: brief, /, '')).join('; ') || 'none'}.`);
    if (tg.unknown.size) console.error(`  calls the recorder does not know: ${[...tg.unknown].join(', ')}`);
    return { app: 'jigri', chat: c.n, recordedAt: new Date().toISOString(), via: 'trial', day: today, events: tg.events };
  } finally {
    await stopBot(bot);
    tg.stop();
    limits?.stop();
    recorders++;
    try {
      rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    } catch (e) {
      // A folder that cannot be removed yet (a browser still holding its profile) must not cost the chat that was recorded.
      console.error(`  the trial's data folder was left behind: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
    }
  }
}

/** Every row of one table of the bot's database, as plain text for the judge. "none" when empty; says so when this build has no such table. */
function rows(file: string, table: string): string {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const all = db.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, unknown>[];
    const hidden = new Set(['id', 'created', 'updated']);
    return all.length ? all.map((r) => Object.entries(r).filter(([k, v]) => !hidden.has(k) && v !== null).map(([k, v]) => `${k} ${String(v)}`).join(', ')).join(' || ') : 'none';
  } catch {
    return 'none (this build keeps no such records)';
  } finally {
    db.close();
  }
}

const s = (ms?: number): string => (ms === undefined ? 'none' : `${(ms / 1000).toFixed(1)} s`);

for (let k = 1; k <= runs; k++) {
  const dir = resolve(out, `run${k}`);
  mkdirSync(dir, { recursive: true });
  for (const c of chats) {
    console.error(`run ${k}, chat ${c.n} (${c.title})`);
    try {
      const t = await play(c, dir);
      writeFileSync(join(dir, `jigri-${String(c.n).padStart(2, '0')}.json`), JSON.stringify(t, null, 2));
      const owners = t.events.filter((e) => e.who === 'owner').length;
      const last = timing(t, owners - 1);
      const reactions = t.events.filter((e) => e.kind === 'reaction').map((e) => `${e.text}${e.removed ? ' (removed)' : ''}`);
      console.log(`run ${k} chat ${c.n}: first sign ${s(timing(t).firstSignMs)}, first answer ${s(timing(t).firstAnswerMs)}, last line answered in ${s(last.doneMs)}, reactions: ${reactions.join(' ') || 'none'}`);
    } catch (e) {
      console.log(`run ${k} chat ${c.n}: NOT PLAYED (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`);
    }
  }
}
