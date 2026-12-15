import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findClaude } from './find-claude.js';
import { ClaudeProc, STREAM_ARGS, resultOf } from './claude-proc.js';
import { escapeTags, mediaBlocks } from './claude-code-brain.js';
import { AGENT_PROMPT } from './agent-prompt.js';
import { HandsHost, type ToolCall } from './hands-host.js';
import { HANDS_SERVER, allowedToolNames, handTools } from './hands-tools.js';
import { TELEGRAM_REACTIONS } from '../channels/telegram.js';
import type { Brain, BrainOptions, BrainReply, ChatTurn } from '../types.js';

const TIMEOUT_MS = 240_000;
const DEEP_TIMEOUT_MS = 420_000;
const TEXT_TIMEOUT_MS = 90_000;
/** How many steps (a tool call and its result is one) the brain may take for one message. */
export const MAX_STEPS = 14;

/** What answers a message with real tools: the app passes `call`, the runner lets the model use it while it works. */
export interface HandsRunner {
  /** `deep`: this run thinks harder (the brain asked for it with think_deeper). */
  run(history: ChatTurn[], opts: BrainOptions & { call: ToolCall; deep?: boolean }): Promise<BrainReply>;
}

/** Said to the brain on a message it writes on its own (check-in, morning brief): the same Jigri, tools off. */
export const TEXT_ONLY_NOTE = 'For this message your tools are off: nothing can be sent, set, saved or looked up. Write only the words he will read.';

/**
 * Hands: the owner's own Claude Code as a real agent. Unlike ClaudeCodeBrain it may take
 * several steps and call the tools in hands-tools.ts. It still has none of Claude Code's own
 * tools (no shell, no file access, no web fetch), no saved session and none of the owner's
 * plugins: the only things it can do are the tools the app serves, and the app checks each call.
 */
export class AgentBrain implements HandsRunner, Brain {
  private cwd = mkdtempSync(join(tmpdir(), 'agent-hands-'));
  private config = join(this.cwd, 'hands.json');
  private proc: ClaudeProc;
  /** The same brain thinking harder, for a message it asked to think about (a picture, research, a plan). */
  private deepProc: ClaudeProc;
  /** The same brain with no tools at all, for the lines it writes on its own. */
  private textProc: ClaudeProc;
  readonly host = new HandsHost();
  private started = false;

  constructor(
    private model: string | undefined,
    private effort: string = 'low',
    private bin: string = findClaude(),
    warm = false,
    /** The tool server file. Tests point it elsewhere. */
    private serverFile: string = fileURLToPath(new URL('./hands-mcp.js', import.meta.url)),
    private deepEffort: string = 'high',
  ) {
    this.proc = new ClaudeProc(this.bin, () => this.args(), this.cwd, 'Claude Code', warm);
    this.deepProc = new ClaudeProc(this.bin, () => this.args(this.deepEffort), this.cwd, 'Claude Code');
    this.textProc = new ClaudeProc(this.bin, () => this.textArgs(), this.cwd, 'Claude Code');
  }

  /** Writes the one settings file the brain's process reads: where its tool server is and which folder it shares with the app. */
  async start(): Promise<void> {
    if (this.started) return;
    const server = { command: process.execPath, args: [this.serverFile], env: { HANDS_DIR: this.host.dir } };
    writeFileSync(this.config, JSON.stringify({ mcpServers: { [HANDS_SERVER]: server } }), { mode: 0o600 });
    this.started = true;
  }

  args(effort: string = this.effort): string[] {
    const a = [
      '-p',
      // None of Claude Code's own tools: no shell, no files, no web fetch.
      '--tools', '',
      '--mcp-config', this.config,
      '--strict-mcp-config',
      '--allowedTools', ...allowedToolNames(handTools([...TELEGRAM_REACTIONS])),
      '--setting-sources', 'project',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--permission-prompts', 'none',
      '--max-turns', String(MAX_STEPS),
      '--effort', effort,
      '--system-prompt', AGENT_PROMPT,
      ...STREAM_ARGS,
    ];
    if (this.model) a.push('--model', this.model);
    return a;
  }

