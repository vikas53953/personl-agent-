# M13: say when Claude's limit ends

26 Dec 2026. Goal, bars and chats were written before the code. The first part taken over from another bot: NanoClaw.

## Goal
When the Claude plan's limit is used up, Jigri says that in plain words and names the time it ends, in IST.

## Today (85a131d)
Every failed run ends in the same two lines, also at a limit: "I can't reach my brain right now. Please try again in a minute."
Trying again in a minute is wrong advice for up to five hours, or days at the weekly limit. The run is also tried twice.
The log already knows better ("kind plan limit"); the chat does not.

## Where the news arrives
Claude Code prints a line `rate_limit_event` before the closing `result` line. It also prints it when all is well, so three
things must be true before anything is said: the run failed, the last such line says `rejected`, and that is why it failed (status 429).
The Agent SDK passes the same lines on, so one place reads both ways (`src/plan-limit.ts`, called where a run's error is made).

One thing found while trying it: with CLAUDE_CODE_RETRY_WATCHDOG set, a refused run says nothing and waits until the limit ends.
A bot started from inside a Claude Code session can inherit that setting, so it is not passed on (`claudeEnv`).

## Bars
- L1 At the 5-hour limit the answer is one line: which limit, and the time it ends in IST. No "try again in a minute".
- L2 At the weekly limit the line names the day too.
- L3 The time is never earlier than the real end (rounded up to the minute). No time known: it says so, and guesses none.
- L4 News of the limit on a run that worked says nothing. A busy server (429 without the plan's own news) keeps today's line.
- L5 The refused run is not started a second time.
- L6 Commands and reminders work during the limit, and the first message after it ends is answered as always.
- L7 What was done before the limit hit (a reminder set) is still told, and then the limit line.
- L8 An errand that the limit ends says so too, in place of "the helper that works the browser stopped".
- L9 Same words with AGENT_SDK=0 and AGENT_SDK=1.
- L10 Switched off (AGENT_PLAN_LIMIT=0; on by default since the checker's read, 26 Dec): every line as before.

## Chats
- 210: 5-hour limit, two messages, /reminders, the limit ends, one more message. No AI (L1, L5, L6).
- 211: weekly limit that ends in three days. No AI (L2).
- 212: real AI, plan not used up: a hello and a question about limits. Nothing is said about a limit being used up (L4).

210 and 211 run the whole bot and the real Claude Code. Only Anthropic's server is replaced, by a small one on the same PC
that refuses with the plan's own headers. A made-up sign-in is used, so the real one is not sent to it.

## What this cannot show
A real limit cannot be made on purpose. That the real server sends the same headers is known from Claude Code's own code
reading them, not from a refusal seen here. The first real one shows in the log as "plan limit: ..., ends ...".

## Left as it is
A morning brief during a limit already goes out as the plain one, without the model. Alerts written by the model are left out as today.
