// "Is the project Jigri named really the one deployed last?", checked on the owner's PC without any name leaving it.
//
//   node --disable-warning=ExperimentalWarning dist/tests/real-ai/apps-last.js <file>
//
// <file> holds Jigri's whole reply to "which of my vercel projects was deployed last". The check reads the newest deployments from Vercel
// through the runner the bot uses, takes them from what Vercel's own tool returned (not from what the model says), and compares the
// newest one's project with the reply. It prints only yes or no, counts and seconds.
// SAFE BY BUILD: the gate lets a call through only when the bot's own rule calls it a lookup; everything else is refused.
// Run it right after the chat: a deployment made in between would be the newest.
import { readFileSync } from 'node:fs';
import { ClaudeAppRunner, pickApp, type AppCall, type GateAnswer } from '../../src/apps/app-runner.js';
import { judge } from '../../src/apps/policy.js';
import { deploymentsIn, namesLast, resultTexts } from './app-results.js';

const [file] = process.argv.slice(2);
const APP = 'Vercel';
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
  await runner.run(app, 'List my 10 newest deployments, over all my projects, newest first. One list_deployments call for each team I have, or one call if there is no team. Then answer only: done.', { gate, watch: (l) => got.push(...resultTexts(l)) });
  const list = deploymentsIn(got);
  console.log(`lookup calls ${calls}, refused calls ${refused}, deployments read ${list.length}, ${((Date.now() - t) / 1000).toFixed(1)} s`);
  if (list.length === 0) console.log("INCONCLUSIVE: no deployment was seen in Vercel's answer, or it could not be read");
  else {
    const r = namesLast(reply, list);
    console.log(`the reply names the project deployed last: ${r.newest ? 'YES' : 'NO'}`);
    console.log(`the reply names another project too: ${r.others > 0 ? 'YES' : 'NO'}`);
    code = r.newest && r.others === 0 ? 0 : 2;
  }
} catch (e) {
  console.log(`INCONCLUSIVE: ${e instanceof Error ? e.message : 'error'}`);
} finally {
  runner?.close();
}
process.exitCode = code;
