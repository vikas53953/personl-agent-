# Personal agent

A private assistant you text on Telegram. It runs on your own PC, uses your own Claude plan as its brain, and answers only you. It chats, looks things up on the web, remembers what you tell it, reminds you on time, sends a morning brief, and can read your Gmail and Google Calendar. Since Sprint 2 it can also send a mail or add a calendar event, but only after you tap Approve on a card, and you can talk to it on WhatsApp too.

## What works today

Sprint 1 is in progress. "Built" means the code is written and the machine checks pass. "Proven" means real-AI runs and your own test have passed. Nothing is fully proven yet. Status is taken from [PIPELINE.md](PIPELINE.md).

| Feature | Built | Proven |
|---------|-------|--------|
| Chat on Telegram, owner only, English, Hinglish and Punjabi | yes | Real-AI round 1 reported passing on an older version. Your live test on 11 Dec worked but was slow. Not yet re-run on the current version. |
| Web questions that name their source | yes | Same as above. Web answers are slow (often over a minute). |
| "Still working on it" for slow answers, `/stop`, emoji reaction and "typing" sign | yes | Not yet |
| Memory you can see, correct and delete | yes | Real-AI round 1 reported passing on an older version. Not yet re-run. |
| Reminders in plain words, repeating reminders, on time day or night | yes | Real-AI round 1 reported passing on an older version. Not yet re-run. |
| Reminder buttons on Telegram: Done and snooze under a reminder, Undo after "Reminder set", Cancel under `/reminders`; "show my reminders" in plain words | yes | Not yet. Rows in [docs/feel/M3-reminder-loop.md](docs/feel/M3-reminder-loop.md). |
| Morning brief | part: reminders due today, plus today's meetings and unread mail count once Google is connected. No weather, and it does not pick out which mail needs you. | Not yet |
| Gmail and Calendar, read-only | yes | Not yet. Needs your Google setup first. |

### Sprint 2: built, being proven

The code is written and the machine checks pass. Real-AI runs and your own test ([docs/TEST-SPRINT2.md](docs/TEST-SPRINT2.md)) have not passed yet.

| Feature | Status |
|---------|--------|
| Approval cards: a mail, an event, or a reminder read from a page, photo or mail waits for your tap on Approve. Works once, expires after 15 minutes. | built, being proven |
| Send a mail from your Gmail, by approval card | built, being proven. Needs the Sprint 2 step in [docs/SETUP-GOOGLE.md](docs/SETUP-GOOGLE.md). |
| Add an event to your own Google Calendar, by approval card, no guests | built, being proven. Same Google step. |
| Photos, PDFs and text files on Telegram: ask about a bill, get a summary, a reminder card for its due date | built, being proven. Reading PDFs is still being tried on your PC. |
| WhatsApp through a spare number: same agent, memory and reminders; cards approved by typing ok and a code | built, being proven. Photos on WhatsApp are not built yet. See [docs/SETUP-WHATSAPP.md](docs/SETUP-WHATSAPP.md). |
| Always on, on a small Linux server, with `/status` and a warning before the brain's sign-in ends | built, being proven. Never yet run on a real server. See [docs/SETUP-SERVER.md](docs/SETUP-SERVER.md). |

## Start it on your PC

You need Node.js 22.13 or newer, and Claude Code on the PC signed in with your Claude plan (run `claude` once and check it answers).

1. Open a terminal in the agent's folder.
2. The first time only: `npm install`
3. The first time only: copy `.env.example` to `.env` (Windows: `copy .env.example .env`; Mac or Linux: `cp .env.example .env`).
4. Open `.env` and paste your bot token from @BotFather after `TELEGRAM_BOT_TOKEN=`. Save it.
5. Run `npm start`.
   You see "Agent is running. Press Ctrl+C to stop."
6. To stop it, press Ctrl+C in that window. It works only while that window is open.

## Pair your phone (once)

