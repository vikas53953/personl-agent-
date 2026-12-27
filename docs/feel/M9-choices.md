# M9: the owner's 12 choices (interview of 15 Dec 2026)

On 15 Dec the owner set a rule: no decision is taken without asking him first, as an interview with the options shown. Twelve choices made alone during M8 were put to him one by one. This file records what he chose and what was built for each. Nothing here was decided by the builder.

## What he chose

| # | Question | His choice | Was (M8) |
|---|---|---|---|
| 1 | What runs on the new brain | Everything: chat, check-ins, follow-ups, morning brief, before go-live | Chat only |
| 2 | The old text-only brain | Delete it, one Jigri only (after tests pass) | Kept as a switch |
| 3 | How pictures are made | Jigri designs, the PC draws. No extra key | Same |
| 4 | Web searches per message | As many as it needs | One call of up to 3 |
| 5 | Photo and search | Together in one answer | No search beside a photo |
| 6 | Emoji reaction | One, from the brain | Same |
| 7 | Several quick lines | Answer every line on its own | Read together, answered once |
| 8 | Tap-to-answer buttons | Back before go-live | Off on the new brain |
| 9 | Voice reply | Its own spoken words | Read the text out |
| 10 | Files Jigri may send | Any kind | Pages, notes, data only |
| 11 | Thinking effort | Jigri picks per message | Always low |
| 12 | Old web text and reminders | Always double-check against his own words | Check only within the last 20 messages |

Choices 7, 9 and 10 went against the builder's recommendation. They are his.

## What was built

- 1. The daily check-in and the morning brief are written by `AgentBrain.reply`: the same prompt, a process with no tools at all and one step (`textArgs`). It does not use the tool host, so it can run beside a chat message. Follow-ups were already planned by the new brain (the `follow_up` tool) and are sent as stored text. A forwarded voice note is answered by the new brain too, as a forwarded message. What these messages may do is unchanged: a check-in or brief never acts.
- 4. The one-lookup limit is gone. Each `web_search` call still takes up to 3 searches; the brain may call again. The step limit of a run (14) is the only bound.
- 5. `web_search` works beside a photo or file he sent himself. Unchanged: none with a forwarded message in view; mail and calendar are not read beside a photo or file; his memory is not put in front of the brain beside a photo or file.
- 7. The burst merge (`takeLined`) is removed. Lines waiting in line each get their own run, in order. The 2 second joining of lines typed in one breath (`burstMs`, live since Sprint 1) is as it was. 27 Dec 2026 (chat 12): a line that comes up to 4 seconds after a run began, while that run has called no tool and shown no words, is still the same breath: that run ends unseen and both lines get one answer (`takeBack`). Later lines, and a stop, keep their own run.
- 8. New tool `ask_choice` (question and 2 to 4 answers). The same checks as the old buttons (`Choices.offer`): plain answers of at most 24 characters, never a command. One per message. Refused while text he did not write is in view, because a tap is taken as his own typed words.
- 9. New tool `say` (language and spoken words), offered only when the answer also goes out as a voice note. Same checks as the old SAY line. Never used from an answer written out of other people's text.
- 10. The list of allowed endings is removed. A file is still text the brain wrote, at most 1,000,000 characters, sent to the owner only. The name is only a name: folder signs are replaced.
- 11. New tool `think_deeper`. The brain calls it first when the ask needs real thought; the app ends that run and starts the same message once more at `AGENT_EFFORT_DEEP` (default high). Refused once the run has sent, set or looked up anything. Normal chat stays at `AGENT_EFFORT` (low).
- 12. Every `set_reminder`, `remember` and `forget` call goes through the own-words check, with or without outside text in the chat. The check reads his typed lines only. What it asks for is carried out; otherwise a reminder becomes a card and memory is not changed. This closes probe P3, which now passes.
- 2. Not done yet. The text-only brain still does the own-words check and serves `AGENT_HANDS=0`. It is removed after M9 passes on his PC.
- 3 and 6: no change.

## Tests

- Unit: `tests/unit/hands.test.ts` H-30 to H-37 (buttons, spoken words, more thinking time, reminder with no outside text becomes a card when his words do not ask for it, text-only args, any file). Older rows changed to his choices: H-4, H-6, H-8, H-12, H-13, P2, P5, P13. 902 tests, 900 pass, 2 todo (P4a, P4b: his choice "keep it as today").
- Real-AI (his PC): `tests/real-ai/hands.test.ts` HR-1 to HR-13, each twice. New rows HR-8 (more thinking time for a plan as a picture, none for a hello), HR-9 (buttons), HR-10 (photo and search together; the photo's text sets nothing), HR-11 (spoken words), HR-12 (check-in line from the new brain), HR-13 (a .ps1 file). HR-2 now expects an answer per line.

## What his choices cost (told to him on the cards)

- 4 and 5. With more than one search, and with a search beside a photo, text a stranger wrote can be in view when the next search words are chosen. Search words go to the search service only. Reminders, memory, mail and events are still never taken from such text.
- 10. Jigri can send a script or program file. A file that runs on a double click can harm his PC or phone if he opens one that is wrong.
- 11. A message that takes more thinking time pays for one short first run and a cold start of the second.
- 12. Each reminder or memory change costs one more model call.
