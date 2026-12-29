# M12: the tools, reshaped (step 4)

Built so far: the first group, `reminder`, on by itself in the build after 69ae413 (AGENT_JOINED_TOOLS=0 = the two old tools); the second, `price_alert`, on by itself in the build after 3aaf9df (AGENT_JOINED_TOOLS=reminder = without it). The other groups are a plan.

Source: Anthropic, "Writing tools for agents" and the tool definition page. "Consolidate related operations into fewer tools",
with an `action`; names that say what they are for; answers that hold only what the model needs next.

From 36 names to 23. What the live setup offers today (28) becomes 19. live_price came later (27 Dec) and stays as it is: one more on each side.

| Now | Then | Check that must stay as it is for each action |
| --- | --- | --- |
| set_reminder, cancel_reminder | reminder: set, cancel, move | set: his own typed lines alone decide. cancel: refused on a photo, file or forward, then his own words. move is new: both halves or neither |
| remember, forget, bring_back, erase | memory: keep, forget, bring_back, erase | erase only when this message of his asks for it; kept, dropped and erased by his own words |
| set_trap, cancel_trap | price_alert: set, cancel | the level comes from his own words, never from the run |
| watch, stop_watch | watcher: start, stop | with outside text in view a start becomes a card |
| set_brief, set_news | brief: time, city, topics | time and city: his own words also after a web answer; topics: his own words, never on a forward |
| save_skill, use_skill, forget_skill | skill: save, use, forget | save and forget refused with outside text in view; use is not |
| my_apps, connect_app | app_list: show, connect | connect asks for his own words, show does not |
| think_deeper, think_hard | think_more: how much | too late once something was done |
| read_mail, read_calendar | google_read: mail, calendar | off beside a photo, file or forward |
| propose_mail, propose_event | google_propose: mail, event | always a card, nothing goes out without his tap |

Stay as they are (13): react, say, send_picture, send_file, send_pdf, recall, web_search, use_app, ask_choice, stop_job,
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
