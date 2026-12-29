import type { Extra } from '../extras.js';
import { withoutNotes } from '../feel.js';
import { runError } from '../plan-limit.js';
import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { removeDir, workDir } from '../temp-sweep.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findClaude } from './find-claude.js';
import { ClaudeProc, resultOf, whyFailed, spareCounts, type Spawn, type Stall } from './claude-proc.js';
import { escapeTags, mediaBlocks } from './claude-code-brain.js';
import { agentPrompt, chatStyle } from './agent-prompt.js';
import { languageLine } from './message-language.js';
import { HandsHost, type ToolCall } from './hands-host.js';
import { cliArgs, sdkOn, sdkSpawn, type ClaudeOptions } from './claude-options.js';
import { HANDS_SERVER, allowedToolNames, handTools, type HandTool } from './hands-tools.js';
import type { Joined } from './joined-tools.js';
import { EndWatch, stepOf, type Step, textOf } from './steps.js';
import { TELEGRAM_REACTIONS } from '../channels/telegram.js';
import type { Brain, BrainOptions, BrainReply, ChatTurn } from '../types.js';

const TIMEOUT_MS = 240_000;
const DEEP_TIMEOUT_MS = 420_000;
/** E3 (his pick, 21 Dec): research, plans and hard questions think at this level; pictures at AGENT_EFFORT_DEEP. AGENT_EFFORT_HARD changes it. */
/** Read when a brain is made, not when this file loads: the settings file is read after the imports. */
const hardEffort = (): string => process.env.AGENT_EFFORT_HARD?.trim() || 'high';
/** A model that has not started by then is asked afresh, once: "15% of 800" waited 170.8 s for its start (chat 154, 25 Dec). Usual on his PC: 1 to 5 s after the first line. */
/** 35 s for the first line: one that came after 23.1 s was good (run 40), and a cold start in its place can take as long again. */
const STALL: Stall = { lineMs: 35_000, modelMs: 25_000 };
/**
 * A process that says nothing at all (run 40, "good night": 45 s of silence, 73.3 s in all) is given up sooner when another lane has one
 * past its slow start: that one takes the message over in a second or two. Without one the next is started cold, so it is waited for longer.
 */
const STALL_OTHER_READY: Stall = { ...STALL, lineMs: 12_000 };
const READY_AGE_MS = 10_000;
const TEXT_TIMEOUT_MS = 90_000;
/** How many steps (a tool call and its result is one) the brain may take for one message. */
export const MAX_STEPS = 14;

/** How many runs can go on side by side. Each has its own lane; the app starts no more than this. */
export const LANES = 3;
/** How many lanes keep a started process ready. The first answers his message; the second answers a line he sends while the first is busy. */
const warmLanes = (): number => spareCounts().lanes;
/**
 * How many lanes also keep their thinking-harder process ready, so think_deeper does not pay for a cold start.
 * The same lanes as above: a run that asks for more thinking time is started again on a lane that is free then,
 * which is its own lane when another job holds the first one. With only the first lane ready, a picture asked
 * for while a job runs paid for a whole cold start on top of its first short run.
 */
const warmDeepLanes = (): number => spareCounts().deep;

/** What answers a message with real tools: the app passes `call`, the runner lets the model use it while it works. */
export interface HandsRunner {
  /** The groups of tools offered as one, so a note names the tool that is there. */
  joined?: readonly Joined[];
  /**
   * `deep`: this run thinks harder (the brain asked for it with think_deeper).
   * `stall`: a run whose model does not start in time fails early, so it can be started again.
   * `onStep`: called for each step the run takes while it works (a tool it starts, text it writes).
   * Several runs may be going at the same time; each one's tool calls reach its own `call` only.
   */
  run(history: ChatTurn[], opts: BrainOptions & { call: ToolCall; deep?: boolean; hard?: boolean; stall?: boolean; onStep?: (s: Step) => void; onText?: (soFar: string) => void }): Promise<BrainReply>;
}

/**
 * One lane: everything a run needs to itself, so that two runs side by side never share a tool
 * channel. Its own private folder for tool calls and its own processes. Each process is started
 * with a settings file of its own naming that folder and a token only that process is told; the
 * run that takes the process opens the folder for that token alone. So a process of an earlier
 * run on the same lane (stopped, not yet ended, or started again thinking harder) is shut out
 * the moment its run ends, and the lane can go to the next run at once.
 */
