# M12, step 5: four modules (plan and bars, written 30 Dec 2026, before the code)

Why: `src/app.ts` is 4,605 lines. One turn of his is `handsRun`, 907 lines, with about 30 small functions that share its loose variables; `sayLast` is 314 more.
The tools left it in step 1. What a turn itself does is still in one piece, so no part of it can be tested alone.

Rule, as in steps 1 and 2: code moves, nothing changes. No text to him or to the brain, no order of steps, no time limit is touched. A fault found on the way
gets a commit of its own, before or after the move, never inside it.

## The four

| Module | File | What it answers | What moves there from `handsRun` and beside it |
| --- | --- | --- | --- |
| understand | `src/turn/understand.ts` | What is this message, and what is the brain shown with it? | whose words they are (typed, forward, photo, file), what a "yes" is about, the lists as shown (facts, reminders, watchers, alerts), the whole `<context>` note |
| decide | `src/turn/decide.ts` | May this change happen? | the own-words check and everything that asks it: askOwn, ownWords, readBeside, ownAsks, ownSays, ownYes, ownOnly, hisWords, askAlone, earlyLines, lookupGate, noLeak |
| do | `src/turn/do.ts` | What happened? | the gate every tool call passes (`timed`, `call`), "done" once it is on disk, starting again with more thinking time, what another run did meanwhile |
| speak | `src/turn/speak.ts` | What does he see, and once? | live writing, the reaction line, bubbles, what is held back, links, `sayLast`, `pokeTail`, `sendBubbles` |

The brain reasons; these four are the fixed part around it. `app.ts` keeps the queue of messages, commands, start and stop, and calls the four in order.

## Order, one per build

1. decide: the part that guards his things, already apart from the rest (it reads his words and answers yes or no).
2. understand. 3. do. 4. speak, last: it holds the most of what was repaired in December.
5. The test that keeps `app.ts` from growing.

## Bars

1. All unit tests give the result they gave before the move; no test is changed but for an import path.
2. The moved code is the old code: compared token by token with its old lines, as in step 1. Each difference that a move needs (a variable that now
   comes in as a field) is listed in the commit.
3. The prompt, the tool list and the context note for a fixed set of made-up turns have the same hash before and after.
4. Each module has tests of its own that need no App: for decide at least his own ask, no ask, a forward, a photo without words, a check that fails, a check that comes late.
5. Structure: a module takes nothing from `app.ts` but types; decide and understand never send; only speak sends his answer.
6. After steps 1 and 4 real AI on the PC, chats that use many parts, before and after: 62, 109, 111, 135, 200, 251, 256. After 2 and 3 only if bar 3 shows a difference.
7. The size test comes last: `app.ts` may not grow past what it is then, plus 50 lines. It says where new code belongs.

## Other branches

`claude/project-thread-pf37qw` (picks up after a restart) changes `app.ts` by about 480 lines, jnjko9 (errands) by about 60. They were started before the split of the tools.
Each module that moves makes their merge harder. So: the persistent agent joins first, or it accepts to be merged into the last commit before step 5 and moved from there.
