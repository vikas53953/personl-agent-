# M2 part A: chat feel, the flow of a turn

Three behaviours from the owner's phone test and the six-reviewer feel review (13 Dec 2026). Each is behind its own switch in `src/feel.ts` and is off unless the switch is set; `src/main.ts` runs the bot with `FEEL_ON` (`burstMs: 2000, searching: true, stopSays: true, replyTo: true`; `replyTo` is row M2-9 in `M2-chat-feel.md`).

| Switch | Behaviour | Code |
|--------|-----------|------|
| `burstMs` | M2-1 burst reading: lines typed seconds apart are one turn and get one answer | `src/burst.ts` |
| `searching` | M2-3 status line: "Searching the web..." goes out at once and is edited into the answer | `src/status-line.ts` |
| `stopSays` | M2-4 `/stop` names the request it halted | `src/stop-says.ts` |

Unit tests are in `tests/unit/chat-feel-flow.test.ts`; each test name starts with the row id. Real-AI tests are in `tests/real-ai/chat-feel-flow.test.ts` (FLOW-1 to FLOW-5, 3 runs each). The unit tests are a pre-check with a scripted brain. A row counts as proven only when its real-AI test has passed; rows with no real-AI test are app-only logic that the model has no part in.

Laws kept: a stranger's message never enters a burst and gets no reaction, status line or reply. The status line is fixed app text chosen by the kind of lookup only, never the query, web or mail text, or anything the model wrote. A reply written from web, mail or file text still only proposes a card. No spend cap. Plain text only.

## M2-1 Burst reading (`feel.burstMs`)

| Id | Given | When | Then | Unit test | Real-AI test |
|----|-------|------|------|-----------|--------------|
| M2-1a | Paired owner, burst on | He sends "hii" then "hi" inside the window | One model call, one reply. The chat history holds one user message, "hii\nhi" (his lines in order, joined by a newline) | M2-1a | FLOW-1 |
| M2-1b | Burst on | Two lines arrive further apart than the window | Two turns, each with its own reply | M2-1b | FLOW-5 |
| M2-1c | Burst on | Each line of a burst arrives | Its emoji reaction lands at once, on that message, before the wait is over and before any model call. The merged turn's own REACT emoji, if the model writes one, goes on the last line only | M2-1c | FLOW-1 |
| M2-1d | A burst of three lines | The merged turn finishes | Every `enqueue()` promise of the burst resolves then, not before | M2-1d, M2-1l | |
| M2-1e | A line is waiting | A command arrives (`/reminders`) | The command never waits. The waiting line is sent on first, so the replies come in the order he typed. A line after the command starts a new burst | M2-1e | FLOW-2 |
| M2-1f | Burst on | A command (anything starting with "/"), a sign-in address or code, a typed approval while a card is open, a WhatsApp code reply, a photo, file, voice note, a message with nothing to read, or a tap arrives | It never waits | M2-1f | |
| M2-1g | Lines are waiting | A message with nothing to read arrives | The lines are read first, then it gets "I can only read text for now..." | M2-1g | |
| M2-1h | A line is waiting | He taps a card button | The waiting line is sent on first; the tap is handled at once | M2-1h | |
| M2-1i | A burst of several lines | It is merged | The merged message keeps the last line's `messageId` and time. One line alone goes through untouched | M2-1i | |
| M2-1j | A Telegram line is waiting | The owner writes on another channel | It never joins: the Telegram line goes first, the other starts its own burst | M2-1j | |
| M2-1k | Burst on | 8 lines arrive (`BURST_MAX`) | The eighth sends the burst on at once. The ninth starts a new one | M2-1k | |
| M2-1l | A line is waiting | Another line arrives | The wait starts again from that line | M2-1l | |
| M2-1m | "ok" is waiting | "1234" arrives (together they would read as a code reply) | They are not merged: "ok" goes first. With a card open, "ok" flushes the waiting lines and does not wait | M2-1m | |
| M2-1n | Lines are waiting | `/stop` | They are never read and never stored. The log gets `stop: queued message dropped`. Their promises resolve. The next line he sends is answered | M2-1n | |
| M2-1o | Lines are waiting | The app shuts down (`idle()`) | They are read now and answered before leaving | M2-1o | |
| M2-1p | One turn is running | A burst's window ends | The merged turn waits in line behind the running one. A `/stop` then drops it and its promises resolve | M2-1p | |
| M2-1q | The owner's line is waiting | A stranger writes | The stranger's message does not join or flush the burst, gets no reaction and no reply, and is not stored | M2-1q | |
| M2-1r | No `feel`, or `burstMs: 0` | "hii" then "hi" | Two replies, as before | M2-1r | |

