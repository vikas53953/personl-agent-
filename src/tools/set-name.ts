import { loadEnv } from '../config.js';

/**
 * Sets the name Telegram shows at the top of the chat with the bot (Bot API: setMyName).
 *
 *   npm run agent:name            sets "Jigri"
 *   npm run agent:name -- Dost    sets another name
 *
 * Reads only TELEGRAM_BOT_TOKEN from .env and prints nothing but the outcome. The @username
 * of the bot does not change. Telegram allows only a few name changes a day; if it refuses,
 * the same can be done by hand in @BotFather with /setname.
 */
const API = 'https://api.telegram.org';
export const DEFAULT_NAME = 'Jigri';

/** 1 to 64 characters, single spaces, no control characters. Undefined when it is not a usable name. */
export function botName(raw: string | undefined): string | undefined {
  const name = (raw ?? DEFAULT_NAME).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return name.length >= 1 && [...name].length <= 64 ? name : undefined;
}

interface TgReply {
  ok: boolean;
  description?: string;
  result?: unknown;
}

async function call(token: string, method: string, body: unknown): Promise<TgReply> {
  try {
    const res = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const json: unknown = await res.json();
    return json && typeof json === 'object' ? (json as TgReply) : { ok: false, description: 'unexpected answer from Telegram' };
  } catch {
    // The token is part of the address, so the error itself is never printed.
    return { ok: false, description: 'could not reach Telegram' };
  }
}

async function main(): Promise<number> {
  loadEnv();
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    console.error('TELEGRAM_BOT_TOKEN is missing in .env.');
    return 1;
  }
  const name = botName(process.argv.slice(2).join(' ') || undefined);
  if (!name) {
    console.error('Give a name of 1 to 64 characters.');
    return 1;
  }
  const now = await call(token, 'getMyName', {});
  const current = now.ok ? (now.result as { name?: unknown } | undefined)?.name : undefined;
  if (current === name) {
    console.log(`The bot is already called "${name}". Nothing changed.`);
    return 0;
  }
  const set = await call(token, 'setMyName', { name });
  if (!set.ok) {
    console.error(`Telegram did not change the name: ${set.description ?? 'no reason given'}. By hand: @BotFather, /setname.`);
    return 1;
  }
  console.log(`The bot is now called "${name}". Close and reopen the chat to see it.`);
  return 0;
}

// Only when run as a program, never when a test imports botName.
if (process.argv[1]?.replace(/\\/g, '/').endsWith('/tools/set-name.js')) {
  process.exitCode = await main();
}
