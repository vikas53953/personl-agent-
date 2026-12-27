import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findClaude } from '../agent/find-claude.js';
import { ClaudeProc, resultOf, whyFailed, type Spawn } from '../agent/claude-proc.js';
import { cliArgs, sdkOn, sdkSpawn, type ClaudeOptions } from '../agent/claude-options.js';
import { runError } from '../plan-limit.js';
import { HandsHost, type HostCall } from '../agent/hands-host.js';
import { removeDir, workDir } from '../temp-sweep.js';
import { ERRAND_SERVER, errandTools } from './runner-tools.js';
import { runnerInput, runnerPrompt } from './runner-prompt.js';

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

/**
 * The environment of the runner and its tool server (law 4, A11): a short allow-list, never the app's whole one. What
 * Claude Code needs to find itself, sign in with his subscription and run on Windows and Linux: the path, his home and
 * profile folders, the temp and system folders, the locale, the proxy and certificate settings, and Claude Code's own
 * settings (CLAUDE_*, ANTHROPIC_*). Never the chat app's token, the Google client, another service's key or anything
 * else of the app's. Names are matched without case (Windows spells them either way).
 */
const RUNNER_ENV = new Set(
  [
    'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ALLUSERSPROFILE',
    'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432',
    'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PUBLIC', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS',
    'TEMP', 'TMP', 'TMPDIR', 'USER', 'USERNAME', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TZ', 'TERM',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_USE_ENV_PROXY',
  ].map((k) => k.toUpperCase()),
);
const RUNNER_ENV_PREFIX = /^(CLAUDE_|ANTHROPIC_|LC_)/i;

/** The runner's environment from `base` (the app's): only the allow-listed names. */
export function runnerEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (RUNNER_ENV.has(k.toUpperCase()) || RUNNER_ENV_PREFIX.test(k)) out[k] = v;
  }
  return out;
}

/** What runs one errand's runner. Tests give a scripted one. */
export interface RunnerLike {
  /** Resolves with the runner's closing text when its process ends; rejects when it fails or is stopped. */
  run(task: string, site: string | undefined, call: HostCall, signal: AbortSignal, timeoutMs: number, more?: RunnerMore): Promise<string>;
}

/**
 * Milestone 4 (S6-A2): what else the runner is given. `mail`: the errand's mail address, read by the app, in its one
 * message. `mailTools`: its own mail address is on in this setup, so read_my_mail is among its tools and its prompt
 * says how to use it; off, the tools and the prompt are exactly as before that feature.
 */
export interface RunnerMore {
  mail?: string;
  mailTools?: boolean;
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
    /** His time zone: the runner is told today's date in it. */
    private tz: string = Intl.DateTimeFormat().resolvedOptions().timeZone,
    private now: () => Date = () => new Date(),
  ) {}

  /** The one message the runner is sent for this task. */
  input(task: string, site: string | undefined, mail?: string): string {
    return runnerInput(task, site, { now: this.now(), tz: this.tz }, mail);
  }

  /** The arguments the runner is started with, given its settings file. The same for every errand. */
  args(config: string, mail = false): string[] {
    return cliArgs(this.limits(mail), { mcpConfig: config });
  }

  private limits(mail: boolean): ClaudeOptions {
    return {
      // None of Claude Code's own tools: no shell, no files, no web fetch.
      tools: [],
      allowedTools: errandTools({ mail }).map((t) => `mcp__${ERRAND_SERVER}__${t.name}`),
      strictMcpConfig: true,
      settingSources: ['project'],
      permissionPrompts: 'none',
      maxTurns: RUNNER_MAX_TURNS,
      effort: this.effort,
      systemPrompt: runnerPrompt(mail),
      model: this.model,
    };
  }

  async run(task: string, site: string | undefined, call: HostCall, signal: AbortSignal, timeoutMs: number, more: RunnerMore = {}): Promise<string> {
    const cwd = workDir('agent-errand-');
    const host = new HandsHost();
    const token = randomBytes(24).toString('hex');
    const mail = more.mailTools === true;
    const start = (): Spawn => {
      if (sdkOn()) return sdkSpawn(this.bin, this.limits(mail), { tag: token, server: { name: ERRAND_SERVER, tools: errandTools({ mail }), forward: (name, args) => host.callFrom(token, name, args), callMs: RUNNER_CALL_MS } });
      const config = join(cwd, 'errand.json');
      const server = { command: process.execPath, args: [this.serverFile], env: { HANDS_DIR: host.dir, HANDS_TOKEN: token, HANDS_TOOLS: mail ? 'errand-mail' : 'errand', HANDS_CALL_MS: String(RUNNER_CALL_MS) } };
      writeFileSync(config, JSON.stringify({ mcpServers: { [ERRAND_SERVER]: server } }), { mode: 0o600 });
      return { args: [...this.pre, ...this.args(config, mail)], tag: token, ended: () => rmSync(config, { force: true }) };
    };
    const proc = new ClaudeProc(this.bin, start, cwd, 'the errand runner', false, 1, { MCP_TOOL_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS) }, () => runnerEnv());
    try {
      const out = await proc.run(this.input(task, site, more.mail), signal, timeoutMs, [], undefined, (tag) => host.begin(call, tag));
      const parsed = resultOf(out);
      if (!parsed) throw new Error('the errand runner failed');
      if (parsed.is_error) throw runError(`the errand runner failed${whyFailed(parsed)}`, parsed, out); // never its text in a log
      return (parsed.result ?? '').trim();
    } finally {
      host.stop();
      proc.close();
      removeDir(cwd);
    }
  }
}
