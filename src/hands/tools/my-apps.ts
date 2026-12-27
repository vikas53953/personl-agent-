import { ToolRefused } from '../../agent/hands-host.js';
import { errText } from '../../errors.js';
import { appsWithin, APPS_LIST_MS, appsSay } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool my_apps. */
export const myAppsTool: Tool = async ({ jigri, lineFor, job, stopped }, _a, name) => {
  const runner = jigri.apps;
  if (!runner) throw new ToolRefused('Connected apps are switched off.');
  lineFor(name);
  let list;
  try {
    list = await appsWithin(runner, true, job.flight?.signal, APPS_LIST_MS);
  } catch (e) {
    if (stopped()) throw new ToolRefused('He stopped this. Do nothing more.');
    jigri.store.audit('error', `apps: ${errText(e)}`);
    throw new ToolRefused('His apps could not be checked just now. Tell him it did not work this time.');
  }
  jigri.store.audit('app', `apps listed, ${list.length}`);
  return appsSay(list);
};
