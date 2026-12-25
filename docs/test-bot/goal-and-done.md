# Test bot: check a build in real Telegram before it goes live

## Goal
A new build is seen working in real Telegram (buttons, emoji reactions, long messages in pieces, voice notes, pictures)
on a second bot used only for testing, before it reaches the live Jigri. He himself keeps using only Jigri.

## Limits
- The test bot never reads or writes the live bot's data, reminders, sign-ins or key, and the live bot never reads the test bot's key.
- The key is in one file outside the repository, put there by him. It is never printed, logged or recorded.
- It answers only him. It runs for a test and stops after it.
- Test messages are typed in the test bot's own chat, in Telegram web in his Chrome. A bot cannot write to a bot.

## Definition of done (written before the build)
| | Must be true | How it is checked |
|---|---|---|
| T1 | A missing or badly pasted key, or the live bot's own key, stops the start with one plain line that does not show the key | unit test, then on his PC |
| T2 | The bot gets its own data folder and none of the live bot's Telegram, Google, WhatsApp or data settings; the model and feel settings are the live ones | unit test on the settings, then the files read back on his PC |
| T3 | The live bot's data files, settings file and process are the same before and after a run (other than what the live bot itself writes) | PC: process id and settings file hash before and after |
| T4 | A new run starts with empty data and he stays paired; messages left in Telegram from before are not answered | unit test, then on his PC |
| T5 | It ends at its time limit, on `stop`, and on Ctrl+C, and nothing it started is left running | test with the real program, then process list on his PC |
| T6 | Every call to Telegram is written down with time, seconds, result and Telegram's own error words, never with the key | unit test, then the record of a real run |
| T7 | In real Telegram: a plain reply, a reaction on his message, a button that works when tapped, a message over 4,096 characters in pieces, a picture, a reminder at its time, a voice note | PC and Telegram web, screenshots kept on the PC |
| T8 | A second Telegram account gets no answer | unit tests of the pairing gate; not checked with a real second account |

Unit tests are a first check only. Done means T1 to T7 seen on his PC with the real bot.
Voice waits for a speech key: until then a voice note only shows what the bot says without one.
