# Memory build: release and way back

The memory build marks what he asked Jigri to forget as "put away". Builds without the memory feature (a8afad2, 2ca2133,
c2022a8 and a528e46 among them) do not know that mark: started on the same database they would use every
forgotten thing again. So the way back has one extra step.

Below, `<db>` is the live bot's `agent.sqlite`: `data\agent.sqlite` in the bot's folder, unless `.env` names another
place (`AGENT_DATA_DIR` or `AGENT_DB`). Run everything from the bot's folder.
`npm run agent:stop` and `agent:start` are the same as `scripts\agent.ps1 stop` and `start`.

This build also keeps the database file on a thread of its own (the freeze fix, 2ca2133). So before any stop below, run
`node scripts/file-free.mjs <db>` (where the build that runs has it): it says whether a save is stuck. Stop only when the
file is free, or what he said last can be lost.

## Release

1. `npm run agent:stop`
2. Copy `<db>` to `data\backup-before-<build>`. A copy may also be taken before the stop, but only the one taken after
   it is sure to be whole: the bot can be writing during the first.
3. Switch to the new commit, `npm run build`, `npm run agent:start`.
4. `node dist/src/tools/put-aside.js check <db>` prints two numbers and changes nothing. 0 and 0 on the first day.

## Way back to a build without the memory feature (a8afad2, 2ca2133, c2022a8 or older)

1. `npm run agent:stop`
2. Still on the memory build: `node dist/src/tools/put-aside.js aside <db>`
   It refuses while the bot runs, makes its own backup (`before-aside-<time>.sqlite` beside the file), checks that
   backup, then moves the forgotten facts and their chat lines out of the old build's sight.
   It looks for a running bot by the `agent.lock` beside the database. If `AGENT_DB` in `.env` puts the database outside
   the data folder, it cannot see the bot: then make sure with `npm run agent:status` that it is stopped.
   Go on only when it ends with `DONE:`.
   If it is refused, or ends with `NOT DONE:`, do not start the old build: start the memory build again, so that Jigri
   is not left off, and sort it out from there. So get the yes for the whole way back, this step named, before step 1.
   Time: 3 seconds on the PC on a small test database; allow a minute.
3. Switch to the old commit, `npm run build`, `npm run agent:start`.

Never go back by putting an older database file in place: in that file nothing he asked to forget since is forgotten,
and what he has said since is lost. The same is true of `before-aside-<time>.sqlite`: never start an old build on it.

If step 2 was missed and the old build has already run: stop it, switch to the memory build, `npm run build`, do step 2,
then step 3 again.

While the old build runs, "bring that back" does not work and "forget" deletes for good, as that build always did.

## Only the freeze fix makes trouble

No way back is needed: set `AGENT_DB_ASIDE=0` in `.env` and restart. The bot then writes to the file itself, as before. The
file is the same either way, and memory stays as it is.

## Return to the memory build

Release steps 1 to 3. Its first start moves everything back, still forgotten and under the same numbers, so
"bring that back" and "erase it for good" work again. No command is needed.

## What "erased for good" means

The thing is wiped from the live database. Backups made earlier on the PC, by a release or by step 2 above, still hold
it until they are deleted. Jigri says so when asked if every copy is gone.
