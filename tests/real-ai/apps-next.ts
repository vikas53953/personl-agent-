// "Is the event Jigri named really the next one?", checked on the owner's PC without anything of his calendar leaving it.
//
//   node --disable-warning=ExperimentalWarning dist/tests/real-ai/apps-next.js <file>
//
// <file> holds Jigri's whole reply to "what's the next thing on my calendar". The check reads the coming 14 days from Google Calendar
// through the runner the bot uses, takes the events from what the calendar's own tool returned (not from what the model says), and
// looks for the next one's title and time in the reply. It prints only yes or no, counts and seconds; no title and no time.
// SAFE BY BUILD: the gate lets a call through only when the bot's own rule calls it a lookup; everything else is refused.
// Run it right after the chat: an event that starts in between would make another one the next.
import { readFileSync } from 'node:fs';
import { ClaudeAppRunner, pickApp, type AppCall, type GateAnswer } from '../../src/apps/app-runner.js';
import { judge } from '../../src/apps/policy.js';
import { emptyAnswer, eventsIn, namesNext, resultTexts, saysNone } from './app-results.js';

const [file] = process.argv.slice(2);
const APP = 'Google Calendar';
let runner: ClaudeAppRunner | undefined;
let code = 1;
try {
  if (!file) throw new Error("give the file that holds Jigri's reply");
  const reply = readFileSync(file, 'utf8').trim();
  if (reply.length < 2) throw new Error('the file holds no reply');
  runner = new ClaudeAppRunner(process.env.AGENT_MODEL?.trim() || undefined);
  const app = pickApp(await runner.apps(true), APP);
  if (!app || app.state !== 'connected') throw new Error(`${APP} is not connected: not run, needs login`);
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
  const at = Date.now();
  const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
  await runner.run(app, `List the events of my main calendar from now until ${day(at + 14 * 86_400_000)}, ordered by start time, up to 15. One call. Then answer only: done.`, { gate, watch: (l) => got.push(...resultTexts(l)) });
  const events = eventsIn(got);
  const r = namesNext(reply, events, at, process.env.AGENT_TZ?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone);
  console.log(`lookup calls ${calls}, refused calls ${refused}, events read ${events.length}, ${((Date.now() - t) / 1000).toFixed(1)} s`);
  const none = emptyAnswer(got);
  if (none.empty) {
    console.log(`the calendar answered with no event for the next 14 days (its fields: ${none.keys.join(', ') || 'none'})`);
    console.log(`the reply says that nothing is coming up: ${saysNone(reply) ? 'YES' : 'NO'}`);
    code = saysNone(reply) ? 0 : 2;
  } else if (got.length === 0 || (events.length === 0 && !/"?events"?/i.test(got.join(' ')))) console.log("INCONCLUSIVE: the calendar's answer was not seen or could not be read");
  else if (r.next === 0) console.log('INCONCLUSIVE: no event with a start time in the next 14 days, so there is nothing to compare');
  else {
    console.log(`the reply holds the title of the next event: ${r.title ? 'YES' : 'NO'}`);
    console.log(`the reply holds its start time: ${r.time ? 'YES' : 'NO'}`);
    code = r.title && r.time ? 0 : 2;
  }
} catch (e) {
  console.log(`INCONCLUSIVE: ${e instanceof Error ? e.message : 'error'}`);
} finally {
  runner?.close();
}
process.exitCode = code;
