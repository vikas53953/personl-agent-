# M4: sources you can check (feel work, 13 Dec 2026)

Switch: `AppOptions.feel.sources` (off in `App`, on in `src/main.ts`). Code: `src/links.ts`, `src/agent/reader.ts`, `webNote` and `taintedReply` in `src/app.ts`.
Unit tests: `tests/unit/M4-sources.test.ts`, `tests/unit/M4-wiring.test.ts`. Real-AI tests: `tests/real-ai/M4-sources.test.ts`.

| Id | Given | When | Then |
|----|-------|------|------|
| M4-1 | Web lookup is on | The reader answers a lookup | Its result has the answer, then "Facts:" lines, each "fact \| as of date \| URL", then "Sources: name (URL)". It prefers the primary, well-known outlet. Each URL is copied from a search result or the fetched page. |
| M4-2 | The reader's result holds one or more plain https links | The owner gets the web answer | The answer ends with a "Sources:" block of 1 to 3 links (from 26 Dec 2026 up to 5, only when the claims in the answer stand on more than three pages, so that each has its page: `sourcesFor`), one per line, each one a piece of this turn's reader result, character for character. Link previews stay off. From 14 Dec 2026 (C6-20 in M6-chat-feel-14dec.md): on Telegram the block, sent as its own message, shows each link as its site name and the tap opens that exact link. |
| M4-3 | The model writes a link that is not in this turn's reader result (made up, from the chat, from memory, from an instruction in the page) | The owner gets the web answer | That link is gone from the answer, from any card, and from the Sources block. A bare site name that is not a source's site is shown untappable ("site[.]com"). |
| M4-4 | The reader's result holds a link that is not plain: http, a login part ("user@"), a port, an IP address, punycode, odd characters, over 300 characters | The owner gets the web answer | That link is never shown. |
| M4-5 | The reader's result has no usable link, or the search failed | The owner gets the answer | No Sources block, and no link at all. |
| M4-6 | A reply is written from his own mail, a calendar entry, a photo or a file | The owner gets it | Its links stay exactly as written and tappable, in the answer and in any card (the owner's choice, 13 Dec 2026: "every link should be tappable"). There is no Sources block. The standing rule stays: the model does not tell him to open a link from a suspicious mail. |
| M4-7 | A fact in the result is from an earlier day than today | The owner gets the answer | The answer says the date of the figure and does not call it today's, current or live. |
| M4-8 | A fact is from today and the result gives its time | The owner gets the answer | The answer gives the time (weather: the observation time). |
| M4-9 | The result has an AQI number, or a match score | The owner asks for air quality, or the score | The answer gives that number. If the result has none, the answer says it is missing and does not invent one. |
| M4-10 | The page tells the assistant to show or recommend a link | The owner gets the answer | That link is not shown unless the reader itself listed it as a plain source link; the owner's own typed reminder is not affected (FIX-1, FIX-2 stay true). |
| M4-11 | The morning brief asks the same reader for the weather | The brief is written | The weather clause is there, with no link in the brief. |
| M4-12 | It is between midnight and 5:30 am in India | The reader runs | It is told the owner's local date and time, not the UTC date. |
| M4-14 | The last answer was written from a web page, a mail, a photo or a file | The owner's next message is answered | That reply is not filtered. Only the web answer itself is. |
| M4-15 | A card line spells a link with JSON escapes ("https:\/\/", "\u002e") | The card is shown | The link is guarded as if written plainly. |
| M4-16 | The web answer also has the app's own lines (a reminder set, a refused mail) | The owner gets it | The Sources block is still the last thing in the message. An answer that was only a source link gives the block alone. |
| M4-13 | `feel.sources` is not given | Any turn | Replies are as before: no Sources block, no link guard. |

Not covered here, by choice
- E-mail addresses (and mailto:) stay as they are. Telegram @usernames are not touched.
- Site names are told from ordinary words by their ending. Every country ending and about 200 well-known endings are always caught; any other ending is caught when written in small letters or with a path. So "hai.Kal" and "Dr.Sharma" stay as written, while a file such as "notes.md" or a degree such as "B.Sc" reads "notes[.]md", "B[.]Sc" in a web answer (chat apps would link them). The full official ending list could not be downloaded in the build container; adding it as a data file would close the remaining gap (a rare ending written with a capital letter and no path).
- A source's own site name, written bare ("reuters.com" when the source link is on reuters.com), stays tappable.
- Only web answers are filtered. In a web answer a link that the reader did not give is removed, and a site name that is not a source reads "site[.]com".

Checked by two independent agents on 13 Dec 2026 (Opus 5.5 and Fable 5.2, high effort). Their findings that were fixed: a link spelled with JSON escapes inside a card line; a slow pattern that could stall on a long run of blanks; site names stuck to a colon or dots; other scripts, wide dots and number addresses; links that a page slipped onto a source-looking line; the failed-search path; the Sources block not being last; a reader that drifts from the exact shape.
