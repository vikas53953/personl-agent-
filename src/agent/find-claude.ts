import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { delimiter, join, normalize } from 'node:path';

let cached: string | undefined;

/**
 * Where Claude Code is on this computer. CLAUDE_BIN wins. On Windows an npm
 * install puts only a "claude.cmd" launcher on the PATH, and a .cmd file
 * cannot be started without a shell, which this program never uses. So the
 * real claude.exe is looked up inside the npm package next to that launcher.
 */
export function findClaude(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string {
  if (env.CLAUDE_BIN) return env.CLAUDE_BIN;
  if (platform !== 'win32') return 'claude';
  // Remember the answer only for the real environment, never for one passed in.
  const remember = env === process.env;
  if (remember && cached) return cached;
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    const exe = join(dir, 'claude.exe');
    if (existsSync(exe)) return keep(exe, remember);
  }
  for (const dir of dirs) {
    if (!existsSync(join(dir, 'claude.cmd'))) continue;
    // First choice: the program the launcher itself names. That is the installed version.
    const named = fromLauncher(dir);
    if (named) return keep(named, remember);
    const exe = findExe(join(dir, 'node_modules', '@anthropic-ai'), 4);
    if (exe) return keep(exe, remember);
  }
  return 'claude.exe';
}

function keep(path: string, remember: boolean): string {
  if (remember) cached = path;
  return path;
}

/** Reads claude.cmd and returns the claude.exe it starts, if it names one that exists. */
function fromLauncher(dir: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(join(dir, 'claude.cmd'), 'utf8');
  } catch {
    return undefined;
  }
  for (const m of text.matchAll(/%(?:~dp0|dp0%)[\\/]?([^"\r\n%]*?claude\.exe)/gi)) {
    const exe = normalize(join(dir, m[1] ?? ''));
    if (existsSync(exe)) return exe;
  }
  return undefined;
}

function findExe(dir: string, depth: number): string | undefined {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const hit = entries.find((e) => e.isFile() && e.name.toLowerCase() === 'claude.exe');
  if (hit) return join(dir, hit.name);
  if (depth === 0) return undefined;
  for (const e of entries) {
    // A folder whose name starts with a dot is a leftover from an npm update: an old copy. Seen on the owner's PC.
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const found = findExe(join(dir, e.name), depth - 1);
    if (found) return found;
  }
  return undefined;
}
