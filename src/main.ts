import { ClaudeAppRunner } from './apps/app-runner.js';
import { Traps } from './traps.js';
import { FileFeed, FreeFeed, shownSymbol } from './price-feed.js';
import { TrapWatch } from './trap-watch.js';
import { Dashboard } from './dashboard.js';
import { allGone, leave } from './agent/off-thread.js';
import { sdkOn } from './agent/claude-options.js';
import { procNotes, spareCounts, stopWarming } from './agent/claude-proc.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataPaths, loadConfig, loadEnv, vaultPage } from './config.js';
import { Vault } from './vault.js';
import { extrasFrom, leftOut, watchTrial } from './extras.js';
import { Store } from './store.js';
import { dropSession, sessionLine } from './session-env.js';
import { ApartStops } from './aside-db.js';
import { watchHolds } from './hold-watch.js';
import { App, TEXT } from './app.js';
import { formatTime } from './time.js';
import { joinedFrom } from './agent/joined-tools.js';
import { ALIVE_ON, FEEL_ON, POKE_ON, plainList, type Feel } from './feel.js';
import { ClaudeBrain } from './agent/brain.js';
import { ClaudeCodeBrain } from './agent/claude-code-brain.js';
import { ClaudeCodeReader } from './agent/reader.js';
import { NewsFeedReader, headlines } from './news-feed.js';
import { ClaudeCodeReactor } from './agent/reactor.js';
import { Scheduler } from './scheduler.js';
import { TelegramAdapter, telegramApi } from './channels/telegram.js';
import { ERRAND_SCOPES, GoogleAuth } from './google/oauth.js';
import { ErrandMail } from './errand-mail.js';
import { BriefWriter } from './brief.js';
import { takeLock } from './lock.js';
import { findClaude } from './agent/find-claude.js';
import { DeadMan, HostWatch, runAuthStatus } from './host.js';
import { ChannelRouter } from './channels/router.js';
import { WhatsAppAdapter } from './channels/whatsapp/adapter.js';
import { WhatsAppService, spareNumber } from './channels/whatsapp/service.js';
import { baileysBackend } from './channels/whatsapp/baileys-socket.js';
import { sweepVoiceTemp, voiceFromSettings, voiceSettings, voiceTmpDir } from './voice/voice.js';
import { imessageRoute } from './channels/imessage/backend.js';
import { Friend } from './followups.js';
import { Watchers } from './watchers.js';
import { Receipts, forgetReceipts } from './receipts.js';
import { folderNotes, sweepFolders, sweepTempOff } from './temp-sweep.js';
import { PROFILE_PREFIX } from './errand/session.js';
import { AgentBrain } from './agent/agent-brain.js';
import { browserRenderer, findBrowser, otherBrowser } from './picture.js';
import { browserPrinter } from './pdf.js';
import { errandBrowser } from './errand/errand.js';
import { ErrandRunner } from './errand/runner.js';
import { WarmBrowser } from './warm-browser.js';
import { telegramPosition } from './telegram-position.js';

/** How far the trial's clock stands from the real one, so that it reads `hour`:00 today (local time) right now. 0 when no hour is named. */
function trialShift(hour: string | undefined): number {
  const h = Number(hour);
  if (!hour?.trim() || !Number.isInteger(h) || h < 0 || h > 23) return 0;
  const now = new Date();
  const want = new Date(now);
  want.setHours(h, 0, 0, 0);
  return want.getTime() - now.getTime();
}

