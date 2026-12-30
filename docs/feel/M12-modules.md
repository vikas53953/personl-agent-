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
3. The prompt, the tool list and the context note for a fixed set of made-up turns have the same hash before and after. Among the turns: two messages at
   once, a forward, a photo with a caption, a run after a restart, his notes with one put away.
4. Each module has tests of its own that need no App: for decide at least his own ask, no ask, a forward, a photo without words, a check that fails, a check that comes late.
5. Structure: a module takes nothing from `app.ts` but types; decide and understand never send; only speak sends his answer.
6. Shared variables. Each module's list names every variable that is written after a wait, who writes it and who reads it. It goes by reference (one object, read
   when it is needed), never as a copy taken at the start. One unit test for each: changed while the check is on its way, the new value counts.
7. decide fails closed: a check that throws, never answers or answers nonsense changes nothing. Proof that the tests guard it: each guard is taken out of
   the code in turn and at least one test has to turn red. The commit lists guard and test.
8. Real AI on the PC, before and after: 62, 109, 111, 135, 200, 251, 256 after decide and after speak. Beside them, after decide 113, 64, 129, 126; after do
   230 and 135; after speak 175 or 176, 182, 194. After understand only if bar 3 shows a difference. The checker asks for three short ones before
   understand's own release all the same: a photo with typed words, a forward, and "cancel number N" with two reminders in the list.
9. One module at a time in live: the next one is released when the one before has run a full day there with no new kind of error line in the log.
10. The size test comes last: `app.ts` may not grow past what it is then, plus 50 lines. It says where new code belongs.
    Written (tests/unit/size.test.ts, at most 3,722 lines). It is released with speak or after it; the number is set again if other work joins before that.

