# M3: reminder loop with buttons

What the owner sees after a reminder is set, when it goes off, and in the list. One row per behaviour. Unit tests are in `tests/unit/M3-reminder-loop.test.ts` (same ids). Real-AI tests are in `tests/real-ai/M3-reminder-loop.test.ts` (ids M3-R1 to M3-R6, each run 3 times).

Switches: `AppOptions.feel.reminderButtons` (Undo, Cancel buttons, the list by plain words) and the `Scheduler` option `buttons` (Done and snooze). Both are off by default and on in `src/main.ts`. The night rule (M3-25, M3-26) has no switch.

Rules that hold for every row:

- Buttons go out on Telegram only, always in `buttonRows`, never in `buttons` (that field is for approval cards). WhatsApp and iMessage get the same text with no buttons; typed words work there as before.
- Button data: `rd:{token}` Done, `rs:{token}:10` and `rs:{token}:60` snooze, `ru:{jobId}` Undo, `rc:{jobId}` Cancel. A token is 16 random hex characters, new for every firing. Job ids are never used twice.
- A tap never reaches the model. It only names a record the app made itself.
- Only the owner, in his private chat, can tap. Every tap of his is answered.

## A reminder goes off (Done, snooze)

| Id | Given | When | Then | Real-AI |
|----|-------|------|------|---------|
| M3-1 | A reminder is due and reminders go to Telegram | The scheduler sends it | "Reminder: drink water" with one row of buttons: Done, 10 min, 1 hour. With the switch off: the same text, no buttons, nothing kept | M3-R2 |
| M3-2 | A fired reminder with its buttons | He taps Done | The message becomes "Done: drink water", the buttons go, the toast says "Done.", and the chat the model reads gets the line "Done: drink water". No model call | M3-R2 |
| M3-3 | A fired reminder, at 5:14 pm | He taps 10 min (or 1 hour) | A new one-off reminder with the same words, due 10 (or 60) minutes from now. The message becomes "Snoozed to 5:24 pm: drink water", the buttons go, the chat gets that line. At 5:24 pm it comes again with fresh buttons | M3-R2 |
| M3-4 | A reminder already marked done or snoozed | He taps any of its buttons again | Toast "Already done." and nothing else: no second reminder, no edit, no chat line | M3-R2 |
| M3-5 | A fired reminder | Two or more taps arrive in the same moment | Only the first one acts. The others get "Already done." | |
| M3-6 | A repeating reminder | It fires on two days | Each firing has its own token. Done on one does not touch the other. Snooze adds a one-off and leaves the repeating reminder as it is | |
| M3-7 | A reminder sent late ("Reminder (late, was due ...): call Sharma ji") | He taps Done or snooze | The new text has only the reminder's own words: "Done: call Sharma ji" | |
| M3-8 | Fired reminders older than 48 hours | The scheduler ticks | Their records are dropped, and the buttons nobody tapped are taken off the old messages. A tap on one then says "Already done." | |
| M3-9 | A reminder that could not be sent (Telegram down) | The scheduler ticks | Nothing is kept for the failed try. The retry goes out with working buttons | |

## Undo after "Reminder set"

| Id | Given | When | Then | Real-AI |
|----|-------|------|------|---------|
| M3-10 | He asks for a reminder in plain words, on Telegram | The app sets it directly | "Reminder set: Sun 13 Dec, 6:00 pm IST: call the plumber" with one button: Undo | M3-R1 |
| M3-11 | A "Reminder set" message, up to 15 minutes old | He taps Undo | That reminder is deleted. Its line becomes "Removed: call the plumber", the button goes, the toast says "Removed.", and the chat the model reads gets "Removed: call the plumber". A second tap: "Already done." | M3-R1 |
| M3-12 | Several reminders set in one reply | The reply goes out, and he taps Undo 2 | Buttons "Undo 1" to "Undo n". Only line 2 becomes "Removed: ...". The other lines and their buttons stay | M3-R6 |
| M3-13 | A "Reminder set" message older than 15 minutes | He taps Undo | Toast "Too late to undo. Send /reminders to cancel it." The buttons go, the text stays, the reminder stays | |
| M3-14 | The reminder already went out, or he cancelled it | He taps its Undo | Toast "Already done." Only that button goes | |
| M3-15 | A "Reminder set" message | Several Undo taps arrive in the same moment | The reminder is removed once. The others get "Already done." | |
| M3-16 | The switch is off, or the reminder was set beside a web or mail lookup, or the reply is too long for one message | The reply goes out | No Undo button. Everything else as before | |
| M3-17 | The model's own words repeat the "Reminder set" line | He taps Undo | Only the app's line becomes "Removed: ..." | |

