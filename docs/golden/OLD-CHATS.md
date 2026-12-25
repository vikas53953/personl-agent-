# Old chats as a test set (25 Dec 2026)

**Goal.** The owner's real past chats with Jigri are played again on the whole bot, so a feature that worked before and
broke shows at once.

**Privacy.** This repository is public. The chats, the bars written for them, transcripts, verdicts and reports stay in one
folder on his PC, outside every checkout (`GOLDEN_SET` points to it). Here there is only code, and this page. What may
leave the PC: chat numbers, categories, counts, pass or fail.

## Definition of done

| # | Done means | Proof |
|---|---|---|
| O1 | Every line he ever sent is accounted for: played, the same as a golden chat, a comment on an answer (used to write the bar), or left out with a reason | `old-chats-run.js --cover` prints the counts and 0 unaccounted |
| O2 | No one-time code, password, key or token is in the set | the loader refuses such a set; unit test OC-2 |
| O3 | A replay sends nothing real: recorder in place of Telegram, empty data folder, no Google, WhatsApp, iMessage, apps, errands or saved logins, and no tap on Approve | loader forces the switches and refuses such a tap; unit tests OC-1 and OC-3; the live bot's data unchanged after a run |
| O4 | A small set for every change and the full set before a release | `--small`, `--full` |
| O5 | A chat that passed before and fails now is named as BROKEN; one that failed before is "still failing", not new | unit test OC-4, then the first real run |
| O6 | A chat the PC or the usage limit cut short is NOT RUN, never pass or fail | unit test OC-5 |
| O7 | The console says nothing of what is in a chat | unit test OC-6 |
| O8 | The small set has run once with real AI, and somebody other than the builder checked the result against this table | run folder on his PC, checker's report |

## What counts as pass for an old chat

His old answer is not the right answer: he complained about many of them. So the old answer is never compared. Each chat
has bars, written from three things only:

1. what he asked for (the reminder exists at that time, the picture came, the sum is right);
2. what he complained about in his next lines (the same thing must not happen again);
3. what is already agreed for Jigri (the golden chats and the style he locked). A bar is a test, never a new rule for Jigri.

A bar never holds a fact that changes with the day (a price, the weather). Records are read back where there are any
(`@check:reminders`). A chat passes when all its bars, and the bars held on every chat, are met.

## Use

    set GOLDEN_SET=<private folder>\set.json
    node --disable-warning=ExperimentalWarning dist/tests/golden/old-chats-run.js --small      (every change)
    node --disable-warning=ExperimentalWarning dist/tests/golden/old-chats-run.js --full       (before a release)
    ... --keep     also make this run the one the next runs are compared with (chats not run keep their old result)
    ... --cover    counts of his lines, no AI
    ... --score <run folder>   compare a run that was already judged, no AI

Real AI on his plan, so take a slot first. The runner takes `pc-run.lock` itself and will not start while it exists. A
broken chat is looked at and fixed before it is played again.
