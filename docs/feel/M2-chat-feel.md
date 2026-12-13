# M2: chat feel

What changed in how a chat with the bot feels, from the owner's phone test and the six-reviewer review of 13 Dec 2026, plus his retest note the same day ("it keeps on giving the same emoji on every text message").

The rows are in three places:

- `M2-part-a.md`: M2-1 burst reading, M2-3 "Searching..." line, M2-4 `/stop` names the request.
- `M2-part-b.md`: M2-2 reaction-only answer, M2-5 warm reminder line, M2-6 reminder card warning, M2-7 owning a miss.
- This file: M2-8 an emoji that follows the message, M2-9 a quoted answer for a message that waited, and the fixes made after three independent checkers tried to break the work.

Switches (`src/feel.ts`, all off when left out, on in `src/main.ts` through `FEEL_ON`): `burstMs`, `searching`, `stopSays`, `replyTo`. The REACT line (M2-2, M2-8) has no switch: a scripted test brain never writes one, so older tests are not touched by it.

Unit tests are a pre-check with a scripted brain. A row is proven only when its real-AI test has passed on the owner's PC.

## M2-8: the emoji follows what he said

| Id | Given | When | Then | Unit test | Real-AI test |
|----|-------|------|------|-----------|--------------|
| M2-8a | The owner is paired | The model answers in words and ends with a REACT line | The words go out as usual; the emoji replaces the instant one on his message. Nothing is stored or sent for it, and no `[[` reaches him | chat-feel M2-8a | chat-feel-react M2-8v |
| M2-8b | As M2-8a | The reply holds a REMIND, REMEMBER or FORGET and a REACT line | The reminder or memory change works as before and the emoji lands on his message | chat-feel M2-8b | M2-8v |
| M2-8c | A lookup turn | The first reply (the lookup line) carries a REACT line | The emoji lands while the lookup runs; the answer's own REACT may change it again | break-security "HOLDS" tests | M2-8v |
| M2-8d | Any message | It arrives | Replaced by M2-11: no rules pick the instant emoji any more | - | - |
| M2-8e | The model's emoji is not on Telegram's list, or the line is broken | Beside words | The instant emoji simply stays; nothing leaks | chat-feel "M2-2 reactAsk"; break-security parsing tests | - |
| M2-8v | - | - | Replaced by M2-11v: a model judges the fit, there are no fixed expected emoji | - | chat-feel-react M2-11v |

The model can pick from 33 emoji (`TELEGRAM_REACTIONS` in `src/channels/telegram.ts`), all on Telegram's reaction list.

## M2-11: the model picks every emoji, there are no rules

The owner's decision on 13 Dec 2026 (his words): "LLM should be applying the emoji, rather than we just writing some rules, because those rules, at the end of a day, get failed." Chats are not predictable, so no table of words or tones decides an emoji. The earlier rule table (M2-8d) and the tone rules and guard (M2-10) were removed.

How it works: when a message arrives, a small fast model call (`src/agent/reactor.ts`, `claude -p --model haiku` on his subscription, model name in `AGENT_REACT_MODEL`) reads the message and the last six chat lines and returns one emoji from Telegram's list. The earlier lines are only for reading the tone: the pick is for the new message. The main reply ends with its own REACT line, which replaces the instant emoji. When the small call fails, answers nothing usable or takes over 8 seconds, nothing is put (changed after the run of 13 Dec 2026 on his PC: 👀 arriving 8 seconds late on every message was one emoji on everything); "typing" already shows, and the answer's emoji lands with the answer. 👀 is put at once only on a message with no text (a photo, a file) or when there is no picker at all.

The standard all three models are told (picker, main model, grader), in general terms and with no word lists: the reaction sits on his message and shows how that message landed on the one who got it. It is not the mood of the reply. A happy, amused, proud, cool or celebrating face on bad news, grief, worry, a bad day, a complaint about the friend, sarcasm aimed at the friend or an insult with no joke in it reads as mocking him or as not having read it. An insult out of the blue is not good news and not a joke; laughing along is for when he is clearly joking or the two are already trading jabs.

