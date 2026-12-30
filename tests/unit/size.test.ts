// M12, the last step (docs/feel/M12-modules.md, bar 10): app.ts was 4,936 lines before the four modules left it. It stays small.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Its size when the last of the four had moved (3,672), and 50 lines for wiring. */
const MOST = 3_722;

test('SIZE-1: app.ts does not grow back: new code goes where it belongs', () => {
  const lines = readFileSync(join('src', 'app.ts'), 'utf8').trimEnd().split('\n').length;
  assert.ok(
    lines <= MOST,
    `src/app.ts has ${lines} lines, ${lines - MOST} over the ${MOST} it may have. It only wires things together. What a message is: src/turn/understand.ts. ` +
      'May a change happen: src/turn/decide.ts. Tool calls and the starts of a run: src/turn/do.ts. What he sees: src/turn/speak.ts. A tool: src/hands/tools. ' +
      'Raise the number only for wiring, and say why in the commit.',
  );
});
