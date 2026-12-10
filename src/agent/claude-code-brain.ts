import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Brain, BrainOptions, BrainReply, ChatTurn } from '../types.js';
import { SYSTEM_PROMPT } from './prompt.js';

const TIMEOUT_MS = 90_000;

interface CliResult {
  is_error?: boolean;
  total_cost_usd?: number;
  result?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
  modelUsage?: Record<string, unknown>;
}

/**
 * Uses the owner's own Claude Code, signed in with his Claude plan, as the
 * brain. Each reply is one headless `claude -p` run with every tool switched
 * off, no MCP servers, no saved session, in an empty folder. Claude Code keeps
 * the login; this program never sees a credential.
 */
export class ClaudeCodeBrain implements Brain {
  private cwd = mkdtempSync(join(tmpdir(), 'agent-brain-'));

  constructor(
    private model: string | undefined,
    private effort: string = 'low',
    private bin: string = process.env.CLAUDE_BIN || (process.platform === 'win32' ? 'claude.exe' : 'claude'),
  ) {}

  args(): string[] {
    const a = [
      '-p',
      '--tools', '',
      '--disallowedTools', 'mcp__*',
      '--strict-mcp-config',
      // Only settings from the empty working folder: the owner's own plugins and hooks stay out.
      '--setting-sources', 'project',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--permission-prompts', 'none',
      '--max-turns', '1',
      '--effort', this.effort,
      '--system-prompt', SYSTEM_PROMPT,
      '--output-format', 'json',
    ];
    if (this.model) a.push('--model', this.model);
    return a;
  }

  async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    const out = await this.run(renderConversation(history, opts.note), opts);
    let parsed: CliResult;
    try {
      parsed = JSON.parse(out) as CliResult;
    } catch {
      throw new Error('claude -p returned something that is not JSON');
    }
    const text = (parsed.result ?? '').trim();
    if (parsed.is_error || !text) throw new Error(text ? 'claude -p failed' : 'claude -p failed: empty reply'); // never carry model text into logs
    return {
      text,
      model: Object.keys(parsed.modelUsage ?? {})[0] ?? this.model ?? 'claude-code-default',
      inputTokens: parsed.usage?.input_tokens ?? 0,
      outputTokens: parsed.usage?.output_tokens ?? 0,
      costUsd: typeof parsed.total_cost_usd === 'number' ? parsed.total_cost_usd : undefined,
    };
  }

  private run(stdin: string, opts: BrainOptions): Promise<string> {
    return new Promise((resolve, reject) => {
      // No shell: arguments are passed as-is, so chat text can never become a command.
      const child = spawn(this.bin, this.args(), { cwd: this.cwd, shell: false, windowsHide: true });
      const onAbort = () => {
        child.kill();
        reject(new Error('stopped'));
      };
      if (opts.signal?.aborted) onAbort();
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      let stdout = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('claude -p timed out'));
      }, TIMEOUT_MS);
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
      child.stderr.resume();
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(new Error(`could not start Claude Code (${this.bin}): ${e.message}`));
      });
      child.on('close', () => {
        clearTimeout(timer);
        resolve(stdout);
      });
      // If Claude Code exits before reading its input, the write fails. That must reject this call, not crash the agent.
      child.stdin.on('error', () => undefined);
      child.stdin.end(stdin);
    });
  }
}

/** One prompt holding the recent chat. The owner's lines are data to answer, in order. */
export function renderConversation(history: ChatTurn[], note?: string): string {
  const lines = history.map((t) => {
    const tag = t.role === 'user' ? 'owner' : 'you';
    return `<${tag}>\n${escapeTags(t.text)}\n</${tag}>`;
  });
  const context = note ? `<context>\n${escapeTags(note, true)}\n</context>\n\n` : '';
  return `${context}This is your text conversation with your owner so far, oldest first.\n\n${lines.join('\n')}\n\nWrite your next text message to the owner. Reply with the message only.`;
}

/**
 * Stops chat, web, mail or calendar text from closing its own block or opening a forged one.
 * Also drops control characters. keepWeb is for the app's own note, which holds the real
 * web, mail and calendar tags; the outside text in it was already escaped.
 */
export function escapeTags(text: string, keepWeb = false): string {
  const names = keepWeb ? 'owner|you|context' : 'owner|you|context|web|mail|calendar';
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(new RegExp(`<(\\s*/?\\s*(?:${names})\\b)`, 'gi'), '‹$1');
}
