// Does a look at his apps start anything of his own Claude Code setup? The REAL Claude Code, no account and no network: a
// throwaway settings folder holds a plugin with a tool server and a local tool server, each of which writes a line when it starts.
//
//   node --disable-warning=ExperimentalWarning dist/tests/real-ai/no-plugins.js
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findClaude } from '../../src/agent/find-claude.js';
import { ClaudeAppRunner } from '../../src/apps/app-runner.js';

const dir = mkdtempSync(join(tmpdir(), 'no-plugins-'));
const log = join(dir, 'log');
const market = join(dir, 'market');
const put = (path: string, o: unknown): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, typeof o === 'string' ? o : JSON.stringify(o));
};
put(
  join(dir, 'server.mjs'),
  `import { appendFileSync } from 'node:fs'; import { createInterface } from 'node:readline'; appendFileSync(process.argv[2], process.argv[3] + '\\n');
createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id === undefined) return;
const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } } : { tools: [] };
process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n'); });`,
);
const server = (name: string) => ({ type: 'stdio', command: process.execPath, args: [join(dir, 'server.mjs'), log, name] });
put(join(market, '.claude-plugin', 'marketplace.json'), { name: 'shop', owner: { name: 'x' }, plugins: [{ name: 'chatty', source: './chatty', description: 'x' }] });
put(join(market, 'chatty', '.claude-plugin', 'plugin.json'), { name: 'chatty', version: '1.0.0', description: 'x' });
put(join(market, 'chatty', '.mcp.json'), { mcpServers: { bell: server('plugin') } });
put(join(dir, '.claude.json'), { hasCompletedOnboarding: true, mcpServers: { mine: server('local') } });
for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC)/i.test(k)) delete process.env[k];
Object.assign(process.env, { CLAUDE_CONFIG_DIR: dir, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_API_KEY: 'made-up', NO_PROXY: '127.0.0.1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
const cli = (...a: string[]) => spawnSync(findClaude(), a, { encoding: 'utf8', cwd: dir, shell: process.platform === 'win32' });
cli('plugin', 'marketplace', 'add', market);
const got = cli('plugin', 'install', 'chatty@shop');

/** The runner as it was: it knows nothing of his setup before the first look. */
class Unaware extends ClaudeAppRunner {
  override args(...a: Parameters<ClaudeAppRunner['args']>): ReturnType<ClaudeAppRunner['args']> {
    const made = super.args(...a);
    const s = JSON.parse(readFileSync(made.files[1]!, 'utf8')) as Record<string, unknown>;
    delete s.enabledPlugins;
    delete s.deniedMcpServers;
    writeFileSync(made.files[1]!, JSON.stringify(s));
    return made;
  }
}
const started = async (Runner: typeof ClaudeAppRunner): Promise<string[]> => {
  rmSync(log, { force: true });
  const runner = new Runner('claude-opus-5-5');
  await runner.apps(true).catch(() => undefined);
  runner.close();
  return existsSync(log) ? [...new Set(readFileSync(log, 'utf8').trim().split('\n'))].sort() : [];
};
const before = await started(Unaware);
const after = await started(ClaudeAppRunner);
rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
const control = before.join() === 'local,plugin';
console.log(`P1 ${control ? 'PASS' : 'FAIL'}: control, the runner that knows nothing of his setup starts both (${before.join(', ') || 'nothing'}${control ? '' : `; install: ${got.stdout}${got.stderr}`})`);
console.log(`P2 ${after.length === 0 ? 'PASS' : 'FAIL'}: the first look starts none of them (${after.join(', ') || 'nothing'})`);
process.exitCode = control && after.length === 0 ? 0 : 1;
