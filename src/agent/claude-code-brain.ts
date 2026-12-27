import { removeDir, workDir } from '../temp-sweep.js';
import { join } from 'node:path';
import { findClaude } from './find-claude.js';
import { ClaudeProc, STREAM_ARGS, resultOf, whyFailed } from './claude-proc.js';
import { EndWatch } from './steps.js';
import { runError } from '../plan-limit.js';
import type { Attachment, Brain, BrainOptions, BrainReply, ChatTurn } from '../types.js';
import { SYSTEM_PROMPT } from './prompt.js';

const TIMEOUT_MS = 90_000;

/**
 * Uses the owner's own Claude Code, signed in with his Claude plan, as the
 * brain. Each reply is one headless `claude -p` run with every tool switched
 * off, no MCP servers, no saved session, in an empty folder. Claude Code keeps
 * the login; this program never sees a credential.
 */
export class ClaudeCodeBrain implements Brain {
  private cwd = workDir('agent-brain-');

  private proc: ClaudeProc;
  /** The answer is taken when the model's message ends, not at Claude Code's closing line about 2 s later. Set before the first process starts. */
  earlyEnd = false;

  constructor(
    private model: string | undefined,
    private effort: string = 'low',
    private bin: string = findClaude(),
    warm = false,
    /** 18 Dec (page v10, G5): started processes kept waiting. Two: the check of his own words and a second check seconds later both find one ready. */
    keep = 1,
  ) {
    this.proc = new ClaudeProc(this.bin, () => this.args(), this.cwd, 'Claude Code', warm, keep);
  }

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
      ...STREAM_ARGS,
    ];
    if (this.earlyEnd) a.push('--include-partial-messages');
    if (this.model) a.push('--model', this.model);
    return a;
  }

  async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    const watch = this.earlyEnd ? new EndWatch() : undefined;
    const out = await this.proc.run(renderConversation(history, opts.note, opts.check), opts.signal, TIMEOUT_MS, mediaBlocks(opts.attachments), watch ? () => undefined : undefined, undefined, watch ? (line) => watch.see(line) : undefined);
    const parsed = resultOf(out);
    if (!parsed) throw new Error('claude -p returned something that is not JSON');
    const text = (parsed.result ?? '').trim();
    if (parsed.is_error || !text) throw text ? runError(`claude -p failed${whyFailed(parsed)}`, parsed, out) : new Error('claude -p failed: empty reply'); // never carry model text into logs
    return {
      text,
      model: Object.keys(parsed.modelUsage ?? {})[0] ?? this.model ?? 'claude-code-default',
      inputTokens: parsed.usage?.input_tokens ?? 0,
      outputTokens: parsed.usage?.output_tokens ?? 0,
      costUsd: typeof parsed.total_cost_usd === 'number' ? parsed.total_cost_usd : undefined,
    };
  }

  /** Start a spare process now so the first message is fast too. Only with warm on. */
  warmUp(): void {
    this.proc.warmUp();
  }

  close(): void {
    this.proc.close();
    removeDir(this.cwd);
  }
}

/**
 * One prompt holding the recent chat. The owner's lines are data to answer, in order. `check`: the app asks its own question
 * about those lines ("answer YES or NO"), so the prompt ends with that question and not with a request for a message to him:
 * with both, the model could write to him instead ("I can't browse"), which the app reads as a no.
 */
export function renderConversation(history: ChatTurn[], note?: string, check = false): string {
  const lines = history.map((t) => {
    const tag = t.role === 'user' ? 'owner' : 'you';
    return `<${tag}>\n${escapeTags(t.text)}\n</${tag}>`;
  });
  const context = note ? `<context>\n${escapeTags(note, true)}\n</context>\n\n` : '';
  const chat = `${context}This is your text conversation with your owner so far, oldest first.\n\n${lines.join('\n')}\n\n`;
  if (check) return `${chat}Now answer the app's check in <context>, in exactly the form it asks for, and nothing else. Your answer goes to the app, not to the owner: no message to him and no REACT line.`;
  return `${chat}Write your next message to the owner, with any directive lines, ending with your REACT line, and nothing else.`;
}

/**
 * Photos and files as content blocks for the one stream-json user line, exactly as the spec
 * shows: base64 image and PDF document blocks, and a text file as an escaped <document> text block.
 * Built in memory for this call only; nothing is written to disk (S2 law 12).
 */
export function mediaBlocks(attachments: Attachment[] = []): object[] {
  const b64 = (a: Attachment) => Buffer.from(a.bytes.buffer, a.bytes.byteOffset, a.bytes.byteLength).toString('base64');
  return attachments.map((a) => {
    if (a.kind === 'image') return { type: 'image', source: { type: 'base64', media_type: a.mediaType, data: b64(a) } };
    if (a.kind === 'pdf') return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64(a) } };
    const name = escapeTags(a.name ?? 'file').replace(/["<>&]/g, '').slice(0, 60);
    return { type: 'text', text: `<document name="${name}">\n${escapeTags(new TextDecoder().decode(a.bytes))}\n</document>` };
  });
}

/**
 * Stops chat, web, mail or calendar text from closing its own block or opening a forged one.
 * Also drops control characters. keepWeb is for the app's own note, which holds the real
 * web, mail and calendar tags; the outside text in it was already escaped.
 */
export function escapeTags(text: string, keepWeb = false): string {
  const names = keepWeb ? 'owner|you|context|document' : 'owner|you|context|web|mail|calendar|document';
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(new RegExp(`<(\\s*/?\\s*(?:${names})\\b)`, 'gi'), '‹$1');
}
