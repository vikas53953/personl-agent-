import { existsSync, readdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';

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
  if (cached) return cached;
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    const exe = join(dir, 'claude.exe');
    if (existsSync(exe)) return (cached = exe);
  }
  for (const dir of dirs) {
    if (!existsSync(join(dir, 'claude.cmd'))) continue;
    const exe = findExe(join(dir, 'node_modules', '@anthropic-ai'), 4);
    if (exe) return (cached = exe);
  }
  return 'claude.exe';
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
    if (!e.isDirectory()) continue;
    const found = findExe(join(dir, e.name), depth - 1);
    if (found) return found;
  }
  return undefined;
}
