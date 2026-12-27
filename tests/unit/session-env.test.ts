import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SIGN_IN, dropSession } from '../../src/session-env.js';

test('SE-1 the settings of a Claude session are taken out; his own and all others stay', () => {
  const env = { CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'x', MCP_CONNECTION_NONBLOCKING: 'true', Claude_Code_Session_Id: 'x', CLAUDE_BIN: 'a', CLAUDE_CONFIG_DIR: 'b', CLAUDE_CODE_GIT_BASH_PATH: 'c', AGENT_MODEL: 'm', PATH: 'p' };
  assert.deepEqual(dropSession(env), ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'Claude_Code_Session_Id', 'MCP_CONNECTION_NONBLOCKING']);
  assert.deepEqual(env, { CLAUDE_BIN: 'a', CLAUDE_CONFIG_DIR: 'b', CLAUDE_CODE_GIT_BASH_PATH: 'c', AGENT_MODEL: 'm', PATH: 'p' });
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
  const drop = main.indexOf('dropSession(process.env, [SIGN_IN])');
  assert.ok(drop > 0 && drop < main.indexOf('loadEnv();'), 'what his .env sets is read after it, so it stays');
});

test('SE-4 the bot keeps a sign-in that is set by its name; the player drops an inherited one', () => {
  const env = { CLAUDE_CODE_OAUTH_TOKEN: 'made-up', CLAUDECODE: '1' };
  assert.deepEqual(dropSession(env, [SIGN_IN]), ['CLAUDECODE']);
  assert.deepEqual(env, { CLAUDE_CODE_OAUTH_TOKEN: 'made-up' });
  assert.deepEqual(dropSession(env), ['CLAUDE_CODE_OAUTH_TOKEN']);
});
