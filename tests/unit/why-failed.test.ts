import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errText } from '../../src/errors.js';
import { whyFailed } from '../../src/agent/claude-proc.js';

const logged = (r: Parameters<typeof whyFailed>[0], who = 'claude -p failed'): string => errText(new Error(`${who}${whyFailed(r)}`));

test('WF-1: the log says why a run of the model failed (PC, 25 Dec, chat 148: four failures and no reason)', () => {
  assert.equal(logged({ subtype: 'success', api_error_status: 400, terminal_reason: 'api_error', stop_reason: 'stop_sequence', result: 'API Error: 400 {"type":"invalid_request_error"}' }), 'Error: claude -p failed [status 400, end api_error, end stop_sequence, kind bad request]');
  assert.match(logged({ result: "You've hit your session limit · resets 2:30am" }), /kind plan limit\]$/);
  assert.match(logged({ stop_reason: 'refusal', result: 'Claude Code is unable to respond to this request, which appears to violate our Usage Policy' }), /end refusal, kind usage policy\]$/);
  assert.match(logged({ subtype: 'error_max_turns' }, 'the errand runner failed'), /^Error: the errand runner failed \[end error_max_turns, kind not known\]$/);
  assert.match(logged({ result: '' }, 'web reader failed'), /^Error: web reader failed \[kind not known\]$/);
});

test('WF-2: nothing of what the model or Claude Code wrote is in it', () => {
  const line = logged({ subtype: 'OWNERSECRET', terminal_reason: 'his wife', stop_reason: { a: 'OWNERSECRET' }, api_error_status: '14 March', result: 'OWNERSECRET wife birthday 14 March' });
  assert.equal(line, 'Error: claude -p failed [end other, kind not known]');
  assert.equal(errText(new Error('claude -p failed [kind OWNERSECRET]')), 'Error: claude -p failed');
  assert.equal(errText(new Error('claude -p failed: nothing but a note')), 'Error: claude -p failed: nothing but a note');
});
