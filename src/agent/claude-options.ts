import { STREAM_ARGS } from './claude-proc.js';
import type { OffChild } from './off-thread.js';
import type { Spawn } from './claude-proc.js';
import { sdkChild, type SdkMore } from './sdk-child.js';

/**
 * How one Claude Code process is limited, in the words of Anthropic's Agent SDK. Each user of a process (the brain, the check of
 * his own words, the web reader, the reaction picker, the errand and app runners) says it once, here in this shape; both ways of
 * starting are made from it, so they cannot drift apart. cliArgs() goes when the old way does.
 */
export interface ClaudeOptions {
  /** Claude Code's own tools it may see. Empty: none, no shell, no files, no web. */
  tools: string[];
  allowedTools?: string[];
  disallowedTools?: string[];
  /** Only the tool servers named here, none of his own. Left out by the app runner alone, which needs the apps of his account. */
  strictMcpConfig?: true;
  settingSources: ('user' | 'project')[];
  /** Settings that go before his own, as JSON text. */
  settings?: string;
  /** 'none': what is not allowed ahead of time is refused, nobody is asked. */
  permissionPrompts?: 'none';
  permissionMode?: 'default';
  maxTurns: number;
  effort: string;
  systemPrompt: string;
  model?: string | undefined;
  /** The output also tells of a message while it is being written. */
  includePartialMessages?: boolean;
}

/** AGENT_SDK=1: every Claude process goes through Anthropic's Agent SDK (sdk-child.ts). Off: `claude -p`, as before. */
export const sdkOn = (): boolean => process.env.AGENT_SDK?.trim() === '1';

/** The same limits as arguments of `claude -p`. `files`: what the old way hands over as files. */
export function cliArgs(o: ClaudeOptions, files: { mcpConfig?: string; promptTool?: string; settings?: string } = {}): string[] {
  const list = (flag: string, names: string[] | undefined): string[] => (names ? [flag, ...names] : []);
  return [
    '-p',
    '--tools', o.tools.join(','),
    ...(files.mcpConfig ? ['--mcp-config', files.mcpConfig] : []),
    ...(files.promptTool ? ['--permission-prompt-tool', files.promptTool] : []),
    ...(o.permissionMode ? ['--permission-mode', o.permissionMode] : []),
    // Claude Code's own names go as one word, as after --tools; those of our tools one by one.
    ...list('--allowedTools', o.tools.length > 0 && o.allowedTools ? [o.allowedTools.join(',')] : o.allowedTools),
    ...list('--disallowedTools', o.disallowedTools),
    ...(o.strictMcpConfig ? ['--strict-mcp-config'] : []),
    '--setting-sources', o.settingSources.join(','),
    ...(files.settings ? ['--settings', files.settings] : []),
    '--disable-slash-commands',
    '--no-session-persistence',
    ...(o.permissionPrompts ? ['--permission-prompts', o.permissionPrompts] : []),
    '--max-turns', String(o.maxTurns),
    '--effort', o.effort,
    '--system-prompt', o.systemPrompt,
    ...STREAM_ARGS,
    ...(o.includePartialMessages ? ['--include-partial-messages'] : []),
    ...(o.model ? ['--model', o.model] : []),
  ];
}

/** The same limits as options of the Agent SDK. */
export function sdkOptions(o: ClaudeOptions): Record<string, unknown> {
  const { model, ...rest } = o;
  // `title`: without a name the SDK way asks the model for one, two more requests with his message in them on every message.
  return { ...rest, ...(model ? { model } : {}), ...(o.settings ? { settingsDelivery: 'initialize' } : {}), extraArgs: { 'disable-slash-commands': null }, persistSession: false, title: 'chat' };
}

/** One process through the Agent SDK. `tag` names it to the run that takes it. */
export function sdkSpawn(bin: string, o: ClaudeOptions, more: SdkMore & { tag?: string } = {}): Spawn {
  const { tag, ...rest } = more;
  return { args: [], tag, open: (how): OffChild => sdkChild({ ...how, bin, options: sdkOptions(o), ...rest }) };
}

/** A process with no tools of ours, started the way that is switched on. */
export const plainSpawn = (bin: string, who: { limits(): ClaudeOptions; args(): string[] }): Spawn => (sdkOn() ? sdkSpawn(bin, who.limits()) : who.args());