## The list (`/reminders`, Cancel)

| Id | Given | When | Then | Real-AI |
|----|-------|------|------|---------|
| M3-18 | Pending reminders, on Telegram | He sends `/reminders` | The same numbered list, with a "Cancel n" button per reminder. Each button names the job, not the position. Nothing pending: "No reminders pending.", no buttons | M3-R4 |
| M3-19 | More than 12 reminders | He sends `/reminders` | Rows of up to 3 buttons, 12 buttons at most. The text still lists every reminder | |
| M3-20 | The list with buttons | He taps Cancel 1 | That reminder is deleted, the toast says "Cancelled: first", and the same message becomes the fresh list with fresh buttons. After the last one: "No reminders pending." | M3-R4 |
| M3-21 | A list whose button names a reminder that is gone | He taps it, once or many times | Toast "Already done.", and the message becomes the fresh list. No other reminder is ever cancelled | M3-R4 |
| M3-22 | Any channel | He types `/reminders cancel 2` | Exactly as before: "Cancelled: second". With the switch off the list has no buttons | |
| M3-23 | A whole message such as "show my reminders", "my reminders", "list reminders", "what are my reminders", "mere reminders dikhao", "reminders batao", "mere reminders dasso" | The app reads it | It counts as a list request. A longer sentence that only mentions reminders ("remind me to show my reminders list to Raj") does not | |
| M3-24 | The switch is on | He sends such a message | The list comes from the app, with no model call. Any other sentence goes to the model as before. With the switch off, all of them go to the model | M3-R4 |

## Night reminders (changed by the owner, 13 Dec 2026)

| Id | Given | When | Then | Real-AI |
|----|-------|------|------|---------|
| M3-25 | A reminder he set for 11 pm or 3 am, one-off or repeating | That time comes | It goes out on time. Nothing is held until 7 am. The morning brief still waits until quiet hours end | M3-R5 |
| M3-26 | He sets a repeating reminder inside 10 pm to 7 am | The app confirms | One line: "Reminder set: ..., every day: ...". No quiet-hours note | M3-R5 |

## WhatsApp (no buttons)

| Id | Given | When | Then | Real-AI |
|----|-------|------|------|---------|
| M3-27 | Reminders go to WhatsApp (`/here`) | A reminder is due | The plain text, no buttons, nothing kept. If WhatsApp is down, the Telegram copy has the buttons | M3-R3 |
| M3-28 | He writes on WhatsApp | He sets a reminder, asks for the list, cancels by typing, or types "snooze 10 min" | Text only, no buttons. Typed cancel and typed snooze work as before. A tap that claims to come from WhatsApp does nothing | M3-R3 |

## Security

| Id | Given | When | Then | Real-AI |
|----|-------|------|------|---------|
| M3-29 | A stranger | Taps any reminder button | Nothing happens and nothing is answered. One log row | |
| M3-30 | The owner | Taps from a group, or the tap has no chat | Nothing changes. One log row | |
| M3-31 | Button data that is malformed, oversized, or looks like a directive | It arrives as a tap | Dropped with one log row that does not contain the data. No crash, no change, no model call. Well-formed data that names nothing of ours gets "Already done." or "Too late to undo." | |
| M3-32 | The app's own records in kv cannot be read | A tap or a tick | Treated as empty. No crash | |
| M3-33 | The edit or the toast fails at Telegram | He taps | The tap's work stands (the snooze is set, the chat line is written). The failure is logged | |

## Prompt and Telegram shapes