| Id | Given | When | Then | Unit test | Real-AI test |
|----|-------|------|------|-----------|--------------|
| M2-11a | The code | Always | `src/feel.ts` holds no rule table, no tone lists and no guard | reactor M2-11a | - |
| M2-11b | The owner is paired, a picker is set | A text message arrives | The picker gets the message and the recent chat; its emoji lands on his message at once | reactor M2-11b | M2-11v |
| M2-11c | As M2-11b | The answer carries a REACT line | The answer's emoji replaces the instant one. An instant pick that comes back after the answer is dropped | reactor M2-11c | M2-11v |
| M2-11d | As M2-11b | The picker fails, returns nothing usable, or hangs | No stand-in emoji is put; the answer is never held back by the picker, and the answer's own emoji is the only one | reactor M2-11d | - |
| M2-11e | A stranger, a command, a photo | It arrives | Nothing is sent to the picker. A stranger gets nothing; a photo gets 👀 | reactor M2-11e | - |
| M2-11f | Law 4: chat lines written from web, mail, photo or file text | The picker is asked | Those lines are left out, and his text cannot break out of its tags | reactor M2-11f | - |
| M2-11g | The picker answers with words, a list or an emoji Telegram does not allow | The answer is read | Only the first allowed emoji is used, else none | reactor M2-11g | - |
| M2-11h | The picker's prompt, the main prompt and the grader's rubric | Always | None maps words to emoji. All three state the standard above; the picker is told to react to the new message only | reactor M2-11h | M2-11v |
| M2-11i | Several quick lines read as one | Each arrives | Each line gets its own pick on arrival | reactor M2-11i | - |
| M2-11j | Several lines arrive at once (a burst of up to 8) | Each arrives | At most two picks run at the same time; the lines over that get no instant emoji, so a burst cannot start a crowd of model processes | reactor M2-11j | - |
| M2-11k | A pick takes longer than its limit | The limit passes | The pick is stopped, nothing is put, its place is free again; an answer that still comes back later is not used | reactor M2-11k | - |
| M2-11l | An instant emoji is still on its way to Telegram | The answer's emoji is sent | Reactions for one message are sent one after the other, so the answer's emoji is the one that stays | reactor M2-11l | - |
| M2-11m | The picker cannot start, or the chat cannot be read for it | A message arrives | The message still gets its turn and its answer | reactor M2-11m | - |
| M2-11n | The grader's answer | It is read | One verdict per item: FIT, ODD or CLASH; an item judged twice keeps the worse one; a missing verdict fails the test | reactor M2-11n | - |
| M2-11v | Real model and real picker (warm, as in the live bot), one chat of 12 messages with mood turns (greeting, insult, a bad day, a joke, good news, sarcasm, a reminder, a comparison, bad news, thanks, a plan, good night) | Each is answered | A grader model (`tests/real-ai/grader.ts`) gives each emoji one of three verdicts. CLASH: tone-deaf, a cheerful, amused, cool or celebrating emoji on bad news, grief, a bad day, a complaint or an insult with no joke. ODD: no link to the message. FIT: a friend could tap it; a difference of taste is a FIT. Hard fail: any CLASH on the four hard messages (insult, bad day, sarcasm, bad news), final or instant. Besides that, final emoji: at most 1 of 12 not a FIT; instant emoji: at most 2. A message with no instant emoji (picker too slow) is not judged; at least 8 of 12 picks must arrive in time. "hey" and "hey asshole" do not get the same final emoji | - | chat-feel-react M2-11v (3 runs) |

Known limits: the instant pick costs one small model call per message. On a slow PC, or when the spare picker process is not ready yet, the pick misses its 8 seconds and the message has no emoji until the answer's own arrives. With `AGENT_BRAIN=api` there is no picker, so the instant emoji is 👀 until the answer's own emoji arrives. The grader is a model too, so M2-11v can differ slightly between runs; that is why it runs three times.

## M2-9: stacked answers can be told apart

| Id | Given | When | Then | Unit test | Real-AI test |
|----|-------|------|------|-----------|--------------|
| M2-9a | `replyTo` on, a turn is running | He sends another typed line on Telegram | The answer to that line quotes it (Telegram reply). A message answered straight away is never quoted | break-flow BRK-1, BRK-3 | chat-feel-react M2-9a |
| M2-9b | As M2-9a | The waiting line needs a lookup | The "Searching..." line carries the quote, and the answer is edited into it | break-flow BRK-4 | - |
| M2-9c | As M2-9a | A notice ("Still working on it."), a card, a `/stop` reply or a stranger's message is involved | None of them carries a quote; a failed send never leaves a quote for the next message | break-flow BRK-21, BRK-22; break-security "HOLDS replyTo" | - |
| M2-9d | Lines are waiting | He sends `/stop` | The dropped lines are forgotten; nothing is quoted later | break-flow BRK-2 | - |
| M2-9e | A voice note waited behind another turn | It is answered | The answer quotes the voice note | break-flow BRK-5 | - |

## Fixes made after the break-it checks

| Id | What a checker showed | What the app does now | Test |
|----|----------------------|-----------------------|------|
| M2-F1 | After a "Still working on it." notice the answer was edited in above it, so the newest message stayed the notice | The answer comes as a new message below the notice | BRK-6, M2-3i |
| M2-F2 | `/stop` while the status line was still going out: the answer still arrived after "Stopped." | No answer follows | BRK-7 |
| M2-F3 | A REACT line beside a lookup line the app could not use, or a broken reminder line, became a silent emoji | A reaction is the whole answer only when the reply holds nothing but REACT lines; otherwise he is told in words as before | break-security "BREAK robustness" tests |
| M2-F4 | Approval words typed as two lines ("ok theek hai", "bhej do abhi") while a card was being made merged into one message that reached the model (spec row S2-A8) | Approval words never join a burst while a card is open or a turn is running; each is answered "Tap Approve on the card above." | break-security "BREAK law 5" |
| M2-F5 | With a card open, longer approval words could be answered with a bare 👍, which reads as done | With a card open a reaction is never the whole answer: he is told to tap | break-security "SUSPECT law 5" |
| M2-F6 | A reply written from web or mail text could be only an emoji, so a page could swallow his answer | Such a reply always carries words | chat-feel M2-2j, BRK-19 |
| M2-F7 | The instant rules put 🎉 on "didn't get the promotion", 🤩 on a cancelled flight, 💯 on a failed exam | First fixed by rule order; the rules are now gone, see M2-11 | reactor |
| M2-F8 | `/stop` could cut a joined emoji or a flag in half | Cut by what he sees as one character | M2-4b |
| M2-F9 | The model could copy the app's "Reacted: 👍" line as plain text | Read as the reaction it meant, never shown | chat-feel |

## Known limits, left as they are

- An answer that takes the place of the "Searching..." line arrives as an edit, and Telegram sends no second notification for an edit. He is notified once, by the status line.
- If Telegram refuses every edit, the status line stays as "Searching the web..." and the answer comes below it. The answer is never lost.
- `/stop` that lands in the instant the answer is being written into the line: he sees the answer and "Stopped: ...".
- A directive the model writes in the wrong case (`[[React ...]]`) or with a `[[` inside a reminder text or a fact is shown as written. This is older than M2 and is the same for every directive.
- Lines of one burst are joined with a line break, also when Telegram itself split one very long paste.
