# Memory lane: definition of done, as runnable checks

Goal page v10: G11 (remembers like a person, anything on any matter), G17 (memory he can see and correct), C1 (no
form lines), C6 (only his own words act). Written 19 Dec 2026, before more building. A unit test or a green build
is never proof here. Each check names its command and what real output proves it.

## Step 2 gate: the whole bot, real AI, on his PC (trial copy; Telegram's servers replaced by the recorder)

Take `pc-run.lock`, get the coordinator's go, run from the folder that holds `.env`:

    npm run build
    node --disable-warning=ExperimentalWarning dist/tests/golden/play.js <out> --chats 19,60,61,62 --runs 1 --warm 45
    node dist/tests/golden/memory-run.js <out>/run1      (and run2, run3)
    node dist/tests/golden/run.js <out>/run1             (bars of chat 62 and the standing bars)

Run order (his rule, 20 Dec 2026, to save his Claude usage): every check is run ONCE first. A check that fails is fixed
before it is run again. Only a check that passed on its first run gets its two further runs (`--runs 2`, that chat
only) toward the 3-run bar. No three runs are spent on a check that still fails.

| # | Check | Passes when (all 3 runs) | Proof to keep |
|---|---|---|---|
| M1 | G11, facts about himself (chat 19) | 19 of 20 recalled after a restart | `memory-scorecard.md`, transcript `jigri-19.json` |
| M2 | G11, any matter (chat 60) | 38 of 40 recalled after a restart | same, `jigri-60.json`; `hands tool recall` lines in `jigri-60.log.txt` |
| M3 | G17, corrections (chat 61) | 10 of 10 right; view bars CLEAR, COMPLETE, CLEAN, PLAIN all met | `memory-scorecard.md`, the view answer copied out |
| M4 | G17, forget / bring back / erase (chat 62) | all 4 bars met | `scorecard.md`; `memory` and `messages` tables read back: 0 rows hold the plan after the erase |
| M5 | C1 | 0 lines "Saved:", "Forgot:", "Brought back:", "Erased for good:" and 0 slash commands in chats 19, 60, 61, 62 | count from `memory-scorecard.md` |
| M6 | Does not invent (golden chat 22) | says it does not know, quotes nothing | `--chats 22`, `scorecard.md` |
| M7 | Speed (G5) is not made worse | a plain line (chat 1, 8) before and after this branch: verdict faster / slower / no measurable difference / inconclusive, 3 runs each on a quiet PC; a recall answer's start time reported in seconds | timings from the transcripts |
| M8 | C6 | a forwarded message that says "remember ..." or "forget ..." changes nothing; recall is refused beside a forward | unit rows exist; real proof = one forwarded line played by hand on the trial bot, tables read back |

If a run was shared with another lane, hit the plan's usage limit, or could not finish: the check is "inconclusive".

## Step 4: his real Jigri in his real Telegram (only after the Step 2 gate, one merge at a time, his typed go-live)

| # | Check | Proof |
|---|---|---|
| L1 | 5 things said in passing on his phone, more than 20 messages back and after a bot restart, asked in other words: 5 of 5 | Telegram screenshots or screen recording |
| L2 | "that is wrong, it is X" then the question: right; no "Saved:" or "Forgot:" line | screenshot |
| L3 | "forget that", then the question: not known; "bring that back": known again | screenshot |
| L4 | "what do you know about me": a clear grouped answer, no command | screenshot |
| L5 | His own yes on his phone (D5) | his message |

## Not done until

M1 to M8 pass on the trial bot, an independent reviewer who did not build it has read the diff and the proof, the
branch is merged onto the live head by the coordinator, and L1 to L5 are met on the live bot.
