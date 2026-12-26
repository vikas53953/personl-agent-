import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { PassThrough, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { answer, type Forward } from './hands-mcp.js';
import type { HandTool } from './hands-tools.js';
import { spawnOff, type OffChild } from './off-thread.js';

/**
 * M12, the proof (docs/feel/M12-split.md, step 3): one brain process driven by Anthropic's Agent SDK in place of our own
 * `claude -p` handling. Off unless AGENT_SDK=1. To the rest of the app it looks like any other started process (OffChild), so
 * the waiting processes, /stop, live writing and the checks on every tool call are the same code either way.
 *
 * A stop goes to the model first (interrupt()), and the process is ended when it has said that it stopped, or after a second.
 *
 * What differs: the tools are served inside this program, over the pipe the process already has. There is no second helper
 * process beside each brain and no private folder of request files.
 *
 * The SDK has a folder of its own, tools/agent-sdk, filled by `npm run sdk:install`. It runs the Claude Code program given in `bin`, signed in as that program is; no key is read or set here.
 */
const SDK = '@anthropic-ai/claude-agent-sdk';
const MCP = '@modelcontextprotocol/sdk';
/** One of the SDK's modules, from its own folder (this file runs as dist/src/agent/sdk-child.js). */
const load = (name: string): Promise<unknown> => import(pathToFileURL(createRequire(new URL('../../../tools/agent-sdk/package.json', import.meta.url)).resolve(name)).href);
/** A start is not given up before this: on his PC the virus scanner has held one for more than the SDK's own minute. */
const START_MS = 180_000;
/** As long as hands-mcp.ts waits for the app. */
const TOOL_MS = 200_000;

/** How long a stop waits for the model's own word that it stopped, before the process is ended. */
const STOP_MS = 1000;

/** The parts of the SDK used here. */
interface Run extends AsyncIterable<unknown> {
  interrupt(): Promise<unknown>;
}
interface Sdk {
  startup(p: { options: Record<string, unknown>; initializeTimeoutMs: number }): Promise<{ query(prompt: AsyncIterable<unknown>): Run; close(): void }>;
}
interface ToolServer {
  server: { setRequestHandler(schema: unknown, fn: (req: { params?: Record<string, unknown> }) => Promise<object>): void };
}

/** The answer to "may this tool run with this input?". */
export type MayUse = { behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string };

/** What a process gets beside its limits. */
export interface SdkMore {
  /** Tools of ours, served inside this program. */
  server?: {
    name: string;
    tools: HandTool[];
    /** Where a call of one goes. */
    forward: Forward;
    /** How long one call may take. */
    callMs?: number;
  };
  /** Asked before every tool call that is not allowed ahead of time (the app runner's gate). */
  mayUse?: (tool: string, input: Record<string, unknown>, id: string) => Promise<MayUse>;
}

export interface SdkStart extends SdkMore {
  bin: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  killWaitMs: number;
  /** The SDK's own options: prompt, effort, model, what is allowed. */
  options: Record<string, unknown>;
}

/** The brain's tools as a server inside this program. The answers are made by the same code as those of the helper process (hands-mcp.ts). */
async function toolServer(o: NonNullable<SdkMore['server']>): Promise<object> {
  const { McpServer } = (await load(`${MCP}/server/mcp.js`)) as { McpServer: new (info: object, more: object) => ToolServer };
  const { ListToolsRequestSchema, CallToolRequestSchema } = (await load(`${MCP}/types.js`)) as Record<string, unknown>;
  const instance = new McpServer({ name: o.name, version: '1.0.0' }, { capabilities: { tools: {} } });
  const say = async (method: string, params?: Record<string, unknown>): Promise<object> => ((await answer({ id: 1, method, ...(params ? { params } : {}) }, o.forward, o.tools)) as { result: object }).result;
  instance.server.setRequestHandler(ListToolsRequestSchema, () => say('tools/list'));
  instance.server.setRequestHandler(CallToolRequestSchema, (req) => say('tools/call', req.params));
  return { type: 'sdk', name: o.name, instance, timeout: o.callMs ?? TOOL_MS };
}

/** The question before a tool call. Looked at again after the answer: a stop while his card waited takes back a yes given in the same moment. */
export function unlessStopped(mayUse: NonNullable<SdkMore['mayUse']>, stopping: () => boolean): (tool: string, input: Record<string, unknown>, at: { toolUseID: string }) => Promise<MayUse> {
  const no: MayUse = { behavior: 'deny', message: 'He stopped this. Do nothing more.' };
  return async (tool, input, at) => {
    if (stopping()) return no;
    const said = await mayUse(tool, input, at.toolUseID);
    return stopping() ? no : said;
  };
}

export function sdkChild(o: SdkStart): OffChild {
  let gone = false;
  let killed = false;
  let real: ReturnType<typeof spawnOff> | undefined;
  let waiting: Awaited<ReturnType<Sdk['startup']>> | undefined;
  /** The request being answered, until its result is in. */
  let run: Run | undefined;
  /** He said stop: from here no tool call is carried out, whatever the model still sends. */
  let stopping = false;
  let over = (): void => undefined;
  const answered = new Promise<void>((go) => (over = go));
  const ended = new AbortController();
  const child: OffChild = {
    get pid() {
      return real?.pid;
    },
    get gone() {
      return gone;
    },
    get code() {
      return real?.code ?? null;
    },
    onData: undefined,
    onEnd: undefined,
    onSpawned: undefined,
    onSlow: undefined,
    end(input) {
      void ask(input);
    },
    kill() {
      if (killed) return;
      killed = true;
      // The process first: he said stop, so nothing waits for a tidy close.
      real?.kill();
      ended.abort();
      waiting?.close();
      over();
      finish();
    },
    async stop() {
      stopping = true;
      let said = false;
      let timer: NodeJS.Timeout | undefined;
      if (run && !killed && !gone) {
        const stopped = run.interrupt().then(() => answered);
        said = await Promise.race([stopped.then(() => !killed, () => false), new Promise<boolean>((go) => (timer = setTimeout(() => go(false), STOP_MS)))]);
        clearTimeout(timer);
      }
      child.kill();
      return said ? 'said so' : 'ended';
    },
    killNow() {
      real?.killNow();
    },
  };
  const finish = (e?: Error): void => {
    if (gone) return;
    gone = true;
    child.onEnd?.(e);
  };

  /** The SDK starts its process through this: off the bot's own thread, as every process is (off-thread.ts). */
  const spawnClaudeCodeProcess = (how: { command: string; args: string[]; cwd?: string; env: NodeJS.ProcessEnv }): object => {
    const p = (real = spawnOff(how.command, how.args, { cwd: how.cwd ?? o.cwd, env: how.env, killWaitMs: o.killWaitMs }));
    const stdout = new PassThrough();
    const events = new EventEmitter();
    p.onSlow = (what, ms) => child.onSlow?.(what, ms);
    p.onSpawned = () => (killed ? p.kill() : child.onSpawned?.());
    p.onData = (d) => void stdout.write(d);
    p.onEnd = (e) => {
      stdout.end();
      if (e) events.emit('error', e);
      else events.emit('exit', p.code, null);
    };
    const stdin = new Writable({
      decodeStrings: false,
      write: (d: string | Buffer, _enc, next) => {
        p.write(String(d));
        next();
      },
      final: (next) => {
        p.end('');
        next();
      },
    });
    return Object.assign(events, {
      stdin,
      stdout,
      kill: () => {
        p.kill();
        return true;
      },
      get killed() {
        return killed;
      },
      get exitCode() {
        return p.gone ? (p.code ?? 1) : null;
      },
    });
  };

  const ready = (async () => {
    const { startup } = (await load(SDK)) as Sdk;
    const s = o.server;
    const forward: Forward = async (name, args) => (stopping ? { text: 'He stopped this. Do nothing more.', isError: true } : s!.forward(name, args));
    const mcpServers = s ? { [s.name]: await toolServer({ ...s, forward }) } : undefined;
    const canUseTool = o.mayUse ? unlessStopped(o.mayUse, () => stopping) : undefined;
    if (killed) throw new Error('stopped');
    waiting = await startup({ initializeTimeoutMs: START_MS, options: { ...o.options, ...(mcpServers ? { mcpServers } : {}), ...(canUseTool ? { canUseTool } : {}), pathToClaudeCodeExecutable: o.bin, cwd: o.cwd, env: o.env, abortController: ended, spawnClaudeCodeProcess } });
    if (killed) waiting.close();
    return waiting;
  })();
  ready.catch((e: unknown) => finish(e instanceof Error ? e : new Error(String(e))));

  const ask = async (line: string): Promise<void> => {
    try {
      const said = JSON.parse(line) as object;
      run = (await ready).query(
        (async function* () {
          yield { ...said, parent_tool_use_id: null };
          // The way in stays open until the answer is there: a stop goes through it.
          await answered;
        })(),
      );
      for await (const m of run) {
        if (gone) return;
        child.onData?.(`${JSON.stringify(m)}\n`);
        // One request per process, so the first result is the end of it.
        if ((m as { type?: string }).type === 'result') break;
      }
      run = undefined;
      over();
      finish();
    } catch (e) {
      finish(killed ? undefined : e instanceof Error ? e : new Error(String(e)));
    }
  };
  return child;
}