interface Lane {
  host: HandsHost;
  proc: ClaudeProc;
  /** The same brain thinking harder, for a message it asked to think about (a picture, research, a plan). */
  deepProc: ClaudeProc;
  /** The same brain at the highest thinking level, for research, a plan or a hard question. Never kept ready: such work is slow anyway. */
  hardProc: ClaudeProc;
  busy: boolean;
}

/**
 * 27 Dec, his PC under load: Claude Code gives the tool server 30 s to connect, then goes on without it and says so only in
 * its first line. The model had no tools and told him its look-up was down. Shown with the real Claude Code 2.1.358: a server
 * that needs 45 s is "failed" and no tool is there; with this wait it is connected.
 */
const TOOLS_WAIT: NodeJS.ProcessEnv = { MCP_TIMEOUT: '90000' };

/** What run() throws when the process had no tools. Nothing was done then, so the app asks once more, of another process. */
export const NO_TOOLS = 'the tool server was not connected to this process';
const NO_TOOLS_RESULT = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '' });

/** True for the first line ("system", "init") of a process that was given the app's tool server and has none of its tools. */
export function toolsMissing(line: string): boolean {
  if (!line.includes('"mcp_servers"')) return false;
  try {
    const o = JSON.parse(line) as { type?: unknown; subtype?: unknown; mcp_servers?: unknown; tools?: unknown };
    if (o.type !== 'system' || o.subtype !== 'init' || !Array.isArray(o.mcp_servers) || !Array.isArray(o.tools)) return false;
    // "pending": it is still connecting and its tools may come; such a process is kept, as before.
    return o.mcp_servers.some((s: { name?: unknown; status?: unknown } | null) => s?.name === HANDS_SERVER && s.status !== 'pending') && !o.tools.some((t) => typeof t === 'string' && t.startsWith(`mcp__${HANDS_SERVER}__`));
  } catch {
    return false;
  }
}

/**
 * What run() throws when the model called tools and none of the calls reached the app. Claude Code answers a call to a name it
 * does not know itself ("No such tool available: web_search": ours is mcp__hands__web_search), and the model then tells him that
 * its look-up is down. Nothing was done, so the app asks once more.
 */
export const LOST_CALL = 'no tool call of this run reached the app';
export const LOST_CALL_NOTE = 'The names of your tools in full, as they have to be called, start with mcp__hands__: mcp__hands__web_search, mcp__hands__live_price and so on. A name without that does not exist. Nothing has been looked up or done yet for this message.';

/** The name of the tool the model starts to call at this output line. Undefined for any other line. */
export function toolCalled(line: string): string | undefined {
  if (!line.includes('"content_block_start"') || !line.includes('"tool_use"')) return undefined;
  try {
    const o = JSON.parse(line) as { type?: unknown; parent_tool_use_id?: unknown; event?: { type?: unknown; content_block?: { type?: unknown; name?: unknown } } };
    if (o.type !== 'stream_event' || o.parent_tool_use_id || o.event?.type !== 'content_block_start' || o.event.content_block?.type !== 'tool_use') return undefined;
    return typeof o.event.content_block.name === 'string' ? o.event.content_block.name : '';
  } catch {
    return undefined;
  }
}

/** Said to the brain on a message it writes on its own (check-in, morning brief): the same Jigri, tools off. */
export const TEXT_ONLY_NOTE = 'For this message your tools are off: nothing can be sent, set, saved or looked up. Write only the words he will read.';

/**
 * Hands: the owner's own Claude Code as a real agent. Unlike ClaudeCodeBrain it may take
 * several steps and call the tools in hands-tools.ts. It still has none of Claude Code's own
 * tools (no shell, no file access, no web fetch), no saved session and none of the owner's
 * plugins: the only things it can do are the tools the app serves, and the app checks each call.
 *
 * Lanes (M10): up to LANES runs go on side by side, so a line he sends while a job runs is
 * answered at once. Each run takes a lane of its own for as long as it lasts. No port is opened
 * for any of it (law S-3): every lane talks to the app through its own private folder.
 */
export class AgentBrain implements HandsRunner, Brain {
  private cwd = workDir('agent-hands-');
  private lanes: Lane[] = [];
  /** Runs waiting for a lane, oldest first. The app starts no more runs than there are lanes, so this is empty in normal use. */
  private waiting: (() => void)[] = [];
  /** The same brain with no tools at all, for the lines it writes on its own. */
  private textProc: ClaudeProc;
  private started = false;
  private closed = false;
  /** How many settings files were written: each process gets its own, under a new number. */
  private spawned = 0;

