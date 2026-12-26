import { ClaudeAppRunner, type AppInfo } from '../../src/apps/app-runner.js';

// Loaded into the trial bot before its own code (play.ts, "--apps stub"). The bot then has its app tools as the live one does, so a
// made-up chat shows whether the model reaches for them. No app is ever opened: a task is written down by the app's name and
// answered "Nothing was found". Nothing of what the model asked is written down.

const APPS: AppInfo[] = ['Gmail', 'Google Calendar', 'Google Drive', 'Notion'].map((label) => ({ name: `claude.ai ${label}`, label, state: 'connected' }));
const say = (what: string): void => console.log(`[app stub] ${what}`);

let looks = 0;
ClaudeAppRunner.prototype.known = () => APPS;
ClaudeAppRunner.prototype.apps = async (fresh = false) => {
  // The bot itself looks once at its start. A later one is the model's doing, also when its task then does not start.
  // Its line is the player's proof that the bot's own runner is the one replaced here.
  if (looks++ > 0) say(fresh ? 'the list of apps was asked for' : 'an app task was about to start');
  else say('on, the bot has it, no app can be opened');
  return APPS;
};
ClaudeAppRunner.prototype.run = async (app) => {
  say(`look-up tried: ${app.label}`);
  return 'Nothing was found.';
};
