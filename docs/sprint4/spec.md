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

- S4-P1. With the tools brain the list of sentences of 13 Dec ("show my reminders" answered by the app with the fixed list) is no longer used. On a run with no forwarded message, photo or file in view, the context the brain is given holds, beside what it remembers about him: his pending reminders (numbered, time in his zone, repeat, text), and the morning brief setting (time or off, city or none). "Show my reminders", "what do you remember about me", "when is my brief" are answered from that, in its own voice.
- S4-P2. Tool `cancel_reminder` (number in the list it was shown). The reminder is removed as `/reminders cancel` removes it, and the app writes its own "Cancelled: ..." line under the reply and into the chat the brain reads. A number that is not in the list shown, or a reminder that is gone meanwhile, changes nothing and the tool says so.
- S4-P3. Tool `set_brief` (time "HH:MM" or "off"; city or "off"). The same checks as `/brief`: a time from 07:00 to 11:59, a city in letters, spaces and hyphens up to 40 characters. The app writes its own line under the reply ("Morning brief: 08:00." and the like).
- S4-P4. Safety (law 4). Both tools change his data, so both are refused on a tap of the app's own "Something else" button and whenever text he did not write is in view of the run: a forwarded message, a photo or file, a web page, mail or calendar text this run read, or an answer written from such text still in the chat. They are also refused on a message with no words of his own. The refusal names the slash command, which always works. Refused calls change nothing. After that gate, always double-check (his choice of 15 Dec for reminders and memory, applied here too): the text-only brain is shown his own typed lines alone and asked whether they ask for exactly this change; only a yes carries it out. The words of a reminder that was set from a card for text he did not write are never shown to the brain; it sees the time and a placeholder.
- S4-P5. Slash commands stay as they are.

## Milestone 2: threads, choices, corrections (CR-3, CR-16, CR-4)

- S4-T1. Everything a run sends for a message of his (first text bubble, picture, file, question with buttons, "Reminder set" line when it is the first thing out) quotes that message whenever something stands between his message and that send: a newer message of his, or anything another run sent. When nothing stands between, nothing is quoted, as in any chat between two people. One case is kept from M10: a line he sends while other work is still running always gets a quoted answer, so he can tell at a glance which of the answers arriving is for which line. A card counts as something sent; a status line, a reminder going off, the brief and a check-in do not. Only the first thing a run sends carries the quote. Telegram only; other chat apps are unchanged.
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
3. CR-6: cancelling a reminder and changing the brief are refused with outside text in view, and otherwise checked once more against his own typed words (one more model call, a few seconds), as he chose for setting reminders. The first build had no second check; the independent checker showed how retold outside text could then cancel a reminder, so it was added.
7. CR-6: with the tools brain, "show my reminders" is answered by the brain in its own voice (a few seconds) and no longer by the instant fixed list of 13 Dec, which ended with a slash command line. `/reminders` still gives the instant list.
8. CR-3: a line sent while other work runs is always answered with a quote (kept from M10).
9. Welcome: if he writes before the welcome is ready, no welcome is sent (no greeting on top of his answer). The nudge is sent at most once, so a failed send is not tried again.
4. CR-7: text first, voice note after it (Instinct sends the voice note first). The text is there seconds sooner.
5. CR-16: "Something else" is added by the app to every set of buttons.
6. From the paused Sprint 4 draft (branch `claude/project-thread-h0cz45`) nothing is reused: every part of it was rebuilt differently in M2 to M10.

## Independent review (16 Dec)

Two checkers (Fable 5.2 on milestones 1 and 3, Opus 5.5 on milestone 2) handed back failing probes: `tests/unit/sprint4-probe-a.test.ts`, `sprint4-probe-b.test.ts`.

Fixed:
- A1 (serious, law 4): the two new tools trusted the marks on chat rows alone, so outside text retold in an unmarked answer could get a reminder cancelled once the marked rows had scrolled away. Now always checked against his own typed words.
- A2 (law 4): the words of a reminder set from a card for outside text stood in the brain's context as his own. Such a reminder now keeps a mark (`jobs.outside`) and its words are not shown to the brain.
- A3: a number past the 30 reminders shown could cancel a reminder the brain never saw.
- A4, A4b, A4c: a message or /stop from him while the "Paired." line was on its way did not stop the welcome or the nudge.
- A5: the nudge went out without the checks every other self-sent line gets (no link, handle, command, app-like line).
- A6: "show my reminders" was still taken by the list of phrases; see choice 7.
- B2: a card from another run did not count as standing between. B3: a later send of a run could quote.
- Doubts closed: a tap on "Something else" cannot stop work or change reminders or the brief; "something else?" from the brain does not make a second such button.

Not changed (B1): see choice 8.

Known limits:
- A snoozed reminder is a new reminder and loses the outside-text mark; reminders set before this sprint have no mark.
- A reminder going off, the brief or a check-in landing between his message and its answer does not make the answer quote.
- Pairing on WhatsApp or iMessage sends no welcome yet.
- If the bot is off through the whole window on the day after pairing, the nudge goes at 09:00 the day after that, then never.
- CR-2 against his own prompt: normal chat comes in 1 to 3 short bubbles, but an ask for real information (a how-to, a plan) gets one complete block, as his Sharp Friend prompt says. Instinct would keep that short too. On his PC a how-to question got bubbles of 59, 603 and 88 characters. Not changed: his prompt is his.