  constructor(
    private model: string | undefined,
    private effort: string = 'low',
    private bin: string = findClaude(),
    warm = false,
    /** The tool server file. Tests point it elsewhere. */
    private serverFile: string = fileURLToPath(new URL('./hands-mcp.js', import.meta.url)),
    private deepEffort: string = 'high',
    /** Arguments put before the brain's own. Tests run a script in place of Claude Code with it. */
    private pre: string[] = [],
    laneCount = LANES,
    /** Sprint 6, milestone 4: read_mail has the box "jigri" (its own mail address is on). Off: as before that feature. */
    private jigri = false,
  ) {
    const lanesWarm = warmLanes();
    const deepWarm = warmDeepLanes();
    const hard = hardEffort();
    for (let k = 0; k < Math.max(1, laneCount); k++) {
      this.lanes.push({
        host: new HandsHost(),
        proc: new ClaudeProc(this.bin, () => this.spawn(this.effort, k), this.cwd, 'Claude Code', warm && k < lanesWarm, 1, TOOLS_WAIT),
        deepProc: new ClaudeProc(this.bin, () => this.spawn(this.deepEffort, k), this.cwd, 'Claude Code', warm && k < deepWarm, 1, TOOLS_WAIT),
        hardProc: new ClaudeProc(this.bin, () => this.spawn(hard, k), this.cwd, 'Claude Code', false, 1, TOOLS_WAIT),
        busy: false,
      });
    }
    this.textProc = new ClaudeProc(this.bin, () => (this.sdk ? sdkSpawn(this.bin, this.textLimits()) : [...this.pre, ...this.textArgs()]), this.cwd, 'Claude Code');
    for (const [k, l] of this.lanes.entries()) {
      l.proc.extra = l.deepProc.extra = k > 0;
      l.proc.timing = (line) => this.timing?.(`lane ${k}: ${line}`);
      l.deepProc.timing = (line) => this.timing?.(`lane ${k}, thinking harder: ${line}`);
      l.hardProc.timing = (line) => this.timing?.(`lane ${k}, thinking hardest: ${line}`);
    }
  }

  /** Where the time before a run's first word went (src/agent/claude-proc.ts). Numbers only. */
  timing?: (line: string) => void;

  /** M11: the prompt and the tool words for texting like Poke. Set before the first message; a process started earlier keeps what it had. */
  poke = false;
  /** 18 Dec 2026: the reaction is the first line of the reply, not a tool. Set before the first message, like `poke`. */
  lead = false;
  /** M12: through Anthropic's Agent SDK (claude-options.ts). */
  sdk = sdkOn();
  /** M12, step 4: the groups of tools joined into one (src/agent/joined-tools.ts). Set before the first message, like `poke`. */
  joined: readonly Joined[] = [];
  /** Persistence (AGENT_CARRY_ON=1): the brain may keep notes on work that takes several messages. Set before the first message. */
  workNote = false;
  /** 24 Dec 2026: the chat style he picked. None (AGENT_STYLE=0): the prompt as the live bot had it that day. */
  style: string | undefined = chatStyle();
  /** 25 Dec 2026: every reply opens with the reaction line, an emoji or a dot (run 33). AGENT_LEAD_DOT=0: the prompt as the live bot had it before. */
  leadDot = process.env.AGENT_LEAD_DOT?.trim() !== '0';
  /** The answer is taken at the end of the model's last message, not at Claude Code's closing line a few seconds later. */
  earlyEnd = false;
  /** The extras of Sprints 4 and 5 that are switched off (src/extras.ts): left out of the prompt and the tools. Set before the first process starts. */
  without: readonly Extra[] = [];

  /** Apps: the tools for his connected apps are served too. Set before the first message, like `poke`. */
  apps: boolean | 'only' = false;
  /** When set, asked at each process start in place of `apps`: his old Google link can be made or ended while the bot runs. */
  appsNow?: () => boolean | 'only';
  /** Skills: the brain gets save_skill, use_skill and forget_skill. */
  skills = false;

  /** The first lane's tool folder. */
  get host(): HandsHost {
    return this.lanes[0]!.host;
  }

