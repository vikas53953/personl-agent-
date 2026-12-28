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

- S5-W1. Tool `watch`: `kind` "mail" or "web"; `look` (a Gmail search for mail; one or two web searches for web, nothing private about him in them, and no link, site address, mail address or handle: such a call is refused, so a watcher can never fetch a fixed address on a timer, choice 18); `tell_if` (one plain sentence, at most 200 characters: the thing he wants to hear about); `every_hours` (1 to 24, default 3); `days` (1 to 60, default 14). At most 5 watchers at a time. A mail watcher needs Google connected; the refusal says so.
- S5-W2. Confirmation is the app's own line under the reply, never the brain's words: "Watching: {tell_if}. I check {your mail | the web} every {n} hours until {date} and text you only if it happens. /watchers to see or stop." The same line goes into the chat the brain reads.
- S5-W3. Safety (law 4). `watch` and `stop_watch` change his data. Both are refused on a forwarded message, on a photo or file with no words of his, and on a tap of "Something else".
  - `watch` follows the path `set_reminder` follows: checked against his own typed lines alone by the text-only brain, and only a yes carries it out. With outside text in view and no clear yes, the app shows a card with Approve and Cancel (kind "watch") and nothing is watched until he taps. The search words of a watcher are part of what is checked and shown on the card.
  - The yes says that his lines ask for a watch like this one; the sentence and the search words are still written by the run. So a watcher made while text he did not write was in view (read in that run, or marked in the chat the run was given), on his yes or from a card, is stored as not in his own words: its words never stand in the tools brain's context (S5-W7), and its "Watching:", closing and failure lines are kept in the chat marked as written from outside text.
  - `stop_watch` follows the rule `cancel_reminder` has since 25 Dec 2026 (changed 28 Dec 2026): text that came in with this very message (a forward, a photo, a page read for it) refuses it, and the refusal names `/watchers cancel N`, which always works. Otherwise it is checked against his own typed lines, and only a yes stops the watcher; with an earlier web answer in the chat the check goes by his last message alone. Of a watcher made with outside text in view the check is shown only the words he typed himself; when he has several and those words do not tell it from the others, it refuses. There is no card for stopping.
- S5-W4. A check only reads: the Gmail search (mail newer than the last check), or the web searches. What comes back is outside text. A judge call (text-only brain, tools off) is given the `tell_if` sentence, what the last check noted, and the new text marked as written by others, and answers in a fixed shape: happened yes or no; if yes, one short line for him (at most 280 characters); a note of the state now for the next check (at most 200 characters). Anything else in its answer is ignored. The first check runs when the watcher is made and only takes the note ("54,999 on 16 Dec"), so a later check can see a change; a mail watcher starts from the moment it is made.
  - Which mail is new is told by Google's own ids and times, not by the PC's clock: the watcher keeps the ids of the mail it has read (the last 300) and the time Google gave the newest one, and each check asks again for the hour before that time, so a mail Google lists late is still found and none is judged twice. A check lists up to 100 matching mails and opens the 30 oldest it has not read; the rest wait for the next check, and the place in his mail moves on only when nothing listed is left unread.
  - An answer out of shape counts as "not happened" and leaves the place in his mail where it was: the same mail is put in front of the judge again at the next check, at most 3 times; then the watcher moves on and the audit log says so. (For the web the search is simply made again.) A judge that cannot be reached is a failed check; the mail is read again at the next one.
