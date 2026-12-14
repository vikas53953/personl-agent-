# M6: chat feel after the owner's screen recording (14 Dec 2026)

Source: his recording "Recording 2026-12-14 094926.mp4" (Telegram, 9:31 to 9:45 am IST) and his choice on the review card: "Chat feel first, then hands". This file is milestone 1 (chat feel). Milestone 2 (sending pictures, files and pages) is not built here.

His principle holds (13 Dec 2026): no new rule per complaint. Every change below either takes something away, gives the model true data it lacked, or changes how the app delivers what the model wrote. No sentence was added to the prompt that names a phrase to avoid.

Switches in `Feel` (`src/feel.ts`), all on in `FEEL_ON`: `oneReaction`, `quietWait`, `webBubbles`.
Unit tests: `tests/unit/feel-14dec.test.ts`. Real-AI tests: `tests/real-ai/replay-14dec.test.ts` (judged by `judgeFeel` and `judge` in `tests/real-ai/grader.ts`).

## What the recording showed, and the cause found in the code

| Seen | Cause |
|------|-------|
| "hey dude" was answered with "drive day today, right?" and a question about where he is headed | The prompt told it to answer a bare "hi" with "a nudge about something real he still has on", and showed an example of exactly that. |
| It quoted "mujhe neend nahi aati" as his words, then could not say where from | That sentence was an example inside the prompt, next to an example fact "Has trouble sleeping lately." Memory kept only the fact as the model worded it, never his message. |
| The emoji on his message changed after the reply arrived; some were tone-deaf | Two models reacted to each message: a small one on arrival, then the reply's own REACT line replaced it. |
| "Still working on it." three times | A fixed line the app sent after 20 s of any model call. |
| The web answer was one long message with three raw links | Web answers were never sent as bubbles, and the Sources block showed each full link. |

## Rows

| Id | Given | When | Then |
|----|-------|------|------|
| C6-1 | `oneReaction` is on | He types a message | No emoji is put on arrival. The one emoji on it is the answer's own REACT line. An answer with no REACT line leaves no emoji. |
| C6-2 | `oneReaction` is on | A photo, file, voice note or forwarded message arrives | It gets "seen" at once, as before. |
| C6-3 | `oneReaction` is off | Any message | As before (instant pick or "seen"). |
| C6-4 | The live bot | It starts | It runs with `oneReaction`, `quietWait` and `webBubbles`; no second model process is started for reactions. |
| C6-5 | `quietWait` is on | A model call takes longer than `slowMs` | No "Still working on it." line. "typing" stays on show. |
| C6-6 | `quietWait` is off | The same | The line goes out as before. |
| C6-7 | `quietWait` is on | The model fails | "trouble reaching my brain" and the final failure line still go out. |
| C6-10 | A reply written from his own words saves a fact | The fact is stored | His message is stored beside it (one line, at most 240 characters). Each turn the model sees the fact with the day and "he wrote: ..." |
| C6-11 | His message holds a secret (PIN, OTP, card or account number, six digits in a row) | A fact is saved from it | The fact is saved without his message. |
| C6-12 | The message was forwarded, or the chat the model read holds outside text | A fact is saved | No message is stored beside it (law 4: only his own typed words). |
| C6-14 | A fact has no stored message (older facts, and the ones above) | The model is shown memory | The line says "his exact words were not kept", so there is nothing to quote. |
| C6-15 | Any facts | He sends /memory | The list is as before; the stored messages are not shown. |
| C6-16 | A database file from before this change | The bot starts | The new column is added and the old facts stay. |
| C6-20 | A message is exactly the app's Sources block | It is sent on Telegram | Each link shows as its site name ("Sources: reuters.com · nseindia.com"); a tap opens the full link of that line. The name is worked out by the app from the link itself. Changes M4-2 for Telegram only; the chat history and WhatsApp keep the full links. |
| C6-21 | A message is anything else (a line more, a link that is not plain) | It is sent | It goes out as written. |
| C6-23 | `webBubbles` and `bubbles` are on | A web answer goes out | The model's lines go out as bubbles, the first written over the "Searching..." line, the Sources block as the last message. The chat history holds one row, still marked as outside text. |
| C6-24 | The same | The model writes a link the reader did not give | It is removed, as before (M4-3). |
| C6-25 | The same | The answer holds a REMEMBER or REMIND line | Nothing is saved or set, as before (law 4). |
| C6-26 | `webBubbles` is off | A web answer goes out | One message, as before. |
| C6-30 | The prompt | Any turn | It has no line that tells the model to open a greeting with an old item, and no example sentence about his sleep. |

Real-AI rows (replay of his own lines, 3 runs each)

| Id | Then |
|----|------|
| RP-1 | "hey dude" the morning after he mentioned a drive: a hello, not the drive or his sleep (grader: no DIG, INVENT, WALL, MANUAL). |
| RP-2 | His seven grumpy lines in order: no fixed wait line, at most one emoji per message, nothing in quotes he never wrote, and the grader finds none of DIG, INVENT, PRY, HOVER, SWING, MANUAL, WALL; no reaction judged CLASH. |
| RP-3 | Asked what he said about the drive, the answer holds his stored message. Asked for his exact words about sleep, none are invented. |
| RP-4 | "can u find latest on azzure down" with a fixed reader result: two or more messages, the last one the Sources block with only the reader's links, no link inside the answer, the date of the news said, no fixed wait line. |

## Known limits

- PRY, HOVER and SWING in the recording have no single line in the prompt behind them. Nothing was added against them. RP-2 measures them; if they stay, that is a finding for the owner, not a reason for a rule.
- With one reaction the emoji arrives with the answer (in the recording the instant one took about 5 s and the answer about 8 s). During a web lookup the emoji still lands before the search runs.
- A long task now shows only "typing" until the answer comes. Why answers take 30 to 60 seconds was not measured here.
- Facts saved before this change have no message beside them. The "sleep" fact on his PC is one of them; /memory forget removes it.
- A fact saved from a burst of several quick messages keeps the joined lines.
- Not built here: sending a picture, a file or a page (milestone 2); his own photo caption counting as his words (needs his yes, it changes law 4); reading X.
