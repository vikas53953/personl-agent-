# M12: the tools, reshaped (plan for step 4, nothing of it is built)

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
