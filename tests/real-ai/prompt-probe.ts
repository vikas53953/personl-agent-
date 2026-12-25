// Does the model answer at all with Jigri's prompt? One short made-up message per prompt, real AI, no bot, no tools, nothing of the owner's.
//
//   AGENT_MODEL=claude-opus-5-5 node --disable-warning=ExperimentalWarning dist/tests/real-ai/prompt-probe.js [--with-notes]
//
// --with-notes also asks with the sentence of 25 Dec that had the brain write its workings into the reply, to show what it does.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentPrompt } from '../../src/agent/agent-prompt.js';
import { claudeEnv, resultOf, whyFailed } from '../../src/agent/claude-proc.js';
import { findClaude } from '../../src/agent/find-claude.js';

const NOTES =
  ' Your reply and your own workings are two different places: if anything has to be worked out or corrected in writing, at the start or halfway (which language, what tone, whether to tap), it goes between <mynote> and </mynote>, which the app takes out before he sees anything. Outside those tags stands only what you say to him.';
const now = agentPrompt(true, true, undefined, [], true);
const at = now.indexOf('your words start on the line after it.') + 'your words start on the line after it.'.length;
const prompts: [string, string][] = [['the prompt as it is now', now]];
if (process.argv.includes('--with-notes')) prompts.push(['the same with the notes sentence', now.slice(0, at) + NOTES + now.slice(at)]);
const model = process.env.AGENT_MODEL?.trim() || 'claude-opus-5-5';
const cwd = mkdtempSync(join(tmpdir(), 'prompt-probe-'));
let failed = 0;
for (const [what, prompt] of prompts) {
  const began = Date.now();
  const r = spawnSync(
    findClaude(),
    ['-p', '--tools', '', '--strict-mcp-config', '--setting-sources', 'project', '--disable-slash-commands', '--no-session-persistence', '--max-turns', '1', '--effort', 'low', '--system-prompt', prompt, '--output-format', 'stream-json', '--verbose', '--model', model],
    { cwd, env: claudeEnv(), encoding: 'utf8', input: '<owner>hey, what is 17 times 23?</owner>', timeout: 90_000, maxBuffer: 20_000_000 },
  );
  const out = resultOf(r.stdout ?? '');
  const category = /"category":"([a-z_]{1,40})"/.exec(r.stdout ?? '')?.[1] ?? 'none given';
  const ok = out !== undefined && !out.is_error && /391/.test(out.result ?? '');
  if (!ok && what === prompts[0]![0]) failed++;
  console.log(`${what}: ${ok ? 'ANSWERED' : 'NO ANSWER'} after ${Date.now() - began} ms${ok ? '' : `${out ? whyFailed(out) : ` [no result line, exit ${r.status}]`}, refusal category ${category}`}`);
}
rmSync(cwd, { recursive: true, force: true });
process.exitCode = failed ? 1 : 0;
