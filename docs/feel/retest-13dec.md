# Fixes from the owner's retest (13 Dec 2026, 9:40 pm IST)

He retested on his phone right after the five feel milestones went live and sent three
screenshots. Seven things were wrong. Each row says what he saw, why, and what the app does now.

| # | What he saw | Cause | Now |
|---|---|---|---|
| RT-1 | "hey" was answered with "so did the plumber actually get that 6 pm call" although he had cancelled that reminder. | The model saw the old "Reminder set:" line in the chat and nothing told it the reminder was gone (it was cancelled under an older build that wrote no line). | The prompt says a reminder followed by "Cancelled:" or "Removed:" is gone, and that a reminder with no "Reminder: ..." line after it has not come due or was called off: never ask how it went. Cancel and Undo taps already write those lines into the chat. |
| RT-2 | "hey asshole" got a grin. | The instant rule saw "hey" first (a hug), and the prompt told the model to grin at a jab. | No rules any more (his decision, 13 Dec): a small model call picks the instant emoji from the message and the recent chat, and the reply's own emoji replaces it. A grader model checks that the emoji fits an insult. Run of 13 Dec on his PC: the reply was playful and the model tapped a grin to match its own comeback. The prompt now says the tap shows how HIS message landed, not the mood of the reply, and that an insult out of the blue is not a joke; the grader holds the same line. See M2-11 in M2-chat-feel.md. |
| RT-3 | "Saved: Has trouble sleeping." under a friendly reply. | The line was hidden only when the model marked the save quiet and no web answer was in the last 20 messages. | In friend mode a save shows its line only when his own message asks for it ("yaad rakhna", "remember that", "note kar lo"), or when it corrects an older fact. Anything else is saved without a line. Law 4 is kept: while an answer written from web, mail, photo or file text is still in the chat the model read, a save he did not ask for is dropped, never saved unseen. |
| RT-4 | "You chose: Tonight 10 pm" glued to the end of the question. | The edit added the line right under the question. | His pick sits on its own line after a blank line, with a tick and without "You chose:". |
| RT-5 | A reminder was set (with Undo), then "Stopped: Tonight 10 pm." | /stop arrived while the answer was already going out. The turn was past the point where it could be halted, but /stop still named it and marked it cancelled in the chat. | Once a turn's answer has started going out, /stop does not claim it. It says "Stopped. Nothing is running now." and writes no cancelled note. The reminder stays, with its Undo button. A /stop while the model is still thinking works as before. |
| RT-6 | /memory showed "Owner's favourite number is 47." | A fact stored on 11 Dec, before the model was told not to write "Owner's". | Facts are shown, given to the model and stored without "Owner's", "The owner" or "The user" in front. Old rows are shown the same way; nothing in his data is rewritten. |
| RT-7 | The chat header still says "Vikas Agent". | That name is set at Telegram, not in the app. | `npm run agent:name` sets it to "Jigri" through the Bot API (`-- Other Name` for another). By hand: @BotFather, /setname. |

Also seen in the screenshots:

- An answer that arrived after he had sent something newer (the reply to "mujhe neend nahi
  aati" landed under his /memory) did not say which message it was for. Now, when he sends
  anything while a message is still being answered, that answer quotes its message. Before,
  only the later message's answer was quoted.

## Found by the two independent checkers (Fable 5.2 and Opus 5.5) and fixed

| # | Finding | Now |
|---|---|---|
| CK-1 (law 4) | A forwarded text was handled as his own words: its "remind me" could set a reminder directly, and a fact from it could be saved unseen on his next message. | A forwarded text is outside text. It is kept in the chat marked and labelled, the model is told someone else wrote it, its turn can only propose a warned card and changes no memory, and it counts as outside text for the next 20 messages. A forwarded line merged with a typed line in one burst stays forwarded. |
| CK-2 | /stop during a web lookup said "Stopped: ..." although the same message had already set a reminder, which then stayed unsaid. | /stop adds the "Reminder set: ..." line under "Stopped: ...", and the chat the model reads says the lookup was cancelled and what stays. |
| CK-3 | /stop while an answer went out named a line still waiting ("Stopped: Wait 2 minutes") right under "Reminder set:", or said "Nothing is running" although a message in line was dropped. | Then it says "Stopped. Not read: <that message>." |
| CK-4 | /stop while an answer that promised a card went out left the chat saying a card was coming. | The chat gets a line saying no card was made and nothing is set. |
| CK-5 | A save he asked for in other words ("dhyan rakhna", "keep in mind"), a secret, or a full memory could fail without a word; a reply that was only a save became "could not put an answer together". | More keep-phrases (also in Devanagari), and his message before counts too (when the model asked back). A secret keeps its "Saved:" line, refused saves keep their error line unless the model marked them quiet, and a save that is the whole reply shows its line. |
| CK-6 | "Owner of a bakery in Pune." was stored as "Of a bakery in Pune." | Only "Owner's ..." and "The owner is/has/lives ..." are trimmed. |
| CK-7 | The raised eyebrow landed on "mere saale ki shaadi hai", "aaj ka din bekaar tha", "mera manager idiot hai". | Only an insult aimed at the agent: the whole message, or with "you/tu". The chat-feel thread's tone guard (M2-10) keeps the model from grinning at one. |
| CK-8 | An overtaken answer with an Undo button was not quoted; a choice tap waited 2 seconds and could merge with his next typed line. | It is quoted; a tap is answered at once and never merged. |
| CK-9 | The open-loop note told the model "he has not answered" even after he called the thing off. | The note says to drop it when the chat shows it was called off or done; the prompt says to forget a saved plan he calls off. |

## Found by the second pair of checkers (on 6fe88e0) and fixed

| # | Finding | Now |
|---|---|---|
| CK2-1 (law 4) | A forwarded photo's caption, a forwarded text sent within ten minutes of a photo, and a forwarded photo whose model call failed were kept as his own words. | Every forwarded message is kept marked and labelled, with or without a photo, whether or not the model answered. |
| CK2-2 (law 4) | The reply that read a forwarded text was given his memory and could start a web or mail lookup with words of the stranger's choosing. | That reply gets no memory and starts no lookup. It is not asked a second time either: there are no words of his in that turn. |
| CK2-3 (law 4) | A forwarded "/memory forget 1", "/reminders cancel 1" or a forwarded sign-in address was run. | A forwarded message is never a command, a request for the list or a sign-in. A forwarded sign-in address or code is not used and not kept. |
| CK2-4 (law 4) | The second, "own words only" ask still showed answers of the agent that retold the outside text. | An answer written while outside text was among the six lines before it is hidden there as well. His own typed lines are never hidden. |
| CK2-5 (law 4) | With outside text 7 to 20 messages back, still read by the model, a reminder was set directly. | A reply that wants to act (reminder, memory) while outside text is anywhere in the 20 messages is asked again with it hidden; only that second reply can act, else it is a card. Other replies cost nothing extra. |
| CK2-6 | Forwarded text, a pasted sign-in code and answers that retold outside text reached the small emoji model. | None of them do. A forwarded message gets the plain "seen" mark. |
| CK2-7 | WhatsApp never marked a message as forwarded. | The adapter reads WhatsApp's own forwarded mark; a forwarded "ok 1234" is not a button. Not yet checked on a live link. |
| CK2-8 | After /stop, the rest of a reply in several bubbles, and a question with live buttons, still went out. Buttons also went out after he had already written again. | /stop ends the reply where it is; only the app's own "Reminder set:" or "Saved:" line still follows, because that is done. No buttons after /stop; after a new message of his the question goes out as plain words. |
| CK2-9 | A reaction call the chat app never answered held up the answer and every message behind it. | Each call is given up on after one second. /stop also ends an emoji pick that is still running. |
| CK2-10 | /stop while an answer was taking the place of a slow "Searching..." line hid a reminder that message had set. | That answer counts as given only once it is on screen; before that /stop names the reminder. |
| CK2-11 | /stop while a photo was still downloading wrote "cancelled the message above" under an older, answered message. | The line is written only when the stopped message is in the chat. |
| CK2-12 | The "Nudge used" line repeated his request on every later turn, also after he called it off, and was given with outside text in the chat. | The line no longer repeats his words, and it waits while the chat holds outside text. |
| CK2-13 | A bubble that failed to send left the chat claiming he was told "Reminder set". | The app's own lines get one more try, and the chat says what he did not see. |
| CK2-14 | An overtaken answer in bubbles with an Undo button quoted his message twice. | Only the first bubble quotes. |

Tests: `tests/unit/chk-s-forward.test.ts`, `tests/unit/chk-s-stop.test.ts`. In those tests the
fake model can write the stranger's words only when a call shows them to it, as a real one would.

## Known limits

- RT-1 rests on the model following the prompt. A follow-up already planned about something
  he later cancelled with a tap is still sent; he can cancel it with /followups.
- RT-3: "asked for" is read from his words by a fixed list of phrases in English, Hinglish and
  Punjabi. A request in other words is saved quietly and shows in /memory.
- A save he did not ask for, noticed while a web, mail, photo, file or forwarded text is still
  in the last 20 messages, is dropped when the model marked it quiet and shown with "Saved:"
  when it did not. Nothing is ever saved unseen there (law 4).
- "Owner's manual is in the glovebox." would still lose its first word. Not seen in practice.
- /stop in the moment a "Searching..." line is still going out, or while a voice reply is being
  made, can still say "Nothing is running now".
- Ids of burst lines that arrived during a running turn can stay in the quote set (older, harmless).

## Tests

Unit: `tests/unit/retest-13dec.test.ts`. Real AI: `tests/real-ai/retest-13dec.test.ts`
(RT-1a/b/c, RT-2, RT-3a, RT-3b with RT-6, RT-8 forwarded text; three runs each).