  /** Readies the brain. The settings files are written as each process is started. */
  async start(): Promise<void> {
    this.started = true;
  }

  /**
   * Starts one process of a lane: a new settings file in the brain's private folder, naming the lane's
   * folder and a new token, and the arguments that point to it. The token is tied to this one process;
   * the file is removed when the process is gone.
   */
  private spawn(effort: string, lane: number): Spawn {
    const token = randomBytes(24).toString('hex');
    if (this.sdk) {
      const tools = this.tools();
      const host = (this.lanes[lane] ?? this.lanes[0]!).host;
      return sdkSpawn(this.bin, this.limits(effort, tools), { tag: token, server: { name: HANDS_SERVER, tools, forward: (name, args) => host.callFrom(token, name, args) } });
    }
    const config = this.settings(lane, token);
    return {
      args: [...this.pre, ...this.argsWith(effort, config)],
      tag: token,
      ended: () => rmSync(config, { force: true }),
    };
  }

  /** What a process of any lane may do. The same whichever way it is started. */
  private limits(effort: string, tools: HandTool[]): ClaudeOptions {
    return {
      // None of Claude Code's own tools: no shell, no files, no web fetch.
      tools: [],
      allowedTools: allowedToolNames(tools),
      strictMcpConfig: true,
      settingSources: ['project'],
      permissionPrompts: 'none',
      maxTurns: MAX_STEPS,
      effort,
      systemPrompt: agentPrompt(this.poke, this.lead, this.style, this.without, this.leadDot, this.joined),
      // Live status: the output also says when the model starts a tool call, not only when the call is written out in full.
      // A long picture page then shows its step while it is still being written.
      includePartialMessages: true,
      model: this.model,
    };
  }

  private tools(): HandTool[] {
    return handTools([...TELEGRAM_REACTIONS], { jigri: this.jigri, poke: this.poke, lead: this.lead, joined: this.joined, workNote: this.workNote, without: this.without, apps: this.appsNow?.() ?? this.apps, skills: this.skills });
  }

  /** Writes a settings file for one process: where its tool server is, which folder it shares with the app, and its token. */
  private settings(lane: number, token: string): string {
    const host = (this.lanes[lane] ?? this.lanes[0]!).host;
    const config = join(this.cwd, `hands-${lane}-${++this.spawned}.json`);
    const server = { command: process.execPath, args: [this.serverFile], env: { HANDS_DIR: host.dir, HANDS_TOKEN: token, ...(this.jigri ? { HANDS_TOOLS: 'jigri' } : {}), ...(this.poke ? { HANDS_POKE: '1' } : {}), ...(this.lead ? { HANDS_LEAD: '1' } : {}), HANDS_JOINED: this.joined.join(',') || '0', ...(this.workNote ? { HANDS_WORK_NOTE: '1' } : {}), ...(this.without.length ? { HANDS_WITHOUT: this.without.join(',') } : {}), ...((apps) => (apps ? { HANDS_APPS: apps === 'only' ? 'only' : '1' } : {}))(this.appsNow?.() ?? this.apps), ...(this.skills ? { HANDS_SKILLS: '1' } : {}) } };
    writeFileSync(config, JSON.stringify({ mcpServers: { [HANDS_SERVER]: server } }), { mode: 0o600 });
    return config;
  }

  /**
   * The arguments a process of `lane` is started with. Each call writes a new settings file with a new
   * token, as starting a process does; one made here for a look is never used (it goes at close()).
   */
  args(effort: string = this.effort, lane = 0): string[] {
    return this.argsWith(effort, this.settings(lane, randomBytes(24).toString('hex')));
  }

  /** `config`: the settings file the process reads. Everything else is the same for every lane and process. */
  private argsWith(effort: string, config: string): string[] {
    return cliArgs(this.limits(effort, this.tools()), { mcpConfig: config });
  }

  /**
   * No tools of any kind and one step: all this run can do is write. The dot line is not asked for here: a message it writes
   * on its own (an errand's end, a brief, a check-in) has no line of his to react to, and the dot went out as text (run 33, chat 148).
   */
  textArgs(): string[] {
    return cliArgs(this.textLimits());
  }

  private textLimits(): ClaudeOptions {
    return {
      tools: [],
      disallowedTools: ['mcp__*'],
      strictMcpConfig: true,
      settingSources: ['project'],
      permissionPrompts: 'none',
      maxTurns: 1,
      effort: this.effort,
      systemPrompt: agentPrompt(this.poke, this.lead, this.style, this.without, false, this.joined),
      model: this.model,
    };
  }

