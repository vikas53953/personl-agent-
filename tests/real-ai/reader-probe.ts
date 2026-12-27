// What the web reader was given, beside what it wrote. The app keeps no search results, so where a figure came from cannot be told later.
// Real AI and the real web, no bot, nothing of the owner's: give it public lookups only.
//
//   AGENT_MODEL=claude-opus-5-5 node --disable-warning=ExperimentalWarning dist/tests/real-ai/reader-probe.js <out folder> "<lookup>" ["<lookup>" ...]
//
// Per lookup: <n>-final.txt (what the app takes), <n>-result.txt (the reader's words) and <n>-given.txt (every tool call and all the text it got back), and one printed line
// for each figure of a fact line: is it in the text given back at all, and is that page's address in it?
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeEnv, resultOf, whyFailed } from '../../src/agent/claude-proc.js';
import { ClaudeCodeReader, readerClock } from '../../src/agent/reader.js';
import { onlyFromPages, webRead } from '../../src/agent/web-pages.js';
import { onlySourced } from '../../src/links.js';
import { findClaude } from '../../src/agent/find-claude.js';

const [folder, ...lookups] = process.argv.slice(2);
if (!folder || lookups.length === 0) {
  console.error('usage: reader-probe.js <out folder> "<lookup>" ["<lookup>" ...]');
  process.exit(2);
}
const model = process.env.AGENT_MODEL?.trim() || 'claude-opus-5-5';
mkdirSync(folder, { recursive: true });
const reader = new ClaudeCodeReader(model);
const args = reader.args().filter((a, i, all) => a !== '--input-format' && all[i - 1] !== '--input-format');
reader.close();
const cwd = mkdtempSync(join(tmpdir(), 'reader-probe-'));

const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => textOf((x as { text?: unknown }).text ?? '')).join('\n') : '');

for (const [i, lookup] of lookups.entries()) {
  const began = Date.now();
  const r = spawnSync(findClaude(), args, {
    cwd,
    env: claudeEnv(),
    encoding: 'utf8',
    input: `Now: ${readerClock(new Date(), 'Asia/Kolkata')}. Lookup: ${lookup}`,
    timeout: 120_000,
    maxBuffer: 50_000_000,
  });
  const given: string[] = [];
  const results: string[] = [];
  for (const line of (r.stdout ?? '').split('\n')) {
    let o: { type?: string; message?: { content?: unknown } };
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!Array.isArray(o.message?.content)) continue;
    for (const c of o.message.content as { type?: string; name?: string; input?: unknown; content?: unknown }[]) {
      if (c.type === 'tool_use') given.push(`=== CALL ${c.name} ${JSON.stringify(c.input)}`);
      if (c.type === 'tool_result') {
        results.push(textOf(c.content));
        given.push(`=== GIVEN BACK\n${results.at(-1)}`);
      }
    }
  }
  const out = resultOf(r.stdout ?? '');
  const text = out?.result ?? '';
  writeFileSync(join(folder, `${i + 1}-result.txt`), text);
  writeFileSync(join(folder, `${i + 1}-given.txt`), given.join('\n'));
  console.log(`\n${i + 1}. "${lookup}": ${Date.now() - began} ms, ${results.length} results given back${out && !out.is_error ? '' : `, FAILED${out ? whyFailed(out) : ` (no result line, exit ${r.status})`}`}`);
  const all = results.join('\n');
  for (const fact of text.split('\n').filter((l) => /\|\s*as of/i.test(l))) {
    const url = /https?:\/\/\S+/.exec(fact)?.[0] ?? '';
    const figures = [...new Set(fact.split('|')[0]!.match(/\d+(?:,\d+)*(?:\.\d+)?/g) ?? [])];
    console.log(`   ${fact.trim()}`);
    console.log(`     address given back: ${url !== '' && all.includes(url) ? 'yes' : 'NO'}; figures: ${figures.map((f) => `${f} ${all.includes(f) ? 'given' : 'NOT GIVEN'}`).join(', ') || 'none'}`);
  }
  const read = webRead(r.stdout ?? '');
  const kept = onlyFromPages(text, read);
  const final = onlySourced(kept.text);
  writeFileSync(join(folder, `${i + 1}-final.txt`), final);
  console.log(`   pages opened: ${read.pages.map((p) => `${p.url} (${p.text.length})`).join(', ') || 'none'}; facts moved ${kept.moved}, left out ${kept.dropped}`);
  console.log(`   WHAT THE APP TAKES:\n${final.replace(/^/gm, '     ')}`);
}
rmSync(cwd, { recursive: true, force: true });
