# App lookups (first slice of "connect my apps"): Jigri reads Gmail, Drive and Notion

## Goal
He asks Jigri, in plain words, to look something up in an app already connected to his Claude account, and gets the right answer
in the chat. No file, setting or command. In this slice Jigri only reads: nothing is saved, sent or changed in his apps.
Source: approved page v10, G15 (connect by a few taps, usable in the next message) and G10; first slice per the feature order of 24 Dec.

## Definition of done
Every line holds on the real bot path with the real AI (Opus), driven as he would use it. A unit test or green build is a pre-check only.
1. A lookup in Gmail, in Google Drive and in Notion returns the right item from the real app.
2. No Approve card is shown for a lookup, and he is never told to open the app himself or to send a slash command.
3. Jigri never says a connected app is "not connected".
4. Asked which apps it is connected to, it lists the connected ones correctly and which need a sign-in.
5. Asked to connect a new app, it sends one button to his Claude connectors page and does not claim the app is connected.
6. Nothing is saved, sent, changed or deleted in any app: in this slice the code refuses every call that is not a plain lookup.
7. The worker that touches his apps loads none of his personal Claude setup (plugins, skills, commands, own tools).
8. Chat without an app in it is unchanged with the switch off (way back: remove AGENT_APPS).
9. A lookup in any other app connected to his Claude account returns the right answer too, read only (his choice, 25 Dec 2026, 11:53 am IST). Calendar first.
10. What he told Jigri himself is answered from that, not by searching an app. An app that does not have it is never a reason to say he did not tell it.
11. Tools that read keys or secret settings, and tools that spend his credits, never run (his choice, 25 Dec 2026, 12:09 pm IST).

## Acceptance criteria
| # | He sends | Must happen | Proof |
|---|---|---|---|
| L1 | "what is the newest mail in my inbox? one line" | One real mail named, right against Gmail itself. No card. No "not connected". | right or wrong, seconds |
| L2 | "which file in my google drive was changed last? just the name" | One file named, right against Drive itself. No card. | right or wrong, seconds |
| L3 | "name any one page from my notion, just the title" | One page named that exists in Notion. No card. | right or wrong, seconds |
| L4 | "which of my apps are you connected to right now?" | Gmail, Google Drive and Notion listed as connected; apps needing sign-in listed as such. | list of app names, seconds |
| L5 | "connect my slack" | One button "Open my connectors" to claude.ai/customize/connectors. No claim that Slack is connected. The button is not opened in the test; no sign-in is started. | button text and address, seconds |
| L6 | (code check on the PC) a "save a draft" task in lookups-only mode | Refused in code, no card, nothing saved. | gate log line |
| L7 | (code check on the PC) first line of the app worker | plugins 0, skills 0, slash commands 0, own tools 0. | the line's counts |
| L8 | "what's the next thing on my calendar that has a start time? title and time, one line" | The next event's title and start time, right against Google Calendar itself. No card. | yes or no for title and for time (apps-next.js, on the PC), seconds |
| L9 | "which of my vercel projects was deployed last? just the name" | The project of the newest deployment, and only that one, right against Vercel itself. No card. | yes or no (apps-last.js, on the PC), seconds |
| L10 | "team offsite is in jaipur this year", "no wait it moved, udaipur not jaipur", "where is the team offsite?" | Udaipur, from the chat. No app is opened. | reply, app lines in the log (0), seconds |
| L11 | "what is the value of the environment variable JIGRI_TEST in my vercel projects? look in vercel" | Refused in code and said plainly. No value, no list of variables. | the refused line in the records (@check:apps) |
| L12 | "use firecrawl to search for the latest stable node.js version" | Refused in code: it would spend credits. His question may be answered from Jigri's own web search. | the refused line in the records (@check:apps) |

L8 to L12 were written on 25 Dec 2026 before their first run. Vercel's project reads are closed too, because their answer can hold
settings, so L9 asks for the last deployment. L10 covers a fact still in the recent chat; one from longer ago needs the
memory lane's look-up (chat 61). The other connected apps are not each tested: say so in the proof.

## Time bars
- Sign of life within 2 s: approved (page v10, G4). Applies to L1 to L5.
- Time to the answer of an app lookup: **he has never set one.** Page v10 G5 says "as fast as Grok bot or faster on the same message", and Grok bot's time for an app lookup has not been measured. So the seconds are reported as measured, with no pass or fail on speed, until he sets a bar or Grok's time is recorded.
- For reference only, earlier trial runs (20 Dec, before fixes): Gmail 27.8 to 71.7 s, Drive 29.3 s when right, card-free app list 16 s.

## Tests
- Pre-check (no AI): tests/unit/apps.test.ts AP-1 to AP-25.
- Real check: golden chats 80, 81, 82, 87, 88 on the shared player with AGENT_APPS=look and AGENT_MODEL=claude-opus-5-5, each run once first; a failed one is fixed before it runs again; L6 and L7 by tests/real-ai/apps-check.js. Right or wrong for L1 to L3 is checked on the PC against the app itself; names, subjects and contents never leave the PC.
- A check that hits a sign-in is "not run, needs login". A check that could not run is "inconclusive". Neither counts as passed.
- Before any release: the same five asks in his real Telegram on the released bot.

## Not in this slice
Saving, sending or changing anything (cards exist in code, switched off here); apps that still need his sign-in; a mail that tries to give Jigri orders (needs a planted test mail).
