import { loadConfig } from './config.js';
import { Store } from './store.js';
import { App } from './app.js';
import { ClaudeBrain } from './agent/brain.js';
import { ClaudeCodeBrain } from './agent/claude-code-brain.js';
import { ClaudeCodeReader } from './agent/reader.js';
import { Scheduler } from './scheduler.js';
import { TelegramAdapter } from './channels/telegram.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const store = new Store(config.dbPath);
  const telegram = new TelegramAdapter(config.telegramToken, (line) => console.error(line));
  const brain =
    config.brain === 'api'
      ? new ClaudeBrain(config.model, config.effort)
      : new ClaudeCodeBrain(config.model, config.effort);
  const app = new App(store, brain, telegram, () => new Date(), {
    timeZone: config.timeZone,
    // Web search runs through the owner's Claude Code. With the API brain it is off for now.
    reader: config.brain === 'plan' ? new ClaudeCodeReader(config.model) : undefined,
  });
  const scheduler = new Scheduler(store, telegram, config.timeZone);

  if (!app.gate.isPaired('telegram')) {
    const code = app.gate.newPairingCode();
    console.log('\nNot paired yet. Open your bot in Telegram, send /start, then send this code:');
    console.log(`\n    ${code}\n`);
  } else {
    console.log('Paired. Listening for your messages.');
  }

  await app.start();
  scheduler.start();
  console.log('Agent is running. Press Ctrl+C to stop.');

  const shutdown = () => {
    scheduler.stop();
    telegram.stop();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
