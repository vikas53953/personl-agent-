# Fixes from the owner's retest (13 Dec 2026, 9:40 pm IST)

He retested on his phone right after the five feel milestones went live and sent three
screenshots. Seven things were wrong. Each row says what he saw, why, and what the app does now.

| # | What he saw | Cause | Now |
|---|---|---|---|
| RT-1 | "hey" was answered with "so did the plumber actually get that 6 pm call" although he had cancelled that reminder. | The model saw the old "Reminder set:" line in the chat and nothing told it the reminder was gone (it was cancelled under an older build that wrote no line). | The prompt says a reminder followed by "Cancelled:" or "Removed:" is gone, and that a reminder with no "Reminder: ..." line after it has not come due or was called off: never ask how it went. Cancel and Undo taps already write those lines into the chat. |
| RT-2 | "hey asshole" got a grin. | The instant rule saw "hey" first (a hug), and the prompt told the model to grin at a jab. | No rules any more (his decision, 13 Dec): a small model call picks the instant emoji from the message and the recent chat, and the reply's own emoji replaces it. A grader model checks that the emoji fits an insult. See M2-11 in M2-chat-feel.md. |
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

## Known limits

- RT-1 rests on the model following the prompt. A follow-up already planned about something
  he later cancelled with a tap is still sent; he can cancel it with /followups.
- RT-3: "asked for" is read from his words by a fixed list of phrases in English, Hinglish and
  Punjabi. A request in other words is saved quietly and shows in /memory.
- RT-5: a turn that set a reminder and then started a web lookup, halted during the lookup, is
  still named by /stop, and the reminder it set stays without a "Reminder set:" line. He sees it
  in /reminders. Unchanged from before.

## Tests

Unit: `tests/unit/retest-13dec.test.ts`. Real AI: `tests/real-ai/retest-13dec.test.ts`
(RT-1a/b/c, RT-2, RT-3a, RT-3b with RT-6; three runs each).
