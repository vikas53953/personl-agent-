// Lint rules for Jigri. Run from the repository root: npm run lint
//
// Report only for now: every rule is a warning, so a finding never stops a build. The rules here are the ones
// that find real faults in a bot that does things on its owner's behalf (a promise nobody waits for, code built
// from a string, a variable nobody reads). There are no layout or style rules: nothing here asks for a reformat.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Turn every 'error' of a ready-made rule set into 'warn'.
function asWarnings(configs) {
  return configs.map((c) => {
    if (!c.rules) return c;
    const rules = {};
    for (const [name, value] of Object.entries(c.rules)) {
      const level = Array.isArray(value) ? value[0] : value;
      const off = level === 'off' || level === 0;
      rules[name] = off ? value : Array.isArray(value) ? ['warn', ...value.slice(1)] : 'warn';
    }
    return { ...c, rules };
  });
}

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'tools/**', 'data/**', 'docs/**'] },
  ...asWarnings([js.configs.recommended, ...tseslint.configs.recommended]),
  {
    files: ['src/**/*.ts', 'tests/**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: root },
    },
    rules: {
      // A promise nobody waits for: the send, the save or the approval check can fail without a trace.
      // node:test's own test() and describe() return a promise the runner waits for itself, so those are left out.
      '@typescript-eslint/no-floating-promises': [
        'warn',
        { allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'it', 'describe', 'suite'] }] },
      ],
      '@typescript-eslint/no-misused-promises': 'warn',
      '@typescript-eslint/await-thenable': 'warn',
      // Code built from a string at run time.
      'no-eval': 'warn',
      'no-implied-eval': 'off',
      '@typescript-eslint/no-implied-eval': 'warn',
      'no-new-func': 'warn',
      // Leftovers.
      'no-debugger': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
);
