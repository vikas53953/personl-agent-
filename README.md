# Personal agent

A private assistant you text on Telegram. It runs on your own PC, uses your own Claude plan as its brain, and answers only you. It chats, looks things up on the web, remembers what you tell it, reminds you on time, sends a morning brief, and can read (never send) your Gmail and Google Calendar.

## What works today

Sprint 1 is in progress. "Built" means the code is written and the machine checks pass. "Proven" means real-AI runs and your own test have passed. Nothing is fully proven yet. Status is taken from [PIPELINE.md](PIPELINE.md).

| Feature | Built | Proven |
|---------|-------|--------|
| Chat on Telegram, owner only, English, Hinglish and Punjabi | yes | Real-AI round 1 reported passing on an older version. Your live test on 11 Dec worked but was slow. Not yet re-run on the current version. |
| Web questions that name their source | yes | Same as above. Web answers are slow (often over a minute). |
| "Still working on it" for slow answers, `/stop`, daily spend cap | yes | Not yet |
| Memory you can see, correct and delete | yes | Real-AI round 1 reported passing on an older version. Not yet re-run. |
| Reminders in plain words, repeating reminders, quiet hours | yes | Real-AI round 1 reported passing on an older version. Not yet re-run. |
| Morning brief | part: reminders due today, plus today's meetings and unread mail count once Google is connected. No weather, and it does not pick out which mail needs you. | Not yet |
| Gmail and Calendar, read-only | yes | Not yet. Needs your Google setup first. |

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
| `/budget` | Shows today's spend and the daily cap. On a Claude plan this is an estimate, not a bill. |
| `/budget 5` | Sets the daily cap to $5 (any number from 0.01 to 100). |
| `/reminders` | Lists your pending reminders, numbered. |
| `/reminders cancel 2` | Cancels reminder number 2. |
| `/memory` | Lists what it remembers about you, numbered, with the date it learned each. |
| `/memory forget 2` | Deletes memory number 2. |
| `/brief` | Shows when the morning brief comes, and shows today's brief now. |
| `/brief 07:30` | Sets the brief time (between 07:00 and 11:59). |
| `/brief off` | Turns the morning brief off. |
| `/connect google` | Links your Gmail and Calendar, read-only. See [docs/SETUP-GOOGLE.md](docs/SETUP-GOOGLE.md) first. |
| `/disconnect google` | Unlinks Google and deletes the sign-in from your PC. |
| `/log` | Shows its last 10 actions. |
| `/status` | Where it runs (your own name for the machine), since when, and whether its brain, Google and WhatsApp are connected. |

## Settings in `.env`

One per line. Lines starting with `#` are switched off.

- `TELEGRAM_BOT_TOKEN`: your bot's token from @BotFather. Required.
- `AGENT_BRAIN`: `plan` (default) uses your own Claude Code sign-in on this PC. `api` uses a Claude API key instead. With `api`, web questions and Google are off for now.
- `ANTHROPIC_API_KEY`: only needed when `AGENT_BRAIN=api`.
- `AGENT_MODEL`: which Claude model to use, for example `sonnet`. Optional; Claude Code's default if empty.
- `AGENT_EFFORT`: how hard it thinks: `low` (default), `medium`, `high`, `xhigh` or `max`. Higher is slower and costs more.
- `AGENT_DATA_DIR`: the folder for its database, its lock file and (later) the WhatsApp link. Default `./data`. On a server the service sets it to `/var/lib/saathi`.
- `AGENT_DB`: where its database file is kept. Default `agent.sqlite` inside `AGENT_DATA_DIR`.
- `AGENT_HOST_LABEL`: your own short name for the machine it runs on, shown by `/status`. Optional.
- `AGENT_DEADMAN_URL`: optional, off when empty. An `https://` address from an uptime check service you signed up for. The agent opens it every 5 minutes, so the service can warn you when the whole machine is down.
- `AGENT_TZ`: your time zone, for reminders, quiet hours and the daily cap, for example `Asia/Kolkata`. Default: the PC's own zone.
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: your own Google sign-in client, for mail and calendar. See [docs/SETUP-GOOGLE.md](docs/SETUP-GOOGLE.md).

Quiet hours are fixed at 10 pm to 7 am. Repeating reminders and the morning brief wait until 7 am. A one-off reminder you set yourself comes on time, even at night. The daily cap starts at $2.

## Where the logs are

- Send `/log` in Telegram to see the last 10 actions.
- The full log is in the database file (`./data/agent.sqlite` unless you changed `AGENT_DB`), in a table named `audit`. It records each model call, message sent, reminder sent, command and dropped stranger message. The log does not keep your message text. (Your chat history is kept separately in the same file, so the agent can follow the conversation.)
- The terminal window shows start-up lines and Telegram connection problems.

## What it will never do

1. Talk to anyone but you. Strangers get no reply, and their messages cost nothing.
2. Open a door to the internet. It only dials out (to Telegram, Claude and Google). Nothing can dial in.
3. Send, delete or change your mail or calendar. Google is connected read-only, and the code refuses any request other than reading.
4. Obey a web page or a mail. Text from the web or your inbox is treated as untrusted. A reply written after reading it cannot set reminders, change memory, search again or read more mail.
5. Put your keys or Google sign-in into a prompt, the chat or the log. Keys stay in `.env` on your PC, which git ignores, so it never goes into the repository.
6. Keep calling Claude past your daily cap. Once the cap is reached it goes quiet until tomorrow or until you raise it, but reminders still arrive.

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
