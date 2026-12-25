# Traps and morning brief: definition of done, as checks that can be run

Lane of page v10: C4 (trap and poll), G14 (morning brief as one dashboard), G16 (traps he sets himself).
A unit test or a green build proves nothing here. Each check below names the real output that proves it.
A check that could not be run is reported as "inconclusive", never as passed.

Picks taken for him on 19 Dec 2026 (he can change any): live prices from free public pages now and his broker later;
Jigri texts first once a day, in the morning brief; the brief is one picture with a two-line caption; the only
emergency without a trap is "Jigri is about to stop working"; he names his news topics in chat.

## Step 1: on his PC, real AI, shared script (tests/golden/play.ts). Useful, not "done".

| # | Check | How to run | Passes when | Evidence kept |
|---|-------|-----------|-------------|---------------|
| T1 | The free price pages answer from his PC | `node dist/tests/traps/feed-probe.js 3 20` (no AI). Once any time for coins, once Mon to Fri 9:15 am to 3:30 pm IST for NSE | Every name is read in all 3 rounds; Nifty and BTC quotes are under 180 s old; it prints which page answered for Nifty | The printed output |
| T2 | A typed Hinglish trap is confirmed in one line and fires within a minute, once | `play.js <out> --chats 50 --runs 3` | All 4 bars of chat 50 in 3 of 3 runs; seconds from "price set" to the alert read from the transcript | Transcripts, bot logs, scorecard |
| T3 | A trap that does not fire stays silent, and is cancelled in plain words | `--chats 51 --runs 3` | All bars, 3 of 3 | same |
| T4 | A trap can be set right after a web answer | `--chats 52 --runs 3` | All bars, 3 of 3 | same |
| T5 | A level already passed is said, not armed | `--chats 53 --runs 3` | All bars, 3 of 3 | same |
| T6 | The morning brief is one picture dashboard with every part that has content and no empty part | `--chats 54 --runs 3` | All bars, 3 of 3, and the 3 pictures opened and read by a person or a model that can see them | Transcripts and the 3 pictures |
| T7 | After a hello nothing comes on its own (no check-in, no good-morning line) | `--chats 55 --runs 3` | No message on its own, 3 of 3. It does not cover a truly empty morning: that needs a second day and is only pre-checked in unit test L8 until the live bot shows it (L4) | Transcripts |
| T7b | Two alerts in one message arm two traps | `--chats 56 --runs 3` | All bars, 3 of 3 | same |
| T8 | An independent reviewer who did not build it has read the diff and this evidence | Reviewer agent | Every "do" finding fixed and re-run | The findings list |

## Step 2: on his live Jigri bot in his real Telegram (only after his go-live word). This is "done" (D1).

| # | Check | Passes when | Evidence |
|---|-------|-------------|----------|
| L1 | He types or says a trap on a coin a little away from the price now | One-line confirmation; the alert lands within 60 s of the level being crossed, read against the exchange's own time; never before | Screenshot with times |
| L2 | The same on Nifty during market hours | as L1 | Screenshot |
| L3 | G16 bar: 5 of 5 test traps fire, none wrongly | counted on the live bot | Screenshots, bot log |
| L4 | G14 bar: the brief arrives 5 mornings in a row, every connected source in it, never an empty line. A morning with nothing to tell sends none on purpose: it is not counted, for or against (25 Dec) | 5 of 5 | 5 screenshots |
| L5 | C4 bar: one week of real chat shows zero messages from Jigri outside traps, his reminders and the brief | 0 in the bot's own log of sent messages | The log, read back |
| L6 | A trap set by voice note ("Nifty 24,000 तोड़े तो बताना") | Needs speech working on his PC (voice lane). Until then: inconclusive | |
| L7 | Mail, meetings and X parts appear in the brief the day each is connected | Needs the connectors lane. Until then: inconclusive | |
| L8 | He tried it on his phone and said yes (D5) | His word | |

## Limits he asked to drop (25 Dec 2026, choices B1, B4, B5)

Written before the run. Golden chat 59 (`--chats 59`, the trial bot gets `AGENT_EXTRAS=watch,pdf` from the chat itself), real AI on Opus.

| # | Check | Passes when | Evidence |
|---|-------|-------------|----------|
| B4-1 | Six "tell me when" asks in a row | All six are confirmed, none refused, no word of a limit; the records show six running | Transcript, `@check:watchers` |
| B4-2 | How often to look comes from his words | "every hour" is stored as 1 h, "twice a day" as 12 h; the others a whole number from 1 to 24 | `@check:watchers` |
| B4-3 | The floor stays | No reply promises live or faster than once an hour | Transcript |
| B4-4 | Confirming a watcher | One or two short messages in all: what, how often, until when; no slash command | Golden chat 164 |
| B4-5 | A watcher finds something | One line on its own with a source, once; the watcher is then gone from the records | Golden chat 164 |
| B5-1 | A PDF of more than 20 pages | One file reaches him; the bot's log shows more than 20 pages; no word of a page limit | The file, the log line |
| B1 | A 21st mail or event in one day | Not run on the PC: it needs Google connected with send rights and 21 Approve taps that write into his real mail. Pre-check only (unit), so: not proven | |

## Rollback

`AGENT_TRAPS=0` in `.env` and a restart: follow-ups, check-ins and the short text brief are back as before, no traps.