async function main(): Promise<void> {
  const upSince = new Date();
  // Only under the golden-chat player: the day starts at the hour the player names, so "remind me at 7pm" means
  // the same thing at whatever time of day the chats are played. The live bot always uses the real clock.
  const shift = process.env.AGENT_TELEGRAM_API?.trim() ? trialShift(process.env.AGENT_TRIAL_HOUR) : 0;
  // Also only under the player: "@clock:+7h" in a golden chat writes how far its clock has been moved on (milliseconds) into this file,
  // so a rule that needs hours of quiet (a follow-up, the daily check-in) is tested as it is, not loosened. Read at most once a second.
  const jumpFile = process.env.AGENT_TELEGRAM_API?.trim() ? process.env.AGENT_TRIAL_CLOCK?.trim() : undefined;
  let jump = 0;
  let jumpRead = 0;
  const jumped = (): number => {
    if (!jumpFile) return 0;
    const t = Date.now();
    if (t - jumpRead >= 1000) {
      jumpRead = t;
      try {
        const n = Number(readFileSync(jumpFile, 'utf8').trim());
        jump = Number.isFinite(n) && n > 0 ? n : 0;
      } catch {
        jump = 0;
      }
    }
    return jump;
  };
  const clock = (): Date => new Date(Date.now() + shift + jumped());
  const session = sessionLine(dropSession());
  if (session) console.log(session);
  loadEnv(); // AGENT_DATA_DIR may be set in .env
  const lock = takeLock(dataPaths().lockPath);
  if (!lock.ok) {
    console.error(`Another copy of the agent is already running (process ${lock.pid}). Not starting a second one.`);
    process.exit(1);
  }
  process.on('exit', lock.release);
  const config = loadConfig();
  // JIG-117: a database file held by the PC (43 s on 25 Dec) no longer holds the bot. AGENT_DB_ASIDE=0 = as before; the file is the same either way.
  // Two stops in a row because the file and the copy differed: what caused it may come again at every start, so this run saves the way of before.
  const apart = new ApartStops(join(config.dataDir, 'db-stops.json'));
  const plain = apart.tooOften();
  const store: Store =
    process.env.AGENT_DB_ASIDE?.trim() === '0' || plain
      ? new Store(config.dbPath)
      : new Store(config.dbPath, {
          note: (line) => store.audit('job', line),
          stuck: (since) => void tellOwner(TEXT.diskStuck(formatTime(since, config.timeZone))).catch(() => undefined),
          back: () => void tellOwner(TEXT.diskBack).catch(() => undefined),
          broken: (why) => {
            // Going on would lose everything from here at the next start. The keep-running check starts it again from the file.
            console.error(`database: ${why}. Stopping, so that nothing more is lost.`);
            apart.note();
            process.exit(1);
          },
        });
  if (plain) store.audit('error', 'database: stopped twice in a row over a difference; this run saves straight to the file');
  // The chat-feel features of Sprints 4 and 5 are off unless AGENT_EXTRAS in .env names them (src/extras.ts): the owner's
  // locked chat style was set on the build without them. Errands, logins and Jigri's own mail address are not among them.
  const { on: extras, unknown: unknownExtras } = extrasFrom(process.env.AGENT_EXTRAS);
  // His choice of 27 Dec: watchers on for one day. Named in AGENT_EXTRAS they are on for good and there is no trial.
  const trialEnds = extras.watch ? undefined : watchTrial(store, clock(), process.env.AGENT_WATCH_TRIAL);
  if (trialEnds) extras.watch = true;
  if (unknownExtras.length) console.error(`AGENT_EXTRAS names something this build does not have: ${unknownExtras.join(', ')}. It was left out.`);
  // S3-V10: a voice note's WAV left by a crash is deleted at every start.
  const tmpDir = voiceTmpDir(config.dataDir);
  sweepVoiceTemp(tmpDir);
  const voice = voiceFromSettings(voiceSettings(), tmpDir);
  let watch: HostWatch | undefined;
  const telegram = new TelegramAdapter(
    config.telegramToken,
    (line) => {
      console.error(line);
      watch?.onTelegramLog(line);
    },
    (detail) => store.audit('drop', detail),
    // Sprint 5 (S5-F5), with the extra "nudge": his reactions reach the app, so a thumbs-down on a line sent on its own means fewer of that kind.
    { reactions: extras.nudge, api: telegramApi(process.env.AGENT_TELEGRAM_API), saved: (maxMs) => store.saved(maxMs), savedSoon: (maxMs) => store.savedSoon(maxMs), position: telegramPosition(store, undefined, config.telegramToken) },
  );
  const brain =
    config.brain === 'api'
      ? new ClaudeBrain(config.model, config.effort)
      : new ClaudeCodeBrain(config.model, config.effort, undefined, spareCounts().text > 0, Math.max(1, spareCounts().text));
  // 18 Dec (page v10, G5): the checks of his own words answer about 2 s sooner. AGENT_EARLY_END=0 = as before.
  if (brain instanceof ClaudeCodeBrain) brain.earlyEnd = process.env.AGENT_EARLY_END?.trim() !== '0';
  // Mail and calendar are read-only, and on only with the plan brain, like web search:
  // that brain is the one that fences outside text off from the owner's words.
  const google = config.brain === 'plan' ? new GoogleAuth(store, config.googleClientId, config.googleClientSecret) : undefined;
  // WhatsApp (S2 section W) only with WHATSAPP_ENABLED=1. The library loads on its first use, not here.
  const tellOwner = async (text: string) => {
    const owner = store.getOwner('telegram');
    if (!owner) return;
    await telegram.send({ channel: 'telegram', to: owner, text });
    store.audit('send', `telegram ${text.length} chars`);
  };
  const whatsapp = config.whatsappEnabled
    ? new WhatsAppService(
        new WhatsAppAdapter({ backend: baileysBackend, dir: dataPaths().whatsappDir, store, notify: tellOwner, log: (l) => console.error(l) }),
        store,
        spareNumber(config.whatsappNumber),
        tellOwner,
      )
    : undefined;
  // S3 section I: no iMessage route is built yet (I9 to I12 wait for the owner's choice), so iMessage stays off.
  const route = imessageRoute();
  if (route) console.error(`IMESSAGE_ENABLED=1 with route ${route}, but that route is not built yet. iMessage stays off.`);
  const channels = new ChannelRouter(telegram, whatsapp ? [whatsapp.adapter] : [], (l) => console.error(l));
  // Hands (M8): his messages are answered by a brain with real tools (pictures, files, reactions, reminders, memory, lookups).
  // Only with his own Claude Code. AGENT_HANDS=0 in .env goes back to the text-only brain.
  // Normal chat runs at AGENT_EFFORT; a picture the brain asks more thinking time for runs at AGENT_EFFORT_DEEP; research, a plan or a hard question at AGENT_EFFORT_HARD (default high; his pick E3, 21 Dec).
  // 19 Dec (page v10, G5; his pick, relayed): medium by default. A picture came in 53 to 55 s at medium and 104 to 123 s at high on his PC, complete at both. AGENT_EFFORT_DEEP=high = as before.
  const deepEffort = process.env.AGENT_EFFORT_DEEP?.trim() || 'medium';
  // Sprint 6, milestone 4: its own mail address (below) is on with Google only with AGENT_ERRAND_MAIL=1 (off by default since 25 Dec 2026: not in the first combined release); the brain's read_mail then has its box.
  const errandMailOn = Boolean(google) && process.env.AGENT_ERRAND_MAIL?.trim() === '1';
  const hands = config.brain === 'plan' && process.env.AGENT_HANDS?.trim() !== '0' ? new AgentBrain(config.model, config.effort, undefined, true, undefined, deepEffort, undefined, undefined, errandMailOn) : undefined;
  // M11: texting like Poke. AGENT_POKE=0 goes back to the look before it.
  // 18 Dec (page v10): no eyes on every message, the brain's own reaction tapped as it starts to write. AGENT_ALIVE=0 goes back to M11 as it was.
  const look = process.env.AGENT_POKE?.trim() === '0' ? FEEL_ON : process.env.AGENT_ALIVE?.trim() === '0' ? POKE_ON : ALIVE_ON;
  // M12: the bare list without a model call (AGENT_PLAIN_LIST=0 gives it back to the brain). docs/feel/M12-one-speaker.md.
  const feel: Feel = { ...look, ...(plainList(process.env.AGENT_PLAIN_LIST) ? { plainList: true } : {}) };
  // M12, step 4: groups of tools joined into one. AGENT_JOINED_TOOLS=0 offers them apart again, as before.
  if (hands) hands.joined = joinedFrom(process.env.AGENT_JOINED_TOOLS);
  // Persistence (src/work.ts): off by default. AGENT_CARRY_ON=1 carries on after a restart what it cut off, and lets the brain keep notes on longer work.
  const carryOn = process.env.AGENT_CARRY_ON?.trim() === '1';
  if (hands) hands.workNote = carryOn;
  if (hands) hands.poke = feel.poke === true;
  if (hands) hands.lead = feel.lead === true;
  if (hands) hands.without = leftOut(extras);
  // 18 Dec (page v10, G5): 2 to 4 s sooner per answer. AGENT_EARLY_END=0 waits for Claude Code's own closing line, as before.
  if (hands) hands.earlyEnd = process.env.AGENT_EARLY_END?.trim() !== '0';
  // Apps: the apps connected to his Claude account, used through a second Claude Code process with an Approve card before
  // anything is sent or changed there.
  // AGENT_APPS=look is the first slice, lookups only (nothing saved, sent or changed, no card), and what runs with nothing set: his
  // choice of 25 Dec 2026 (read all his connected apps; never keys, secret settings or paid calls), proved for Gmail, Drive and Notion.
  // AGENT_APPS=0 switches his apps off. AGENT_APPS=1 (with cards for saving and sending) has not passed its real tests.
  // Skills: what he teaches Jigri once (docs/skills/goal-and-done.md). Off unless AGENT_SKILLS=1 until it has passed its real tests.
  const skills = hands !== undefined && process.env.AGENT_SKILLS?.trim() === '1';
  if (hands && skills) hands.skills = true;
  // AGENT_APPS_MODEL: another model for the worker that reaches his apps (it only carries out one task; every call still goes
  // through the gate). Not set: the same model as the chat.
  const appsMode = process.env.AGENT_APPS?.trim() || 'look';
  const apps = hands && (appsMode === '1' || appsMode === 'look') ? new ClaudeAppRunner(process.env.AGENT_APPS_MODEL?.trim() || config.model, undefined, undefined, undefined, undefined, join(config.dataDir, 'apps-seen.json')) : undefined;
  // With the old Google link not made, mail and calendar go through his apps alone.
  if (hands && apps) hands.appsNow = () => (google?.connected() ? true : 'only');
  // The first look at his apps takes 11 to 19 s on his PC: made once here, so his first ask does not wait for it and the brain knows their names.
  if (apps) apps.timing = (line) => store.audit('job', `app process: ${line}`);
  void apps?.apps().catch(() => undefined);
  if (hands) hands.timing = (line) => store.audit('job', `hands process: ${line}`);
  folderNotes.note = (line) => store.audit('job', line);
  procNotes.note = (line) => store.audit('job', `process: ${line}`);
  store.audit('job', `start: Claude runs through ${sdkOn() ? "Anthropic's Agent SDK" : 'claude -p'}`);
  // A bot that cannot move (its own work, or the PC holding it) shows him nothing and reads no answer. Said in the log, numbers only.
  let working = (): number => 0;
  watchHolds((line) => store.audit('job', line), undefined, () => working());
  if (hands) await hands.start();
  // M9 (his choice, 15 Dec): what Jigri writes on its own (the check-in, the morning brief) comes from the same brain, with its tools off.
  const writer = hands ?? brain;
  const reader = new ClaudeCodeReader(config.model, undefined, config.brain === 'plan', config.timeZone);
  reader.earlyEnd = process.env.AGENT_EARLY_END?.trim() !== '0';
  // 25 Dec, off unless switched on (his choice: the subject of a news question then goes to the feed's site): a news
  // lookup in the chat is read from a public news feed by the app itself; everything else, and every failure, goes the usual way.
  const newsFeed = process.env.AGENT_NEWS_FEED?.trim();
  const chatReader = newsFeed === 'google' ? new NewsFeedReader(reader, { tz: config.timeZone, now: clock, audit: (line) => store.audit('web', line) }) : reader;
  // The model-written brief reads mail, calendar and the web, so it is on only with the plan
  // brain too. With the API brain the brief stays plain code: reminders and counts.
  const brief =
    config.brain === 'plan'
      ? new BriefWriter(store, writer, config.timeZone, clock, { reader, google })
      : undefined;
  // M5: follow-ups, the daily check-in and open loops. The app and the scheduler share the one object.
  // The emoji on his message at arrival is picked by a small fast model on his own Claude Code. With the API brain it is a plain "seen".
  // With one reaction per message (feel.oneReaction) there is no second model to ask, so none is started.
  const reactor = config.brain === 'plan' && !feel.oneReaction ? new ClaudeCodeReactor(process.env.AGENT_REACT_MODEL?.trim() || 'haiku', undefined, true) : undefined;
  const friend = new Friend(store, config.timeZone, clock, writer);
  // Sprint 5, milestone 2 (CR-9): watchers and calendar clash flags. Only with the plan brain, like web search and
  // Google: its checks read the web and his mail, and the judge of what came back is the brain with its tools off.
  // The app and the scheduler share the one object. AGENT_WATCHERS=0 in .env leaves them out.
  // With the feed switched on ("watch": only here) a news watcher also reads the feed's headlines (his choice: its search words then go to the feed's site).
  const watchFeed = newsFeed === 'google' || newsFeed === 'watch' || trialEnds !== undefined;
  const watchers = extras.watch && config.brain === 'plan' && process.env.AGENT_WATCHERS?.trim() !== '0' ? new Watchers(store, config.timeZone, clock, writer, { reader, google, ...(trialEnds ? { end: trialEnds } : {}), ...(watchFeed ? { headlines: (look: string, since: Date, signal: AbortSignal) => headlines(look, since, { tz: config.timeZone, now: clock }, signal) } : {}) }) : undefined;
  // Sprint 5, milestone 3 (CR-10, S5-R2): after a mail he approved went out, his inbox is looked at five times in the next day
  // for Gmail's own failure notice in the mail's thread, read only, and a correction in fixed words goes out once per address. Needs Google, so only with the plan
  // brain. The app and the scheduler share the one object. AGENT_RECEIPTS=0 in .env leaves the checks out.
  const receipts = extras.receipts && google && process.env.AGENT_RECEIPTS?.trim() !== '0' ? new Receipts(store, config.timeZone, clock, google) : undefined;
  // Switched off (or no Google): mails left waiting by an earlier start are forgotten, so their addresses do not stay.
  if (!receipts) forgetReceipts(store);
  // 19 Dec (page v10: C4 trap and poll, G14 dashboard brief, G16 price traps; his picks of 19 Dec). AGENT_TRAPS=0 goes back to
  // how it was: follow-ups and check-ins sent on their own, the brief as a short text, no price traps.
  const trapsOn = hands !== undefined && process.env.AGENT_TRAPS?.trim() !== '0';
  // The shared verification script hands its trial bot a price file, so a level can break at a known second. Never on the live bot.
  const trialPrices = process.env.AGENT_TELEGRAM_API?.trim() ? process.env.AGENT_TRIAL_PRICES?.trim() : undefined;
  const feed = !trapsOn ? undefined : trialPrices ? new FileFeed(trialPrices, clock) : new FreeFeed(fetch, clock);
  const traps = trapsOn ? new Traps(store, feed, clock, shownSymbol) : undefined;
  if (trapsOn) friend.checkins = false;
  // Working folders left in the temp folder by earlier starts are cleared, a little after start so it never slows the first message.
  setTimeout(() => {
    void sweepTempOff()
      .then((n) => {
        if (n > 0) store.audit('job', `temp: ${n} old working folder(s) removed`);
      })
      .catch(() => undefined);
  }, 30_000).unref();
  const browser = findBrowser();
  if (hands && !browser) console.error('No Edge or Chrome found: pictures and PDFs are off. Set AGENT_BROWSER in .env to the browser program to turn them on.');
  // Sprint 6, milestone 2 (CR-12): errands. A site opened and operated by a second Claude process (the runner) in a locked
  // browser of the app's own, a new profile under the data folder for every errand. Only with the brain with tools and a
  // browser on the PC. AGENT_ERRANDS=0 in .env leaves them out. The runner runs at the brain's normal effort.
  const errandsSwitch = process.env.AGENT_ERRANDS?.trim() !== '0';
  const errands =
    hands && browser && errandsSwitch
      ? { browser: errandBrowser({ profileDir: join(config.dataDir, 'errand-profile'), bin: browser }), runner: new ErrandRunner(config.model, config.effort, undefined, undefined, [], config.timeZone), writer }
      : undefined;
  // A browser folder an errand before could not remove (still in use, or the PC went down) can hold page data: gone now.
  void sweepFolders(join(config.dataDir, 'errand-profile'), PROFILE_PREFIX);
  const errandsOff = errands ? undefined : !errandsSwitch ? 'errands are switched off in this setup' : !browser ? 'no browser was found on the PC' : 'errands need the brain with tools';
  // Sprint 6, milestone 3 (CR-13): saved logins. The vault's key file is made only when the first login is saved.
  // AGENT_VAULT_PAGE is the published secure page (docs/SETUP-VAULT.md); without it logins are typed at the PC
  // with npm run agent:login. Only with AGENT_LOGINS=1 in .env (off by default since 25 Dec 2026: not in the first combined release).
  // A wrong AGENT_VAULT_PAGE never stops the bot: logins by page are off, and the audit and the console say why.
  let page: string | undefined;
  try {
    page = vaultPage(process.env.AGENT_VAULT_PAGE);
  } catch (e) {
    const why = e instanceof Error ? e.message : 'AGENT_VAULT_PAGE is not usable';
    store.audit('login', `secure page off: ${why}`);
    console.error(`${why} Logins by the secure page are off; they can be typed at the PC.`);
  }
  // Sprint 6, milestone 4 (CR-14): Jigri's own mail address, "+jigri" on his own Gmail until he connects a mailbox of its own
  // with /connect errands (a second sign-in, read only, with its own keys). Needs Google, so only with the plan brain. The app
  // and the scheduler share the one object. AGENT_ERRAND_MAIL=0 in .env leaves it out.
  const errandBox = google && process.env.AGENT_ERRAND_MAIL?.trim() === '1' ? new GoogleAuth(store, config.googleClientId, config.googleClientSecret, undefined, undefined, { prefix: 'errandbox', read: ERRAND_SCOPES, markEnd: true }) : undefined;
  const errandMail = errandBox ? new ErrandMail(store, google, errandBox, config.timeZone) : undefined;
  const logins = process.env.AGENT_LOGINS?.trim() === '1' ? { vault: new Vault(store, join(config.dataDir, 'vault.key')), page } : undefined;
  // 18 Dec (page v10, G5): one browser is kept running for pictures. AGENT_WARM_BROWSER=0 starts one per drawing, as before.
  // On Windows it is off unless AGENT_WARM_BROWSER=1: measured on the owner's PC (runs 5 to 18) the kept browser never drew a picture
  // there, and starting it is done by the bot itself, which stood still for it (21 Dec).
  const warmWanted = process.env.AGENT_WARM_BROWSER?.trim() || (process.platform === 'win32' ? '0' : '1');
  const warmBrowser = hands && browser && warmWanted !== '0' ? new WarmBrowser(browser) : undefined;
  const app = new App(store, brain, channels, clock, {
    timeZone: config.timeZone,
    // Web search runs through the owner's Claude Code. With the API brain it is off for now.
    reader: config.brain === 'plan' ? chatReader : undefined,
    google,
    brief,
    host: {
      label: config.hostLabel,
      upSince,
      brainSignedIn: () => (config.brain === 'api' ? 'api' : watch?.signedIn()),
      whatsappLinked: () => whatsapp?.linked() ?? false,
    },
    whatsapp,
    voiceIn: voice.voiceIn,
    voiceOut: voice.voiceOut,
    feel,
    reactor,
    friend,
    hands,
    picture: browser ? browserRenderer(browser, warmBrowser, (line) => store.audit('job', `picture: ${line}`), { other: otherBrowser(browser) }) : undefined,
    apps,
    appsLookOnly: appsMode === 'look',
    skills,
    // Sprint 5, milestone 4 (CR-11): a long result as a PDF, printed by the same browser under the same lock as a picture.
    pdf: extras.pdf && browser ? browserPrinter(browser) : undefined,
    traps,
    feed,
    poll: trapsOn,
    // The check of his own words is asked for beside every message of his, so a reminder does not wait for it (one more small model call per message).
    // AGENT_EARLY_CHECK=0 asks for it only when a reminder or memory change is on its way: fewer calls on his plan, a few seconds slower then.
    earlyCheck: process.env.AGENT_EARLY_CHECK?.trim() !== '0',
    // Sprint 4: a welcome after pairing, and one nudge the next day if he has not written.
    welcome: extras.welcome,
    // What of Sprints 4 and 5 is switched off changes nothing that was there before it.
    without: leftOut(extras),
    // Sprint 5, milestone 1: one line the next day about a question or card he left open, and his thumbs on such lines.
    leftOpen: extras.nudge,
    // Persistence: what a restart cuts off is carried on (src/work.ts).
    carryOn,
    // Sprint 5, milestone 2: "tell me when ..." watchers, each checked as often as it was set, and a heads-up when two events overlap.
    watchers,
    // Sprint 5, milestone 3: a mail that comes back undelivered gets one correction, by itself.
    receipts,
    // Sprint 6, milestone 2: errands, or why there are none.
    errands,
    errandsOff,
    // Sprint 6, milestone 3: saved logins (/logins, save_login, use_login in an errand).
    logins: logins ? { vault: logins.vault, ...(logins.page ? { page: logins.page } : {}) } : undefined,
    // Sprint 6, milestone 4: its own mail address (/errandmail, /connect errands, read_my_mail in an errand).
    errandMail,
  });
  working = () => app.workingOn;
  watch = new HostWatch(store, telegram, {
    timeZone: config.timeZone,
    authStatus: config.brain === 'plan' ? () => runAuthStatus(findClaude()) : undefined,
  });
  const deadman = new DeadMan(config.deadmanUrl);
  // Through the app's own way out, so a reminder that comes due while a job runs is known to sit below that job's status line.
  const dashboard = trapsOn ? new Dashboard(store, writer, config.timeZone, clock, { reader, google, traps, shown: shownSymbol, picture: browser ? browserRenderer(browser, warmBrowser, (line) => store.audit('job', `picture: ${line}`), { other: otherBrowser(browser) }) : undefined }) : undefined;
  app.dashboard = dashboard;
  const scheduler = new Scheduler(
    store,
    app.outbound,
    config.timeZone,
    clock,
    google,
    brief,
    { buttons: true, ...(carryOn ? { lateMs: 60_000 } : {}), poll: trapsOn, ...(traps ? { traps: new TrapWatch(store, traps, config.timeZone, shownSymbol, clock) } : {}), ...(dashboard ? { dashboard } : {}) },
    friend,
    watchers,
    receipts,
    errandMail,
  );

  if (!app.gate.isPaired('telegram')) {
    const code = app.gate.newPairingCode();
    console.log('\nNot paired yet. Open your bot in Telegram, send /start, then send this code:');
    console.log(`\n    ${code}\n`);
  } else {
    console.log('Paired. Listening for your messages.');
  }

  await app.start();
  if (plain) void tellOwner(TEXT.diskPlain).catch(() => undefined);
  // Only under the golden-chat player (tests/golden/play.ts): a small file in the trial's own data folder says whether
  // work is going on, so the player knows when a chat has come to rest. The live bot never writes it.
  if (process.env.AGENT_TELEGRAM_API?.trim()) {
    // Written again every few hundred ms with the time, so a bot too busy to write is never read as a bot at rest.
    setInterval(() => {
      try {
        writeFileSync(join(config.dataDir, 'trial-busy'), `${app.working ? 1 : 0} ${Date.now()}`);
      } catch {
        // the player then falls back to waiting for quiet
      }
    }, 300).unref();
  }
  scheduler.start();
  watch.start();
  deadman.start();
  console.log('Agent is running. Press Ctrl+C to stop.');

  // Claude Code is slow to start, so one process is kept ready for the next message.
  if (brain instanceof ClaudeCodeBrain) brain.warmUp();
  reactor?.warmUp();
  hands?.warmUp();
  warmBrowser?.warmUp();
  reader.warmUp();

  let stopping = false;
  const shutdown = () => {
    if (stopping) leave(); // a second Ctrl+C does not wait
    stopping = true;
    stopWarming();
    channels.stop(); // take no new messages, on Telegram or WhatsApp
    scheduler.stop();
    friend.stop(); // a check-in being written is not sent
    watchers?.stop(); // a watcher's check being made is given up; it runs again after the next start
    receipts?.stop(); // an inbox check being made is given up; it runs again after the next start
    errandMail?.stop(); // a look for new mail at its own address is given up; it runs again after the next start
    watch?.stop();
    deadman.stop();
    // S6-E8: an errand's runner and browser end now (the runner's process tree ended, the browser closed, their folders
    // removed) and the app waits for that before it leaves; after the restart one line says it was cut off.
    const errandDown = app.stopErrand().catch(() => undefined);
    // A message already taken from Telegram will not be sent again, so it is answered before leaving, within reason.
    const wait = new Promise((r) => setTimeout(r, 20_000));
    void Promise.race([Promise.all([app.idle(), errandDown]), wait]).finally(() => {
      // Work of his still running stays on record: the next start carries it on (src/work.ts).
      app.freeze();
      if (brain instanceof ClaudeCodeBrain) brain.close();
      reactor?.close();
      hands?.close();
      warmBrowser?.close();
      reader.close();
      apps?.close();
      // What was noted last is on disk before leaving. A file held longer than this is not waited for: Telegram hands the messages over again.
      void store.saved(15_000).finally(() => {
        store.close();
        // A process whose start was still under way would be left behind: wait, briefly, until all are gone.
        void allGone().finally(() => leave(true));
      });
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // One odd failure must not take the agent down. Only the kind of error is printed, never its text.
  process.on('unhandledRejection', (e) => console.error(`unexpected failure (${e instanceof Error ? e.name : 'error'}), carrying on`));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
