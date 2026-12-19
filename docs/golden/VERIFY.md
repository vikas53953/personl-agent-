# Verify on the real bot: the one shared script

Every lane proves its work with this, not with a script of its own. It drives the WHOLE bot (`dist/src/main.js`, the
program the live bot is) with the real AI through the owner's Claude sign-in. Only Telegram's servers are replaced, by
a recorder on this computer. A green build or unit test is not evidence; a transcript from here is. Done itself is only
ever met on the live bot and by the owner's own test (page v10, D1 and D5).

## Launch

    npm run build
    node --disable-warning=ExperimentalWarning dist/tests/golden/play.js <out folder> --chats 1,8,13 --runs 3 --warm 45

Run it from the folder that holds `.env`, so the trial bot has the same model and settings as the live one. It must run
on the owner's PC: that is where the Claude sign-in is. Each chat gets a fresh bot with an empty data folder, a made-up
bot token and its own lock, so the live bot and its data are never touched. Settings to compare are plain environment
variables of the bot (`AGENT_MODEL`, `AGENT_EFFORT_DEEP`, `AGENT_ALIVE=0`, `AGENT_EARLY_END=0`, ...).

## Doctor

- `node dist/tests/golden/play.js --help` and `--list` work without the AI.
- Before any run on the shared PC take `pc-run.lock` in the "Personal agent" folder (your lane's name inside); wait if
  another lane holds it; delete it when done. Never remove another lane's lock. Two real-AI runs at once spoil both
  sets of seconds.
- Note the count of `claude` and `node` processes before a run. More than the live bot's own means the PC is shared and
  seconds are not comparable.
- "I can't reach my brain" as every answer means no Claude sign-in where it ran.
- The PC can go to sleep in a long run; keep it awake for the length of the run.

## Drive

Chats live in `tests/golden/chats.ts`: his lines, the bars the chat must meet and the goal lines it checks. A lane adds
its chats there. Lines the player understands besides plain text: `@wait:<seconds>`, `@during` (sent while the answer
before it is still being made), `@check:reminders`, `@check:trades`, `@check:dates` (read the bot's own records after the chat: the stored rows, not what the bot said), `@forward:<text>` (the line arrives as a message he forwarded). Days are filled in from the day of the run: `{day+7}` reads "26 December", `{iso-3}` "2026-12-16", `{weekday+7}` "Saturday", `{tday-1}` / `{tiso-1}` the market day before the last one. A chat may set `clock` ("07:26": the trial bot's time of day at its start), `need` (how many of its own bars must be met, for the page's "9 of 10" lines) and `seedDates` (yearly days put into the trial bot's records as if told days ago). Chats that need a photo,
a voice note or a connected source are listed as not playable yet: add the directive to `play.ts` and the recorder
(`standin.ts`) once, for everyone, instead of a private script.

## Evidence

- `<out>/run<k>/jigri-NN.json`: every bubble, reaction, status line, typing sign, picture and file with its time.
- `<out>/run<k>/jigri-NN.log.txt`: the bot's own log for that chat. Lines to read: `hands timing` (wait, first step,
  done), `hands tool <name>` (when asked, how long the app took), `search done in` (the reader's steps),
  `picture:` (which browser drew, drawn but not sent), `error`.
- Pictures and files the bot sent, as files beside the transcripts. Open them: the judge cannot see a picture.
- `node dist/tests/golden/run.js <out>/run<k>` writes `scorecard.md` and `verdicts.json`: bars per chat, emoji fit, and a
  blind pick against a reference app when `<app>-NN.json` recordings are copied into the same folder first.

A number is reported with its run count and range, on a PC that was not shared, both sides built and run the same way.
The verdict is one of: faster, slower, no measurable difference, inconclusive. One run is inconclusive.

### Expert answers against Claude's own (G13)

    node --disable-warning=ExperimentalWarning dist/tests/golden/reference.js <out>/run<k>

records Claude's own answer to the ten expert questions (chats 35 to 43 and 45) as `claude-NN.json` beside the Jigri
transcripts: the same real model, asked plainly, no persona, no tools. `run.js` then compares the two blind on
expertise alone and the scorecard shows "Equal to Claude's own answer" (8 of 10 needed, fewer than 10 compared is
"not measured"). Only chats marked `reference` are ever sent this way.

## Cleanup

The player ends the trial bot and its model processes itself (the whole process tree on Windows) and removes its data
folder. The out folder is yours: keep it as the evidence or delete it. Delete the lock.
