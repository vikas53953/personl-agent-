import { join } from 'node:path';
import { dataPaths, loadEnv } from '../config.js';
import { Store } from '../store.js';
import { Vault, VaultError } from '../vault.js';
import { siteName } from '../errand/site.js';

/**
 * Sprint 6, milestone 3 (S6-V3): saved logins typed at the PC, with no page published.
 *
 *   npm run agent:login -- add irctc.co.in    asks for the user name and the password (the password is not shown)
 *   npm run agent:login -- list               the saved sites and user names, numbered; never a password
 *   npm run agent:login -- remove 2           removes one (by its number, or by its site)
 *
 * Works while the bot runs: both use the same database file (SQLite waits for the other writer) and the same key
 * file. Never prints a password; its errors are fixed words.
 */

export interface Io {
  input: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (on: boolean) => unknown };
  output: NodeJS.WritableStream;
}

/**
 * Reads lines one by one from the console (or piped input), keeping what came beyond the line asked for.
 * `hidden`: nothing typed is echoed (the console in raw mode; piped input is never echoed anyway).
 * A line is undefined on Ctrl+C or at the end of the input.
 */
export function lineReader(io: Io): (prompt: string, hidden: boolean) => Promise<string | undefined> {
  let rest = '';
  let ended = false;
  return (prompt, hidden) =>
    new Promise((resolve) => {
      io.output.write(prompt);
      const raw = hidden && io.input.isTTY === true && typeof io.input.setRawMode === 'function';
      if (raw) io.input.setRawMode!(true);
      let line = '';
      const done = (v: string | undefined) => {
        io.input.removeListener('data', onData);
        io.input.removeListener('end', onEnd);
        if (raw) io.input.setRawMode!(false);
        io.input.pause();
        if (hidden) io.output.write('\n');
        resolve(v);
      };
      const take = (text: string): boolean => {
        const chars = [...text];
        for (let i = 0; i < chars.length; i++) {
          const ch = chars[i]!;
          if (ch === '\u0003') {
            rest = '';
            done(undefined);
            return true;
          }
          if (ch === '\r' || ch === '\n') {
            if (ch === '\r' && chars[i + 1] === '\n') i++;
            rest = chars.slice(i + 1).join('');
            done(line);
            return true;
          }
          if (ch === '\u007f' || ch === '\b') line = [...line].slice(0, -1).join('');
          else line += ch;
        }
        return false;
      };
      const onData = (chunk: Buffer | string) => void take(String(chunk));
      const onEnd = () => {
        ended = true;
        done(line.length ? line : undefined);
      };
      const before = rest;
      rest = '';
      if (take(before)) return;
      if (ended) return done(line.length ? line : undefined);
      io.input.on('data', onData);
      io.input.on('end', onEnd);
      io.input.resume();
    });
}

const USAGE = ['Saved logins, typed at this PC:', '  npm run agent:login -- add irctc.co.in', '  npm run agent:login -- list', '  npm run agent:login -- remove 2'].join('\n');

/** Runs one command. Returns the exit code. */
export async function run(args: string[], vault: Vault, io: Io): Promise<number> {
  const say = (t: string) => io.output.write(`${t}\n`);
  const [cmd = '', ...rest] = args;
  if (cmd === 'list') {
    const all = vault.list();
    if (!all.length) say('No logins are saved.');
    for (const l of all) say(`${l.n}. ${l.site}, user ${l.user}`);
    return 0;
  }
  if (cmd === 'remove') {
    const key = rest.join(' ').trim();
    const n = Number(key);
    const entry = Number.isInteger(n) && n > 0 ? vault.list()[n - 1] : vault.list().find((l) => l.site === siteName(key));
    if (!entry) {
      say('There is no saved login with that number or site. See: npm run agent:login -- list');
      return 1;
    }
    vault.remove(entry.site);
    say(`Removed the saved login for ${entry.site}.`);
    return 0;
  }
  if (cmd === 'add') {
    const site = siteName(rest.join(' ').trim());
    if (!site) {
      say('Give the site as in its address, for example: npm run agent:login -- add irctc.co.in');
      return 1;
    }
    say(`Login for ${site}. The password is not shown while you type.`);
    const readLine = lineReader(io);
    const user = await readLine('User name or email: ', false);
    if (user === undefined || !user.trim()) {
      say('Nothing was saved.');
      return 1;
    }
    const pass = await readLine('Password: ', true);
    if (pass === undefined || !pass) {
      say('Nothing was saved.');
      return 1;
    }
    const again = await readLine('The password again: ', true);
    if (again !== pass) {
      say('The two passwords differ. Nothing was saved.');
      return 1;
    }
    try {
      const name = await vault.save(site, user.trim(), pass);
      say(`Saved the login for ${name}. Jigri can use it on that site. It cannot show it to you or to anyone.`);
      return 0;
    } catch (e) {
      say(`Nothing was saved: ${e instanceof VaultError ? e.message : 'the login could not be kept'}.`);
      return 1;
    }
  }
  say(USAGE);
  return cmd ? 1 : 0;
}

// Only when run as a program, never when a test imports it.
if (process.argv[1]?.replace(/\\/g, '/').endsWith('/tools/login.js')) {
  loadEnv();
  const paths = dataPaths();
  const store = new Store(paths.dbPath);
  try {
    process.exitCode = await run(process.argv.slice(2), new Vault(store, join(paths.dataDir, 'vault.key')), { input: process.stdin, output: process.stdout });
  } finally {
    store.close();
  }
}
