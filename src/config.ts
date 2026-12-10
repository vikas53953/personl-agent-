import { existsSync } from 'node:fs';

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
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export function loadConfig(): Config {
  if (existsSync('.env')) process.loadEnvFile('.env');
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
    dbPath: process.env.AGENT_DB?.trim() || './data/agent.sqlite',
    timeZone: checkZone(process.env.AGENT_TZ?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone),
    googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || undefined,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || undefined,
  };
}

function checkZone(tz: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    throw new Error(`AGENT_TZ is not a time zone name this computer knows: ${tz}. Example: Asia/Kolkata`);
  }
}
