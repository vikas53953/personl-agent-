# The test bot

A second Telegram bot that runs one build in real Telegram before that build goes to the live Jigri.
What it is for and when it counts as done: [goal-and-done.md](goal-and-done.md).

## The key (once, by Vikas)
The key from @BotFather goes, alone on one line, into `jigri-test-bot.txt` in his Windows user folder
(Windows + R, then `notepad %USERPROFILE%\jigri-test-bot.txt`). Never into `.env`, a chat or the repository.

## Run a build
Take `pc-run.lock` first, as for every real-AI run. Build in the folder of the build under test, then start it from the
folder that holds the live `.env` (it is only read, for the model and feel settings):

    npm run build
    node --disable-warning=ExperimentalWarning <build>\dist\tests\staging\test-bot.js check
    node --disable-warning=ExperimentalWarning <build>\dist\tests\staging\test-bot.js run --minutes 40

- The first run prints a code. In the test bot's chat send `/start`, then the code. Later runs are already his.
- Each run starts with empty data. `--keep` goes on with the data of the run before (to test a restart).
- `test-bot.js stop` ends it from another window. It also ends by itself when the minutes are over.
- A setting to compare is set in the shell (`AGENT_STYLE=d`), as for the golden-chat player.
- Google sign-in, WhatsApp, saved logins and Jigri's own mail are always off here: they belong to the live bot.
- The apps connected to his Claude account are his real ones. The test bot may only look things up in them. With `AGENT_APPS=1`
  set in the shell its cards are real too: tap Cancel only.
- File paths in `.env` (voice) must be full paths: the test bot runs from its own folder.

## Send the test messages
By hand in Telegram web, in his Chrome, in the test bot's chat only. No sign-in, no other chat.

| | Do | Look for |
|---|---|---|
| 1 | `hello` | a reply |
| 2 | something funny or sad | an emoji reaction on his message, fit to it |
| 3 | an ask that brings a card; tap Cancel | the buttons, and the card after the tap |
| 4 | ask for a text longer than 4,096 characters | several messages, none cut inside a word |
| 5 | ask for an infographic | the picture, readable |
| 6 | `remind me in 2 minutes to drink water` | the reminder at its time |
| 7 | a voice note | an answer to what was said (needs a speech key) |

## The record
`%USERPROFILE%\jigri-test-bot\runs\<time>\`, kept on the PC because it holds his chat:
- `telegram.jsonl`: every message of his and every call of the bot, with time, seconds (`ms`), result and Telegram's own
  error words. `"ok":false` is the first thing to look for.
- `bot-log.txt`: the bot's own log (kinds, counts and seconds).