## M2-3 "Searching..." status line (`feel.searching`)

| Id | Given | When | Then | Unit test | Real-AI test |
|----|-------|------|------|-----------|--------------|
| M2-3a | Searching on, Telegram | The model asks for a web lookup | "Searching the web..." is sent before the search starts. The answer is written over that same message with `edit`, not sent as a new one. The history holds the answer, never the status line. The log has a `send` row for each, by length only | M2-3a | FLOW-3 |
| M2-3b | Searching on | Any lookup, whatever the question, query or page says | The line is one of three fixed texts: "Searching the web...", "Checking your mail...", "Checking your calendar..." | M2-3b | FLOW-3 |
| M2-3c | Google connected | The model asks for mail, then for the calendar | "Checking your mail..." and "Checking your calendar...", each edited into its answer | M2-3c | |
| M2-3d | Google connected | The Google call fails | The failure text ("I could not reach Google just now...") takes the line's place | M2-3d | |
| M2-3e | A line is showing | The edit fails | The answer is sent as a normal message. The log gets one fixed-word `error` row. The answer is never lost | M2-3e | |
| M2-3f | A line is showing | The answer is longer than one Telegram message (4096) | The line becomes "Searched the web." and the answer is sent the normal way below it | M2-3f | |
| M2-3g | The channel has no `edit`, or `send` returns no id | A lookup runs | No `edit`: no line is sent at all, so none can hang. No id: the line is shown and the answer is a normal message. Nothing is edited | M2-3g | |
| M2-3h | The message came on WhatsApp or iMessage | A lookup runs | No line is sent (it could never be changed). Also: only the first answer after a line may take its place, and only for the same chat | M2-3h | |
| M2-3i | A line is showing | "Still working on it." or the brain-retry line goes out below it | The answer then comes as a new message below the notice, so the newest message is always the answer, and the line closes as "Searched the web." | M2-3i, BRK-6 | |
| M2-3j | A line is showing | The turn ends with only a card | The line becomes "Searched the web." ("Checked your mail.", "Checked your calendar."). The card stands below it. Nothing is set until he taps | M2-3j | |
| M2-3k | A line is showing | The model cannot be reached for the answer | The line becomes "Searched the web." and "I can't reach my brain right now..." is its own message | M2-3k | |
| M2-3l | A search is running | `/stop` | The line becomes exactly "Stopped." No answer follows. The history holds the Stopped note and no status line | M2-3l | FLOW-4 |
| M2-3m | Voice replies possible | A spoken turn runs a lookup | Only the answer is spoken, never the status line | M2-3m | |
| M2-3n | Searching on / off | A stranger asks; or the switch is off | The stranger gets nothing. With the switch off a lookup sends the answer as a normal message, as before | M2-3n | |
| M2-3o | The real Telegram adapter | A line is shown and replaced | The line is a `sendMessage`; the answer is an `editMessageText` of the message id Telegram returned | M2-3o | |

## M2-4 `/stop` says what it stopped (`feel.stopSays`)

| Id | Given | When | Then | Unit test | Real-AI test |
|----|-------|------|------|-----------|--------------|
| M2-4a | A request is running | `/stop` | "Stopped: search the web for business news." The salute reaction, the Stopped note in the history and the cancelling of open cards are unchanged. With nothing running: "Stopped. Nothing is running now." | M2-4a | FLOW-4 |
| M2-4b | A long or multi-line request | `/stop` | First 60 characters on one line, then "...". His own closing "?" or "." is dropped before the app's full stop. A sign-in address or code is never repeated | M2-4b | |
| M2-4c | A photo or voice note with no text is running | `/stop` | "Stopped: your last message." | M2-4c | |
| M2-4d | Nothing is running, lines are waiting in a burst | `/stop` | The burst is named: "Stopped: hii tell me a long story." | M2-4d | |
| M2-4e | `stopSays` off | `/stop` while something runs | "Stopped. Nothing is running now.", as before | M2-4e, M2-1n | |

## All three together

| Id | Given | When | Then | Unit test | Real-AI test |
|----|-------|------|------|-----------|--------------|
| M2-A | `FEEL_ON` | "hii" then a question that needs the web, inside the window | One reaction per line, one status line, one answer in its place, one user message in the history | M2 together | FLOW-1, FLOW-3 |

## Not yet proven

The real-AI tests compile but were not run where this was built (no model access there). They must pass 3 of 3 on the owner's PC before any row above is called done.
