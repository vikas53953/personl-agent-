import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Counts the programs on the PC before and after a run, and ends whatever the run started and left behind.
//
// Why: ending a bot with its process tree misses a program whose own parent has already gone. On 25 Dec 2026 that left 30 copies
// of one helper running, with half the PC busy. So while a run goes on, every program that descends from it is written down
// (number and start time), and at the end those still there are ended. Nothing else on the PC is ever ended: a program whose
// descent is only likely (its parent had already gone at the last look) is told and left alone.
//
// The player (play.ts) uses this by itself. For any other test command:
//   node dist/tests/golden/programs.js -- node dist/tests/real-ai/gate-rules.js
// It ends with an error code when a program of the run is still there, or when a new helper without a parent cannot be explained.
//
// Not covered: a run that is itself ended by force. Nothing in it can still act then.

export interface Program {
  pid: number;
  ppid: number;
  /** When it started, in ms. With the number it names one program for good: Windows gives a number out again. */
  born: number;
  name: string;
}

export interface Look {
  /** Just before the list was read, on the same clock as the start times. */
  at: number;
  list: Program[];
}

const POLL_MS = 5000;
/** Longer than this without a list during the run: too much may have been missed to call it clean. */
const BLIND_MS = 60_000;
/** The kinds a test run starts. They are the ones counted and the ones looked at when a parentless one turns up. */
const KINDS = ['bun', 'cmd', 'node', 'claude', 'chrome', 'chrome-headless-shell', 'msedge', 'python', 'python3'];

const key = (p: Program): string => `${p.pid}:${p.born}`;
const kind = (p: Program): string => p.name.toLowerCase().replace(/\.exe$/, '');

export class Family {
  private readonly ours = new Map<string, { p: Program; seen: number }>();
  private readonly root: Program;
  private readonly known: Set<string>;

  constructor(
    rootPid: number,
    private readonly before: Look,
  ) {
    const root = before.list.find((p) => p.pid === rootPid);
    if (!root) throw new Error('the list of programs does not hold this run itself');
    this.root = root;
    this.known = new Set(before.list.map(key));
  }

  /** How many programs the run has started so far, as far as they were seen. */
  get started(): number {
    return this.ours.size;
  }

  /** The numbers of this file's own list readers, which end by themselves and are not part of the run. */
  private readonly readers = new Set<number>();

  reader(pid: number): void {
    this.readers.add(pid);
    for (const [k, o] of this.ours) if (this.isReader(o.p)) this.ours.delete(k);
  }

  private isReader(p: Program): boolean {
    return p.ppid === this.root.pid && this.readers.has(p.pid) && kind(p) === 'powershell';
  }

  /** Writes down every program in this list that descends from the run, also through parents that have gone since. */
  note(look: Look): void {
    const alive = new Set(look.list.map(key));
    for (const o of this.ours.values()) if (alive.has(key(o.p))) o.seen = Math.max(o.seen, look.at);
    for (let grew = true; grew; ) {
      grew = false;
      for (const p of look.list) {
        if (this.isReader(p) || this.ours.has(key(p)) || this.known.has(key(p)) || !this.isChild(p, alive)) continue;
        this.ours.set(key(p), { p, seen: look.at });
        grew = true;
      }
    }
  }

  private isChild(p: Program, alive: Set<string>): boolean {
    if (p.ppid === this.root.pid) return p.born >= this.root.born;
    for (const o of this.ours.values())
      // Windows gives numbers out again, so the parent must surely have held its number when the child started: it is still
      // there, or it was seen after that moment.
      if (o.p.pid === p.ppid && p.born >= o.p.born && (alive.has(key(o.p)) || p.born <= o.seen)) return true;
    return false;
  }

  /** What the run started and is still there. */
  left(look: Look): Program[] {
    this.note(look);
    return look.list.filter((p) => this.ours.has(key(p)));
  }

