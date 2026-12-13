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
| M2-8d | Any message | It arrives | The instant emoji is picked by rules about the topic and the mood, bad news before good news: a loss gets 💔, a death 😢, a scam or crash 😱, feeling low 🤗, a fact question 🤓, tech 👨‍💻, a plan 🤩, a jab 🤨, and so on. Over 108 test lines in his style, 🤔 and 👍 together fell from 31% to 8% | feel-fixes "reaction" table; chat-feel | M2-8v |
| M2-8e | The model's emoji is not on Telegram's list, or the line is broken | Beside words | The instant emoji simply stays; nothing leaks | chat-feel "M2-2 reactAsk"; break-security parsing tests | - |
| M2-8v | Real model, nine kinds of message in one chat (greeting, joke, good news, worry, tech, a loss, a reminder, a comparison with typos, thanks) | Each is answered | Every final emoji is in that message's own allowed set; at least 5 different emoji; 🤔 on at most 2 and 👍 on at most 2; the model wrote a usable REACT line on at least 6 of 9 turns | - | chat-feel-react M2-8v |

The model can pick from 33 emoji (`TELEGRAM_REACTIONS` in `src/channels/telegram.ts`), all on Telegram's reaction list.

## M2-10: the emoji follows the tone, not only the words

The owner's retest on the evening of 13 Dec 2026 (his words): "I said, 'hey, same emoji, hey, asshole, same emoji.' I'm not saying it should be different for every message, but according to the context of the message." Both got 😁: the model picked a grin for the insult ("a joke at your cost") and the app put it on.

| Id | Given | When | Then | Unit test | Real-AI test |
|----|-------|------|------|-----------|--------------|
| M2-10a | Any message | It arrives | The instant emoji is picked by tone before topic. Pairs that share a word get different emoji: "hey" 🤗 and "hey asshole" 🤨; "thanks" 🙏 and "thanks for nothing" 🙈; "lol" 🤣 and "lol you are useless" 🤨; "ok" 👌 and "ok whatever" 🤷; "love you bro" ❤ and "i hate you" 💔. A complaint about the bot's work gets 🙈, anger or worry 🤗, never a thumbs-up or a thank-you | chat-feel M2-10a (13 pairs) | M2-10v |
| M2-10b | His words are an insult, a complaint, bad news or low spirits | The model's REACT emoji is a cheerful one (grin, laugh, party, thumbs-up and the like) | The rule's own emoji is put instead. Any other pick of the model stands, and a message with nothing wrong in it is never touched. When he is laughing himself ("haha", 😂) the model's laugh stands | chat-feel M2-10b, M2-10c | M2-10v |
| M2-10c | As M2-10b | The answer is a reaction only | The same guard applies, and the "Reacted: ..." line in the chat names the emoji that was really put | chat-feel M2-10c | - |
| M2-10d | The prompt | Every reply | The model is told to read the tone before the words, with three pairs as examples, and has an emoji for a complaint, for anger and for giving up | prompt checks in chat-feel | M2-10v |
| M2-10v | Real model, five pairs, each message in a fresh chat: greeting and insult, thanks and sarcasm, good news and a lost job, a joke and a plain question, a plan and a worry | Each is answered | Each final emoji is in that message's own allowed set, and the two of a pair are never the same | - | chat-feel-react M2-10v (5 pairs, 3 runs) |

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
| M2-F7 | The instant rules put 🎉 on "didn't get the promotion", 🤩 on a cancelled flight, 💯 on a failed exam | Bad news is checked before good news; see M2-8d | feel-fixes table, chat-feel |
| M2-F8 | `/stop` could cut a joined emoji or a flag in half | Cut by what he sees as one character | M2-4b |
| M2-F9 | The model could copy the app's "Reacted: 👍" line as plain text | Read as the reaction it meant, never shown | chat-feel |

## Known limits, left as they are

- An answer that takes the place of the "Searching..." line arrives as an edit, and Telegram sends no second notification for an edit. He is notified once, by the status line.
- If Telegram refuses every edit, the status line stays as "Searching the web..." and the answer comes below it. The answer is never lost.
- `/stop` that lands in the instant the answer is being written into the line: he sees the answer and "Stopped: ...".
- A directive the model writes in the wrong case (`[[React ...]]`) or with a `[[` inside a reminder text or a fact is shown as written. This is older than M2 and is the same for every directive.
- Lines of one burst are joined with a line break, also when Telegram itself split one very long paste.
