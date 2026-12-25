# Apps: independent review 1 (19 Dec 2026)

A reviewer that did not build it read `git diff bcaaf45` and wrote failing probes. Sorted do / consider / reject.

## Do (7), all changed in code; none proven on the real bot yet
1. His own Claude settings could allow a connector call ahead of time, so the gate would never be asked. Now the worker's settings ask about every tool call (`permissions.ask: mcp__*`, mode `default`). **To prove on his PC with a planted allow rule: inconclusive until then.**
2. His plugins and local tool servers started inside the worker. Now every server seen at the last look is left out except the gate and the task's app. The very first look still starts them once. **Whether Claude Code honours this from a `--settings` file: inconclusive until the PC run.**
3. A looking word anywhere in a tool name let it run with no card (`search_and_replace`, `query`, `increment_count`). Now a name is a lookup only when it starts with a looking word and holds no changing word, or is on a short exact list.
4. The card could hide what would run (a cut address list, a subject that drew a fake address line and a fake question). Now nothing is cut: the card shows everything or is not made, a short field is always one line, each line of the one long text is marked, unseen characters are taken out.
5. Time limits collided: he could be told "did not work" while the card stayed live. Now one deadline of 170 s covers the whole use, ends the worker and closes the card; a tap after the run is over approves nothing and the card does not say it did.
6. A failure after an approved call was reported as a plain failure. Now he is told what he approved and that it may have gone through.
7. With apps off one context line had changed. It is back to the old words.

## Consider
- Done: only "approve" approves; a card belongs to its run; app names are cleaned before they are shown; the temp folder is swept; the listing run is one step; after text he did not write was read in the same run, even a lookup in an app waits for his tap.
- Open: a local tool server that he himself names "claude.ai X" would count as a connected app. The first listing run loads every connector and is likely slow.

## Reject (checked, fine)
Double tap, tap after expiry, tap during /stop, a card approving another call, answers crossing processes, a stranger's tap, typed "yes", the worker calling the gate itself, app text setting reminders or memory, log lines (names and counts only), no port opened.
