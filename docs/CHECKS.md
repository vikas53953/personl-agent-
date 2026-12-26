# Lint and security scan

Four checks run on GitHub for every push, on every branch that has `.github/workflows/checks.yml` in it. No AI runs in them.

| Check | Tool | What it looks for |
|-------|------|-------------------|
| Lint | ESLint with typescript-eslint | A promise nobody waits for, code built from a string, unused leftovers, broken patterns |
| Secret scan | gitleaks | Keys and tokens in the commits of every branch: file contents, file names, commit messages |
| Package scan | npm audit | Packages in `package-lock.json` with a known weakness |
| Code scan | CodeQL | Unsafe code in `src` and in the login page, `docs/vault` (results are in the repository's Security tab) |

## What stops a merge

| Finding | What happens |
|---------|--------------|
| A key in the branch | The check goes red: do not merge |
| A package with a high or critical weakness | The check goes red: do not merge |
| Anything from lint or the code scan, or a moderate or low package | Reported on the run's summary page only |
| A key in some other branch | Reported only, so one lane's leak does not stop the others |

A job also goes red when its scan could not run or did not cover everything.

A red check is a stop sign, not a lock: GitHub does not refuse the merge by itself, whoever merges has to look.

Chosen on 25 Dec 2026 by the project's coordinator, not by the owner, as a small choice that can be undone. To undo it,
drop the two `stop = ` lines in `tools/report.mjs`.

**If a key is found:** change the key first, because it is already public. Deleting it in a new commit does not help: it
stays in the history. Once the key is changed, add a line with the id from the report and the reason to
`tools/known-secrets.txt`, and the check goes green again. The same goes for a false alarm. A
squash merge makes a new commit, so a find in it needs its new id. Never write the key there.

**What the secret scan does not see:** lock files, pictures, PDFs and a few other kinds of file that gitleaks skips, the
messages of tags, files saved as UTF-16, and keys of a kind it has no rule for. Green means "none found", not "none there".

A pull request from a branch here shows these checks a second time as "skipped": read the ones from the push.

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
