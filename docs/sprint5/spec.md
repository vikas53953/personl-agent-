# Sprint 5: it texts first (16 Dec 2026)

Source: the approved change request "Matching Instinct" (CR-8 to CR-11, approved by the owner on 11 Dec), read against what milestones M5 to M10 and Sprint 4 have built since. This sprint builds only what is still missing on the brain with tools ("hands").

Run under the owner's order of 16 Dec: one feature at a time, build, test, review, real-AI test, next feature, with no wait for him on decisions. Every choice taken for him is listed at the end, for him to change.

Starts from branch `claude/project-thread-7itcu0` at 4fa13f5 (Sprint 4). Work is on `claude/project-thread-ilh1qe`.

## Where each change stands

| CR | Change | State before this sprint | Left to do |
|---|---|---|---|
| CR-8 | Something he started and dropped gets one short check-in the next day, 09:00 to 19:30, never twice | Partly (M5): follow-ups the brain plans, one daily check-in, and one nudge for a reminder he gave no time for | Milestone 1: a question or a card he left unanswered |
| CR-8 | Few nudges a day; a thumbs-down on a nudge means fewer of that kind | Daily limits exist (3 planned, 3 sent a day). His reactions never reach the app | Milestone 1 |
| CR-9 | Watchers: "tell me when Sharma ji replies", "tell me if the price drops"; checks every few hours, read only | Not built | Milestone 2 |
| CR-9 | Automatic flag for a calendar clash | Not built | Milestone 2 |
| CR-9 | A new watcher is confirmed with what it checks, how often and "tells you only if" | Not built | Milestone 2 |
| CR-9 | A repeated request is offered as a routine once, never again after a no | Not built | Milestone 2 (one line for the brain, no counting code) |
| CR-10 | "Sent, but I cannot confirm it arrived" when that is the truth | Partly: "Sent at 14:02." and "I could not confirm that the mail went out" exist | Milestone 3 |
| CR-10 | It texts a correction by itself if something it did fails later | Not built | Milestone 3: a mail that comes back undelivered |
| CR-10 | "Done" comes with proof, or a plain "not checked live" | Partly: links under web answers, a late reminder says it is late | Milestone 3 |
| CR-11 | Long results as a picture or a file (comparison, itinerary, PDF), not a wall of text | Partly: `send_picture`, `send_file` (text files). No PDF | Milestone 4 |

Not in this sprint: errands (CR-12 to CR-14), calls (CR-15).

## Milestone 1: what he left open (CR-8)

- S5-F1. A thread he left open is one of: (a) a question with buttons (`ask_choice`) that got no tap and no typed answer (anything he sends while its buttons work, or later that same day, counts as his answer); (b) an approval card (mail, event, reminder) that ran out with no tap. The app notes it when it happens. A card or a question born with text he did not write in view (a forwarded message, a mail, a web page, a photo or file, or an answer written from one) is never noted, and it does not close or replace a thread of his own: a forwarded message alone can never cause a stored thread or a line sent on Jigri's own (choice 16). A reminder with no time (the "open loop" of M5) stays as it is.
- S5-F2. The next day, inside 09:00 to 19:30 his time, the app sends one short line about the newest such thread, written by the brain with its tools off, as the daily check-in is written. It is told what was left open, and on which day ("yesterday", or "on Wednesday" when the line goes two days later), in the app's own words. The chat it reads, like the check-in's, hides every line written from outside text and every answer of Jigri's in the 40 messages after one: a run with tools reads 20 messages and may retell that text in an answer that is not marked. If the brain answers SKIP or fails, nothing is sent and the thread is closed.
- S5-F3. Never twice for the same thing: once the line is sent, or the brain says SKIP or fails, that thread is closed for good. A line held back (he wrote or is being answered, it got too late in the day, /stop, or another line or the daily limit came first while it was being written) puts the thread back, to go later while it is under 48 hours. A thread found half written after a restart is dropped, never sent. A thread is dropped unsent the moment he comes back to it: he taps, or the same kind of thing is asked or carried out again. A thread older than 48 hours is dropped unsent. Older open threads are dropped when a newer one is nudged: one nudge, not a list. A newer one, open or not yet due, keeps its own day.
- S5-F4. This line takes the place of that day's check-in (never both on one day) and counts inside the daily limit of 3 self-sent lines. It obeys `/followups off`, is never sent while he is being answered or within two minutes of his last message, and passes the checks every self-sent line gets (no link, handle, command, app-like line, word for a secret). It never acts: no tool, no reminder, no memory change.
- S5-F5. His reactions reach the app (Telegram `message_reaction`). A thumbs-down on a line Jigri sent on its own (check-in, follow-up, the nudge of S5-F2, the welcome nudge) means fewer of that kind: each one doubles the shortest gap between two lines of that kind (1 day, 2, 4, up to 8 days), and the next line of that kind is written with a note that he thumbed the last one down. A thumbs-up or heart on such a line halves the gap again. A reaction on any other message changes nothing and never acts. A reminder, the brief and a watcher's alert are not "nudges": a thumbs-down there changes nothing.
- S5-F6. `/followups` shows the gap when it is longer than a day ("Check-ins: at most every 4 days, after your thumbs-down."). `/followups on` sets it back to one day.

