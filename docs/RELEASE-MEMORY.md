# Memory build: release and way back

The memory build marks what he asked Jigri to forget as "put away". Builds before it (a528e46 and older) do not know
that mark: started on the same database they would use every forgotten thing again. So the way back has one extra step.

Below, `<db>` is the live bot's `agent.sqlite`: `data\agent.sqlite` in the bot's folder, unless `.env` names another
place (`AGENT_DATA_DIR` or `AGENT_DB`). Run everything from the bot's folder.

## Release

1. `npm run agent:stop`
2. Copy `<db>` to a backup named after the build that is leaving.
3. Switch to the new commit, `npm run build`, `npm run agent:start`.
4. `node dist/src/tools/put-aside.js check <db>` prints two numbers and changes nothing. 0 and 0 on the first day.

## Way back to a528e46 or older

1. `npm run agent:stop`
2. Still on the memory build: `node dist/src/tools/put-aside.js aside <db>`
   It refuses while the bot runs, makes its own backup (`before-aside-<time>.sqlite` beside the file), checks that
   backup, then moves the forgotten facts and their chat lines out of the old build's sight.
   Go on only when it ends with `DONE:`. On `NOT DONE:` do not start the old build.
3. Switch to the old commit, `npm run build`, `npm run agent:start`.

Never go back by putting an older database file in place: in that file nothing he asked to forget since is forgotten,
and what he has said since is lost. The same is true of `before-aside-<time>.sqlite`: never start an old build on it.

If step 2 was missed and the old build has already run: stop it, switch to the memory build, `npm run build`, do step 2,
then step 3 again.

While the old build runs, "bring that back" does not work and "forget" deletes for good, as that build always did.

## Return to the memory build

Release steps 1 to 3. Its first start moves everything back, still forgotten and under the same numbers, so
"bring that back" and "erase it for good" work again. No command is needed.

## What "erased for good" means

The thing is wiped from the live database. Backups made earlier on the PC, by a release or by step 2 above, still hold
it until they are deleted. Jigri says so when asked if every copy is gone.