1. On the first start, the window prints a 6-digit code.
2. In Telegram, open your bot and send `/start`.
   It answers "Enter the 6-digit code shown on the computer where I run."
3. Send the code.
   It answers "Paired. Only you can talk to me now."

Three wrong codes lock pairing for 15 minutes. After pairing, nobody else gets any reply.

## Commands

You can also just talk to it in plain words, for example "remind me at 6 pm to call the plumber" or "forget my tea preference".

| Command | What it does |
|---------|--------------|
| `/help` | Shows what it can do and the commands. `/start` does the same once you are paired. |
| `/stop` | Halts whatever it is working on right now. |
| `/reminders` | Lists your pending reminders, numbered. On Telegram each has a Cancel button. "show my reminders" or "mere reminders dikhao" does the same. |
| `/reminders cancel 2` | Cancels reminder number 2. |
| `/memory` | Lists what it remembers about you, numbered, with the date it learned each. |
| `/memory forget 2` | Deletes memory number 2. |
| `/brief` | Shows when the morning brief comes, and shows today's brief now. |
| `/brief 07:30` | Sets the brief time (between 07:00 and 11:59). |
| `/brief off` | Turns the morning brief off. |
| `/connect google` | Links your Gmail and Calendar: reading, plus sending a mail or adding an event when you tap Approve. See [docs/SETUP-GOOGLE.md](docs/SETUP-GOOGLE.md) first. |
| `/disconnect google` | Unlinks Google and deletes the sign-in from your PC. |
| `/log` | Shows its last 10 actions. |
| `/status` | Where it runs (your own name for the machine), since when, and whether its brain, Google and WhatsApp are connected. |
| `/pending` | Lists the cards waiting for your tap, with when each expires. |
| `/link whatsapp` | Gives a code to type on the spare phone, to link the spare number. See [docs/SETUP-WHATSAPP.md](docs/SETUP-WHATSAPP.md). |
| `/pair whatsapp` | Gives a 6-digit code to send from your own WhatsApp, so it knows which WhatsApp is yours. |
| `/here` | Reminders and the morning brief come to the app you send it from (Telegram or WhatsApp). |
| `/disconnect whatsapp` | Logs the spare number out and deletes its login from your PC. Send it on Telegram. |

## Settings in `.env`

One per line. Lines starting with `#` are switched off.

- `TELEGRAM_BOT_TOKEN`: your bot's token from @BotFather. Required.
- `AGENT_BRAIN`: `plan` (default) uses your own Claude Code sign-in on this PC. `api` uses a Claude API key instead. With `api`, web questions and Google are off for now.
- `ANTHROPIC_API_KEY`: only needed when `AGENT_BRAIN=api`.
- `AGENT_MODEL`: which Claude model to use, for example `sonnet`. Optional; Claude Code's default if empty.
- `AGENT_EFFORT`: how hard it thinks: `low` (default), `medium`, `high`, `xhigh` or `max`. Higher is slower and costs more.
- `AGENT_DATA_DIR`: the folder for its database, its lock file and (later) the WhatsApp link. Default `./data`. On a server the service sets it to `/var/lib/saathi`.
- `AGENT_DB_ASIDE`: set to `0`, the agent works straight on its database file, as before 25 Dec 2026. Left out, it works on a copy in memory and a thread of its own keeps the file, so a file held by the computer does not hold the agent. The file is the same either way. While it runs that way no other program may change this file, not even by one row: the agent then stops itself and starts afresh from the file (after two such stops within 15 minutes it runs the older way until its next restart). Reading it is fine, and so is `npm run agent:login`, whose changes it takes over. To stop the agent for an update, first see that no save is stuck: `node scripts/file-free.mjs data/agent.sqlite`.
- `AGENT_DB`: where its database file is kept, used only when `AGENT_DATA_DIR` is not set. Default `agent.sqlite` inside the data folder.
- `AGENT_HOST_LABEL`: your own short name for the machine it runs on, shown by `/status`. Optional.
- `AGENT_DEADMAN_URL`: optional, off when empty. An `https://` address from an uptime check service you signed up for. The agent opens it every 5 minutes, so the service can warn you when the whole machine is down.
- `AGENT_TZ`: your time zone, for reminders and the morning brief, for example `Asia/Kolkata`. Default: the PC's own zone.
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: your own Google sign-in client, for mail and calendar. See [docs/SETUP-GOOGLE.md](docs/SETUP-GOOGLE.md).
- `WHATSAPP_ENABLED` and `WHATSAPP_NUMBER`: `1` and the spare number with its country code, digits only, to turn WhatsApp on. Off when missing. See [docs/SETUP-WHATSAPP.md](docs/SETUP-WHATSAPP.md).

