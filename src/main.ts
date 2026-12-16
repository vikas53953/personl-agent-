import { dataPaths, loadConfig, loadEnv, vaultPage } from './config.js';
import { Vault } from './vault.js';
import { Store } from './store.js';
import { App } from './app.js';
import { FEEL_ON } from './feel.js';
import { ClaudeBrain } from './agent/brain.js';
import { ClaudeCodeBrain } from './agent/claude-code-brain.js';
import { ClaudeCodeReader } from './agent/reader.js';
import { ClaudeCodeReactor } from './agent/reactor.js';
import { Scheduler } from './scheduler.js';
import { TelegramAdapter } from './channels/telegram.js';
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
import { sweepTemp } from './temp-sweep.js';
import { AgentBrain } from './agent/agent-brain.js';
import { browserRenderer, findBrowser } from './picture.js';
import { browserPrinter } from './pdf.js';
import { join } from 'node:path';
import { errandBrowser } from './errand/errand.js';
import { ErrandRunner } from './errand/runner.js';

async function main(): Promise<void> {
  const upSince = new Date();
  loadEnv(); // AGENT_DATA_DIR may be set in .env
  const lock = takeLock(dataPaths().lockPath);
  if (!lock.ok) {
    console.error(`Another copy of the agent is already running (process ${lock.pid}). Not starting a second one.`);
    process.exit(1);
  }
  process.on('exit', lock.release);
  const config = loadConfig();
  const store = new Store(config.dbPath);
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
    // Sprint 5 (S5-F5): his reactions reach the app, so a thumbs-down on a line sent on its own means fewer of that kind.
    { reactions: true },
  );
  const brain =
    config.brain === 'api'
      ? new ClaudeBrain(config.model, config.effort)
      : new ClaudeCodeBrain(config.model, config.effort, undefined, true);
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
  // Normal chat runs at AGENT_EFFORT; when the brain asks for more thinking time (a picture, research, a plan) that message runs at AGENT_EFFORT_DEEP.
  const deepEffort = process.env.AGENT_EFFORT_DEEP?.trim() || 'high';
  // Sprint 6, milestone 4: its own mail address (below) is on with Google unless AGENT_ERRAND_MAIL=0; the brain's read_mail then has its box.
  const errandMailOn = Boolean(google) && process.env.AGENT_ERRAND_MAIL?.trim() !== '0';
  const hands = config.brain === 'plan' && process.env.AGENT_HANDS?.trim() !== '0' ? new AgentBrain(config.model, config.effort, undefined, true, undefined, deepEffort, undefined, undefined, errandMailOn) : undefined;
  if (hands) await hands.start();
  // M9 (his choice, 15 Dec): what Jigri writes on its own (the check-in, the morning brief) comes from the same brain, with its tools off.
  const writer = hands ?? brain;
  const reader = new ClaudeCodeReader(config.model, undefined, config.brain === 'plan', config.timeZone);
  // The model-written brief reads mail, calendar and the web, so it is on only with the plan
  // brain too. With the API brain the brief stays plain code: reminders and counts.
  const brief =
    config.brain === 'plan'
      ? new BriefWriter(store, writer, config.timeZone, () => new Date(), { reader, google })
      : undefined;
  // M5: follow-ups, the daily check-in and open loops. The app and the scheduler share the one object.
  // The emoji on his message at arrival is picked by a small fast model on his own Claude Code. With the API brain it is a plain "seen".
  // With one reaction per message (FEEL_ON.oneReaction) there is no second model to ask, so none is started.
  const reactor = config.brain === 'plan' && !FEEL_ON.oneReaction ? new ClaudeCodeReactor(process.env.AGENT_REACT_MODEL?.trim() || 'haiku', undefined, true) : undefined;
  const friend = new Friend(store, config.timeZone, () => new Date(), writer);
  // Sprint 5, milestone 2 (CR-9): watchers and calendar clash flags. Only with the plan brain, like web search and
  // Google: its checks read the web and his mail, and the judge of what came back is the brain with its tools off.
  // The app and the scheduler share the one object. AGENT_WATCHERS=0 in .env leaves them out.
  const watchers = config.brain === 'plan' && process.env.AGENT_WATCHERS?.trim() !== '0' ? new Watchers(store, config.timeZone, () => new Date(), writer, { reader, google }) : undefined;
  // Sprint 5, milestone 3 (CR-10, S5-R2): after a mail he approved went out, his inbox is looked at five times in the next day
  // for Gmail's own failure notice in the mail's thread, read only, and a correction in fixed words goes out once per address. Needs Google, so only with the plan
  // brain. The app and the scheduler share the one object. AGENT_RECEIPTS=0 in .env leaves the checks out.
  const receipts = google && process.env.AGENT_RECEIPTS?.trim() !== '0' ? new Receipts(store, config.timeZone, () => new Date(), google) : undefined;
  // Switched off (or no Google): mails left waiting by an earlier start are forgotten, so their addresses do not stay.
  if (!receipts) forgetReceipts(store);
  // Working folders left in the temp folder by earlier starts are cleared, a little after start so it never slows the first message.
  setTimeout(() => {
    const n = sweepTemp();
    if (n > 0) store.audit('job', `temp: ${n} old working folder(s) removed`);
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
  const errandsOff = errands ? undefined : !errandsSwitch ? 'errands are switched off in this setup' : !browser ? 'no browser was found on the PC' : 'errands need the brain with tools';
  // Sprint 6, milestone 3 (CR-13): saved logins. The vault's key file is made only when the first login is saved.
  // AGENT_VAULT_PAGE is the published secure page (docs/SETUP-VAULT.md); without it logins are typed at the PC
  // with npm run agent:login. AGENT_LOGINS=0 in .env leaves them out.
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
  const errandBox = google && process.env.AGENT_ERRAND_MAIL?.trim() !== '0' ? new GoogleAuth(store, config.googleClientId, config.googleClientSecret, undefined, undefined, { prefix: 'errandbox', read: ERRAND_SCOPES, markEnd: true }) : undefined;
  const errandMail = errandBox ? new ErrandMail(store, google, errandBox, config.timeZone) : undefined;
  const logins = process.env.AGENT_LOGINS?.trim() !== '0' ? { vault: new Vault(store, join(config.dataDir, 'vault.key')), page } : undefined;
  const app = new App(store, brain, channels, () => new Date(), {
    timeZone: config.timeZone,
    // Web search runs through the owner's Claude Code. With the API brain it is off for now.
    reader: config.brain === 'plan' ? reader : undefined,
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
    feel: FEEL_ON,
    reactor,
    friend,
    hands,
    picture: browser ? browserRenderer(browser) : undefined,
    // Sprint 5, milestone 4 (CR-11): a long result as a PDF, printed by the same browser under the same lock as a picture.
    pdf: browser ? browserPrinter(browser) : undefined,
    // The check of his own words is asked for beside every message of his, so a reminder does not wait for it (one more small model call per message).
    // AGENT_EARLY_CHECK=0 asks for it only when a reminder or memory change is on its way: fewer calls on his plan, a few seconds slower then.
    earlyCheck: process.env.AGENT_EARLY_CHECK?.trim() !== '0',
    // Sprint 4: a welcome after pairing, and one nudge the next day if he has not written.
    welcome: true,
    // Sprint 5, milestone 1: one line the next day about a question or card he left open, and his thumbs on such lines.
    leftOpen: true,
    // Sprint 5, milestone 2: "tell me when ..." watchers, checked every few hours, and a heads-up when two events overlap.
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
  watch = new HostWatch(store, telegram, {
    timeZone: config.timeZone,
    authStatus: config.brain === 'plan' ? () => runAuthStatus(findClaude()) : undefined,
  });
  const deadman = new DeadMan(config.deadmanUrl);
  // Through the app's own way out, so a reminder that comes due while a job runs is known to sit below that job's status line.
  const scheduler = new Scheduler(store, app.outbound, config.timeZone, () => new Date(), google, brief, { buttons: true }, friend, watchers, receipts, errandMail);

  if (!app.gate.isPaired('telegram')) {
    const code = app.gate.newPairingCode();
    console.log('\nNot paired yet. Open your bot in Telegram, send /start, then send this code:');
    console.log(`\n    ${code}\n`);
  } else {
    console.log('Paired. Listening for your messages.');
  }

  await app.start();
  scheduler.start();
  watch.start();
  deadman.start();
  console.log('Agent is running. Press Ctrl+C to stop.');

  // Claude Code is slow to start, so one process is kept ready for the next message.
  if (brain instanceof ClaudeCodeBrain) brain.warmUp();
  reactor?.warmUp();
  hands?.warmUp();
  reader.warmUp();

  let stopping = false;
  const shutdown = () => {
    if (stopping) process.exit(0); // a second Ctrl+C does not wait
    stopping = true;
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
      if (brain instanceof ClaudeCodeBrain) brain.close();
      reactor?.close();
      hands?.close();
      reader.close();
      store.close();
      process.exit(0);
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
