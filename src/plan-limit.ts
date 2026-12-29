import { shortWhen, formatWhen } from './time.js';

/**
 * M13: the Claude plan's limit, read from what Claude Code prints (docs/feel/M13-plan-limit.md). On; AGENT_PLAN_LIMIT=0 switches it off.
 *
 * `limitNews` follows classifyRateLimitEvent in NanoClaw (github.com/nanocoai/nanoclaw, 622e16e,
 * container/agent-runner/src/providers/claude.ts): the news also comes when all is well, only "rejected" is a block, and the
 * end time may be in seconds or milliseconds. NanoClaw's licence:
 *
 * MIT License
 *
 * Copyright (c) 2026 Gavriel
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
export interface Limit {
  /** Claude Code's name for it: five_hour, seven_day, seven_day_opus, ... */
  type?: string;
  /** When it ends. Undefined when that was not said, or cannot be true. */
  ends?: Date;
}

/** A run that the plan's limit ended. Its message is the usual one for the log, without any text of the model's. */
export class PlanLimit extends Error {
  constructor(message: string, readonly limit: Limit) {
    super(message);
  }
}

/** Read at each use: the settings file is read after the imports. */
export const sayLimits = (): boolean => process.env.AGENT_PLAN_LIMIT?.trim() !== '0';

const EVENT = '"rate_limit_event"';
/** A weekly limit ends within seven days. Anything further off is not an end time. */
const FURTHEST_MS = 8 * 24 * 3600_000;

/** The last news about the limit in a run's output, when it says that the plan refused the request. */
function limitNews(out: string, now: Date): Limit | undefined {
  const lines = out.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.includes(EVENT)) continue;
    let o: { type?: unknown; rate_limit_info?: { status?: unknown; resetsAt?: unknown; rateLimitType?: unknown; errorCode?: unknown } | null };
    try {
      o = JSON.parse(lines[i]!);
    } catch {
      continue;
    }
    // The words may also stand in a message's text.
    if (o?.type !== 'rate_limit_event') continue;
    const info = o.rate_limit_info;
    if (info?.status !== 'rejected') return undefined;
    const type = typeof info.rateLimitType === 'string' ? { type: info.rateLimitType } : {};
    // Out of paid credits: that does not end by waiting, so no time is told.
    if (info.errorCode === 'credits_required' || typeof info.resetsAt !== 'number') return type;
    const at = info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt;
    const left = at - now.getTime();
    return left > 0 && left < FURTHEST_MS ? { ...type, ends: new Date(at) } : type;
  }
  return undefined;
}

/** The error of a run that ended badly: a PlanLimit when the plan's limit was the cause, else a plain one. */
export function runError(message: string, result: { api_error_status?: unknown }, out: string, now: Date = new Date()): Error {
  const limit = sayLimits() && result.api_error_status === 429 ? limitNews(out, now) : undefined;
  return limit ? new PlanLimit(message, limit) : new Error(message);
}

/** "my Claude plan's 5-hour limit is used up until 11:40 pm IST" */
export function limitWords(limit: Limit, now: Date, tz: string): string {
  const name = limit.type === 'five_hour' ? '5-hour limit' : limit.type?.startsWith('seven_day') ? 'weekly limit' : 'limit';
  const what = `my Claude plan's ${name} is used up`;
  if (!limit.ends) return `${what}, and I can't see when it ends`;
  // Up to the next full minute: asked at the minute named, it must be over.
  const ends = new Date(Math.ceil(limit.ends.getTime() / 60_000) * 60_000);
  return `${what} until ${shortWhen(ends, now, tz)} ${formatWhen(ends, tz).split(' ').at(-1)}`;
}

/** The whole answer to a message that the limit kept from being answered. */
export function limitLine(limit: Limit, now: Date, tz: string): string {
  const words = limitWords(limit, now, tz);
  return `M${words.slice(1)}. ${limit.ends ? "I can't answer before that, so ask me again then." : "Ask me again in a while."} Your reminders still work.`;
}

/** For the log: the limit's name and its end, nothing else. */
export function limitNote(limit: Limit): string {
  return `plan limit: ${/^[a-z_]{1,40}$/.exec(limit.type ?? '')?.[0] ?? 'not named'}, ends ${limit.ends?.toISOString() ?? 'not known'}`;
}
