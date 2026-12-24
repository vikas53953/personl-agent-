/**
 * Steps: what the brain is doing right now, read from Claude Code's stream-json output
 * (`--output-format stream-json --verbose`), one line at a time.
 *
 * A step carries the kind and the bare tool name only. Never the tool input and never the
 * model's text: those can hold his mail, a page he forwarded, or anything a stranger wrote.
 */

export type Step = { kind: 'tool'; name: string } | { kind: 'text' };

/** The prefix Claude Code puts before the hands tools (see hands-tools.ts). */
const HANDS_PREFIX = 'mcp__hands__';
/** A line longer than this is not read at all. A whole picture page fits well under it. */
const MAX_LINE = 16 * 1024 * 1024;
/** A tool name is short and plain. Anything else is not a name. */
const NAME = /^[A-Za-z0-9_-]{1,64}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The bare tool name, or undefined when it is not a plain name. */
function toolName(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const name = v.startsWith(HANDS_PREFIX) ? v.slice(HANDS_PREFIX.length) : v;
  return NAME.test(name) ? name : undefined;
}

/** One content block as a step: a tool call or text. Anything else (thinking, tool results) is none. */
function blockStep(b: unknown): Step | undefined {
  if (!isObj(b)) return undefined;
  if (b.type === 'tool_use' || b.type === 'server_tool_use' || b.type === 'mcp_tool_use') {
    const name = toolName(b.name);
    return name ? { kind: 'tool', name } : undefined;
  }
  if (b.type === 'text') return { kind: 'text' };
  return undefined;
}

/**
 * The step one output line shows, or undefined when it shows none (a system line, a tool
 * result, the final result, a broken or unknown line). Never throws.
 *
 * - `{"type":"assistant","message":{"content":[...]}}`: the last tool call in it, else text.
 * - `{"type":"stream_event","event":{"type":"content_block_start","content_block":{...}}}`
 *   (only with `--include-partial-messages`): the same, as soon as the model starts the block,
 *   so a long picture page shows its step while it is still being written.
 *
 * Lines of a subagent (a non-empty `parent_tool_use_id`) are left out: only the main run counts.
 */
/**
 * M11, live writing: what one output line adds to the text the main run is writing (only with
 * `--include-partial-messages`). `start`: a new block begins, of text or not. `add`: more letters of
 * the text block being written. Undefined for every other line. Never throws.
 */
export function textOf(line: string): { start: 'text' | 'other' } | { add: string } | undefined {
  try {
    if (typeof line !== 'string' || line.length > MAX_LINE) return undefined;
    const t = line.trim();
    if (!t.startsWith('{"type":"stream_event"') && !t.includes('"stream_event"')) return undefined;
    const o: unknown = JSON.parse(t);
    if (!isObj(o) || o.type !== 'stream_event') return undefined;
    if (typeof o.parent_tool_use_id === 'string' && o.parent_tool_use_id !== '') return undefined;
    const ev = o.event;
    if (!isObj(ev)) return undefined;
    if (ev.type === 'content_block_start') return { start: isObj(ev.content_block) && ev.content_block.type === 'text' ? 'text' : 'other' };
    if (ev.type === 'content_block_delta' && isObj(ev.delta) && ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string') return { add: ev.delta.text };
    return undefined;
  } catch {
    return undefined;
  }
}

export function stepOf(line: string): Step | undefined {
  try {
    if (typeof line !== 'string' || line.length > MAX_LINE) return undefined;
    const t = line.trim();
    if (!t.startsWith('{')) return undefined;
    const o: unknown = JSON.parse(t);
    if (!isObj(o)) return undefined;
    if (typeof o.parent_tool_use_id === 'string' && o.parent_tool_use_id !== '') return undefined;

    if (o.type === 'assistant') {
      const msg = o.message;
      if (!isObj(msg) || !Array.isArray(msg.content)) return undefined;
      let text = false;
      for (let i = msg.content.length - 1; i >= 0; i--) {
        const s = blockStep(msg.content[i]);
        if (s?.kind === 'tool') return s;
        if (s?.kind === 'text') text = true;
      }
      return text ? { kind: 'text' } : undefined;
    }

    if (o.type === 'stream_event') {
      const ev = o.event;
      if (!isObj(ev) || ev.type !== 'content_block_start') return undefined;
      return blockStep(ev.content_block);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * 18 Dec (page v10, G5): the end of the answer, seen in the stream. Claude Code prints its closing result line
 * 2 to 4 seconds after the model wrote its last word (measured on the owner's PC); the answer itself is complete
 * the moment the model's message ends with nothing left to do ("end_turn"). `see` is given every output line and
 * returns, at that moment, a result line of the same shape as Claude Code's own, made from the words of that last
 * message. Undefined for every other line. Never throws. Needs `--include-partial-messages`.
 */
export class EndWatch {
  private blocks: string[] = [];
  private model: string | undefined;
  private input = 0;

  see(line: string): string | undefined {
    try {
      if (typeof line !== 'string' || line.length > MAX_LINE) return undefined;
      const t = line.trim();
      if (!t.includes('"stream_event"')) return undefined;
      const o: unknown = JSON.parse(t);
      if (!isObj(o) || o.type !== 'stream_event') return undefined;
      // A helper the brain started writes messages of its own: they are not the answer.
      if (typeof o.parent_tool_use_id === 'string' && o.parent_tool_use_id !== '') return undefined;
      const ev = o.event;
      if (!isObj(ev)) return undefined;
      if (ev.type === 'message_start') {
        this.blocks = [];
        const m = ev.message;
        if (isObj(m)) {
          if (typeof m.model === 'string') this.model = m.model;
          if (isObj(m.usage) && typeof m.usage.input_tokens === 'number') this.input = m.usage.input_tokens;
        }
        return undefined;
      }
      if (ev.type === 'content_block_start') {
        if (isObj(ev.content_block) && ev.content_block.type === 'text') this.blocks.push('');
        return undefined;
      }
      if (ev.type === 'content_block_delta') {
        if (isObj(ev.delta) && ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string' && this.blocks.length > 0) this.blocks[this.blocks.length - 1] += ev.delta.text;
        return undefined;
      }
      if (ev.type !== 'message_delta' || !isObj(ev.delta) || ev.delta.stop_reason !== 'end_turn') return undefined;
      const text = this.blocks.filter((b) => b.trim() !== '').join('\n\n');
      const output = isObj(ev.usage) && typeof ev.usage.output_tokens === 'number' ? ev.usage.output_tokens : 0;
      return JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, usage: { input_tokens: this.input, output_tokens: output }, ...(this.model ? { modelUsage: { [this.model]: {} } } : {}) });
    } catch {
      return undefined;
    }
  }
}