  /** No tools of any kind and one step: all this run can do is write. */
  textArgs(): string[] {
    const a = [
      '-p',
      '--tools', '',
      '--disallowedTools', 'mcp__*',
      '--strict-mcp-config',
      '--setting-sources', 'project',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--permission-prompts', 'none',
      '--max-turns', '1',
      '--effort', this.effort,
      '--system-prompt', AGENT_PROMPT,
      ...STREAM_ARGS,
    ];
    if (this.model) a.push('--model', this.model);
    return a;
  }

  /**
   * A message the brain writes on its own (the daily check-in, the morning brief): the same
   * Jigri with the same prompt, and no tools. It does not go through the tool host, so it can
   * run beside a chat message being answered.
   */
  async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    const note = [opts.note, TEXT_ONLY_NOTE].filter(Boolean).join('\n\n');
    const out = await this.textProc.run(renderForAgent(history, note, true), opts.signal, TEXT_TIMEOUT_MS, mediaBlocks(opts.attachments));
    const parsed = resultOf(out);
    if (!parsed) throw new Error('claude -p returned something that is not JSON');
    const text = (parsed.result ?? '').trim();
    if (parsed.is_error || !text) throw new Error(text ? 'claude -p failed' : 'claude -p failed: empty reply'); // never carry model text into logs
    return this.asReply(parsed, text);
  }

  private asReply(parsed: NonNullable<ReturnType<typeof resultOf>>, text: string): BrainReply {
    return {
      text,
      model: Object.keys(parsed.modelUsage ?? {})[0] ?? this.model ?? 'claude-code-default',
      inputTokens: parsed.usage?.input_tokens ?? 0,
      outputTokens: parsed.usage?.output_tokens ?? 0,
      costUsd: typeof parsed.total_cost_usd === 'number' ? parsed.total_cost_usd : undefined,
    };
  }

  async run(history: ChatTurn[], opts: BrainOptions & { call: ToolCall; deep?: boolean }): Promise<BrainReply> {
    await this.start();
    this.host.begin(opts.call);
    try {
      const out = await (opts.deep ? this.deepProc : this.proc).run(renderForAgent(history, opts.note), opts.signal, opts.deep ? DEEP_TIMEOUT_MS : TIMEOUT_MS, mediaBlocks(opts.attachments));
      const parsed = resultOf(out);
      if (!parsed) throw new Error('claude -p returned something that is not JSON');
      // A run that used its tools and wrote no closing words is a complete answer (a picture, a reaction).
      if (parsed.is_error) throw new Error('claude -p failed'); // never carry model text into logs
      return this.asReply(parsed, (parsed.result ?? '').trim());
    } finally {
      this.host.end();
    }
  }

  warmUp(): void {
    if (this.started) this.proc.warmUp();
  }

  close(): void {
    this.proc.close();
    this.deepProc.close();
    this.textProc.close();
    this.host.stop();
    try {
      // On Windows the folder stays in use for a moment after the brain's process is ended, so it is tried a few times.
      rmSync(this.cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // the system cleans its temp folder
    }
  }
}

/** One prompt holding the recent chat, as ClaudeCodeBrain renders it, with the ending for a brain that has tools. */
export function renderForAgent(history: ChatTurn[], note?: string, textOnly = false): string {
  const lines = history.map((t) => {
    const tag = t.role === 'user' ? 'owner' : 'you';
    return `<${tag}>\n${escapeTags(t.text)}\n</${tag}>`;
  });
  const context = note ? `<context>\n${escapeTags(note, true)}\n</context>\n\n` : '';
  const ending = textOnly ? 'Write your next message to him now, as the notes in <context> ask. Write nothing but that message.' : 'Answer him now. Do what he asked with your tools; then your final message is what he reads as text. Write nothing but that message.';
  return `${context}This is your text conversation with your owner so far, oldest first.\n\n${lines.join('\n')}\n\n${ending}`;
}