(6 to 9 and the turns in 3 are the checker's additions of 30 Dec.)

## What decide shares with the rest

| Variable | Written by, and when | Read by |
| --- | --- | --- |
| `state.outside` | tools (web, mail, app, an outside reminder that goes), at any time | ownOnly and afterOutside at the start of a change, `act` after the check has come back |
| `state.lookedUp`, `state.recalledBesideOutside` | the look-up tools, recall | hisWords, noLeak; tooLate |
| `state.skillInUse` | use_skill | taughtNote, when a question is written |
| `state.wanted`, `state.acted` | decide, before and after its wait; tools | tooLate (no second start of the run) |
| `own.lines`, `own.set`, `own.ids` | ownWords and keepRepeat after the wait; reminder tool | speak, a run beside this one (through `job.set`) |
| `cards` | `act` after the wait | speak, tooLate |
| `job.kept` | ownWords after the wait | the look at a correction |
| `job.peers`, their `set` | other runs, at any time | ownWords after the wait (not a second time) |
| `cancelled` (the reminders this run dropped) | cancelledOne | carryPhoto, after the wait |
| stop: `epoch`, `open`, `job.cancelled` | /stop, stop_job, the end of the run | every question, after its answer |
| his notes and reminders in the store | any run | `sameFact`, after the wait |
| `meant`, `saidYes`, `yesTo` | the start of the turn (his message, the answer before it) | ownWords; applyOwnDirectives: its four guards on erase, bring back and put away go by it |
| `alertCheck` | the start of the turn | earlyLines |

Only decide's own: `checked`, `asking`, `checkFacts`, `checkAway`. (`keepRepeat` rewrites the lines `checked` gave; it moves with decide.)

## What holds decide in place before it moves (30 Dec)

- `tests/unit/decide.test.ts`, DEC-1 to DEC-20: every function of decide, reached through a tool of the test's own, for each kind of message, each kind of
  failing check, and each shared variable changed while the check is on its way. It runs in one second.
- 61 guards were taken out of the built code in turn (forward, photo without words, tap, outside text, marked answer, stop during the wait, only a plain yes, his
  typed lines only, secret, a number he was not shown, and so on). 54 turn a test red. The other seven stand behind a second guard that refuses the same
  message first, so taking one out alone changes nothing: a forward and a marked answer in ownOnly (the run counts as having outside text in view from its start),
  a message without words in wordless (a photo came with it), a forward and a photo in readBeside (hisWords has refused them), a forwarded "yes" (a forward is never asked
  about), and the catch of askOwn (`ask` gives
  nothing back when the model fails). They move as they are.
- DEC-18 to 20 (the checker's second look): nothing erased, brought back or put away unless this message asks; a bare "yes" to a question and to nothing; a
  voice note, a button press.
- Everything the brain, the checks and he are given in eleven made-up turns is written to a file and compared before and after (bar 3).
- The scripts, the list of guards and the file from before the move (to be written anew from the build that decide moves on) are in the project's files, harness-split/modules.

## Done: decide (30 Dec, 8c1b1da on 231b6b0)

`src/turn/decide.ts`, 464 lines; `app.ts` 4,936 to 4,572. `sameFact`, `cancelledOne` and `keepRepeat` went with it, since they share its variables. Moved by
a script (harness-split/modules/3-decide.mjs); a plain "this." to "jigri." would have changed "He stopped this. Do nothing more." too, and the comparison
by token found it before any test did. The guards, the eleven turns and the tests give what they gave before.

## Done in code: understand (30 Dec, on 4a5da84)

`src/turn/understand.ts`, 233 lines; `app.ts` 4,588 to 4,426. Written while decide still waits for its day in live; it is released only after that day, and what
decide shows there is repaired first and carried over. Moved by a script (harness-split/modules/4-understand.mjs).

- `understand()` is part 1 and waits for nothing. `noteFor()` is part 2: it reads what stood before the one wait and gives back the function that makes the
  rest of the note. The wait itself (his Gmail's "+jigri" address) stays in `app.ts`, so a turn without it takes no extra step.
- `ago`, `askedAt`, `timeNote` and `appsNote` went with it; `app.ts` takes the first three from there.
- By token (tokens-understand.py): every run of moved tokens stood in `app.ts` once and in the same order. What is new: the two interfaces, the two heads,
  what they return, the two calls, seven `private` words less. Nothing else.
- The 83 notes and the eleven turns are the same bytes. Guards: understand 53 of 54 red, decide 54 of 61, do 75 of 76, speak 172 of 174, the same as before.
- UND-24 to 26: only types from `app.ts`, no sending and no wait; both parts by themselves with no App round them.

## How understand was held in place before it moved (30 Dec)

Two parts, since decide stands between them:
1. The message: whose words they are (`fwd`, `media`, `fresh`, `typed`, `ownerText`), what is in view from the start (`state`), the lists as shown, what a "yes" is about.
2. The note: everything from "What the model is told this turn" to `note`. After it only `note`, `shownErrand` and `held` are read.

| Variable | Written by, and when | Read by |
| --- | --- | --- |
| `state.outside`, `fromUntrusted`, `untrustedElsewhere` | part 1, and again when a cut-off run had read outside text; later the tools | the note (kept question, follow-ups, "still in view"), decide, speak |
| `shownFacts`, `shownAway`, `shownJobs`, `shownTasks`, `shownWatchers`, `shownTraps`, `others`, `shownErrand` | part 1, once, before the first wait | the note, and the tools: a number means the list as shown |
| facts put in the note's words | read from the store again when the note is begun, before the wait | the note only |
| `ownAddress` | the only wait in the note (at most 3 seconds, his own words only) | the note |
| what `friend.note()` lists | written while the note is made, on the shared Friend | cancel_followup's number; the open question that counts as offered |
| `held` | the note, never with outside text in view | after the answer: it waits no more once asked |
| `meant`, `saidYes`, `yesTo`, `history` | part 1 | the note, decide, the run |

- The wait for the address comes after the lists are taken and before the follow-ups, the kept question and the running work are read. That order stays.
- `tests/unit/understand.test.ts`, UND-1 to 23: the note for each kind of message (typed, forward, photo with and without words, the line after a photo, "yes",
  voice, carried on, another chat app) in each setup (web, mail, apps, alerts, watchers, errands, briefs off, no browser). It runs in one second.
- UND-17 to 23 are the checker's additions: what changes during the one wait, an address that fails or never comes, a cut-off run that had read outside text,
  the tools apart, the plain feel, a button press, a document, and numbers that mean the list as shown.
- 54 guards taken out in turn (guards-understand.mjs): 53 turn a test red. The other, watchers beside a forward, stands behind the rule that nothing of his is shown there.
- Bar 3 gets a second file: `NOTES_OUT=<file>` writes every note of these tests down; before and after the move the files have to be the same byte for byte.

## Done in code: do (30 Dec, on 1ea9030)

`src/turn/do.ts`, 284 lines; `app.ts` 4,426 to 4,242. Released only after understand has had its day in live. Two commits:

1. 565cfe0, not word for word, still inside `app.ts`: the loop that starts the run becomes one function, `starts`. What belongs to showing him the words
   (previews, a late reaction line, which of two replies counts) is handed in as `Says`. `runAt` and `firstAt` are one object. The run is marked as over
   inside `starts`, so a tool call finds it over at the same moment as before: DO-23 counts it, 4 turns of the promise queue before and after.
2. The move, by script (harness-split/modules/5-do.mjs). By token (tokens-do.txt): the moved runs stand in their old order; new are the two interfaces,
   the head, what it returns and the call. Seven names that `handsRun` no longer reads are gone from its list, and one comment stands at its own constant again.

- Speak keeps the status line, the typing sign and the reaction, and hands them in. A picture or file goes out by the tool that made it, through `handOver`.
- `stopped` stays in `app.ts`: decide, do and speak all ask it.
- Notes and turns are the same bytes. Guards: do 75 of 76 red, understand 53 of 54, decide 54 of 61, speak 172 of 174, as before.
- DO-24: only types from `app.ts`, and no words sent.

## How do was held in place before it moved (30 Dec)

What goes: the gate (`timed`, `call`, `sinceShown`, `handOver`), what is held back once (`toldOnce`, `holdOnce`, `heldBack`), `tooLate`, `changed`, `didSomething`, and the
starts of the run with their more-thinking-time and second try. What stays with speak, though it stands in the same loop: the reaction line that came late (`strayed`)
and the previews. So the loop gets those two handed in.

| Variable | Written by, and when | Read by |
| --- | --- | --- |
| `open` | false once the run is over | every tool call still on its way, the previews |
| `job.cancelled`, `epoch` | another run, /stop, at any time | the gate before and after each wait, both tries |
| `state.restart`, `hard`, `deep` | the tool or the step stream, whichever is first | the loop, once |
| `sending` | `handOver`, before the file leaves | tooLate, changed |
| `job.sent` | `handOver`, before; taken back when it fails | a stop from another run |
| `job.begun` | the gate, the step stream, the previews | whether his newer line may take the run back |
| `state.acted`, `lookedUp`, `wanted`, `noted`, `delivered`, `own.lines`, `cards` and the other cards | tools, decide after its wait | tooLate, didSomething |
| `lostCall`, `limit` | the failed try | the next note; whether there is a next try |
| `toldOnce` | `holdOnce`; emptied at each start | `holdOnce` |

- `tests/unit/do.test.ts`, DO-1 to 22 (15 to 22 are the checker's additions), one second. More thinking time is pinned both ways, by the tool and by its step.
- 76 guards taken out in turn (guards-do.mjs, `TESTS="do start-again"`): 75 turn a test red. The other is the look at `epoch` in the gate: /stop marks each job as cancelled too.
- Found on the way and repaired in commits of its own (a66471e and afddfa9, AGAIN-1 to 6): the run was started again while the connect button was on its way, so two
  came. Every other tool notes that it is about to change something before its first wait, or ends with the run's own signal. A call made beside the
  ask for more thinking time is now refused and left to the second start; a reaction still goes through.
- Not pinned here, since speak keeps it: which of two replies is used when the reaction line came late (SPK-4).

## Done in code: speak (30 Dec, on 6a4a08a)

`src/turn/speak.ts`, 691 lines; `app.ts` 4,242 to 3,672. Released last, after do has had its day in live. Two commits, as with do:

1. 1eb910b, not word for word, still inside `app.ts`: what `handsRun` held as one long body stands in two functions, `says` (what the starts of the run
   ask for: previews, a late reaction line) and `answer` (what he gets once the run is over). `open` is a field, `going.open`; `drafts.on` is the look at
   `onText`.
2. The move, by script (harness-split/modules/6-speak.mjs). By token (tokens-speak.txt): the body moved as one unbroken run of 4,085 tokens, the six
   methods (`say`, `inBubbles`, `sayLast`, `sendBubbles`, `pokeTail`, `cutShort`) whole. They are functions now, so `this.say(` reads `say(jigri,`.
   In `fromGoogle` a const of its own had the name `say`; it is `tell` now. The rest is heads, types, the call and `private` words.

- `handsRun` is what the plan asked for: understand, the lists of the run, decide, speak, do, the note, the early check, the starts, the answer.
- `send`, `between`, `quoteFor`, `onceKept`, `propose` and `sayLimit` stay in `app.ts`: commands and cards use them too.
- Notes and turns are the same bytes. Guards: speak 172 of 174 red, do 75 of 76, understand 53 of 54, decide 54 of 61, as before.
- SPK-35: only types from `app.ts`, and `handsRun` itself has no way of its own to him.

## How speak was held in place before it moved (30 Dec)

What goes: everything from "the run is over" to the end of `handsRun` (what stands for no words, the reaction line, words no longer true, the app's own lines,
links, buttons, cards), `pokeTail`, `say`, `inBubbles`, `sayLast`, `sendBubbles`, and from the loop the previews and the reply asked for once more (`strayed`).
What stays in `app.ts`: `send`, `between`, `quoteFor`, `onceKept` and `propose`, which commands and cards use too.

| Variable | Written by, and when | Read by |
| --- | --- | --- |
| `epoch` | /stop, at any time | before the answer, between two bubbles, before the question, the unseen lines and the card |
| `state.reacted`, `reactSent` | the tool, the stream, or the reply's first line; whichever is first | the tuck of an emoji, the answer that is a reaction only |
| `text` | the reply, then in this order: length, emoji, erase, other work, reminders in one message, links | `say`, the open loop, what waited for a brief |
| `own.lines`, `own.set`, `state.movedTo` | tools, decide | `pokeTail`; in full on record and after a /stop |
| `state.webText`, `webTexts`, `state.pricePages` | the look-ups | which links are shown |
| `t.answered` | `say`, `sayLast`, the silent answers | /stop: was he answered |
| `strayed` | the loop, at the first try | the second try's note, and what is used when that fails |

- `tests/unit/speak.test.ts`, SPK-1 to 34 (28 to 33 are the checker's additions, 34 came with the repair below), four seconds.
- 174 guards taken out in turn (guards-speak.mjs, `TESTS=speak`): 172 turn a test red. The other two stand behind another guard: an emoji that cannot be tapped is never
  read as a reaction line, and a second late reaction line gives the same answer with or without the count.
- The order on record is pinned: cards, the chat, the parts, each part off as it goes, the question off, the card shown, the cards off. A restart reads it.
- When a bubble does not go out, the parts left stay on record only until the turn ends: the chat then says he did not see all of it, and a restart sends nothing.
- Found by these tests and repaired in a commit of its own, for the release after decide's: the app's full line under a web answer, and the note on a reply cut short,
  could hold a word he had just erased for good until his next message. Every such line now goes through the same cleaning as the answer (`unnamed`).
- Seen, not changed: a preview can end with two bare stars for a moment, until the first letter of a bold word is there. For a later build.

## Other branches

`claude/project-thread-pf37qw` (picks up after a restart) changes `app.ts` by about 480 lines, jnjko9 (errands) by about 60. They were started before the split of the tools.
Each module that moves makes their merge harder. So the persistent agent joins first (under way on 30 Dec, on 25d3530); nothing moves before that.