## Milestone 2: watchers (CR-9)

- S5-W1. Tool `watch`: `kind` "mail" or "web"; `look` (a Gmail search for mail; one or two web searches for web, nothing private about him in them); `tell_if` (one plain sentence, at most 200 characters: the thing he wants to hear about); `every_hours` (1 to 24, default 3); `days` (1 to 60, default 14). At most 5 watchers at a time. A mail watcher needs Google connected; the refusal says so.
- S5-W2. Confirmation is the app's own line under the reply, never the brain's words: "Watching: {tell_if}. I check {your mail | the web} every {n} hours until {date} and text you only if it happens. /watchers to see or stop." The same line goes into the chat the brain reads.
- S5-W3. Safety (law 4). `watch` and `stop_watch` change his data. They follow the path `set_reminder` follows today: refused on a forwarded message, on a photo or file with no words of his, and on a tap of "Something else"; otherwise checked against his own typed lines alone by the text-only brain, and only a yes carries it out. With outside text in view and no clear yes, the app shows a card with Approve and Cancel (kind "watch") and nothing is watched until he taps. The search words of a watcher are part of what is checked and shown on the card.
- S5-W4. A check only reads: the Gmail search (mail newer than the last check), or the web searches. What comes back is outside text. A judge call (text-only brain, tools off) is given the `tell_if` sentence, what the last check noted, and the new text marked as written by others, and answers in a fixed shape: happened yes or no; if yes, one short line for him (at most 280 characters); a note of the state now for the next check (at most 200 characters). Anything else in its answer is ignored. The first check runs when the watcher is made and only takes the note ("54,999 on 16 Dec"), so a later check can see a change; a mail watcher starts from the moment it is made.
- S5-W5. When it happened: the app sends "Jigri's line", then for a web watcher the Sources block of verified links, as under web answers. The line passes the self-sent checks. It is kept in the chat as an answer written from outside text, so nothing in it can act later (law 4). The watcher then ends ("Stopped watching: ..." is not sent; the alert is the end). An alert due between 22:00 and 07:00 waits until 07:00.
- S5-W6. When the days run out with nothing seen, the app says so once, inside 09:00 to 19:30: "Stopped watching: {tell_if}. Nothing in {n} days." When checks fail three times in a row (Google or the search not reachable), the app says so once: "I could not check "{tell_if}" since {time}. Still trying." and says nothing more until a check works again.
- S5-W7. The brain's context on a plain run lists his watchers, numbered: kind, `tell_if`, every n hours, until when, last checked. Never the note of a check (it is outside text). Tool `stop_watch` (number in that list). `/watchers` lists them from the app; `/watchers cancel n`; `/watchers off` and `/watchers on` for all of it, clash flags included. The app's line: "Stopped watching: ...".
- S5-W8. Calendar clashes. With Google connected and watchers on, every 3 hours the app reads the next 7 days. Two timed events that overlap (not all-day, not declined) get one line, once per pair, inside 09:00 to 19:30: "Heads-up: "{A}" and "{B}" overlap on {day}, {from} to {to}." Titles are cut to 60 characters and cleaned like any outside text; the line is kept as written from outside text. At most 2 clash lines a day.
- S5-W9. Checks run from the scheduler, off to the side like the brief: a slow check never holds a reminder. Checks missed while the bot was off are not made up: the next one runs at start. No port is opened (law 2).
- S5-W10. A repeated ask: one line in the brain's working notes says that when he keeps asking for the same check, it may offer once to watch it for him, and when he says no it keeps that as a fact and never offers again. No counting code (his principle of 13 Dec).

