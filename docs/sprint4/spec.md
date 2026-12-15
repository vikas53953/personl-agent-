# Sprint 4: text like a person (16 Dec 2026)

Source: the approved change request "Matching Instinct" (CR-1 to CR-7 and CR-16, approved by the owner on 11 Dec), read against what milestones M2 to M10 have built since. This sprint builds only what is still missing on the brain with tools ("hands"), and proves the whole of Sprint 4 with the real AI.

Run under the owner's order of 16 Dec: one feature at a time, build, test, review, real-AI test, next feature, with no wait for him on decisions. Choices taken for him in this file are listed at the end, for him to change.

## Where each change stands

| CR | Change | State before this sprint | Left to do |
|---|---|---|---|
| CR-1 | Sign of life: reaction, typing, one progress line | Built (M8 reaction from the brain, M10 typing at arrival and live status line) | Proof row only |
| CR-2 | Short bubbles | Built (M5 bubbles, his Sharp Friend prompt) | Proof row only |
| CR-3 | Each reply attached to the message it answers | Partly: a text answer quotes his message only when he wrote again meanwhile | Milestone 2 |
| CR-4 | Burst reading | Replaced by his choice of 15 Dec: every line is answered on its own. Lines typed within 2 s are still joined | A correction of work in flight: Milestone 2 |
| CR-5 | Reachable while busy | Built (M10) | Proof row only |
| CR-6 | Plain words for reminders, memory and the brief | Partly: he can set a reminder and keep a fact in plain words. Seeing and cancelling reminders and changing the brief need slash commands | Milestone 1 |
| CR-6 | Welcome after pairing, one nudge the next day | Not built: pairing answers one fixed line | Milestone 3 |
| CR-7 | Voice note back for a voice note | Built (S3, `say` tool in M9). Needs a speech key or program on his PC, which is not there yet | Proof with prepared speech only; stays UNVERIFIED with a real voice |
| CR-16 | Questions as 2 to 4 answers to tap, best first, plus "Something else" | Built without "Something else" (`ask_choice`, M9) | Milestone 2 |

CR-15 (live calls) is not part of this sprint.

## Milestone 1: plain words (CR-6)

He asks in his own words and it works; nothing here is matched by a list of phrases (his principle of 13 Dec). The brain is shown what it needs and given two tools.

- S4-P1. On a run with no forwarded message, photo or file in view, the context the brain is given holds, beside what it remembers about him: his pending reminders (numbered, time in his zone, repeat, text), and the morning brief setting (time or off, city or none). "Show my reminders", "what do you remember about me", "when is my brief" are answered from that, in its own voice.
- S4-P2. Tool `cancel_reminder` (number in the list it was shown). The reminder is removed as `/reminders cancel` removes it, and the app writes its own "Cancelled: ..." line under the reply and into the chat the brain reads. A number that is not in the list shown, or a reminder that is gone meanwhile, changes nothing and the tool says so.
- S4-P3. Tool `set_brief` (time "HH:MM" or "off"; city or "off"). The same checks as `/brief`: a time from 07:00 to 11:59, a city in letters, spaces and hyphens up to 40 characters. The app writes its own line under the reply ("Morning brief: 08:00." and the like).
- S4-P4. Safety (law 4). Both tools change his data, so both are refused whenever text he did not write is in view of the run: a forwarded message, a photo or file, a web page, mail or calendar text this run read, or an answer written from such text still in the chat. They are also refused on a message with no words of his own. The refusal names the slash command, which always works. Refused calls change nothing.
- S4-P5. Slash commands stay as they are.

## Milestone 2: threads, choices, corrections (CR-3, CR-16, CR-4)

- S4-T1. Everything a run sends for a message of his (first text bubble, picture, file, question with buttons, "Reminder set" line when it is the first thing out) quotes that message whenever something stands between his message and that send: a newer message of his, or anything another run sent. When nothing stands between, nothing is quoted, as in any chat between two people. Only the first thing a run sends carries the quote. Telegram only; other chat apps are unchanged.
- S4-T2. A status line of a job quotes its message under the same rule (as M10 does today).
- S4-T3. `ask_choice`: the brain puts the likeliest answer first. The app adds one last button, "Something else", on its own row. A tap on it is taken as his words "Something else", and the brain asks him in plain words what he wants. The checks on the brain's own answers are unchanged (2 to 4, at most 24 characters, never a command), and the question is still refused with outside text in view.
- S4-T4. A line of his that corrects work still running ("no, make it about Azure, not AWS") leads to one result, the corrected one: the new run ends the old work (`stop_job`) and does the corrected thing. No new rule in code: this is checked with the real AI, and the note the new run gets about running work may be reworded if it fails.

## Milestone 3: welcome (CR-6)

- S4-W1. After a successful pairing the fixed security line stays ("Paired. Only you can talk to me now."). Then a welcome written by the brain with its tools off: at most 3 short bubbles, who it is, what it can do in plain words, and it ends by offering one small real thing to do right now. If the brain does not answer, one fixed short welcome goes out.
- S4-W2. If he has sent nothing by then, one nudge goes out the next day between 09:00 and 19:30 his time, once. The moment he writes anything, the nudge is dropped. It is never sent a second time.
- S4-W3. The welcome is sent once per pairing: `/start` from the paired owner does not send it again. A welcome or nudge never acts: no tool, no reminder, no memory change.

## Voice (CR-7)

No code change. A voice note in gets the text answer at once and then a voice note with the brain's own spoken words (`say`). Proof on his PC needs a speech key or program; until then the row runs with prepared speech and is marked UNVERIFIED for real hearing and speaking.

## Choices taken for him (to change if he wants)

1. CR-3: a reply quotes his message only when something stands between the two. Quoting every single reply in a chat of two people reads as noise.
2. CR-6: plain words work through the brain and two tools, not through a list of sentences the app matches (the paused draft of 11 Dec did that; it is not reused).
3. CR-6: cancelling a reminder and changing the brief are refused with outside text in view, with no second "own words" model call. Strict, fast, and the slash command is the way round.
4. CR-7: text first, voice note after it (Instinct sends the voice note first). The text is there seconds sooner.
5. CR-16: "Something else" is added by the app to every set of buttons.
6. From the paused Sprint 4 draft (branch `claude/project-thread-h0cz45`) nothing is reused: every part of it was rebuilt differently in M2 to M10.
