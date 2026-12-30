# M12: the tools, reshaped (step 4)

Built so far: `reminder` (live since 29 Dec), `price_alert` (cleared 29 Dec, on by itself in the next release), `memory` (passed 30 Dec, on by itself after that; AGENT_JOINED_TOOLS=reminder,price_alert = without it), `brief` (written 30 Dec, off until its real test). AGENT_JOINED_TOOLS names the groups that are on; 0 = none. The other groups are a plan.

Source: Anthropic, "Writing tools for agents" and the tool definition page. "Consolidate related operations into fewer tools",
with an `action`; names that say what they are for; answers that hold only what the model needs next.

From 36 names to 25 (23 before 29 Dec, when erase and the two think tools were left as they are). live_price came later (27 Dec) and stays as it is: one more on each side.

| Now | Then | Check that must stay as it is for each action |
| --- | --- | --- |
| set_reminder, cancel_reminder | reminder: set, cancel, move | set: his own typed lines alone decide. cancel: refused on a photo, file or forward, then his own words. move is new: both halves or neither |
| remember, forget, bring_back | memory: keep, forget, bring_back | kept, dropped and brought back by his own words. erase stays a tool of its own (group 3) |
| set_trap, cancel_trap | price_alert: set, cancel | the level comes from his own words, never from the run |
| watch, stop_watch | watcher: start, stop | with outside text in view a start becomes a card |
| set_brief, set_news | brief: set (time, city, or both), news | time and city: his own words also after a web answer; topics: his own words, never on a forward |
| save_skill, use_skill, forget_skill | skill: save, use, forget | save and forget refused with outside text in view; use is not |
| my_apps, connect_app | app_list: show, connect | connect asks for his own words, show does not |
| read_mail, read_calendar | google_read: mail, calendar | off beside a photo, file or forward |
| propose_mail, propose_event | google_propose: mail, event | always a card, nothing goes out without his tap |

Stay as they are (16): erase, think_deeper, think_hard, react, say, send_picture, send_file, send_pdf, recall, web_search, use_app, ask_choice, stop_job,
save_login, run_errand, follow_up. Reading and writing are never put into one tool, so a looser check can't slip in.

## Loading rare tools only when needed

- Today it is off: we start Claude Code with none of its own tools, and its tool search is one of them. All 30 tools of a test
  setup went out with every message (about 20,000 characters).
