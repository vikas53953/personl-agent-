// "Is the thing Jigri named really in the app?", checked on the owner's PC without the name leaving it.
//
//   node --disable-warning=ExperimentalWarning dist/tests/real-ai/apps-has.js <app> <file>
//
// <file> holds one line: the title (of a page, a file, a mail) that Jigri gave in a test chat. The check asks the app, through the
// runner the bot uses, to search for it, and looks for the title in what the app's own tools returned (not in what the model says).
// It prints only yes or no, counts and seconds. The title and what the app returned are never printed or stored.
// SAFE BY BUILD: the gate lets a call through only when the bot's own rule calls it a lookup; everything else is refused.
import { readFileSync } from 'node:fs';
import { ClaudeAppRunner, pickApp, type AppCall, type GateAnswer } from '../../src/apps/app-runner.js';
import { judge } from '../../src/apps/policy.js';

const [want, file] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const plain = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Every piece of text inside the tool results of one output line. */
function resultTexts(line: string): string[] {
  let o: { type?: string; message?: { content?: unknown } };
  try {
    o = JSON.parse(line) as typeof o;
  } catch {
    return [];
  }
  if (o.type !== 'user' || !Array.isArray(o.message?.content)) return [];
  const out: string[] = [];
  const walk = (x: unknown): void => {
    if (typeof x === 'string') out.push(x);
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  };
  for (const b of o.message.content as { type?: string; content?: unknown }[]) if (b?.type === 'tool_result') walk(b.content);
  return out;
}

let runner: ClaudeAppRunner | undefined;
let code = 1;
try {
  if (!want || !file) throw new Error('give the app and the file that holds the title');
  const title = readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  const key = plain(title);
  if (key.length < 2 || title.length > 300) throw new Error('the file holds no usable title');
  runner = new ClaudeAppRunner(process.env.AGENT_MODEL?.trim() || undefined);
  const app = pickApp(await runner.apps(true), want);
  if (!app || app.state !== 'connected') throw new Error(`${want} is not connected`);
  let calls = 0;
  let refused = 0;
  const gate = async (c: AppCall): Promise<GateAnswer> => {
    if (judge(c.tool, app.name).kind === 'look') {
      calls++;
      return { allow: true };
    }
    refused++;
    return { allow: false, message: 'Not approved in this check. Nothing was done. Stop here.' };
  };
  const got: string[] = [];
  const t = Date.now();
  await runner.run(app, `Search for the item with exactly this title and say whether it exists: ${JSON.stringify(title)}. Use one search.`, { gate, watch: (l) => got.push(...resultTexts(l)) });
  // The app's results are often JSON inside text, with their own escapes: both readings are searched.
  const hay = plain(got.join('\n') + '\n' + got.join('\n').replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1'));
  const found = hay.includes(key);
  console.log(`the title Jigri gave is in what ${app.label} itself returned: ${found ? 'YES' : 'NO'}`);
  console.log(`lookup calls ${calls}, refused calls ${refused}, tool results read ${got.length > 0 ? 'yes' : 'no'} (${hay.length} characters), ${((Date.now() - t) / 1000).toFixed(1)} s`);
  if (got.length === 0) console.log('INCONCLUSIVE: no tool result was seen, so NO above proves nothing');
  code = found ? 0 : 2;
} catch (e) {
  console.log(`INCONCLUSIVE: ${e instanceof Error ? e.message : 'error'}`);
} finally {
  runner?.close();
}
process.exitCode = code;
