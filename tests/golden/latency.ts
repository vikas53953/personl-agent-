import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentBrain, renderForAgent } from '../../src/agent/agent-brain.js';
import { claudeEnv, userLine } from '../../src/agent/claude-proc.js';
import { findClaude } from '../../src/agent/find-claude.js';

// node dist/tests/golden/latency.js
//
// Where do the seconds of one plain chat answer go? Starts the brain's own Claude Code process exactly as the bot does
// (same arguments, same prompt, same tools), lets it wait until it is ready, sends one message, and prints when each
// kind of output line arrives. A few variants side by side (model, thinking). Real AI on the owner's sign-in; nothing is
// sent to any chat and no tool can do anything (the tool folder is nobody's). Measurement only.

const bin = findClaude();
const WAIT_MS = Number(process.env.LAT_WAIT_MS ?? 20_000);
const note = 'Now: Friday 18 December 2026, 10:00 (Asia/Kolkata).\n\nYou know nothing about him yet.';

interface Variant {
  name: string;
  model?: string;
  effort: string;
  env?: Record<string, string>;
  text?: boolean;
}

const VARIANTS: Variant[] = [
  { name: 'today (default model, low)', effort: 'low' },
  { name: 'default model, low, thinking off', effort: 'low', env: { MAX_THINKING_TOKENS: '0' } },
  { name: 'default model, no tools (text brain)', effort: 'low', text: true },
  { name: 'opus, low', model: 'opus', effort: 'low' },
  { name: 'sonnet, low', model: 'sonnet', effort: 'low' },
  { name: 'sonnet, low, thinking off', model: 'sonnet', effort: 'low', env: { MAX_THINKING_TOKENS: '0' } },
  { name: 'haiku, low', model: 'haiku', effort: 'low' },
];
const only = process.env.LAT_ONLY?.split(',').map((s) => s.trim());
const MESSAGES = ['hey', "what's 18% of 2,450"];

interface Marks {
  ready?: number;
  firstEvent?: number;
  firstThinking?: number;
  firstText?: number;
  assistant?: number;
  result?: number;
  exit?: number;
  model?: string;
  out?: number;
  text?: string;
  error?: string;
}

async function one(v: Variant, message: string): Promise<Marks> {
  const brain = new AgentBrain(v.model, v.effort);
  brain.poke = true;
  brain.lead = true;
  await brain.start();
  const args = v.text ? brain.textArgs() : brain.args(v.effort, 0);
  const cwd = mkdtempSync(join(tmpdir(), 'agent-latency-'));
  const started = Date.now();
  const child = spawn(bin, [...args, ...(v.text ? [] : [])], { cwd, shell: false, windowsHide: true, env: { ...claudeEnv(), ...(v.env ?? {}) } });
  const m: Marks = {};
  let sentAt = 0;
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stderr.resume();
  child.stdin.on('error', () => undefined);
  const done = new Promise<void>((resolve) => {
    child.on('close', () => {
      m.exit = Date.now() - sentAt;
      resolve();
    });
    child.on('error', (e) => {
      m.error = e.message;
      resolve();
    });
  });
  child.stdout.on('data', (d: string) => {
    buf += d;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('{')) continue;
      let o: { type?: string; subtype?: string; event?: { type?: string; delta?: { type?: string } }; result?: string; is_error?: boolean; usage?: { output_tokens?: number }; modelUsage?: Record<string, unknown> };
      try {
        o = JSON.parse(line) as typeof o;
      } catch {
        continue;
      }
      if (sentAt === 0) {
        if (o.type === 'system' && o.subtype === 'init') m.ready = Date.now() - started;
        continue;
      }
      const at = Date.now() - sentAt;
      if (o.type === 'system' && o.subtype === 'init') m.ready ??= -at; // printed only after input: nothing was ready before
      if (o.type === 'stream_event') {
        m.firstEvent ??= at;
        if (o.event?.delta?.type === 'thinking_delta') m.firstThinking ??= at;
        if (o.event?.delta?.type === 'text_delta') m.firstText ??= at;
      }
      if (o.type === 'assistant') m.assistant = at;
      if (o.type === 'result') {
        m.result = at;
        m.out = o.usage?.output_tokens;
        m.model = Object.keys(o.modelUsage ?? {}).join('+');
        m.text = o.is_error ? '(error)' : (o.result ?? '').replace(/\s+/g, ' ').slice(0, 60);
      }
    }
  });
  await new Promise((r) => setTimeout(r, WAIT_MS));
  sentAt = Date.now();
  child.stdin.end(userLine(renderForAgent([{ role: 'user', text: message }], note, v.text === true)));
  const timer = setTimeout(() => child.kill(), 120_000);
  await done;
  clearTimeout(timer);
  brain.close();
  return m;
}

const ms = (n?: number): string => (n === undefined ? '   -  ' : `${(n / 1000).toFixed(1).padStart(5)}s`);
console.log(`Each process waited ${WAIT_MS / 1000} s before its message, as a ready spare does. Times are seconds after the message was sent.`);
console.log('variant | message | ready(start->init) | first event | first thinking | first word | whole message | result line | process end | out tokens | model | reply');
for (const v of VARIANTS) {
  if (only && !only.some((o) => v.name.includes(o))) continue;
  for (const message of MESSAGES) {
    const m = await one(v, message);
    console.log([v.name, message, ms(m.ready), ms(m.firstEvent), ms(m.firstThinking), ms(m.firstText), ms(m.assistant), ms(m.result), ms(m.exit), m.out ?? '-', m.model ?? '-', m.error ?? m.text ?? '-'].join(' | '));
  }
}
process.exit(0);
