import { basename, isAbsolute, join, relative, resolve } from 'node:path';

// The test bot's key, folder and settings (docs/test-bot/goal-and-done.md). Nothing in src/ knows this folder or the
// key file, so the live bot cannot read them.

export const KEY_FILE = 'jigri-test-bot.txt';
export const HOME_DIR = 'jigri-test-bot';

const KEY = /^\d{6,15}:[A-Za-z0-9_-]{30,64}$/;

/** The key out of the file he pasted it into: the key alone, or with a NAME= before it. No error ever holds the key. */
export function readKey(raw: string): string {
  // Notepad may save as UTF-8 with a mark in front.
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) throw new Error('The key file is empty. Paste the key from @BotFather into it and save.');
  if (lines.length > 1) throw new Error('The key file has more than one line. Keep only the key from @BotFather.');
  const key = lines[0]!.replace(/^TELEGRAM_BOT_TOKEN\s*=\s*/, '').replace(/^(["'])(.*)\1$/, '$2').trim();
  if (!KEY.test(key)) throw new Error('The key file does not hold a bot key. A key looks like numbers, a colon, then about 35 letters and signs. Copy it again from @BotFather.');
  return key;
}

/** The number in front of the colon names the bot. It stays the same when a key is made anew. */
export const botId = (key: string): string => key.split(':')[0]!;

/** Settings that point at the live bot's data, accounts or key, or that only the golden-chat player may set. */
const NEVER = /^(TELEGRAM_|GOOGLE_|WHATSAPP_|IMESSAGE_|AGENT_DATA_DIR$|AGENT_DB$|AGENT_DEADMAN_URL$|AGENT_VAULT_PAGE$|AGENT_LOGINS$|AGENT_ERRAND_MAIL$|AGENT_TRIAL_|AGENT_TELEGRAM_API$)/i;

/**
 * What the test bot is started with: the live bot's own settings (model, feel, voice), without anything that leads to
 * the live bot. A setting given in the shell wins over the file, as it does for the live bot.
 */
export function testEnv(shell: NodeJS.ProcessEnv, liveFile: NodeJS.ProcessEnv, own: { key: string; api: string; data: string }): NodeJS.ProcessEnv {
  const live = [shell.TELEGRAM_BOT_TOKEN, liveFile.TELEGRAM_BOT_TOKEN].map((k) => k?.trim()).filter((k): k is string => Boolean(k));
  if (live.length === 0) throw new Error("The live bot's settings (.env) are not here, so the test key cannot be told apart from the live one. Run this from the folder that holds .env.");
  if (live.some((k) => botId(k) === botId(own.key))) throw new Error("This is the live Jigri's key. The test bot needs its own: make a second bot with /newbot in @BotFather.");
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of [...Object.entries(liveFile), ...Object.entries(shell)]) if (!NEVER.test(k)) env[k] = v;
  // His connected apps are the real ones: looked at only, as by default, unless the run itself asks for the cards.
  if (env.AGENT_APPS?.trim() === '1' && shell.AGENT_APPS?.trim() !== '1') env.AGENT_APPS = 'look';
  return { ...env, TELEGRAM_BOT_TOKEN: own.key, AGENT_TELEGRAM_API: own.api, AGENT_DATA_DIR: own.data, AGENT_HOST_LABEL: 'Jigri test bot' };
}

/** The test bot's data folder, refused when it is, holds or lies in a folder of the live bot. */
export function dataDir(home: string, liveDirs: string[]): string {
  if (basename(home) !== HOME_DIR) throw new Error(`The test bot's folder must be named ${HOME_DIR}.`);
  const data = resolve(home, 'data');
  const inside = (a: string, b: string): boolean => {
    const r = relative(resolve(a), b);
    return r === '' || (!r.startsWith('..') && !isAbsolute(r));
  };
  for (const d of liveDirs) if (inside(d, data) || inside(data, resolve(d))) throw new Error("The test bot's folder may not be inside the live bot's folder.");
  return data;
}

export const dbFile = (data: string): string => join(data, 'agent.sqlite');
