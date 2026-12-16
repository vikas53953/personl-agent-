import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findClaude } from '../agent/find-claude.js';
import { ClaudeProc, STREAM_ARGS, resultOf } from '../agent/claude-proc.js';
import { HandsHost, type HostCall } from '../agent/hands-host.js';
import { removeDir } from '../temp-sweep.js';
import { ERRAND_SERVER, errandTools } from './runner-tools.js';
import { RUNNER_PROMPT, runnerInput } from './runner-prompt.js';

/**
 * Sprint 6, milestone 2 (S6-E4): the runner, a second Claude process that operates the errand's browser.
 *
 * Started as the brain's processes are (src/agent/agent-brain.ts): his own Claude Code, none of its own tools
 * (`--tools ""`), no saved session, his personal instructions file off (CLAUDE_CODE_DISABLE_CLAUDE_MDS, through
 * ClaudeProc), only the project's settings, no slash commands. Its one tool server is the brain's own
 * (hands-mcp.ts) told to serve the errand tools, over its own private folder with a token only this process
 * knows (hands-host.ts): no port.
 *
 * Law 4 (rule of two): the process is given the task and the fixed prompt, and nothing else. Not his chat, his
 * memory, his mail, his calendar, the brain's context or any other tool.
 */

/** How long one tool call may wait inside the app: a card waits 10 minutes for his tap, a hand-over 5. */
export const RUNNER_CALL_MS = 11 * 60_000;
/** Claude Code's own wait for an MCP tool call, set above the app's so the app's answer always comes first. */
const MCP_TOOL_TIMEOUT_MS = 12 * 60_000;
/** A hard cap on the model's turns, so a runner that only looks cannot go on for ever (the app also counts its calls). */
export const RUNNER_MAX_TURNS = 160;

/** What runs one errand's runner. Tests give a scripted one. */
export interface RunnerLike {
  /** Resolves with the runner's closing text when its process ends; rejects when it fails or is stopped. */
  run(task: string, site: string | undefined, call: HostCall, signal: AbortSignal, timeoutMs: number): Promise<string>;
}

export class ErrandRunner implements RunnerLike {
  constructor(
    private model: string | undefined,
    private effort: string = 'low',
    private bin: string = findClaude(),
    /** The tool server file. Tests point it elsewhere. */
    private serverFile: string = fileURLToPath(new URL('../agent/hands-mcp.js', import.meta.url)),
    /** Arguments put before the runner's own. Tests run a script in place of Claude Code with it. */
    private pre: string[] = [],
  ) {}

  /** The arguments the runner is started with, given its settings file. The same for every errand. */
  args(config: string): string[] {
    const a = [
      '-p',
      // None of Claude Code's own tools: no shell, no files, no web fetch.
      '--tools', '',
      '--mcp-config', config,
      '--strict-mcp-config',
      '--allowedTools', ...errandTools().map((t) => `mcp__${ERRAND_SERVER}__${t.name}`),
      '--setting-sources', 'project',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--permission-prompts', 'none',
      '--max-turns', String(RUNNER_MAX_TURNS),
      '--effort', this.effort,
      '--system-prompt', RUNNER_PROMPT,
      ...STREAM_ARGS,
    ];
    if (this.model) a.push('--model', this.model);
    return a;
  }

  async run(task: string, site: string | undefined, call: HostCall, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const cwd = mkdtempSync(join(tmpdir(), 'agent-errand-'));
    const host = new HandsHost();
    const token = randomBytes(24).toString('hex');
    const config = join(cwd, 'errand.json');
    const server = { command: process.execPath, args: [this.serverFile], env: { HANDS_DIR: host.dir, HANDS_TOKEN: token, HANDS_TOOLS: 'errand', HANDS_CALL_MS: String(RUNNER_CALL_MS) } };
    writeFileSync(config, JSON.stringify({ mcpServers: { [ERRAND_SERVER]: server } }), { mode: 0o600 });
    const proc = new ClaudeProc(this.bin, () => ({ args: [...this.pre, ...this.args(config)], tag: token, ended: () => rmSync(config, { force: true }) }), cwd, 'the errand runner', false, { MCP_TOOL_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS) });
    try {
      const out = await proc.run(runnerInput(task, site), signal, timeoutMs, [], undefined, (tag) => host.begin(call, tag));
      const parsed = resultOf(out);
      if (!parsed || parsed.is_error) throw new Error('the errand runner failed'); // never its text in a log
      return (parsed.result ?? '').trim();
    } finally {
      host.stop();
      proc.close();
      removeDir(cwd);
    }
  }
}
