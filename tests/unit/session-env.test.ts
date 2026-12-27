import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dropSession } from '../../src/session-env.js';

test('SE-1 only the four names of a session are taken out; its limits, his own settings and his sign-in stay', () => {
  const kept = { CLAUDE_CODE_BRIDGE_CHILD_HELD_TO_AUTO: '1', CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: '1', CLAUDE_CODE_OAUTH_TOKEN: 'made-up', CLAUDE_CONFIG_DIR: 'a', CLAUDE_PREVIEW_CLASSIFIER_FLOOR: '1' };
  const env: NodeJS.ProcessEnv = { ...kept, AGENT_MODEL: 'm', CLAUDECODE: '1', Claude_Code_Entrypoint: 'x', CLAUDE_CODE_RETRY_WATCHDOG: '1', MCP_CONNECTION_NONBLOCKING: 'true' };
  assert.deepEqual(dropSession(env), { out: ['CLAUDECODE', 'CLAUDE_CODE_RETRY_WATCHDOG', 'Claude_Code_Entrypoint', 'MCP_CONNECTION_NONBLOCKING'], kept: Object.keys(kept) });
  assert.deepEqual(env, { ...kept, AGENT_MODEL: 'm' });
});

test('SE-2 the player takes them out before it starts a bot, and names them without their values', () => {
  const play = fileURLToPath(new URL('../golden/play.js', import.meta.url));
  const r = spawnSync(process.execPath, [play, '--list'], { encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'made-up-value' } });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /settings of a Claude session taken out: .*CLAUDE_CODE_ENTRYPOINT/);
  assert.doesNotMatch(r.stdout + r.stderr, /made-up-value/);
});

test("SE-3 the bot takes them out at its own start, before it reads .env", () => {
  const main = readFileSync(fileURLToPath(new URL('../../src/main.js', import.meta.url)), 'utf8');
  const drop = main.indexOf('dropSession()');
  assert.ok(drop > 0 && drop < main.indexOf('loadEnv();'), 'what his .env sets is read after it');
});
