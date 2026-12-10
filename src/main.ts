import { loadConfig } from './config.js';
import { Store } from './store.js';
import { App } from './app.js';
import { ClaudeBrain } from './agent/brain.js';
import { TelegramAdapter } from './channels/telegram.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const store = new Store(config.dbPath);
  const telegram = new TelegramAdapter(config.telegramToken, (line) => console.error(line));
  const app = new App(store, new ClaudeBrain(config.model, config.effort), telegram);

  if (!app.gate.isPaired('telegram')) {
    const code = app.gate.newPairingCode();
    console.log('\nNot paired yet. Open your bot in Telegram, send /start, then send this code:');
    console.log(`\n    ${code}\n`);
  } else {
    console.log('Paired. Listening for your messages.');
  }

  await app.start();
  console.log('Agent is running. Press Ctrl+C to stop.');

  const shutdown = () => {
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
