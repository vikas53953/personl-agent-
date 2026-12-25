import assert from 'node:assert/strict';
import { test } from 'node:test';
import { whyFailed } from '../../src/agent/claude-proc.js';
import { errText } from '../../src/errors.js';

test('WF-1: a failed run is logged with the API\'s own fixed words', () => {
  const out = '{"type":"assistant","message":{"stop_reason":"refusal","stop_details":{"type":"refusal","category":"reasoning_extraction"}}}\n';
  const why = whyFailed({ is_error: true, subtype: 'success', stop_reason: 'refusal', api_error_status: null }, out);
  assert.equal(why, 'claude -p failed [kind=success stop=refusal refused=reasoning_extraction]');
  assert.equal(errText(new Error(why)), `Error: ${why}`);
});

test('WF-2: written text never gets into the line', () => {
  const said = JSON.stringify({ result: '"stop_details":{"category":"secret"}' });
  assert.equal(whyFailed({ is_error: true, result: 'my wife', subtype: 'My wife said', stop_reason: 'a b' }, said), 'claude -p failed');
  assert.equal(errText(new Error('claude -p failed: OWNERSECRET')), 'Error: claude -p failed');
  assert.equal(errText(new Error('claude -p failed [My Wife]')), 'Error: claude -p failed');
});