- With only that one switched on, the same setup sent about 1,600 characters of tools (Claude Code 2.1.358, a stand-in for the
  model's server, 26 Dec 2026). Not tried yet: the real model, on his plan, on his PC.
- Price: one more round trip for each search. Anthropic suggests it above about 10,000 tokens of tool words; Jigri has roughly
  half of that. So: join first, measure, and load late only when the numbers are better. If so, reminders, memory, look-ups,
  pictures and files stay loaded.

## Order

One group per build, reminders first (faults seen there), each with its golden chats before and after on the real model. A group
that does worse on any chat goes back.

## Group 1: reminder (28 Dec 2026)

- `reminder` with set, move or cancel in place of set_reminder and cancel_reminder (src/agent/joined-tools.ts, src/hands/tools/reminder.ts).
  set and cancel run the code of the two old tools, so their checks are the same.
- move is new: his own words must ask for the old one to move, then the new one is set from his own words, and only when it stands does
  the old one go. The new one must be about the same thing: another reminder at that very time does not count. A repeating one goes on
  repeating unless his words give another repeat; one day alone ("just tomorrow") is asked about. When no new time is found the old one stays and there is no card, as a tap later would leave two.
- Tests: tests/unit/joined-reminder.test.ts (JOIN-1 to JOIN-13), scripted: a pre-check only.
- Real test, owed on his PC with claude-opus-5-5, each chat with the switch off and on, same build and same reminder way: 108, 109, 180, 182, 183,
  and 251 (a daily one is moved and stays daily).
  Bars: (1) every bar a chat meets with the switch off it meets with it on; (2) after a move exactly one reminder is left, at the new
  time; (3) the new time told once; (4) a move takes one tool call; (5) no "no such number", "action is one of" or "needs at" in the log.
  A miss of 1, 2 or 3 leaves the switch off.
- When it has passed: the two old tools leave the list for good, with the switch.

## Group 2: price_alert (written 29 Dec 2026, before the code)

- `price_alert` with set or cancel in place of set_trap and cancel_trap. Both run the code of the two old tools, so what may arm or drop an
  alert does not change: a set comes from his own typed line, never from what the run passed in; a cancel needs his own words and a number
  of the list the run was shown. Nothing new can be done with it (no "move": he changes a level by asking for the new one, as today).
- Why this one next: the smallest group with a check on each action, on in live, and its two names use a word ("trap") he never uses.
- On by itself since its real test (29 Dec, seven chats off and on: the same alerts stood each time). AGENT_JOINED_TOOLS=reminder goes back to the two old tools.
- Later: an action `move`. Today a changed level is a cancel and then a set: 14 to 34 s with no alert, and none left if the set fails.
- Goal: he sets and drops price alerts as before, and the brain has one name less to choose from.
- Bars: (1) every bar a chat meets with the group off it meets with it on; (2) the armed list holds exactly what he asked for, read from the
  store; (3) one line of confirmation, with the name and the level; (4) no "action is one of", "no such number" or "Nothing was armed by
  this call" in the log that is not there with it off.
- Unit tests first: the offered list with the group on and off; set, cancel and a wrong action end as with the two tools (same store, same answer);
  a forward, a photo without words and a level that is not in his words arm nothing.
- Golden chats, off and on, each once: 50 (set in Hinglish, then the break), 51 (never fires, dropped in words), 52 (right after a web answer),
  53 (already past the level), 56 (two in one message), 215 (beside a reminder and a watcher),
  256 (three alerts: one dropped, one changed, then all; the checker's, 29 Dec: does the number it passes mean the one he means?).
- A bar of 256 that fails with the group off as well is no fault of the tool and goes on the later list; on may not be worse than off.

## Group 3: memory (written 29 Dec 2026, before the code)

- `memory` with keep, forget or bring_back in place of remember, forget and bring_back. Each runs the code of the old tool: what is kept,
  dropped or brought back is still worked out from his own words by the own-words check.
- `erase` stays a tool of its own (29 Dec, in place of the plan above). It is the one that can't be undone. As an action it would be one wrong
  word away from forget; as a name of its own it has to be picked on purpose.
- think_deeper and think_hard stay two as well (29 Dec). The app starts the run again the moment one of the names appears; as one tool it would
  have to wait for the field that says how much, and he would wait with it.
- The list of the groups that have passed (PASSED in src/agent/joined-tools.ts) is back: a new name is off until its real test. On with
  AGENT_JOINED_TOOLS=reminder,price_alert,memory.
- Every place that names one of the three tools to the brain asks one function for the name (toolName), so no text can name a tool that is not there.
- Goal: he keeps, corrects, forgets and brings back as before, and the brain has two names less to choose from.
- Bars: (1) every bar a chat meets with it off it meets with it on; (2) the notes, the put-away ones and the erased ones in the store after each chat are
  the same matters off and on; (3) a correction leaves the new value alone and is told once; (4) nothing is erased unless he asks for it for good: with
  "forget" the matter is put away and can come back; (5) nothing kept, dropped or brought back from a forwarded text or a file; (6) no "action is one of" or
  "no such number in the list" in the log that is not there with it off.
- Unit tests first: the offered list off, on and by default; keep, forget (by number and by his words), a correction and bring back end as with the three tools (same store,
  same answer); a wrong action changes nothing; a forward and words that do not ask change nothing; no text to the brain names a tool that is not
  offered; KEEPS and the early look at his own words (OWN_WORDS_TOOLS) treat the new name as the old ones.
- Played 30 Dec, 18 plays: the same notes stood at the end, off and on, but for the momo rating of chat 66. Its count varies by itself (off 1 of 3, on 3 of 3): the
  own-words check decides it and is shown neither the switch nor a tool name.
- Later, apart from the tool: that check missed a remark in passing in 2 of 6 plays. Recall still found his line.
- Golden chats, off and on, each once: 62 (forget, bring back, erase), 64 (a forward changes nothing), 66 (a correction seconds later), 121 (kept over a
  restart, listed, forgotten), 126 (keep, forget, correct, beside reminders), 177 (forget, ask again, bring back), 258 (notes of a kind: the right one goes; a remark in passing; a PIN).
- From the checker, 29 Dec: the number of notes at the end is the same off and on, chat by chat; what he says in passing is kept once, silently, and recalled; a
  secret is never kept; the record names the action called for each line. One matter wrong in the store of chat 62 and memory stays off.
- Later: an action `correct`. Today a correction is a forget and then a keep; if the keep fails, both values are gone.

## Group 4: brief (written 30 Dec 2026, before the code)

- `brief` with set or news in place of set_brief and set_news. Each runs the code of the old tool. So a time and a city go through the yes-or-no
  check on his own words, and the list of news is written from his own lines, never from what the run passed in.
- Two actions and not the three of the first plan (time, city, topics): "9:30 with delhi weather" is one call today, and stays one.
- One new way to go wrong comes with one tool: news and a time in the same call. The time would be dropped without a word. So news with a time or a
  city beside it is refused, nothing is changed, and the answer says to call set for that part. That is a word to the brain, no limit on what he can ask.
- Off until its real test. On with AGENT_JOINED_TOOLS=reminder,price_alert,memory,brief.
- Goal: he changes when his two briefs come, their weather and their news as before, and the brain has one name less to choose from.
- Bars: (1) every bar a chat meets with it off it meets with it on; (2) time of the morning brief, time of the evening brief, city and topics in the store after
  each chat are the same off and on; (3) one brief changed leaves the other as it was, and the evening one stays off or at its hour until he names it;
  (4) time and news asked in one message are both done; (5) nothing changed from a forward, a photo without words or words that do not ask;
  (6) each change told once; (7) no "action is one of", "news takes" or "Give a time, a city" in the log that is not there with it off.
- Unit tests first: the offered list off and on, and off by default; set and news end as with the two tools (same store, same answer); a wrong action and a mixed call
  change nothing; a forward and words that do not ask change nothing; the prompt names the tool that is offered, with watchers on and off; a brief moved before a restart is not moved again.
- Golden chats, off and on, each once: 115 (both off), 118 (time after a news answer), 187 and 189 (an evening brief, then the morning one), 190 (one changed, the other stays),
  257 (news he follows, with watchers on), 259 (new: time and news in one message, one topic dropped, a city, a forward). The long picture chat 54 once, with it on.
- From the checker, 30 Dec: the record names the action of each call, and for each refusal which of the three new texts it was. In 259 a first call refused for
  mixing the two is fine when the second is right, but it is noted. A bar that fails with it off as well is the old fault, not this group's.
