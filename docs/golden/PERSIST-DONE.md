# Persistent agent: definition of done

Goal: Jigri picks up where he left off, also after the bot or the PC restarts. Nothing is lost, nothing is done twice.

## Switch

`AGENT_CARRY_ON=1` turns all of it on. Off by default: no message is written down, nothing is carried on, the brain is not offered `work_note`, and a reminder calls itself late only after two minutes, as before (tests SW-1 to SW-3). The two empty tables `work` and `tasks` are made in the database either way. Way back: take the line out and restart; what was still open is then closed and does not come back.

## Done bars

- D1 After a restart it still knows the chat, his facts and what was planned.
- D2 Work that was cut off carries on from the last finished step. A step already done (reminder set, picture sent) is not done again.
- D3 Reminders, follow-ups and cards that wait for his Approve survive a restart. A reminder that came due while the bot was off arrives once, marked late.
- D4 A message sent while the bot was off, or just before it stopped, is answered exactly once.
- D5 Work that runs over days ("continue with the plan") goes on from the right step, also after more than 20 other messages.

## Tests (real AI, whole bot, each once first)

| Test | Chat | Bar |
|---|---|---|
| T1 leave, restart, "continue" | 63 (memory lane) | D1 |
| T2 killed after part two of three | 150 | D2 |
| T3 reminder comes due while off | 152 | D3 |
| T4 message sent while off | 153 | D4 |
| T5 + T8 killed twice before anything was sent | 151 | D2, D4 |
| T6 "continue" after 13 other questions and a restart | 154 | D5, D1 |
| T7 card waiting for Approve across a restart | 155 | D3 |

Run, on the trial bot only, with the model set for the run:

    AGENT_CARRY_ON=1 AGENT_MODEL=claude-opus-5-5 AGENT_GRADER_MODEL=claude-opus-5-5 node dist/tests/golden/play.js --chats 150,151,152,153,154,155 --runs 1

Chats 150 to 155 set the switch themselves. Chat 63 is also played once without it: the release line's own way.

Pass = every bar of the chat is met in the recorded chat, and "@check:work" shows no request left unfinished. A run on the recorder is a first check; "passed" needs the same seen in real Telegram.

Code checks that never count as done on their own: tests/unit/persist.test.ts.

## Known limits (not built)

- Choice buttons under a question ("tea or coffee") stop working at a restart. That is an older, deliberate rule (test BREAK-LIVE-1); changing it is the owner's choice.
- A photo follow-up carried on after a restart no longer has the photo of the message before it.
- On WhatsApp a carried-on answer can be tried before the link is up again; that answer is then lost (the log says so). Telegram is not affected.
- Notes on open work are refused while text he did not write is within the last 40 messages. A retelling of such text that outlives that is not caught (same limit as tests P4a, P4b).
- A card for an errand that a restart cut off before it was shown is not shown late: he gets one line that it stopped and nothing was sent. An alert (watcher) card is shown again and waits for his tap.
- A step in a connected app that he approved just before a restart: the app cannot know whether it went through. It says so, and never does it again without a new tap on a card that says the same. (Only matters with AGENT_APPS=1; lookups are not affected.)
- The button to connect an app can be sent a second time after a restart. Tapping either one opens the same page.
- A "drawing the picture" line sent in the very instant the bot is ended stays in the chat: its number never came back from Telegram, so the next start cannot take it away (seen once, chat 151, 30 Dec 2026).
- A question with buttons that was being sent in the instant of the stop can come a second time, in words. It is never lost.