  /**
   * A message the brain writes on its own (the daily check-in, the morning brief): the same
   * Jigri with the same prompt, and no tools. It does not go through the tool host, so it can
   * run beside a chat message being answered.
   */
  async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    const note = [opts.note, TEXT_ONLY_NOTE].filter(Boolean).join('\n\n');
    const out = await this.textProc.run(renderForAgent(history, note, true), opts.signal, opts.timeoutMs ?? TEXT_TIMEOUT_MS, mediaBlocks(opts.attachments));
    const parsed = resultOf(out);
    if (!parsed) throw new Error('claude -p returned something that is not JSON');
    const text = (parsed.result ?? '').trim();
    if (parsed.is_error || !text) throw text ? runError(`claude -p failed${whyFailed(parsed)}`, parsed, out) : new Error('claude -p failed: empty reply'); // never carry model text into logs
    const r = this.asReply(parsed, text);
    if (!r.text) throw new Error('claude -p failed: nothing but a note');
    return r;
  }

  private asReply(parsed: NonNullable<ReturnType<typeof resultOf>>, written: string): BrainReply {
    // Its own workings, wherever they stand, are no part of the reply (feel.ts).
    const text = withoutNotes(written, true).trim();
    if (text.length < written.length) this.timing?.(`${written.length - text.length} chars of its own notes were not sent`);
    return {
      text,
      model: Object.keys(parsed.modelUsage ?? {})[0] ?? this.model ?? 'claude-code-default',
      inputTokens: parsed.usage?.input_tokens ?? 0,
      outputTokens: parsed.usage?.output_tokens ?? 0,
      costUsd: typeof parsed.total_cost_usd === 'number' ? parsed.total_cost_usd : undefined,
    };
  }

  /**
   * A free lane for one run. With none free the run waits its turn, oldest first.
   * A lane with a started process waiting is taken first, so a line he sends while a job runs is answered fast.
   * Of several such lanes the one whose process has waited longest: the one that took the last message has only
   * just started its next process, and that one may still be in its slow start.
   */
  private async take(deep: boolean, signal: AbortSignal | undefined): Promise<Lane> {
    for (;;) {
      if (signal?.aborted || this.closed) throw new Error('stopped');
      const free = this.lanes.filter((l) => !l.busy);
      const age = (l: Lane): number => (deep ? l.deepProc : l.proc).spareAge() ?? -1;
      // Lanes are looked at in order, so with equal waits (and with no process waiting anywhere) the first free lane is taken.
      const lane = free.reduce<Lane | undefined>((best, l) => (best === undefined || age(l) > age(best) ? l : best), undefined);
      if (lane) {
        lane.busy = true;
        return lane;
      }
      await new Promise<void>((go, fail) => {
        const onAbort = () => {
          this.waiting = this.waiting.filter((w) => w !== wake);
          fail(new Error('stopped'));
        };
        const wake = () => {
          signal?.removeEventListener('abort', onAbort);
          go();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        this.waiting.push(wake);
      });
    }
  }

  private release(lane: Lane): void {
    lane.busy = false;
    this.waiting.shift()?.();
  }

  async run(history: ChatTurn[], opts: BrainOptions & { call: ToolCall; deep?: boolean; hard?: boolean; stall?: boolean; onStep?: (s: Step) => void; onText?: (soFar: string) => void }): Promise<BrainReply> {
    await this.start();
    const lane = await this.take(opts.deep === true, opts.signal);
    try {
      const onStep = opts.onStep;
      const onText = opts.onText;
      // M11, live writing: the text block being written, so far. A tool call or a new block starts it over.
      let soFar = '';
      // 18 Dec (page v10, G5): the answer ends when the model's last message ends, not 2 to 4 s later at Claude Code's own closing line.
      const watch = this.earlyEnd ? new EndWatch() : undefined;
      const onLine = (line: string): void => {
        // Showing a step or the words so far is a nicety: neither may break the run, or the other.
        try {
          const step = onStep ? stepOf(line) : undefined;
          if (step) onStep!(step);
        } catch {
          // nothing
        }
        try {
          const t = onText ? textOf(line) : undefined;
          if (t && 'start' in t) {
            soFar = '';
            onText!(''); // a new block: what was written before it is not the answer's end
          } else if (t && soFar.length < 8192) {
            soFar += t.add;
            const seen = withoutNotes(soFar, false);
            // Nothing but a note so far: nothing to show yet ('' would say that a new block starts).
            if (seen.trim() !== '') onText!(seen);
          }
        } catch {
          // nothing
        }
      };
      // A process whose tool server did not connect is ended at its first line, before the model can say that its look-ups are down.
      let noTools = false;
      let called = 0;
      let reached = 0;
      const endOf = (line: string): string | undefined => {
        if (!noTools && toolsMissing(line)) {
          noTools = true;
          return NO_TOOLS_RESULT;
        }
        const name = toolCalled(line);
        if (name !== undefined) {
          called++;
          // A name that is not one of ours is told in the log: letters and figures only, the model wrote it.
          if (!name.startsWith(`mcp__${HANDS_SERVER}__`)) this.timing?.(`a tool that is not there was called: ${name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)}`);
        }
        return watch?.see(line);
      };
      // From the moment the process is taken to end(), its tool calls, and no other process's, reach this run's `call`.
      const call: ToolCall = (name, args) => {
        reached++;
        return opts.call(name, args);
      };
      const bind = (token: string | undefined) => lane.host.begin(call, token);
      const otherReady = !opts.deep && this.lanes.some((l) => l !== lane && !l.busy && (l.proc.spareAge() ?? 0) >= READY_AGE_MS);
      const out = await (opts.deep ? (opts.hard ? lane.hardProc : lane.deepProc) : lane.proc).run(renderForAgent(history, opts.note, false, this.style), opts.signal, opts.deep ? DEEP_TIMEOUT_MS : TIMEOUT_MS, mediaBlocks(opts.attachments), onLine, bind, endOf, opts.stall ? (otherReady ? STALL_OTHER_READY : STALL) : undefined);
      if (noTools) throw new Error(NO_TOOLS);
      const parsed = resultOf(out);
      if (!parsed) throw new Error('claude -p returned something that is not JSON');
      // A run that used its tools and wrote no closing words is a complete answer (a picture, a reaction).
      if (parsed.is_error) throw runError(`claude -p failed${whyFailed(parsed)}`, parsed, out); // never carry model text into logs
      if (called > 0 && reached === 0) throw new Error(LOST_CALL);
      const reply = this.asReply(parsed, (parsed.result ?? '').trim());
      // Words were written and all of them were a note: a failed try, so he gets a second one and not an empty answer.
      if (!reply.text && (parsed.result ?? '').trim()) throw new Error('claude -p failed: nothing but a note');
      return reply;
    } finally {
      // The channel of this run's process is closed here: anything it still sends is dropped, so the lane is free at once.
      lane.host.end();
      this.release(lane);
    }
  }

  warmUp(): void {
    if (!this.started) return;
    // Only the lanes made warm start a process here; for the others this does nothing.
    for (const lane of this.lanes) {
      lane.proc.warmUp();
      lane.deepProc.warmUp();
    }
  }

  close(): void {
    this.closed = true;
    for (const lane of this.lanes) {
      lane.proc.close();
      lane.deepProc.close();
      lane.hardProc.close();
      lane.host.stop();
    }
    for (const wake of this.waiting.splice(0)) wake();
    this.textProc.close();
    removeDir(this.cwd);
  }
}

/** One prompt holding the recent chat, as ClaudeCodeBrain renders it, with the ending for a brain that has tools. */
export function renderForAgent(history: ChatTurn[], note?: string, textOnly = false, style?: string): string {
  const lines = history.map((t) => {
    const tag = t.role === 'user' ? 'owner' : 'you';
    return `<${tag}>\n${escapeTags(t.text)}\n</${tag}>`;
  });
  const context = note ? `<context>\n${escapeTags(note, true)}\n</context>\n\n` : '';
  const ending = textOnly ? 'Write your next message to him now, as the notes in <context> ask. Write nothing but that message.' : 'Answer him now. Do what he asked with your tools; then your final message is what he reads as text. Write nothing but that message.';
  const language = style === 'd' && !textOnly ? languageLine(history.filter((t) => t.role === 'user').at(-1)?.text) : '';
  return `${context}This is your text conversation with your owner so far, oldest first.\n\n${lines.join('\n')}\n\n${ending}${language}`;
}
