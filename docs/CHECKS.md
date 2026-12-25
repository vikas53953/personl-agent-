# Lint and security scan

Four checks run on GitHub for every push, on every branch that has `.github/workflows/checks.yml` in it. No AI runs in them.

| Check | Tool | What it looks for |
|-------|------|-------------------|
| Lint | ESLint with typescript-eslint | A promise nobody waits for, code built from a string, unused leftovers, broken patterns |
| Secret scan | gitleaks | Keys and tokens in every commit of every branch: file contents, file names, commit messages |
| Package scan | npm audit | Packages in `package-lock.json` with a known weakness |
| Code scan | CodeQL | Unsafe code in `src` and in the login page, `docs/vault` (results are in the repository's Security tab) |

**Report only, for now.** A finding never fails a job. Each job writes what it found to the run's summary page.
A job goes red only when its scan could not run or did not cover everything. What should block a merge is Vikas's choice.

This repository is public, and so are its logs. The secret scan hides the text of anything it finds.

## Run them on your own machine

```
npm ci
npm run lint:install     # once: the lint tools live in tools/lint, apart from the bot's own packages
npm run lint
npm run scan:deps
```

The lint tools have their own `package.json` and lockfile in `tools/lint`, so adding or updating them changes
nothing the bot runs on. Rules are in `tools/lint/eslint.config.js`. Every rule is a warning, and there are no
layout rules: nothing asks for a reformat.

The package scripts in `scripts` (PowerShell, shell) are not covered by the code scan: it cannot read them.

Secret scan, with [gitleaks](https://github.com/gitleaks/gitleaks) installed:

```
tools/scan-secrets.sh secrets.json
```
