import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { HandsHost } from '../../src/agent/hands-host.js';
import { AgentBrain } from '../../src/agent/agent-brain.js';

// The Agent SDK way (docs/feel/M12-split.md, step 3): the tools are served inside the bot, under the rule of the folder.

test('SDK-1: a tool call is carried out only for the process that serves the open run, and never once the run is over', async () => {
  const host = new HandsHost();
  const [mine, old] = [randomBytes(24).toString('hex'), randomBytes(24).toString('hex')];
  const done: string[] = [];
  try {
    assert.equal((await host.callFrom(mine, 'recall', {})).isError, true, 'before the run');
    host.begin(async (name) => (done.push(name), 'ok'), mine);
    assert.deepEqual(await host.callFrom(mine, 'recall', {}), { text: 'ok', isError: false });
    assert.equal((await host.callFrom(old, 'set_reminder', {})).isError, true, 'a process of an earlier run');
    assert.equal((await host.callFrom(mine, 'send_file', { content: 'x'.repeat(8_000_001) })).isError, true, 'too big, as from the folder');
    host.end();
    assert.equal((await host.callFrom(mine, 'recall', {})).isError, true, 'after the run');
    assert.deepEqual(done, ['recall']);
  } finally {
    host.stop();
  }
});

test('SDK-2: it is off unless AGENT_SDK=1', () => {
  const had = process.env.AGENT_SDK;
  const is = (v?: string): boolean => {
    if (v === undefined) delete process.env.AGENT_SDK;
    else process.env.AGENT_SDK = v;
    const b = new AgentBrain(undefined, 'low', 'nothing');
    b.close();
    return b.sdk;
  };
  try {
    assert.deepEqual([is(), is('0'), is('yes'), is('1')], [false, false, false, true]);
  } finally {
    if (had === undefined) delete process.env.AGENT_SDK;
    else process.env.AGENT_SDK = had;
  }
});
