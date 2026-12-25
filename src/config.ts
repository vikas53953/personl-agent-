import { existsSync } from 'node:fs';
import { join } from 'node:path';

export interface Config {
  telegramToken: string;
  /** 'plan' = the owner's own Claude Code sign-in. 'api' = a Claude API key. */
  brain: 'plan' | 'api';
  model: string | undefined;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  dbPath: string;
  /** The owner's time zone, for reminders, quiet hours and the daily cap. */
  timeZone: string;
  /** A Google "Desktop app" OAuth client, for read-only mail and calendar. Without both, Google stays off. */
  googleClientId: string | undefined;
  googleClientSecret: string | undefined;
  /** AGENT_DATA_DIR: the database, the lock file and the WhatsApp session live here. */
  dataDir: string;
  /** AGENT_HOST_LABEL: the owner's own name for this machine, shown by /status. */
  hostLabel: string | undefined;
  /** AGENT_DEADMAN_URL: an https address pinged every 5 minutes. Off when empty. */
  deadmanUrl: string | undefined;
  /** WHATSAPP_ENABLED=1: load the WhatsApp library and run the adapter (S2 section W). Off otherwise. */
  whatsappEnabled: boolean;
  /** WHATSAPP_NUMBER: the spare number, as written in .env. Checked by /link whatsapp. */
  whatsappNumber: string | undefined;
}

export interface DataPaths {
  dataDir: string;
  dbPath: string;
  lockPath: string;
  whatsappDir: string;
}

/** Reads .env from the working folder, the one file read from there. Variables already set win. */
export function loadEnv(): void {
  if (existsSync('.env')) process.loadEnvFile('.env');
}

/**
 * Every path the agent writes, from AGENT_DATA_DIR (default ./data). AGENT_DB names the
 * database file only when AGENT_DATA_DIR is not set: a server's data folder always holds
 * its own database, even when an AGENT_DB line came along in a .env copied from the PC.
 */
export function dataPaths(env: NodeJS.ProcessEnv = process.env): DataPaths {
  const fromDir = env.AGENT_DATA_DIR?.trim();
  const dataDir = fromDir || './data';
  return {
    dataDir,
    dbPath: (fromDir ? undefined : env.AGENT_DB?.trim()) || join(dataDir, 'agent.sqlite'),
    lockPath: join(dataDir, 'agent.lock'),
    whatsappDir: join(dataDir, 'whatsapp'),
  };
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export function loadConfig(): Config {
  loadEnv();
  const telegramToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!telegramToken) {
    throw new Error('TELEGRAM_BOT_TOKEN is missing. Copy .env.example to .env and paste the token from @BotFather.');
  }
  const effort = (process.env.AGENT_EFFORT?.trim() || 'low') as Config['effort'];
  if (!EFFORTS.includes(effort)) throw new Error(`AGENT_EFFORT must be one of: ${EFFORTS.join(', ')}`);
  const brain = (process.env.AGENT_BRAIN?.trim() || 'plan') as Config['brain'];
  if (brain !== 'plan' && brain !== 'api') throw new Error('AGENT_BRAIN must be plan or api');
  return {
    telegramToken,
    brain,
    model: process.env.AGENT_MODEL?.trim() || undefined,
    effort,
    dbPath: dataPaths().dbPath,
    timeZone: checkZone(process.env.AGENT_TZ?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone),
    googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || undefined,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || undefined,
    dataDir: dataPaths().dataDir,
    hostLabel: hostLabel(process.env.AGENT_HOST_LABEL),
    deadmanUrl: deadmanUrl(process.env.AGENT_DEADMAN_URL),
    whatsappEnabled: process.env.WHATSAPP_ENABLED?.trim() === '1',
    whatsappNumber: process.env.WHATSAPP_NUMBER?.trim() || undefined,
  };
}

/** One short line of the owner's own words, nothing that could break the /status layout. */
export function hostLabel(raw: string | undefined): string | undefined {
  const label = raw?.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return label || undefined;
}

export function deadmanUrl(raw: string | undefined): string | undefined {
  const url = raw?.trim();
  if (!url) return undefined;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error('AGENT_DEADMAN_URL is not a web address. Leave it empty, or paste the https address from your check service.');
  }
  if (u.protocol !== 'https:') throw new Error('AGENT_DEADMAN_URL must start with https://');
  return url;
}

/**
 * Sprint 6, milestone 3 (S6-V2): AGENT_VAULT_PAGE, the https address where docs/vault/index.html is published (GitHub
 * Pages). Empty: the secure page is off and logins are typed at the PC. Anything but a plain https address is refused
 * (src/main.ts then leaves the page way off and says why; the bot still starts). A folder's address gets its "/".
 */
export function vaultPage(raw: string | undefined): string | undefined {
  const url = raw?.trim();
  if (!url) return undefined;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error('AGENT_VAULT_PAGE is not a web address. Leave it empty, or paste the https address of the published login page (see docs/SETUP-VAULT.md).');
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) throw new Error('AGENT_VAULT_PAGE must be a plain https address, with no ? or # part (see docs/SETUP-VAULT.md).');
  // The address of a folder ends with "/": GitHub Pages answers "/repo" with a redirect to "/repo/", which the request
  // need not survive. A path that names a file (index.html) is kept as it is.
  if (!u.pathname.endsWith('/') && !/\.html?$/i.test(u.pathname)) u.pathname = `${u.pathname}/`;
  return u.href;
}

function checkZone(tz: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    throw new Error(`AGENT_TZ is not a time zone name this computer knows: ${tz}. Example: Asia/Kolkata`);
  }
}
