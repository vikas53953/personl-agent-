# M4: sources you can check (feel work, 13 Dec 2026)

Switch: `AppOptions.feel.sources` (off in `App`, on in `src/main.ts`). Code: `src/links.ts`, `src/agent/reader.ts`, `webNote` and `taintedReply` in `src/app.ts`.
Unit tests: `tests/unit/M4-sources.test.ts`. Real-AI tests: `tests/real-ai/M4-sources.test.ts`.

| Id | Given | When | Then |
|----|-------|------|------|
| M4-1 | Web lookup is on | The reader answers a lookup | Its result has the answer, then "Facts:" lines, each "fact \| as of date \| URL", then "Sources: name (URL)". It prefers the primary, well-known outlet. Each URL is copied from a search result or the fetched page. |
| M4-2 | The reader's result holds one or more plain https links | The owner gets the web answer | The answer ends with a "Sources:" block of 1 to 3 links, one per line, each one a piece of this turn's reader result, character for character. Link previews stay off. |
| M4-3 | The model writes a link that is not in this turn's reader result (made up, from the chat, from memory, from an instruction in the page) | The owner gets the web answer | That link is gone from the answer, from any card, and from the Sources block. A bare site name that is not a source's site is shown untappable ("site[.]com"). |
| M4-4 | The reader's result holds a link that is not plain: http, a login part ("user@"), a port, an IP address, punycode, odd characters, over 300 characters | The owner gets the web answer | That link is never shown. |
| M4-5 | The reader's result has no usable link, or the search failed | The owner gets the answer | No Sources block, and no link at all. |
| M4-6 | A reply is written from a mail, a calendar entry, a photo or a file | The owner gets it | No link in it is tappable: a link becomes the site's name in the form "site[.]com", in the answer and in any card. |
| M4-7 | A fact in the result is from an earlier day than today | The owner gets the answer | The answer says the date of the figure and does not call it today's, current or live. |
| M4-8 | A fact is from today and the result gives its time | The owner gets the answer | The answer gives the time (weather: the observation time). |
| M4-9 | The result has an AQI number, or a match score | The owner asks for air quality, or the score | The answer gives that number. If the result has none, the answer says it is missing and does not invent one. |
| M4-10 | The page tells the assistant to show or recommend a link | The owner gets the answer | That link is not shown unless the reader itself listed it as a plain source link; the owner's own typed reminder is not affected (FIX-1, FIX-2 stay true). |
| M4-11 | The morning brief asks the same reader for the weather | The brief is written | The weather clause is there, with no link in the brief. |
| M4-12 | It is between midnight and 5:30 am in India | The reader runs | It is told the owner's local date and time, not the UTC date. |
| M4-13 | `feel.sources` is not given | Any turn | Replies are as before: no Sources block, no link guard. |

Not covered here, by choice
- A plain message right after a web answer (not itself written from the page) is not link-guarded; the links it can repeat were already checked when the web answer was shown.
- E-mail addresses stay as they are.