  /**
   * New since the run began, of a kind tests start, with no parent any more, and not surely the run's. Told, never ended.
   * `likely`: the parent's number was once held by a program of the run.
   */
  strays(look: Look): { likely: Program[]; others: Program[] } {
    const byPid = new Map(look.list.map((p) => [p.pid, p] as const));
    const all = look.list.filter((p) => {
      const parent = byPid.get(p.ppid);
      return !this.known.has(key(p)) && !this.ours.has(key(p)) && KINDS.includes(kind(p)) && (parent === undefined || parent.born > p.born || parent.pid === 1);
    });
    const numbers = new Set([...this.ours.values()].map((o) => o.p.pid));
    return { likely: all.filter((p) => numbers.has(p.ppid)), others: all.filter((p) => !numbers.has(p.ppid)) };
  }
}

export function count(look: Look): string {
  const n = new Map<string, number>();
  for (const p of look.list) if (KINDS.includes(kind(p))) n.set(kind(p), (n.get(kind(p)) ?? 0) + 1);
  return KINDS.filter((k) => n.has(k)).map((k) => `${k} ${n.get(k)}`).join(', ') || 'none';
}

/** A first line "@ time", then one program per line: number, parent's number, start in ms, name. Undefined when it is not a whole list. */
export function parse(text: string): Look | undefined {
  const at = /^@ (\d+)\r?$/m.exec(text);
  const list = text.split(/\r?\n/).flatMap((l) => {
    const m = /^(\d+) (\d+) (\d+) (.+)$/.exec(l.trim());
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), born: Number(m[3]), name: m[4]! }] : [];
  });
  return at && list.length > 0 ? { at: Number(at[1]), list } : undefined;
}

const PS_LIST = `'@ ' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name | Where-Object { $_.ProcessId -ne $PID -and $_.CreationDate } | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), $_.Name }`;
const PS_ARGS = ['-NoProfile', '-NonInteractive', '-Command'];

/** Ends exactly these programs. On Windows each one is held first, its start time is compared, and only then is that same one ended. */
function endThese(list: Program[], family: Family): void {
  if (list.length === 0) return;
  if (process.platform !== 'win32') {
    for (const p of list)
      try {
        process.kill(p.pid, 'SIGKILL');
      } catch {
        // It ended by itself in between.
      }
    return;
  }
  const names = list.map((p) => `'${p.pid}:${p.born}'`).join(',');
  const script = `foreach ($x in ${names}) { try { $n, $b = $x -split ':'; $q = [Diagnostics.Process]::GetProcessById([int]$n); $null = $q.Handle; if ([Math]::Abs(([DateTimeOffset]$q.StartTime).ToUnixTimeMilliseconds() - [long]$b) -le 2) { $q.Kill() } } catch { } }`;
  const r = spawnSync('powershell.exe', [...PS_ARGS, script], { stdio: 'ignore', windowsHide: true, timeout: 60_000 });
  if (r.pid) family.reader(r.pid);
}

