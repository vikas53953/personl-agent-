# M12: one fact, one speaker

26 Dec 2026. Written before the code. Asked for by the owner that evening: fix the design faults, by the best published practice.

## Goal
Whatever Jigri tells about a reminder (set, moved, cancelled, listed) is right, is told once, and sounds like a friend who writes in his language.

## The faults
1. A reminder's time has two speakers. The brain writes it in its own words, the app reads those words, guesses whether the time was in them (`tellsReminder` in `src/time.ts`) and adds a line when it thinks not. Every new wording is a new guess: "11:40, done" and then "11:40 pm".
2. "Show my reminders" goes to the brain, although `handle()` has the direct answer. The brain with tools switched it off (Sprint 4, S4-P1).
3. Nearly everything happens in one function, `handsRun` in `src/app.ts`. See M12-split.md.

## Two ways, played on the same chats
`AGENT_REMINDER_VOICE` picks one. Unset or anything else: as before this change.
- `app`: the app writes one ready line the moment the change is stored, before a slow answer. The brain is told so, and answers only the rest of his message.
- `brain`: the brain alone tells him. The tool's answer holds the stored day and time. The app never reads its sentence; it writes a line only when the brain sent no words at all.

`AGENT_PLAIN_LIST=1`: a bare "show my reminders" is answered with the list, with no model call. Works with either way.

One run per chat per way first. The checker picks the way that tells the right time once every time and sounds like Jigri; the other one is then taken out of the code.

## Acceptance (each on real AI)
- B1 A set reminder's stored time stands exactly once in what he is sent for that message, with the day when it is not today, and "every ..." when it repeats.
- B2 The time told is the stored time (read back from the records).
- B3 A move is told once, with the new time only. A cancel is told once, in words that say it is gone.
- B4 Everything else in the same message is still answered. With nothing else, one message at most.
- B5 The line is in the language and script he wrote in, under ten words beside the task's own, and does not look like a form: no "Reminder set:", no "Cancelled:".
- B6 A bare "show my reminders" (English, Hinglish, Hindi, Punjabi) brings the whole list with no model call. With anything more in the message, the brain answers.
- B7 Unchanged: a reminder needs his own words (the own-words check); with other people's text in view and no clear yes from him it is a card. /stop, the chat the model reads (it keeps the app's full lines) and every chat with the switches off.
- B8 A line that could not be sent is not lost: it comes under the answer.

Chats: 180, 182, 183 (with AGENT_REMINDER_VOICE set) and 190 to 194. Unit rows: `tests/unit/one-speaker.test.ts`.

## Beside published practice
Read on 26 Dec 2026.

| Practice | Source | Jigri |
| --- | --- | --- |
| Typed tools for actions the harness must gate, show or log | Anthropic, "Harnessing Claude's intelligence" | Has it: set_reminder, cancel_reminder and the approval cards |
| Take out what the model no longer needs; test each assumption again | same | Fault 1 breaks it: a pile of rules that read the model's sentence. Way `brain` drops them, way `app` moves the telling out of the model |
| A tool's answer holds what the model needs next, in plain words | Anthropic, "Writing effective tools for agents" | Has it; way `brain` makes it shorter: the stored day and time, nothing on what the app may add |
| Boundaries held by lint and structure tests, not by documents | OpenAI, "Harness engineering" | Missing: step 3 |
| A rule only after a real failure, and out again when it is not needed | Addy Osmani, "Agent harness engineering" | Half: rules come from failures, few go out. This change removes one set |
| What must last does not live in the part that can crash | Atlassian, Rovo's agent harness | Has it: records in SQLite, the brain is a process that can be restarted |

Three open source agents, read in code:
- OpenClaw, Hermes Agent, OpenPoke: the tool returns the saved time and the model tells the user. That is way `brain`.
- OpenClaw does read the reply for one thing (`agent-runner-reminder-guard.ts`): when the model says a reminder is set and none was, it adds a note. It never judges how a time was worded.

## Choices taken (all can be undone)
- A time on the hour is written "9 am", not "9:00 am".
- After a move only the new time is told.
- In way `app`, a voice reply speaks the same line.