- S5-W5. When it happened: the app sends "Jigri's line", then for a web watcher the Sources block of verified links, as under web answers. The line passes the self-sent checks, which also refuse a line that starts like one of the watchers' own lines ("Watching:", "Heads-up:", "Watchers and calendar clash flags ..."); then the fixed "It happened: {tell_if}." goes out. It is kept in the chat as an answer written from outside text, so nothing in it can act later (law 4). The watcher then ends ("Stopped watching: ..." is not sent; the alert is the end). An alert due between 22:00 and 07:00 waits until 07:00. He asked for it, so like a reminder it goes out even within two minutes of his own message and with `/followups off` (choice 19).
- S5-W6. When the days run out, one last check is made first, so the hours since the check before are not left unread; a check still running at that moment counts too. Only then, with nothing seen, the app says so once, inside 09:00 to 19:30: "Stopped watching: {tell_if}. Nothing in {n} days." When checks fail three times in a row (Google or the search not reachable), the app says so once: "I could not check "{tell_if}" since {time}. Still trying." and says nothing more until a check works again.
- S5-W7. The brain's context on a plain run lists his watchers, numbered: kind, `tell_if`, every n hours, until when, last checked (when the last check that worked was made). Never the note of a check (it is outside text), and never the words of a watcher made with text he did not write in view: a fixed placeholder stands there. With watchers switched off no numbers are shown, so none can be used. Tool `stop_watch` (number in that list). `/watchers` lists them from the app; `/watchers cancel n`; `/watchers off` and `/watchers on` for all of it, clash flags included. The app's line: "Stopped watching: ...".
- S5-W8. Calendar clashes. With Google connected and watchers on, every 3 hours the app reads the next 7 days. Two timed events that overlap (not all-day, not declined) get one line, once per pair, inside 09:00 to 19:30: "Heads-up: "{A}" and "{B}" overlap on {day}, {from} to {to}." Two repeating events are one pair, named by Google's ids of the two series, so a standing weekly overlap is told once and not every week. A line that waited (the night, the day's limit) is dropped when its overlap is already over. Titles are cut to 60 characters and cleaned like any outside text; the line is kept as written from outside text. At most 2 clash lines a day.
- S5-W9. Checks run from the scheduler, off to the side like the brief: a slow check never holds a reminder. Checks missed while the bot was off are not made up: the next one runs at start. A check given up at shutdown or by `/stop` is not counted as made: it runs at the next start, or at the next tick. No port is opened (law 2).
- S5-W10. A repeated ask: one line in the brain's working notes says that when he keeps asking for the same check, it may offer once to watch it for him, and when he says no it keeps that as a fact and never offers again. No counting code (his principle of 13 Dec).

## Milestone 3: honest receipts (CR-10)

- S5-R1. Mail sent by a card: "Sent at 14:02 to a@b.com. Gmail took it; I cannot see whether it arrived or was read." Event added: "Added at 14:02: {title}, {day} {time}." with the event's own Google Calendar link when Google returns one on calendar.google.com or www.google.com/calendar. The "could not confirm" lines of today stay.
- S5-R2. A mail that comes back. After a mail is sent the app looks in his inbox 2 minutes, 15 minutes, 1 hour, 6 hours and 24 hours later for Gmail's own failure notice (choices 20 and 21). A notice counts only when all of these hold; anything else is silence:
  - its sender address itself (not the name shown in front of it) is exactly mailer-daemon@googlemail.com ("postmaster" or "mailer-daemon" on any other domain is not believed);
  - it sits in the same Gmail thread as the sent mail: the thread id from the send's answer, or, if the send gave none, from one read-only get of the sent mail by its id. With no thread id at all the mail is not watched, and the audit log says so;
  - its subject is Gmail's own tag for a final failure, "Delivery Status Notification (Failure)". A "(Delay)" notice ("still trying") is never a bounce;
  - it names the address.
  This is Google's own fixed notice format, not a list of phrases. Times: the sent mail is read back once (read only) for Google's own time of it (internalDate); the search's `after:` and the "not older than the send" test use that, so the PC's clock plays no part in matching. Each check makes one Gmail search per address still looked for, naming Gmail's sender and the address in quotes, so other notices cannot crowd this one out.
  If found, it texts by itself, once per address: "Correction: my mail to {address} at {time} came back undelivered. It did not arrive." (addresses found at the same check share one line). Fixed words: nothing from the notice is shown. Held from 22:00 to 07:00. The line is kept in the chat; for a mail whose card was made with text he did not write in view, it is kept marked as written from outside text, as the card was. After a first find the checks go on for the other addresses up to the 24-hour mark; an address of a mail is never told twice, and two mails to one address are kept apart by their threads. A correction found but not yet delivered when the app stopped is sent after the start unless the chat already holds that exact line (honesty over the small risk of a repeat). The last (24 h) check, when it fails, is tried again each hour, at most 6 more times; checks missed while the bot was off are not made up.
- S5-R3. If those checks cannot run (Google off or failing) the app does not guess: nothing is sent, and the audit log notes it once per mail. The receipt of S5-R1 already says delivery is not known. With the checks switched off (`AGENT_RECEIPTS=0`, or no Google) the mails still waiting are forgotten at the next start, and a mail whose check fails with Google not connected 24 hours or more after the send is no longer looked for, so no address stays stored.
- S5-R4. The brain's own words: one line in its working notes says that "done" needs the tool's answer or an app line as proof, and that a figure or fact it did not look up now is said as such ("not checked live") and not stated as fresh. No rule per phrase.
- S5-R5. Kept as built, proof rows only: a reminder sent late says it is late and when it was due; a picture or file the chat app refused is told to the brain as not delivered; a follow-up more than 12 hours late is dropped, not sent as if on time.