export function lookNow(reader?: (pid: number) => void): Look {
  if (process.platform === 'win32') {
    const r = spawnSync('powershell.exe', [...PS_ARGS, PS_LIST], { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
    if (r.pid) reader?.(r.pid);
    const look = parse(r.stdout ?? '');
    if (!look) throw new Error('the list of programs could not be read');
    return look;
  }
  // Start times here count from the machine's start, in hundredths of a second.
  const at = Number(readFileSync('/proc/uptime', 'utf8').split(' ')[0]) * 1000;
  const list = readdirSync('/proc').filter((d) => /^\d+$/.test(d)).flatMap((d): Program[] => {
    try {
      const stat = readFileSync(`/proc/${d}/stat`, 'utf8');
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (rest[0] === 'Z') return [];
      return [{ pid: Number(d), ppid: Number(rest[1]), born: Number(rest[19]) * 10, name: stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')) }];
    } catch {
      return [];
    }
  });
  return { at, list };
}

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export class Watch {
  private readonly before = lookNow();
  private readonly family = new Family(process.pid, this.before);
  private sampler?: ChildProcess;
  private timer?: NodeJS.Timeout;
  private done = false;
  private lastList = Date.now();
  private blind = 0;

  constructor(private readonly say: (line: string) => void = console.log) {
    this.say(`programs before the run: ${count(this.before)}`);
    if (process.platform !== 'win32') {
      this.timer = setInterval(() => this.take(lookNow()), POLL_MS);
      this.timer.unref();
      return;
    }
    // One helper that lists again and again, so the run does not start a program every few seconds. It ends itself when this run is gone.
    const loop = `while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { ${PS_LIST}; '.'; Start-Sleep -Milliseconds ${POLL_MS} }`;
    this.sampler = spawn('powershell.exe', [...PS_ARGS, loop], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    this.sampler.on('error', () => this.say('programs: the list could not be followed during the run'));
    if (this.sampler.pid) this.family.reader(this.sampler.pid);
    this.sampler.unref();
    let text = '';
    const pipe = this.sampler.stdout!;
    pipe.setEncoding('utf8');
    pipe.on('data', (d: string) => {
      text += d;
      for (let m = /^\.\r?\n/m.exec(text); m; m = /^\.\r?\n/m.exec(text)) {
        const look = parse(text.slice(0, m.index));
        text = text.slice(m.index + m[0].length);
        if (look && !this.done) this.take(look);
      }
    });
    (pipe as unknown as { unref?: () => void }).unref?.();
  }

  private take(look: Look): void {
    this.blind = Math.max(this.blind, Date.now() - this.lastList);
    this.lastList = Date.now();
    this.family.note(look);
  }

  private now(): Look {
    return lookNow((pid) => this.family.reader(pid));
  }

  /** One look right now, before a bot is stopped: its helpers are all still there with their parents. */
  look(): void {
    if (this.done) return;
    try {
      this.take(this.now());
    } catch (e) {
      this.say(`programs: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Ends what the run started and is still there, and counts again. Between two chats too, so nothing piles up during a long run. */
  sweep(): { look: Look; found: number; left: Program[] } {
    let look = this.now();
    let left = this.family.left(look);
    const found = left.length;
    for (let round = 0; round < 3 && left.length > 0; round++) {
      endThese(left, this.family);
      pause(500);
      look = this.now();
      left = this.family.left(look);
    }
    return { look, found, left };
  }

  /**
   * Ends what the run started and is still there, counts again and tells both numbers. True when nothing is left and nothing is
   * unexplained. Safe inside process.on('exit'): nothing in it waits for an event.
   */
  finish(): boolean {
    if (this.done) return true;
    this.done = true;
    clearInterval(this.timer);
    this.sampler?.kill();
    try {
      this.blind = Math.max(this.blind, Date.now() - this.lastList);
      const { look, found, left } = this.sweep();
      const { likely, others } = this.family.strays(look);
      this.say(`programs after the run: ${count(look)}`);
      this.say(`programs this run started: ${this.family.started} seen, ${found} still there at the end, ${left.length} left after clean-up`);
      const names = (l: Program[]): string => l.map((p) => `${p.name} ${p.pid}`).join(', ');
      if (left.length > 0) this.say(`NOT CLEAN, still running: ${names(left)}`);
      if (likely.length > 0) this.say(`NOT CLEAN, most likely this run's but not sure, so not stopped: ${names(likely)}`);
      if (others.length > 0) this.say(`note, new without a parent and not traced to this run, not stopped: ${names(others)}`);
      if (this.blind > BLIND_MS) this.say(`NOT CLEAN, no list of programs for ${Math.round(this.blind / 1000)} s during the run: something may have been missed`);
      const clean = left.length === 0 && likely.length === 0 && this.blind <= BLIND_MS;
      if (clean) this.say('CLEAN: nothing this run started is left');
      return clean;
    } catch (e) {
      this.say(`NOT CLEAN, could not check: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cmd = process.argv.slice(process.argv.indexOf('--') + 1);
  if (!process.argv.includes('--') || cmd.length === 0) {
    console.error('use: node dist/tests/golden/programs.js -- <command> [arguments]');
    process.exit(2);
  }
  const watch = new Watch();
  const child = spawn(cmd[0] === 'node' ? process.execPath : cmd[0]!, cmd.slice(1), { stdio: 'inherit' });
  const end = (code: number): void => {
    const clean = watch.finish();
    process.exit(clean ? code : code || 3);
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => end(130));
  child.on('error', (e) => {
    console.error(e.message);
    end(1);
  });
  child.on('exit', (code) => {
    watch.look();
    end(code ?? 1);
  });
}