## Milestone 3: honest receipts (CR-10)

- S5-R1. Mail sent by a card: "Sent at 14:02 to a@b.com. Gmail took it; I cannot see whether it arrived or was read." Event added: "Added at 14:02: {title}, {day} {time}." with the event's own Google Calendar link when Google returns one on calendar.google.com or www.google.com/calendar. The "could not confirm" lines of today stay.
- S5-R2. A mail that comes back. After a mail is sent the app looks in his inbox 2 minutes, 15 minutes, 1 hour, 6 hours and 24 hours later for a delivery failure notice (from mailer-daemon or postmaster) that names one of the addresses and arrived after the send. If found, it texts by itself, once: "Correction: my mail to {address} at {time} came back undelivered. It did not arrive." Fixed words: nothing from the notice is shown. Held from 22:00 to 07:00. The line is kept in the chat. The checks stop after the first find or after 24 hours.
- S5-R3. If those checks cannot run (Google off or failing) the app does not guess: nothing is sent, and the audit log notes it. The receipt of S5-R1 already says delivery is not known.
- S5-R4. The brain's own words: one line in its working notes says that "done" needs the tool's answer or an app line as proof, and that a figure or fact it did not look up now is said as such ("not checked live") and not stated as fresh. No rule per phrase.
- S5-R5. Kept as built, proof rows only: a reminder sent late says it is late and when it was due; a picture or file the chat app refused is told to the brain as not delivered; a follow-up more than 12 hours late is dropped, not sent as if on time.

## Milestone 4: long results as files (CR-11)

- S5-L1. Tool `send_pdf`: `name`, `html` (one self-contained page with inline CSS, as for a picture), `caption`. The app prints it to an A4 PDF with the same locked browser the pictures use (no network, no scripts) and sends it as a file. Up to 20 pages and 10 MB; more is refused with what to do. It reaches him once, quoted under the same rule as any first send.
- S5-L2. One line in the brain's working notes: a result that would run longer than a phone screen (a comparison, an itinerary, a plan, a long how-to) goes as a picture or a PDF with a line or two beside it; a short answer stays in the chat. The persona part of the prompt (his Sharp Friend prompt) is not touched.
- S5-L3. A PDF made from text he did not write is like any other file: it can be sent, and it does not act.

## Choices taken for him (to change if he wants)