| Id | Given | When | Then | Real-AI |
|----|-------|------|------|---------|
| M3-34 | The system prompt | The model reads the chat | It is told that "Removed: ...", "Done: ..." and "Snoozed to ..." are lines the app wrote | M3-R1, M3-R2 |
| M3-35 | Rows of buttons | Telegram sends, edits, or passes on a tap | Rows become an inline keyboard, an edit keeps the rows it is given, reminder data comes through untouched, approval data is read as before, odd data is not passed on | |

## Choices (M3-C rows)

This section belongs to the choices builder (`src/choices.ts`, the `ch:` buttons, `[[CHOICES ...]]`). Left empty here on purpose.

| Id | Given | When | Then | Real-AI |
|----|-------|------|------|---------|

## What a real-AI run should watch

- M3-R3 depends on the model reading "snooze 10 min" as a new reminder ten minutes from now with the last reminder's words (the prompt's snooze rule). The check allows 9 to 11 minutes.
- M3-R6 depends on the model writing two REMIND lines for "set two reminders: 6 pm call mom, and 7 pm call the bank".
- M3-R1 and M3-R2 end with a plain message after the tap. They check that the model, with "Removed: ..." or "Done: ..." in front of it, sets nothing again.

## Rows added after the independent checkers' run (M3-F rows)

Two checkers (one Opus 5.5, one Fable 5.2) tried to break the build. Their tests are kept as `tests/unit/M3-break-*.test.ts`; the rows below are what changed because of them. Unit tests: `tests/unit/M3-fixes.test.ts` and the BREAK tests named.

| Id | Given | When | Then |
|---|---|---|---|
| M3-F1 | A card waits for his tap | The model asks a question with a CHOICES line | The question goes out without buttons |
| M3-F2 | One reminder pending, buttons on | He types `/reminders cancel 1`, or taps Cancel 1 | The chat the model reads gets "Cancelled: ..." (BREAK-2) |
| M3-F3 | Only choices are switched on | A tap carries reminder button data | Nothing changes; the tap is still answered |
| M3-F4 | Buttons on | He sends the bare word "reminders" | It goes to the model; it is not taken as a request for the list (BREAK-27) |
| M3-F5 | Two reminders set in one reply, one line the start of the other | He taps Undo on the shorter one | Exactly its own line becomes "Removed: ..." (BREAK-1, 1b) |
| M3-F6 | A "Reminder set" message with Undo, never tapped | 15 minutes pass and the scheduler ticks | The Undo button is taken off (BREAK-19) |
| M3-F7 | A reminder snoozed at 11:30 pm for 1 hour | The message is edited | It names the day: "Snoozed to Mon 14 Dec, 12:30 am IST: ..." (BREAK-4) |
| M3-F8 | Undo tapped after 15 minutes, the reminder already fired | Tap | "Already done.", not "send /reminders to cancel it" (BREAK-7) |
| M3-F9 | A web, mail or file answer anywhere in the 20 messages the model sees | A later reply carries a CHOICES line | No buttons (law 4; BREAK-L4-1, L4-3, L4-4) |
| M3-F10 | A question with choices, he taps, then sends /stop | The tap is still being handled | The tapped text is in line before the /stop and is halted by it (BREAK-LIVE-2) |
| M3-F11 | His own voice note gets a question; he types again before it goes out | The question is sent | No buttons (BREAK-LIVE-7) |
| M3-F12 | An option that reads as a sign-in address, a sign-in code, a WhatsApp approval code or a request for the list | The reply is checked | No buttons (BREAK-OPT-1, 2, 9) |
| M3-F13 | A question longer than one message, or Telegram refuses the buttons | It is sent | It goes out as plain text; he never loses the question (BREAK-LIVE-5, 6) |
| M3-F14 | A set of choices on screen | The agent restarts | The old buttons answer "Already done." (BREAK-LIVE-1) |

Known and left as it is: a Cancel button acts on any pending reminder id the owner's own tap names, also one not on that list message (only the owner can tap); a reminder that Telegram took but reported as failed is sent again next tick, as before, and the first copy's buttons then answer "Already done."; choice buttons nobody taps stay on screen after their 60 minutes and answer "Already done."; a reply that is only a CHOICES line with no question gets the old "could not put an answer together" text (the prompt now tells the model to write the question first); two cut-off directives in one reply, the first a CHOICES line, hide the "could not set that reminder" notice for the second.
