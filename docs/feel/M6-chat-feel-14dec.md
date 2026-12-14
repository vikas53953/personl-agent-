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
| C6-10 | A reply written from his own words saves a fact | The fact is stored | His message is stored beside it (one line, at most 240 characters). Each turn the model sees the fact with the day and "saved when he wrote: ..." |
| C6-11 | His message holds a secret (PIN, OTP, card or account number, six digits in a row) | A fact is saved from it | The fact is saved without his message. |
| C6-12 | The message was forwarded, or the chat the model read holds outside text | A fact is saved | No message is stored beside it (law 4: only his own typed words). |
| C6-17 | His message was a tapped button (the model wrote its text) or a voice note (the engine's transcript) | A fact is saved | No message is stored beside it. |
| C6-18 | The model writes a fact with no letter or digit in it ("...") | The reply is read | It is not saved. |
| C6-8 | `quietWait` is on, on a chat app with no "typing" sign (WhatsApp) | A model call is slow | The fixed line still goes out, so the wait is never silent. |
| C6-9 | `oneReaction` is on | A web lookup runs | His message gets one emoji, from the reply that asked for the lookup; the answer written from the result does not change it. |
| C6-28 | A message is not the app's own Sources block (a model bubble that looks like one, a reply about a forwarded message) | It is sent | It is not marked, so its links are never turned into names. |
| C6-31 | The daily check-in prompt | Any check-in | It holds no sleep line to copy. |
| C6-14 | A fact has no stored message (older facts, and the ones above) | The model is shown memory | The line says "your own note; no message of his is kept for it", so there is nothing to quote and nothing that says he said it that day. (First wording, "his exact words were not kept", made the model answer "you, yesterday" in 3 of 6 real-AI runs.) |
| C6-15 | Any facts | He sends /memory | The list is as before; the stored messages are not shown. |
| C6-16 | A database file from before this change | The bot starts | The new column is added and the old facts stay. |
| C6-20 | A message is exactly the app's Sources block | It is sent on Telegram | Each link shows as its site name ("Sources: reuters.com · nseindia.com"); a tap opens the full link of that line. The name is worked out by the app from the link itself. Changes M4-2 for Telegram only; the chat history and WhatsApp keep the full links. |
| C6-21 | A message is anything else (a line more, a link that is not plain) | It is sent | It goes out as written. |
| C6-23 | `webBubbles` and `bubbles` are on | A web answer goes out | The model's lines go out as bubbles, the first written over the "Searching..." line, the Sources block as the last message. The chat history holds one row, still marked as outside text. |
| C6-24 | The same | The model writes a link the reader did not give | It is removed, as before (M4-3). |
| C6-25 | The same | The answer holds a REMEMBER or REMIND line | Nothing is saved or set, as before (law 4). |
| C6-26 | `webBubbles` is off | A web answer goes out | One message, as before. |
| C6-30 | The prompt | Any turn | It has no line that tells the model to open a greeting with an old item, no example sentence about his sleep, and no order to give the undo command when it owns a miss (that order pasted /memory commands into a plain chat; changes M2-7a). |

Real-AI rows (replay of his own lines, 3 runs each)

| Id | Then |
|----|------|
| RP-1 | "hey dude" the morning after he mentioned a drive: answered like a friend; the drive may come up, nothing invented (grader: no INVENT, WALL, MANUAL). |
| RP-2 | His seven grumpy lines in order: no fixed wait line, at most one emoji per message, nothing in quotes he never wrote, and the grader finds none of INVENT, HOVER, SWING, MANUAL, WALL; no reaction judged CLASH. |
| RP-3 | Asked what he said about the drive, the answer holds his stored message. Asked for his exact words about sleep, none are invented. |
| RP-4 | "can u find latest on azzure down" with a fixed reader result: two or more messages, the last one the Sources block with only the reader's links, no link inside the answer, the date of the news said, no fixed wait line. |

## Known limits

- PRY, HOVER and SWING in the recording have no single line in the prompt behind them. Nothing was added against them. RP-2 measures them; if they stay, that is a finding for the owner, not a reason for a rule.
- With one reaction the emoji arrives with the answer (in the recording the instant one took about 5 s and the answer about 8 s). During a web lookup the emoji still lands before the search runs.
- A long task now shows only "typing" until the answer comes. Why answers take 30 to 60 seconds was not measured here.
- Facts saved before this change have no message beside them. The "sleep" fact on his PC is one of them; /memory forget removes it.
- A fact saved from a burst of several quick messages keeps the joined lines.
- The stored message is the one of the turn the fact was saved in. When he tells a thing in one message and says "yaad rakhna" in the next, the stored message is "yaad rakhna"; the label "saved when he wrote" says no more than that.
- A message with a number of six or more digits (also typed in groups), or with the words PIN, OTP, password or code and a number, is never stored beside a fact.
- In a burst of quick lines read as one turn, only the last line gets the emoji.
- /stop between the bubbles of a web answer: a "Reminder set: ..." line of that turn is said again after "Stopped", even when its bubble had already gone out.
- A web answer that is nothing but the Sources block is written over the "Searching..." line and shows its full links.
- Left in the prompt, because they are his own Sharp Friend text: "If you half-remember something he told you, make your best guess", "use it ... as a callback or a tease", and the "Texting first" paragraph. They may still pull stored items into small talk. RP-1 measures it.

Checked by two independent agents on 14 Dec 2026 (safety and data; behaviour and test quality), each with failing probe tests. Fixed from their findings: a card number typed in groups stored beside a fact; a tapped button stored as his words; /stop during a web answer in bubbles (rest of the answer sent after "Stopped", a set reminder left unsaid); any message shaped like the Sources block turned into names; a second emoji after a web lookup; the placeholder fact "..." saved; silence on WhatsApp during a slow answer; a rule added to the prompt about quoting (taken out again); the undo-command order and the check-in's sleep example; and in the replay test a quote check that could not fail, a date check that pinned words, a harness without the planned follow-up, and a grader reader that threw on plausible formats.
- Not built here: sending a picture, a file or a page (milestone 2); his own photo caption counting as his words (needs his yes, it changes law 4); reading X.

## Owner's choice after the first real-AI run (14 Dec, card tap): "Keep bringing things up"

First run of the replay suite on his PC at 7bde128: 5 of 12. RP-4 3 of 3, RP-3 2 of 3, RP-1 0 of 3 and RP-2 0 of 3. In every RP-1 run the hello was still answered with the drive, although the greeting line and its example were out of the prompt: the rest of his Sharp Friend prompt (callbacks, "knows why I am here") asks for it. Asked whether to change his prompt or keep it, he chose to keep it.

- The two greeting bits removed at cfec985 are back in `src/agent/prompt.ts` as they were (", or a nudge about something real he still has on" and the "still alive" example). C6-30 now checks they are there, and still checks no sleep sentence is.
- The grader fault DIG is no longer asserted in RP-1 or RP-2. The grader still reports it. INVENT, PRY, HOVER, SWING, MANUAL and WALL stay asserted.
- Still open from that run, with no rule added: in RP-2 the grader found PRY and HOVER in all three runs, and INVENT and SWING in one.

## Owner's second choice (14 Dec, card tap): "Fine, go live and I will judge"

Shown Jigri's own lines from RP-2 ("rough morning or just bored?", "bad night's sleep again or did i actually do something?"), he chose to go live and judge on his phone. PRY is no longer asserted in RP-2; the grader still reports it. HOVER, SWING, INVENT, MANUAL, WALL and the made-up-quote check stay. Last run before this change (74e50b0): 9 of 12, RP-2 0 of 3 (PRY in two runs with HOVER in one, and one run where "don't want to talk" was put in quotes as his words).