1. Order: milestones are built in the order CR-8, CR-9, CR-10, CR-11. The next milestone's build starts while the one before is on its real-AI run on his PC; a failing real-AI row is fixed before the next real-AI run.
2. CR-8: "something he started and dropped" means a question with buttons or a card he left without a tap. Nothing tries to guess a dropped topic from the chat by code; the brain already plans its own follow-ups for that.
3. CR-8: the 09:00 to 19:30 window applies to the new nudge. Follow-ups the brain plans keep the M5 window (never 22:00 to 07:00), and the daily check-in keeps its earliest time of 15:00.
4. CR-8: the nudge replaces that day's check-in.
5. CR-8: a thumbs-down doubles the gap for that kind of line, up to 8 days; a thumbs-up or heart halves it. Other reactions of his do nothing.
6. CR-9: one tool with two kinds (mail, web); default every 3 hours for 14 days; at most 5 watchers; fastest once an hour.
7. CR-9: a watcher ends after it has told him once.
8. CR-9: an alert at night waits until 07:00.
9. CR-9: a watcher asked for with outside text in view goes through his own-words check, then a card, exactly as a reminder does.
10. CR-9: clash flags are on by default when Google is connected, at most 2 a day, fixed words.
11. CR-9: the "offer a routine once" detail is one line for the brain, not code.
12. CR-10: bounce checks at 2 min, 15 min, 1 h, 6 h, 24 h; the correction uses fixed words and waits at night until 07:00.
13. CR-10: no link under a mail receipt (Gmail gives none that proves delivery); an event receipt carries Google's own link.
14. CR-11: a PDF is A4, at most 20 pages.
15. CR-11 against his own prompt: his Sharp Friend prompt says an ask for real information gets one complete block. With this sprint a result longer than a phone screen goes as a picture or PDF. The line is in the working notes, not in his prompt.
16. CR-8: a card or question that came up while text he did not write was in view is never nudged about. Safest reading of law 4: a forwarded message alone must not make Jigri text first.

## Known open items carried from Sprint 4 (not changed here unless listed above)

- A how-to answer came as one long block (bubbles of 59, 603 and 88 characters). Choice 15 touches it: long ones now go as a file.
- A plan picture takes 2.5 to 3.7 minutes, nearly all of it the model writing the page. Not in scope.

## Independent review

Two checkers per milestone, one Fable 5.2 and one Opus 5.5, neither the builder, each handing back failing probes (law 4 first). Findings are fixed or listed below as known limits.

### Independent review, milestone 1

Two checkers handed back failing probes: `tests/unit/sprint5-probe-a.test.ts` (safety and data), `sprint5-probe-b.test.ts` (behaviour and timing).

Fixed:
- A1 (serious, law 4): the line and the daily check-in hid answers only six messages after outside text, but a run with tools reads twenty, so an unmarked answer that retold a forwarded message reached the brain that writes a line on its own. Now every answer in the 40 messages after outside text is hidden from both. And by choice 16 such a card is not noted at all.
- A2: a command glued to punctuation ("(/followups off", "movie?/stop") passed the check; it is now caught as Telegram reads it.
- A3: a line could be the app's own card line ("Sent at 10:00.", "Expired. ..."); those starts are now refused.
- A4: a follow-up delivered while the line was written made a fourth self-sent line that day; the gap and the limit are now looked at again before it goes.
- A5 = B2: nudging an older thread wiped a newer one that was not due yet; every thread newer than the one nudged is kept.
- B1: a typed answer after the buttons stopped still left the question open, and the brain was told he did not reply. Anything he sends that same day closes it; the brain is no longer told he did not reply.
- B3, B4: a line held back (he wrote, too late in the day) lost its thread. It is now put back; closed only on send, SKIP or failure; one found half written after a restart is dropped.
- B5: the brain was told "yesterday" on a line that went two days later; it is now told the day.
- Tests: the real-AI rows no longer count question marks (a grader judges "one question"); S5R-2 follows choice 16; a SKIP on day 3 of S5R-3 says what it did not prove.

## Known limits

- Telegram delivers reactions (`message_reaction`) in private chats per its Bot API documentation and third-party library docs; not yet seen on his phone.
- A mail counts as "carried out" only through a newer mail card. A mail he sends himself from Gmail does not close the thread; the brain sees only the chat.
- A message of his from the morning after a question on is not taken as its answer by the app; the brain that writes the line reads the chat and should say SKIP. A message he sends while the line is being written holds it back and puts it back.
- Hiding answers for 40 messages after outside text covers a retelling of it; a retelling of a retelling further on is not caught by a mark. Nothing in a self-sent line can act, so at worst it is said to him.
- A card made from an unmarked retelling after the outside text has left the 20 messages a run reads is noted like any card of his.
- Reminder cards come almost only with outside text in view, so under choice 16 a reminder thread is rare (his own words with an own-words check that did not match).