## Milestone 4: long results as files (CR-11)

- S5-L1. Tool `send_pdf`: `name`, `html` (one self-contained page with inline CSS), `caption`. The app prints it to an A4 PDF with the same locked browser the pictures use (no network, no scripts) and sends it as a file. It reaches him once, quoted under the same rule as any first send.
  - The sheet: A4 only, upright or on its side (the page's own `@page{size:A4 landscape}`); a print on any other sheet is refused with what to do. Up to 20 pages, counted as the PDF's own list of pages gives them, and 10 MB; more is refused with what to do (for the size: fewer heavy effects such as shadows, filters and big gradients, then images).
  - The width: a sheet is narrower than a picture's canvas (about 690 px of content inside the default margins, against 1080), and the tool says so. The app puts a default print style in front of the page: nothing is wider than the sheet (boxes, tables, images), a long word breaks, a line of code wraps; a rule of the page's own wins over it. A page that is still laid out wider than the browser can shrink onto the sheet (1.5 times) is refused with advice ("about 690 px, or A4 landscape"), never sent cut off at the right.
  - No link: nothing in the PDF can be tapped, whatever the page held (choice 22). An address may be printed as text.
  - The name keeps the letters and digits of any script (Devanagari, Gurmukhi) on its way to Telegram; never a path part, a control or direction-override character, or a device name of Windows.
  - Where this chat cannot take a picture or a file (WhatsApp, or no browser found on the PC), the run's note in `<context>` says so in one line before anything is written.
  - A print that is stopped or runs out of time: the browser is ended and waited for before its working folder is removed and its place in the line is given to the next one (pictures too).
- S5-L2. One line in the brain's working notes says where the edge is: a result he will keep or look at (a comparison, an itinerary, a schedule, a multi-day plan, a long how-to) that would run longer than a phone screen goes as a picture or a PDF with a line or two beside it; a short answer, and anything he will copy and paste (a post, a mail, a message), stays in the chat. The persona part of the prompt (his Sharp Friend prompt) is not touched.
- S5-L3. A PDF made from text he did not write is like any other file: it can be sent, and it does not act. The "[file sent ...]" line the chat keeps for a PDF also holds what the PDF says, the first 12,000 characters of the page's text (choice 23), so a later question about it can be answered; he is never shown that line. Whenever text he did not write was in view of the run (read by it, or still in the chat it was given), the line is kept marked as written from outside text, as any such answer is, so nothing in it can act later.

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
14. CR-11: a PDF is A4, upright or landscape and nothing else, at most 20 pages.
15. CR-11 against his own prompt: his Sharp Friend prompt says an ask for real information gets one complete block. With this sprint a result he will keep or look at that is longer than a phone screen goes as a picture or PDF; what he will copy and paste (a post, a mail) stays in the chat. The line is in the working notes, not in his prompt.
16. CR-8: a card or question that came up while text he did not write was in view is never nudged about. Safest reading of law 4: a forwarded message alone must not make Jigri text first.
17. CR-9: stopping a watcher is refused while text he did not write is in view, as cancelling a reminder is; /watchers cancel always works.
18. CR-9: a web watcher's search words may not hold a link or address.
19. CR-9: an alert goes out even within two minutes of his own message, as a reminder does.
20. CR-10: only Gmail's own failure notice in the same mail thread counts as "came back". A notice from any other sender is ignored, so a forged "delivery failed" mail cannot make Jigri tell him a false thing. Bounces reported only by another mail system are not caught.
21. CR-10: a "delayed, still trying" notice is not reported; only a final failure is.
22. CR-11: a PDF carries no tappable link, like a picture. A web page could otherwise get a hidden link into a file Jigri sends. Addresses can be printed as text; sources still come as links in the chat.
23. CR-11: Jigri keeps the text of a PDF it sent (first 12,000 characters, never shown) so it can answer questions about it.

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

### Independent review, milestone 2

Two checkers handed back failing probes: `tests/unit/sprint5-probe-m2a.test.ts` (safety and data), `sprint5-probe-m2b.test.ts` (behaviour, timing, reliability). Three questions they raised were decided by the lead and are now choices 17 to 19; where those differ from the first text of S5-W1, W3, W4, W6 and W8, the text above was changed.

Fixed:
- WA1, WA1b (serious, law 4): a watcher made on his yes while outside text was in view was stored as his own words: the sentence, written by a run that had read that text, then stood in every later run's context for up to 60 days, and its "Watching:", closing and failure lines went into the chat unmarked. It is now stored as not in his own words, with the placeholder in the context and the lines marked. A watcher card is always marked, also when the outside text has left the chat by the time it is made.
- WA2: a judge's line could pass for one of the watchers' own lines; those starts are now refused, for every line Jigri sends on its own.
- WA3 = WB4: an answer out of shape moved the place in his mail on, so the reply was never judged; now the same mail is judged again, at most 3 times.
- WA4: with watchers switched off, `stop_watch` could stop one by a number the run was never shown; now no number is usable.
- WB1: the last hours before the days ran out were never checked (a watcher of 24 hours for 1 day never checked at all); one last check is made before the closing line. Unit row W6-a had pinned the defect and was corrected.
- WB2: a watcher whose check was still running when its days ran out was closed over that check; it now waits for it.
- WB3: a check given up at shutdown or by `/stop` came one whole interval later; it is now made at the next start (or tick), also after a crash.
- WB5: the place in his mail came from the PC's clock; it is now Google's own times and ids.
- WB6: with more than ten new matching mails the older ones were passed over; now none listed is.
- WB7: "last checked" showed the time of a mail found; it shows when the check was made.
- WB8: a clash line that waited was sent although the overlap was over; it is dropped.
- WB9: two repeating events got a line for every day they overlap; one line for the pair.
- Tests: unit W9-c makes its restart with a new object on the same store; the real-AI rows no longer fail a reply for naming `/watchers`, hold no check that cannot fail, S5R-6 looks at the stored search (and its stand-in Google lists only what that search finds), S5R-7 needs its alert to arrive, S5R-8 needs the brain to have answered.

### Independent review, milestone 3

Two checkers handed back failing probes: `tests/unit/sprint5-probe-m3a.test.ts` (safety, truthfulness and data), `sprint5-probe-m3b.test.ts` (behaviour, timing, reliability). The lead decided the open questions; they are now in S5-R2, S5-R3 and choices 20 and 21.

Fixed:
- RA1 (serious, law 4): the sender test read the whole From line, so a stranger who put "mailer-daemon@googlemail.com" in his display name was believed. Only the address itself counts now.
- RA2 (serious, law 4): "mailer-daemon@" on any domain was believed: one mail from a stranger who knew one address he wrote to made the app vouch, in its own trusted line, that his mail did not arrive. Now only mailer-daemon@googlemail.com, in the sent mail's own Gmail thread (choice 20).
- RA3 = RB3: one notice made a correction for two mails to the same address; the thread match keeps them apart.
- RA4 = RB1 (serious): Gmail's "Delivery Status Notification (Delay)" ("still trying") made "It did not arrive."; only the "(Failure)" tag counts (choice 21).
- RA5: a line Jigri sends on its own could start with "Correction:"; that start is refused now, with the older app starts that were missing ("Done:", "Reacted:", "Removed:", "Snoozed to").
- RA6 = RB2: "after the send" was judged by the PC's clock against Google's; a PC clock a few minutes fast hid a real bounce. The thread decides now, and the only time used is Google's own time of the sent mail.
- RA7 (law 4): the correction for a mail whose card was born beside outside text put that address in the chat unmarked; it is kept marked now.
- RA8: a correction not yet delivered at a restart was dropped, so a known bounce was never told. It is sent after the start unless the chat already holds that exact line. Builder row R2-f had pinned the drop and was changed.
- RA9 = RB5: a check read only the ten newest daemon mails, so others could crowd out the one that mattered; the search now names the address (quoted) and Gmail's sender.
- RB4: a failed last check counted as made, losing any bounce from hours 6 to 24; it is tried again each hour, at most six more times.
- Spec notes of both checkers: after a first find the other addresses are still checked up to 24 hours, each told once; with the checks switched off or Google gone a day past the send, no addresses stay stored.
- Tests: S5R-12 put no figure in view, so Claude said it could not check anyway and the row passed without S5-R4; it now has Jigri's own dated price from two days before in the chat and asks "what is it at right now". Unit R5-c ran at 22:01, inside the night hold; it runs at 10:01 with a control that goes out. The stand-in Google now has threads, Google's own time of a sent mail and `after:`, and R2-g pins the search a check sends.

### Independent review, milestone 4

Two checkers handed back failing probes: `tests/unit/sprint5-probe-m4a.test.ts` (safety of printing a page the model wrote), `sprint5-probe-m4b.test.ts` (behaviour, what he gets, reliability). The lead decided the open questions; they are now in S5-L1 to S5-L3 and choices 14, 22 and 23. No probe had to be changed.

Fixed:
- LA1 (law 4): the browser made every link of the page a live one in the PDF, also one laid unseen over the whole sheet, and `file:` and `javascript:` ones. Every PDF now goes out with no link list, no link action and no start action in it, whatever printed it (choice 22); a PDF that cannot be read well enough to be sure is not sent.
- LA2: a print or picture ended by /stop or by the time limit left its working folder behind and gave its place in the line away while the browser was still alive. The browser (on Windows the taskkill too) is now waited for, then the folder is removed, with further tries.
- LA3: the look at a page before drawing took time with the square of its length when tags were left open (400,000 characters held the app 16 s). It is one pass now.
- LB1: a page wider than the sheet went out cut off at the right, and the brain was told he had it. A default print style now keeps it to the sheet; one that still does not fit is refused with advice; the tool text says a sheet is A4 and narrower than a picture.
- LB2: a link to ".../Type/Page" counted as a page. The count is the PDF's own (/Count), read with strings stepped over, so text of the page can neither raise nor lower it.
- LB3: a page's own `@page` size gave one non-A4 sheet past the 20-page limit. Anything but A4 is refused with what to do.
- LB4: a Devanagari or Gurmukhi name reached Telegram as underscores. Letters and digits of any script are kept, in the chat line too.
- LB5: the over-10-MB advice blamed images; it names shadows, filters and gradients first.
- LB6: nothing of a PDF's text was kept, so "day 2 pe lunch kahan?" could not be answered. The chat line keeps the first 12,000 characters (choice 23), marked whenever outside text was in view. Unit row L3 had forbidden any kept text and was changed.
- LB10: on WhatsApp or with no browser the brain learned that a file cannot go only after writing the whole page. The run's note says it up front.
- Prompt: the one line of S5-L2 now says where the edge is (kept or looked at: a file; copied and pasted: the chat). Its exact text in unit row L2 and the D-10 budget (112 characters more) were changed with it.
- Tests: S5R-13 and S5R-14 need exactly one delivery, assert A4 for a PDF and log the time from his message to the delivery; new S5R-16 (a post to copy stays in the chat) and S5R-17 (a question about the PDF is answered from what it says, no second file). Unit rows L1-a (the chat line now ends with the PDF's text) and L1-c (the new advice for size) were changed.

## Known limits

Milestone 4 (long results as files):
- Edge printing an `.mhtml` page on Windows is first proven by the real-AI run (S5R-13, S5R-14). The same run is the first proof that Edge writes its PDF the way the link remover and the page count read it (plain objects, as Chromium 158 does here); a PDF that does not read that way is not sent, and the brain is told it could not be made.
- Fonts on Windows are not checked for missing glyphs: a script with no font on the PC prints as boxes and still goes out.
- The lock-off controls (unit rows L1-b, probe LA4) prove the lock only on Linux; on Windows they are diagnostics.
- The PDF's creator field holds the browser's version string, and its date the PC's time zone offset.
- "Cut off at the right" is found by the browser's own shrink limit (1.5 times, measured on Chromium 158), read from the scale at the start of a sheet's drawing. It is not found on sheets that hold one image and nothing else, when the page scales its own content up from the top left corner, or for a right-to-left page (it runs out at the left). Such a page goes out as before.
- A page that sets its own widths against the default style (`white-space:nowrap`, a fixed grid or flex row, its own `max-width`) is taken at its word and refused rather than fitted: the brain has to write it again. A long address inside a table cell does not break and can do the same.
- A page written for 1080 px and fitted to the sheet is narrowed, not scaled: it is whole, but may not look as designed.
- Links inside the PDF itself (to a heading) are removed with the others. The PDF's reading structure still calls the words a link; nothing can be tapped.
- The kept text is the page's own text in the order it was written (hidden parts too), first 12,000 characters: a question about the end of a long PDF may not be answerable from it. With nothing outside in view it is unmarked, as any answer of Jigri's is.
- A white page with white or hidden text prints as an empty-looking sheet and goes out: only a print with nothing drawn at all is refused.
- A browser that is not gone 5 seconds after it was ended gives its place in the line back anyway; a folder still busy after the tries is taken by the sweep at a later start.
- A file name keeps right-to-left letters (only the override characters are taken out).
- S5R-14 puts no limit on how long each of the "one or two lines" is, and no row puts a limit on time; the times are logged.

Milestone 3 (honest receipts):
- The brain can still say "delivered" in its own words after "Card result: sent (...)": only the line in its working notes (S5-R4) holds it.
- That Gmail puts its failure notice in the thread of the sent mail, sends it from mailer-daemon@googlemail.com and tags it "Delivery Status Notification (Failure)" or "(Delay)" is from Gmail's known behaviour, not seen on his account. To confirm with a real bounce: a mail to a made-up address at a real domain should give one "Correction:" line. If Gmail ever words its tag otherwise (another language, say), nothing is told: silence, never a false line.
- Bounces reported only by another mail system (a "postmaster" mail, a server that gives up days later in a mail of its own) are not caught (choice 20).
- The person he wrote to can reply in the same thread. A reply that forges Gmail's own sender address is stopped only by Gmail's own checks on forged senders, not by the app.
- A correction found on its way at a restart is sent again unless the chat holds that line: if the app stopped after it reached him but before the chat kept it, he gets it twice.
- Two addresses found at the same check share one line. A notice for an address is looked for among the ten newest notices naming it since the send; ten more mails bouncing to the same address within the day could hide it.
- If reading Google's time of the sent mail fails while the thread is known from the send, that check searches from a day before the PC's time (the thread still decides) and the time is read again at the next check.
- `/stop` does not halt an inbox check; the check only reads.

Milestone 2 (watchers):
- His own sent mail that matches the search is shown to the judge as mail that came in.
- "Nothing private in web searches" rests on the brain and on the own-words check; no code can prove it. Code only refuses a link, site address, mail address or handle in a web search (choice 18). The reader that runs the search may still open the pages it finds.
- The own-words check for `watch` is a yes or no question that quotes the run's sentence and search words (marked as not his). It is not the check writing the words itself, as for a reminder. That is why a watcher made with outside text in view is kept as not in his own words.
- After a web answer, "tell me if it drops" is therefore such a watcher: the brain is shown a placeholder for it, and `stop_watch` is refused while that answer is in view; he stops it with `/watchers cancel N`.
- A mail watcher starts at the moment it is made as the PC's clock shows it. With a clock running ahead of Google's, a reply in those first minutes counts as older than the watcher. After that only Google's times and ids are used.
- If more than 100 new mails match a search between two checks, the oldest of them are not read; the audit log says so. If the judge's answer is out of shape 3 times for the same mail, that mail stays unjudged; the log says so.
- The one last check when the days run out is tried once. If it fails (Google or the search not reachable), the closing line still says "Nothing in n days".
- After `/stop` a check that was given up is made again at the next tick, about 20 seconds later: `/stop` ends the work he can see, not his watchers.
- Two repeating events are flagged once as a pair. If a later day of the same two overlaps at another time, there is no second line. A title that cleans to nothing shows as "".
- A search with a dotted word that is not a site ("node.js") is refused as a site address; the brain is told to use plain words.

Milestone 1:
- Telegram delivers reactions (`message_reaction`) in private chats per its Bot API documentation and third-party library docs; not yet seen on his phone.
- A mail counts as "carried out" only through a newer mail card. A mail he sends himself from Gmail does not close the thread; the brain sees only the chat.
- A message of his from the morning after a question on is not taken as its answer by the app; the brain that writes the line reads the chat and should say SKIP. A message he sends while the line is being written holds it back and puts it back.
- Hiding answers for 40 messages after outside text covers a retelling of it; a retelling of a retelling further on is not caught by a mark. Nothing in a self-sent line can act, so at worst it is said to him.
- A card made from an unmarked retelling after the outside text has left the 20 messages a run reads is noted like any card of his.
- Reminder cards come almost only with outside text in view, so under choice 16 a reminder thread is rare (his own words with an own-words check that did not match).

## Open after the real-AI runs (for him)

- Beside a picture or PDF Jigri sometimes sends three chat lines (a remark, what was checked, a question) where the contract allows two. The tool's answer says "a line or two"; the app does not cut. His choice: leave it to the brain, or have the app hold it to two lines.
- A watcher asked for right after a web answer is kept as written beside outside text: Jigri cannot see its words afterwards and only `/watchers cancel` stops it. Safer, but less natural than "stop the phone one".
- Not yet seen with his own accounts and phone: a real bounced mail, his thumbs-down arriving from Telegram, Hindi text in a PDF printed on Windows.