Quiet hours are fixed at 10 pm to 7 am. Only the morning brief waits for them. Every reminder you set yourself, one-off or repeating, comes at its time, even at night.

## Where the logs are

- Send `/log` in Telegram to see the last 10 actions.
- The full log is in the database file (`./data/agent.sqlite` unless you changed `AGENT_DB`), in a table named `audit`. It records each model call, message sent, reminder sent, command and dropped stranger message. The log does not keep your message text. (Your chat history is kept separately in the same file, so the agent can follow the conversation.)
- The terminal window shows start-up lines and Telegram connection problems.

## What it will never do

1. Talk to anyone but you. Strangers get no reply, and their messages cost nothing.
2. Open a door to the internet. It only dials out (to Telegram, Claude and Google). Nothing can dial in.
3. Send a mail or add an event without your tap on Approve, on a card that shows exactly what goes out. Typed words like "yes" never count. It never deletes or changes a mail or an event, and the code refuses any other kind of Google request.
4. Obey a web page or a mail. Text from the web or your inbox is treated as untrusted. A reply written after reading it cannot set reminders, change memory, search again or read more mail.
5. Put your keys or Google sign-in into a prompt, the chat or the log. Keys stay in `.env` on your PC, which git ignores, so it never goes into the repository.

One known gap: the Google sign-in is kept in plain text in the database file on your PC.

## Keep it running

On Windows, run `npm run agent:install` once in the agent folder. No administrator rights are needed. It starts the agent now, again each time you log on, and checks every 5 minutes that it is still running (so it comes back after a crash or sleep).

- See how it is doing: `npm run agent:status`
- Stop it: `npm run agent:stop` (it stays stopped until `npm run agent:start`)
- Remove the automatic start: `npm run agent:uninstall` (your data is kept)
- Logs are in `data\agent.out.log` and `data\agent.err.log`.

On a Linux server it runs as a service that starts at boot and comes back within 10 seconds of a crash. Steps for setting that up: [docs/SETUP-SERVER.md](docs/SETUP-SERVER.md). Once it runs, it checks every 6 hours that Claude Code on the server is still signed in, and tells you in Telegram before the sign-in ends.

## More

- Your test of Sprint 1: [docs/TEST-SPRINT1.md](docs/TEST-SPRINT1.md)
- Your test of Sprint 2: [docs/TEST-SPRINT2.md](docs/TEST-SPRINT2.md)
- WhatsApp setup: [docs/SETUP-WHATSAPP.md](docs/SETUP-WHATSAPP.md)
- Google setup: [docs/SETUP-GOOGLE.md](docs/SETUP-GOOGLE.md)
- Moving it to a server: [docs/SETUP-SERVER.md](docs/SETUP-SERVER.md)
- Plan, status and decisions: [PIPELINE.md](PIPELINE.md)
- The day-one test: [docs/TEST-DAY1.md](docs/TEST-DAY1.md)

## For developers

Research, architecture, spec, design and backlog: [docs/foundation](docs/foundation).

```
npm test            fast checks with a scripted stand-in (a pre-check only)
npm run test:real   scripted conversations with the real Claude (needs credentials)
```

Only `test:real` plus the owner's own test counts as proof that a feature works.
