import { existsSync } from 'node:fs';

export interface Config {
  telegramToken: string;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  dbPath: string;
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
  return {
    telegramToken,
    model: process.env.AGENT_MODEL?.trim() || 'claude-opus-5-5',
    effort,
    dbPath: process.env.AGENT_DB?.trim() || './data/agent.sqlite',
  };
}
