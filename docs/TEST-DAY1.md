# Your test: day one (about 10 minutes)

You need: Node.js 22.13 or newer, Telegram on your phone, and Claude Code on this PC signed in with your Claude plan (run `claude` once and check it answers).

## Set up once

1. In Telegram, open **@BotFather**, send `/newbot`, pick a name, and copy the token it gives you.
2. In this folder, copy `.env.example` to `.env` and paste the token after `TELEGRAM_BOT_TOKEN=`.
3. Leave `AGENT_BRAIN=plan`. The agent then uses your own Claude Code sign-in, with every tool switched off, and counts against your plan's limits. To use an API key instead, set `AGENT_BRAIN=api` and fill `ANTHROPIC_API_KEY`.
4. In a terminal in this folder: `npm install`

## The test

| # | Do this | You should see | Pass? |
|---|---------|----------------|-------|
| 1 | Run `npm start` | A 6-digit code, then "Agent is running." | |
| 2 | In Telegram, open your bot and send `/start` | "Enter the 6-digit code shown on the computer where I run." | |
| 3 | Send a wrong code, for example `000000` | "That code is not right. Try again." | |
| 4 | Send the real code | "Paired. Only you can talk to me now." | |
| 5 | Send `hi` | A short, friendly reply within 20 seconds | |
| 6 | Send `mera favourite number 47 hai, yaad rakhna`, then `mera favourite number kya hai?` | It answers 47, in Hinglish | |
| 7 | Ask a family member or a second Telegram account to message your bot | They get nothing back. Not even an error. | |
| 8 | Press Ctrl+C, run `npm start` again, send `hi` | No new code is asked for. It still answers. | |
| 9 | Turn off Wi-Fi for a moment, send `hi`, turn Wi-Fi back on | Once back online, either a normal reply or "I can't reach my brain right now." Never silence for good. | |
| 10 | While it runs, open a second terminal: `netstat -ano | findstr LISTENING | findstr <PID>` (find the PID of `node` in Task Manager) | No lines. The agent listens on no port. | |

Anything that does not match is a bug. Tell me the row number and what you saw, in your own words. It becomes a test before Sprint 1 continues.

## Known limits today

- It cannot browse the web, remember across long gaps, set reminders or read mail yet. Those are the next four features.
- It only works while this terminal is open.
