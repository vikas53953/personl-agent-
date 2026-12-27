import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dropSession } from '../golden/session-env.js';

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
