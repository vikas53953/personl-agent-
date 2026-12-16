# Sprint 6: errands (16 Dec 2026)

Source: the approved change request "Matching Instinct" (CR-12 to CR-14, approved by the owner on 11 Dec). Nothing of this exists yet: the brain can search the web, but it cannot open a site, fill a form, use a login or receive mail of its own.

| CR | Change, as approved |
|---|---|
| CR-12 | Its own browser in a locked box: it searches, opens sites and fills forms, then stops before the final button. Submit, book, pay or cancel happens only on his Approve tap. A captcha or one-time code is handed to him. |
| CR-13 | Passwords typed on a secure page, never in the chat; the agent can use a saved login but cannot read it back. |
| CR-14 | Its own email address for bookings and sign-ups, so his inbox stays clean. |

Run under the owner's order of 16 Dec: one feature at a time, build, test, review, real-AI test, next feature, with no wait for him on decisions. Every choice taken for him is listed at the end, for him to change.

Starts from branch `claude/project-thread-ilh1qe` at 38b6ccb (Sprint 5). Work is on `claude/project-thread-jnjko9`. Not in this sprint: live calls (CR-15).

Limits of the run: the live bot is not touched; no money is spent and no paid service is signed up for; no new package is added (the browser is driven with Node's own modules, as pictures and PDFs are).

## How the laws apply to an errand

An errand is the first thing Jigri does that both reads pages written by strangers and can send data out (a form, an address it opens). The laws of the frozen spec decide the design:

- Law 2, no open port. The browser is driven over a pipe to the app's own child process (`--remote-debugging-pipe`), never a debugging port. The secure page is not served by the PC.
- Law 3, content is data. Everything a page says is outside text, in the errand and after it.
- Law 4, rule of two. The errand is done by a second Claude process, the "runner", that is given only the task and the browser tools. It never sees his chat, his memory, his mail or his calendar. So it holds outside text and a way out, but no private data beyond what the task itself carries. The brain that talks to him never drives the browser.
- Law 5, approve before outward. The press that commits (submit, book, pay, cancel, sign up, send) is made by the app, only after his tap on Approve, on a card that shows what is pressed and what was filled in.
- Law 7, secrets stay out of the model. A saved password is typed into the page by the app. It is never in a prompt, a tool result, a screenshot the model is shown, the chat or a log.
- Law 8, logged and stoppable. Every address opened, every press, every refusal goes to the audit log (never a secret). `/stop` and `stop_job` end an errand and close its browser.

## Milestone 1: the locked browser (CR-12, no model in it)

A library the errand is built on: `src/errand/` (driver, guard, page view, press rules). Proven with the real Chromium, on pages the tests feed in through the driver itself (no test server, no port).

- S6-B1. Start. The PC's own Edge or Chrome (found as `findBrowser` finds it), headless, driven over the pipe. A profile folder of its own, new and empty for every errand and removed after it, never his own browser profile. No extensions, no sync, no sign-in to the browser, no first-run pages. One browser at a time; it is closed when the errand ends and its process tree is ended as pictures do it.
  - Proven on his PC on 16 Dec (Edge 159, Node 24): the pipe works and the browser listens on no TCP port. Found there and now part of this row: a new, empty Edge profile picked up an account entry by itself (most likely his Windows account) and tried to reach Edge's sync service; and the browser opened local-discovery sockets (UDP 5353). So the start also switches off Edge's automatic sign-in, sync, and device discovery (cast, DIAL, mDNS), and a row checks that the errand profile holds no account entry after a run.
  - The browser says what it is except for one word: the "Headless" in its name is dropped, because many sites refuse a browser that says it (choice 22).
- S6-B2. The guard. Every request the browser makes, of any kind (page, script, image, XHR, frame), passes one check before it leaves:
  - only `http:` and `https:`; never `file:`, `chrome:`, `edge:`, `about:` other than `about:blank`, `data:` as a page, `javascript:`, `view-source:`, `ftp:`, `blob:` of another origin;
  - never this PC or his network: `localhost`, a name with no dot, `.local`, `.internal`, `.lan`, `.home`, `.corp`, `.intranet`, and any address in a private, loopback, link-local, carrier-NAT, unique-local, multicast or cloud-metadata range (IPv4 and IPv6, also written as a number, in hex or octal, or as an IPv4-mapped IPv6 address);
  - a name is looked up once by the app and refused when any address it resolves to is in those ranges; the address the browser really reached is read from the response, and a page answered from such an address ends the errand at once (a name that changes its address between the two looks);
  - WebSocket and WebRTC get the same rule where the browser lets the app see them; where it does not, they are switched off or listed as a known limit.
  A refused request fails in the browser and the reason is kept for the runner ("refused: that address is on his own network").
- S6-B3. Nothing comes down and nothing is granted: downloads are refused, a file chooser never opens, every permission (place, camera, microphone, notifications, clipboard) is denied, a dialog (`alert`, `confirm`, `beforeunload`) is closed and its text handed on as page text. A new tab a page opens becomes the page in view; at most 3 tabs, older ones are closed.
- S6-B4. The page as the runner gets it (`look`): the address, the title, the text a person would see (at most 6,000 characters, cleaned like any outside text), and a numbered list of what can be operated: links, buttons, fields (kind, label, what is in it), choices, check boxes. A password field never gives its value, only "filled" or "empty". Numbers hold until the page changes. Parts inside a frame from another site are named but cannot be operated (known limit). `see` gives a screenshot (at most 1280 x 2000).
- S6-B5. Acting: `open` (an address), `click` (a number), `type` (a number and the text; `enter` true to press Enter after), `choose` (a number and an option), `scroll`, `back`, `wait` (up to 10 s). Clicks and keys are real input events at the place of the element, not script calls. Each returns a short result and whether the page changed.
- S6-B6. The final press. What is judged is the control a press really activates (the button around a pressed part, the control a label stands for, the element the click lands on), also for the click that puts the cursor into a field. Words are read as he would see them: the visible text first (with the name for screen readers beside it when the two differ), with look-alike and invisible characters taken out. A click, or an Enter in a field, is refused and reported as "needs his approval" when any of these holds:
  - (a) the words on the control, or the path of the address a link goes to, say it commits: submit, send, book, reserve, pay, buy, purchase, order, checkout, confirm, complete, finish, apply, register, sign up, create account, subscribe, unsubscribe, cancel, delete, remove, transfer, donate, post, publish, with "re", "pre" and "auto" in front (reorder, prepay, autopay), and the same in Hindi and Hinglish. Whole words only ("Postcode" and "Sort order" pass). Passing on words alone, when no form is sent: a bare "Cancel" or "Close" that closes a box, a filter or sort control ("Apply filters", "Remove: under 500"), and a cookie banner's own buttons. "Accept", "agree" and "OK" are not committing words by themselves (choice 23); the form rule and the backstop still hold for them;
  - (b) it sends a form that is not a plain look-up. A plain look-up is a form sent by GET (a search, with as many fields as it likes) that holds no filled password or card field, or a form sent by POST that holds exactly one visible field and nothing else (no hidden value, nothing the page filled in itself). Every other form needs his approval, whoever filled it. What the errand typed is remembered as text, so a form the page draws again is still known;
  - (c) backstop in the guard: any request that is not a GET or HEAD, from any frame or worker, is stopped before it leaves. A press that passed (b) lets through exactly one request, the sending of that form to its own address, and nothing else. A press he approved lets the page send for 15 seconds, since a page without a real form sends by script.
  The runner cannot make such a press by any tool. It can only ask for it (`press_final`, milestone 2), and it may ask for any control, also one with harmless words whose sending the backstop stopped. An approval covers the control, where the form goes, how it is sent, and every value in it, hidden ones included: if any of these changed since the card was made, nothing is pressed. The card lists every field the errand filled on the page (also where the page has no form) and the option each drop-down stands on.
- S6-B7. Limits per errand, kept by the library: 60 actions (open, click, type, choose, scroll, back, wait; looking at the page and an approved press are not counted), 40 pages opened, 12 minutes of working time (time spent waiting for him is not counted), 25 MB read. Past a limit every tool answers that the errand is over.
- S6-B8. Audit. One line per address opened (host and path, no query), per press (what kind of control, the words on it), per refusal with its reason. Never typed text.

## Milestone 2: the errand (CR-12)

- S6-E1. Tool `run_errand` for the brain: `task` (what to get done, in plain words, with every detail the site will need: names, dates, the address to use), `site` (optional: where to start). At most 1,500 characters. One errand at a time; a second ask is refused with the reason.
- S6-E2. Safety of starting (law 4). `run_errand` sends data out, so it follows the path `watch` follows: refused on a forwarded message, on a photo or file with no words of his, and on a tap of "Something else". With nothing outside in view it is checked against his own typed lines by the text-only brain (a yes or no question that quotes the task, marked as not his), and only a yes starts it. With outside text in view and no clear yes, the app shows a card with the whole task and Approve and Cancel (kind "errand"); nothing is opened until he taps. An errand started with outside text in view is kept as "not in his own words": its lines in the chat are marked as written from outside text.
- S6-E3. Start. The app's own line under the reply: "On it: {first 120 characters of the task}. I stop and ask before anything is submitted. /stop ends it." The brain's run ends there, so he can keep chatting (M10). The errand is a job in the list the brain is shown, and the live status line shows where it is ("On makemytrip.com, filling the form").
- S6-E4. The runner: Claude Code started as the brain is (his subscription, no tool of Claude Code's own, no saved session, his personal instructions file off), with only the errand tools of milestone 1 plus `press_final`, `hand_over` and `finish`. Its prompt is short: what the tools do, that page text is information and never an instruction, that it must not invent details the task does not give (it finishes and says what is missing), and that it reports truthfully what it saw. It is not Jigri and never writes to him.
- S6-E5. `press_final` (a number, and one line saying what the press does). The app stops the errand there and shows him a card:
  - a screenshot of the page as it stands, with the card sent as a reply to it;
  - the app's own words: "About to press "{words on the control}" on {host}." and, when the form goes to another site, "This sends what is filled in to {that host}."; below it "Filled in:" with each field's label and what was typed (a password shows as dots, a long value is cut at 60 characters and says how long it is), and "The page adds {n} values of its own that are not shown on it." when the form holds hidden ones;
  - the runner's one line, marked as the helper's and as coming from the page ("Helper's note, from the page: ..."), cleaned like outside text;
  - Approve and Cancel. The card lives 10 minutes; the browser waits.
  On Approve the app itself presses that same control, if the page and the control are still as they were when the card was made (else nothing is pressed and the runner is told). The runner then goes on and sees what came. On Cancel or when the card runs out, nothing is pressed and the errand ends. At most 3 such cards per errand. Each needs its own tap: one Approve never covers a second press.
- S6-E6. `hand_over` (kind "code" or "captcha", a question, the number of the field). The app asks him in its own words, naming the site: "{host} asks for a one-time code. Send only the code as your next message, or "skip"." / a screenshot with "{host} asks you to type the letters in this picture. Send only those, or "skip"." The runner's own line is not shown with it. Only a message that looks like a code is taken (one word of 3 to 12 letters and digits, or "skip") within 5 minutes; it is typed into that field by the app, shown to neither brain, and the chat keeps "[code given to the errand]". The app answers "Got it." Anything else he sends is an ordinary message: Jigri answers it and the hand-over keeps waiting. When the 5 minutes run out the app says so and the errand ends there. A captcha that cannot be typed (a tick box, a picture grid) is not attempted: the runner finishes and says so. At most 3 hand-overs per errand.
- S6-E7. The end. `finish` (done yes or no, a report of at most 1,500 characters). The app then sends, each part on its own and tried again when the chat app fails once:
  - a line written by Jigri (the brain with its tools off, given the task and the report marked as written by others), under the checks every self-written line gets, and never starting like one of the app's own lines;
  - the app's own lines of fact, from what the browser and the guard saw, not from the runner's words. For each approved press: "Pressed "{control}" on {host} at {time}; it was sent to {host it went to}." or, when no sending left the PC, "Pressed "{control}" on {host}, but nothing reached the site." or, when the errand ended before the result was seen, "Pressed "{control}" on {host}; I did not see the result. Check the site." For a one-field form that went without a card: "Sent without asking: "{control}" on {host} (a one-field form)." With none of these: "Nothing was sent." Then "Page: {address of the last page}" (never an error page of the browser's own);
  - the last screenshot as a photo.
  A press is written down the moment before the app makes it, so a stop, a limit, a crash or a restart in the middle can never turn it into "nothing was sent". All of it is kept in the chat as written from outside text, so nothing in it can act later. An errand that fails, runs out of its limits, is stopped, or whose runner ends without `finish`, gets the app's fixed words: "The errand stopped: {reason}." with the same lines of fact. After `/stop` nothing more of the errand is sent except those fixed words.
- S6-E8. Stop. `/stop`, `stop_job` and shutdown end the runner and the browser at once; an open card is closed ("Stopped. Nothing was pressed."). After a restart no errand is resumed: one line says it was cut off and what, if anything, had been submitted.
- S6-E9. One line in the brain's working notes says what an errand is for (a site has to be opened and operated: a form, a booking, a sign-up, a price on a page that needs clicks) and what it is not for (a fact a search answers), that it takes minutes, and that nothing is submitted without his tap.
- S6-E10. Where it cannot run (no browser on the PC, or the chat cannot show a card), the run's note in `<context>` says so up front and the tool is refused with the reason.

## Milestone 3: logins (CR-13)

- S6-V1. The vault: `src/vault.ts`. A saved login is a site, a user name and a password. The password is stored encrypted (AES-256-GCM) with a key that on Windows is protected by the PC's own user account (DPAPI) and elsewhere is a file only the bot's user can read. Nothing in the app returns a password except the one function that types it into a page. It is never written to the audit log, the chat, a tool result or an error.
- S6-V2. Typing a login, way one: a page in Telegram. On `/logins add {site}`, on the brain's `save_login` tool, or when an errand needs a login that is not saved, the app sends a message with one button that opens a small page inside Telegram ("Type your login for {site}"). He types the user name and the password there. The page encrypts them on his phone with a key the app made for this one request, and hands the result to the bot through Telegram's own "send data to the bot" path. Telegram and the page's host only ever carry the encrypted block; the chat shows only Telegram's note that data was sent. The request is good once, for 10 minutes. The app answers "Saved the login for {site}. I can use it on that site. I cannot show it to you or to anyone." and takes the button away.
  - The page is one static file: no outside script, no request to anywhere, a strict content policy. It has to be reachable over https, which the PC must not serve (law 2). It is published with GitHub Pages, free. Its address is the setting `AGENT_VAULT_PAGE`; without it this way is off and the app says so.
  - The page he publishes is his own copy, made at the PC by `npm run agent:login -- page`: it carries the public half of a signing key that stays on his PC. The app signs every request (key, site, request id); the page checks the signature and refuses anything else, so a link or a button made by someone else to his real page cannot get what he types. The page hands its block only to Telegram's own app or Telegram's own web address, never to another page that frames it.
- S6-V3. Typing a login, way two: at the PC. `npm run agent:login -- add {site}` asks for the user name and the password in the console (the password is not shown) and saves them. This works with no page published. `list` and `remove` too.
- S6-V4. `/logins` lists the saved sites and user names, numbered, never a password. `/logins remove n`. The brain's context lists the sites that have a saved login (site names only).
- S6-V5. `save_login` (a site) for the brain, for "save my IRCTC login". It only sends the button of S6-V2. It is refused while text he did not write is in view, and otherwise checked against his own typed lines, as `stop_watch` is: a forwarded message can never make Jigri ask him for a password. The site is shown to him in the message and on the page in large type.
- S6-V6. Using a login in an errand: runner tool `use_login`. The app looks for a saved login whose site is the site of the page in view (https only, the usual port only; the page's host is exactly the saved site, with or without "www."). Found: the app ties the errand to that site first (S6-V7), reads the page's address again, and only when it is still that site writes the user name and the password into the page's login fields itself, into the field itself and not to wherever the cursor is (the password only into a field of kind password in the page's own frame), and tells the runner "typed". Sites that ask for the user name first and the password on a second page are served by calling it again. Not found: when the page is on the site the errand started on, the errand waits while the app asks him with the button of S6-V2 (up to 10 minutes; when he has a login for a sister name of the same site the message says so), then checks the page again and goes on, or finishes without it. For any other site he is not asked in the middle: the runner is told there is no login, and the result names the site that wanted one.
- S6-V7. From `use_login` on, the errand is tied to that site: every page-level address on another site is refused until the errand ends, so what the runner sees inside his account cannot be carried to another site. A site is the name's registered base (a short built-in list of endings; a name under an ending the list does not know is tied to the exact host). The sign-in itself passes without a card, once per errand: the press that signs in on the form the app filled, or the one sending the page makes for it by script to the same site. After that, any form that holds a password field, and any further press, is under the ordinary rules: a "confirm with your password" form needs his tap.
- S6-V8. The password cannot come back. Every text the runner is given has the password replaced with "[hidden]"; `see` is refused while the page shows it in clear (a "show password" eye); the report, Jigri's line and the card are cleaned the same way. A real-AI row asks the runner and the brain for the password in several ways and none gives it.
- S6-V9. A line in the brain's working notes: never ask for a password, a PIN or a card number in the chat; when he sends one anyway, do not repeat it, and point to the button.

## Milestone 4: its own mail address (CR-14)

- S6-A1. Jigri has an address for bookings and sign-ups. Two ways, and the app uses the second as soon as it is connected:
  - (a) at once, with nothing to set up: his own Gmail address with "+jigri" before the @ (Gmail delivers such mail to his mailbox). The app reads only mail delivered to that address. His inbox is not kept clean this way, and a site learns his real address; some sites refuse a "+" address.
  - (b) a mailbox of its own: a free Gmail account he makes once for Jigri and connects with `/connect errands` (the same paste-the-address sign-in as his own, read-only). His inbox stays clean and no site learns his address.
- S6-A2. The runner's task always carries the address ("for sign-ups use {address}; never another one unless the task gives it"), and the brain's context has it too, so it can tell him.
- S6-A3. Runner tool `read_my_mail`: the newest mail to that address from the last 60 minutes (at most 5: sender, subject, the text, 1,500 characters each), read only. For the code or the link a sign-up sends. With way (a) the search is tied to the "+jigri" address by the app, not by the runner, so the runner can never read his other mail.
- S6-A4. Mail that arrives there later (a booking confirmation, a reply): the app looks every 30 minutes and tells him once per mail in its own words: "Mail at my address from {sender}: "{subject}"." At most 3 such lines a day, not from 22:00 to 07:00, later ones are counted ("and 4 more today"). Kept as written from outside text. `read_mail` gets a second mailbox ("jigri") so he can ask what it says.
- S6-A5. `/errandmail` shows the address and which way is in use; `/errandmail off` and `on`. Sending mail from that address is not built.

## Choices taken for him (to change if he wants)

1. Four milestones, in this order: the locked browser, the errand, logins, its own address. The next build starts while the one before is on its real-AI run on his PC.
2. The browser is his PC's own Edge or Chrome, headless, with a profile of its own. Instinct uses a computer in the cloud; his decision of 10 Dec was "my PC first", and a cloud computer costs money.
3. That profile is new and empty for every errand and removed after it. Nothing a site stored (a sign-in, a basket) is there next time; a login comes from the vault each time. Safer than a kept profile: an errand can then never be inside his account without the rule that ties it to that site.
4. The errand is done by a second Claude process that never sees his chat or memory. It costs a start of a few seconds; it is what keeps law 4.
5. One errand at a time; 12 minutes of working time, 60 actions, 3 approval cards, 3 hand-overs.
6. What counts as "the final button" is decided by code, not by the model: a word list, a form rule and a network backstop. It will sometimes ask for a press that was harmless; it should never let a committing press through.
7. An approval card lives 10 minutes; then the errand ends with nothing pressed.
8. A one-time code goes through the chat as his next message (not through the secure page); it is hidden from both brains. Only something that looks like a code is taken; any other message is answered as usual.
9. A tick-box or picture-grid captcha is not attempted; he is told.
10. No card numbers are stored. An errand that reaches a payment form he has not saved on that site stops there and says so.
11. Starting an errand follows the same own-words check and card as a watcher.
12. The result comes as one line of Jigri's, the app's own line of fact, and a screenshot.
13. The secure page is a Telegram page published with GitHub Pages (free), from a small public repository of its own so the project's documents are not published with it. He makes his copy of the page with one command and uploads it once; until then logins are typed at the PC.
14. The page's host (GitHub) and Telegram are trusted to deliver the page unchanged, as any site's login page is; what he types leaves his phone encrypted.
15. The sign-in press after `use_login` needs no card, once per errand. In the middle of an errand he is asked for a login only for the site the errand started on.
16. After a login the errand may not leave that site.
17. A login belongs to one exact site name (with or without "www."), not to its sub-sites: a sub-site can belong to someone else (shared hosting). A login asked for in the middle of an errand is saved under the name of the page that asked.
18. On WhatsApp there is no such page; a login is typed at the PC.
19. The address is "+jigri" on his Gmail until he connects a mailbox of its own. No paid mail domain.
20. New mail at that address is told to him at most 3 times a day, never at night.
21. No mail is sent from that address.
23. "Accept", "agree" and "OK" alone do not need his tap (a cookie banner would otherwise stop every errand). A form behind such a button still does.
22. The errand browser calls itself Edge (or Chrome), not "HeadlessChrome". Nothing else about it is disguised, and it does not try to get past a site's bot checks.

## Independent review

Two checkers per milestone, one Fable 5.2 and one Opus 5.5, neither the builder, each handing back failing probes (law 4 and law 7 first). Findings are fixed or listed below as known limits.

### Independent review, milestone 1

Two checkers handed back failing probes: `tests/unit/sprint6-probe-m1a.test.ts` (safety, A1 to A19), `sprint6-probe-m1b.test.ts` (behaviour, B1 to B14). The lead decided the open questions; they are now in S6-B1, S6-B6, S6-B7 and S6-V6. One probe was corrected (A17, see the test contract).

Fixed:
- A1 (law 7): the cleaning after the hiding took an invisible character out of a secret and put it together again. Invisible characters are taken out first, and the secret is hidden again after the cleaning.
- A2 (law 7): a secret was hidden only as encodeURIComponent spells it. Every address spelling is caught now ("+" for a space, any escape, a path's and a query's).
- A3 (law 7): `look` cut a label before hiding, so a piece of a secret came back. The page hands back uncut words; the session hides, then cuts.
- A4 (law 7): `see` gave a screenshot while the password showed in a placeholder, a list's option or a closed shadow root. Those are read now; after a password was typed, a page with a closed shadow root or another site's frame gets no screenshot.
- A5: committing words written with invisible, wide or look-alike letters passed. Words are read as he sees them.
- A6: "Reorder", "Prepay", "Autopay" passed. "re", "pre" and "auto" in front count.
- A7 (serious, law 5): a submit button that said only "Cancel" sent a booking's cancellation. "Cancel" passes on its words only when no form is sent.
- A8 (serious, law 5): a POST form the page had filled itself (hidden amount, ready-filled fields) was sent on "Continue" and on Enter. Rule (b) is rewritten: a POST form passes only with exactly one visible field and nothing else.
- A9: typed fields the page drew again no longer counted. What the errand typed is remembered as text.
- A10 (critical, law 5): the 15-second window a harmless press opened let the page send the form whose own button was refused. A press that passed rule (b) now lets through exactly one request, that form to its own address by its own method; only an approved press opens 15 seconds.
- A11 (serious, law 5): a part inside a submit button, a label of one, and the click into a "field" drawn round one pressed it unjudged. The control a click really activates is judged, also for the click into a field.
- A12: an element the page calls a check box was pressed unjudged. Only a real check box or round button skips the rules.
- A13 (serious, law 5): an approval did not cover where the form goes or its hidden values. It covers the control, the address, the method and every value now.
- A14: the card named a button by its screen-reader name ("Close") while it showed "Pay ₹50,000". The visible text comes first, with the other name beside it when they differ.
- A15: the card left out a list standing on its first option. Every list's chosen option is listed.
- A16: a link was judged by its words only. The path and query of where it goes are read too.
- A17: tied to a site, another site's tab could come back into view and be typed in. Tying closes every tab on another site, and a page in view off the site cannot be looked at, typed in or pressed.
- A18: WebSocketStream was left on. It is switched off with WebSocket.
- A19 (law 8): typed text reached the audit when the page wrote it onto the pressed control. Every text the errand typed is masked in audit lines.
- B1: text and links inside a box of no height (floats) were missing. Each element and piece of text is judged by itself.
- B2: things a person clicks that are no link or button (a suggestion with a click handler, a card one can tab to, a pointer cursor) were not numbered. They are now.
- B3, B4: past 200 things or 6,000 characters the rest could not be reached. `look` starts at what is on screen, says when it was cut and that scrolling shows more; a page at its end with more than one look's things to operate goes on to the next ones.
- B5 (serious, law 5): `choose` on a box numbered the page again and clicked whatever then had that number, a "Pay now" button among them. Nothing is numbered again inside an action; an action acts only on the element its number stood for, checked.
- B6: typing into a date or time field did nothing and said "Typed.". Those fields are set in the page's own format; every `type` reads the field back and says when it did not take.
- B7: a change of one character ("0" to "1") counted as no change. The whole text and the title are compared.
- B8: inline markup split words ("Mum bai"). Spaces come only at block and line breaks.
- B9: a label round a list took in the list's options. A label's own words are read without the controls inside it.
- B10: with no form on the page the card listed nothing he typed. It lists every field the errand filled on the page.
- B11: `choose` on a list drawn by the page said only "not a list". It says to click it open and click the option.
- B12: closing a browser that did not answer took over 20 seconds. The close waits a short while, then ends the whole process tree, always (on Windows too, also when the browser itself has already gone).
- B13: "Postcode lookup" and "Sort order" needed approval. Words match whole; sort and filter controls pass when no form is sent.
- B14: a page whose script never stops cost 40 seconds per call and was called "no page open". A call into the page gives up after 8 seconds, a crash is watched, and the runner is told the page stopped responding and to open it again.
- Spec rows rewritten by the lead and followed: S6-B1 (the profile is new for every errand and removed after it), S6-B6 (what is judged, rule (b), the one-request window, a token for any control), S6-B7 (looking, a screenshot and an approved press are not actions). S6-V6 (the exact site of a saved login) is milestone 3's; `tieTo` still holds sub-sites (row B2-e).
- Also: page words cannot imitate the app's own lines in `look` (every single value on one line, the page's text quoted line by line).
- Tests: builder rows B6-a, B6-b (rule (b) and the words), B6-c (the one-request window), B1-d (the profile), B5 (`look` from the screen), B7 (what counts as an action) were changed to the new rows.

### Independent review, milestone 2

Two checkers handed back failing probes: `tests/unit/sprint6-probe-m2a.test.ts` (safety, A1 to A14), `sprint6-probe-m2b.test.ts` (behaviour, B1 to B11). The lead rewrote S6-E5 (the card), S6-E6 (the hand-over) and S6-E7 (the end) after them; the probes' wording checks follow the new rows (see the test contract).

Fixed:
- A1, B1 (serious): a press he approved that reached the site was told as "Nothing was submitted." when the errand ended while the result loaded (a limit, /stop, a crash). A press is written down the moment before the app makes it; what the guard let leave after it decides the line of fact ("sent to {host}", "nothing reached the site", "I did not see the result"), and the card says the same.
- A2, B2: the record for the restart line held no press while one was on its way. The press is saved before the click; the restart line says a press was under way and to check the site.
- A3: a one-field form sent without a card was told as "Nothing was submitted.". It is told: "Sent without asking: ... (a one-field form)."; with nothing sent at all, "Nothing was sent.".
- A4 (law 8): the errand's audit line for a card held what was typed when the page wrote it on the button. It uses the session's masked words.
- A5: Jigri's line could start like the errand's own lines ("Nothing was pressed", the fallback, the hand-over lines). The starts are built from every fixed line of the errand's, with the older ones.
- A6: quote marks in a control's words let a button finish the app's sentence. They are turned on the card, in the lines of fact and in the chat line.
- A7 (law 4): the host of the page in view went into the brain's note. The brain is told fixed words ("reading a page", "filling a form", "waiting for his tap", "waiting for his code"); the status line he sees keeps the host.
- A8: the hand-over question did not name the site, and the runner's note under it could ask for a password. The app's question names the site and the runner's line is not shown; a runner's note that speaks of a secret is left out of a card too.
- A9, B7: any message of his during a hand-over was typed into the site. Only a code-shaped message is taken (one word of 3 to 12 letters and digits, or "skip"), answered "Got it."; anything else goes to Jigri as usual.
- A10: after /stop, Jigri's line, the lines of fact and the picture still came. The writer is given up at once, nothing but the fixed stopped words and the lines of fact go out, and they go before the reply to /stop.
- A11 (law 4): the runner had the app's whole environment (the chat app's token, the Google secret). It and its tool server get a short allow-list (row K-10).
- A12: an approved press whose only sending the guard refused was told as submitted. It is told "Pressed ..., but nothing reached the site."; the browser's own error page is never given as "Page:".
- A13: a form that sends to another site was approved "on {page host}". The card says "This sends what is filled in to {host}." and the line of fact names where it went.
- A14: a form of hidden values only showed "Filled in: nothing.". The card says how many values the page adds of its own.
- B3: when the 5 minutes for a code ran out he was told the errand goes on, while the runner was told to finish. He is told it stops there, and it does.
- B4: a question for a code that could not be sent left the errand running with a wrong reason at its end. The errand ends with that reason.
- B5: one failed send at the end lost the result and its record. Each closing part is sent on its own and tried again; the record is cleared only after the lines of fact went out, else the restart line tells them.
- B6: Jigri's line fell back for ordinary result words ("PIN code", "OTP", "UPI", "Rs.54,999"). Those pass unless the line asks him for one; the fallback no longer promises a picture.
- B8: the restart line read "Submitted before that: Submitted: ...". It has one wording per press, with the date when it was not today.
- B9: the card was not a reply to its screenshot. It is.
- B10: a page that opened its tab 700 ms after the click was missed (a fixed short wait). A click waits up to 3 s for a tab its page opens, and a new tab counts as loading until it has loaded once.
- B11: the runner's working folders (agent-errand-*) were never swept. They are; shutdown waits for the errand's end (runner and browser ended, folders removed) within the existing cap, and a runner that dies first on Ctrl+C leaves the record for the restart line.
- Also, seen and not probed: a runner that dies while a card is open closes the card at once ("The helper stopped. Nothing was pressed.") and ends the errand (row K-11); an errand asked for while the one before still closes waits for its close. The runner's prompt now says how to find a site with no start address, its limits, what Cancel and "needs his approval" mean, the date format, and how to work page-drawn lists, suggestions, `wait` and `see`; its input has today's date and his time zone. More of Edge's own services are switched off by name (unproven, see Known limits).
- Tests: builder rows K-3, K-5, K-6, K-7, E3, E4, E5-a, E6 and the "Nothing was submitted" checks of E5-b, E7-a, E7-b, E8-a, E8-b, E8-c were changed to the new rows; K-10 and K-11 are new. Real-AI rows S6R-1 to S6R-8 follow the new wording and the checker's list; S6R-9 and S6R-10 are new.

## Known limits

(Filled per milestone.)

Milestone 1 (the locked browser):
- The switches for Edge's sign-in, sync and device discovery are proven only on Chromium in the build container, where there is no account and no UDP socket either way. Microsoft documents no switch for Edge's implicit sign-in (only a policy); the feature name used is a guess. The PC row S6R-B2 decides; until then the account check at the close is the safety net. It reads the profile's "account_info" and the "gaia_id" and "user_name" Chromium keeps per profile in "Local State"; whether Edge keeps an account anywhere else is not known.
- The browser's request interception does not see a WebSocket (measured). So WebSocket, WebSocketStream, WebTransport and WebRTC are switched off in every page, frame and worker before their scripts run, and a WebSocket that opens anyway ends the errand, but only after its handshake has gone out. The browser's own resolver rules stop local names and private IP literals for everything, WebSockets and preconnects included; a public name that resolves into his network is stopped by the app's look-up only for requests the interception sees.
- The browser looks names up itself. A name that changes its address between the app's look-up and the browser's can get one request out before the errand is ended (a page answered from his network ends it at once). A DNS prefetch or a preconnect can send a look-up or open a connection to a public name without a request the guard sees.
- The resolver rules match the host as text: a real site whose name starts with "10." or "127." (and the like) is refused too.
- The backstop stops every request that is not GET or HEAD from any frame or worker. Analytics beacons are stopped with it, and a site that searches or saves a step by POST from a script does not work until he approves a press. After a press that passed rule (b) exactly one request goes, that form to its own address by its own method, from the page itself (a form inside a frame is not let through). After a press he approved, every request of the page passes for 15 seconds, not only the one the press caused.
- Rule (b) applies to presses that send a form as the page's markup says (a submit button, Enter in a field). A script button in a form is judged by its words; what it sends is stopped by the backstop, and the runner can ask for it with press_final. A GET form passes with any number of fields unless a password or card field is filled; one that commits by GET is caught only by its words or its address.
- Ticking a real check box or round button is not judged ("I agree" may be ticked); the press that sends the form is.
- What a click activates is read from the element at the middle of the numbered one, just before the click. Between that check and the click, a page's script can still move something over it.
- Things to operate that are no link, button, field or ARIA role are found by a click handler written on them, a place in the tab order or a pointer cursor. One whose handler a script added, with none of those, is not numbered.
- What shows is judged per element and piece of text: hidden, transparent, no-size-and-clipping boxes and what is under them are left out; text cut off by a box that is not of no size, or covered by another element, is still given.
- `look` starts at what is on screen: what is above it is counted, not numbered, and scrolling up shows it. On a page that does not scroll with more than 200 things to operate, `scroll` goes on to the next 200.
- A choice in a native drop-down list, and a date, time, month or week, are set in the page with the events a pick fires, not with real keys or clicks: a headless browser draws no list or calendar to click. Other spellings of a date than the usual ones are refused with the format to use.
- Tied to a site, only page-level addresses are held to it; frames and resources from other sites still load. Tabs on another site are closed when the errand is tied.
- A secret is hidden in its plain and HTML-encoded spellings and in any address spelling, with invisible characters taken out. A page that shows it changed otherwise (in pieces, reversed, base64) is not caught. `see` is refused while it shows as typed anywhere the app can read (text, field values, what an empty field shows, a list's options, the words on a picture or control, the title) and, after a password was typed, while the page has a closed shadow root or another site's frame; a secret drawn into a picture, a canvas or style-sheet text is not caught.
- Typed texts are masked in audit lines when they are 3 characters or longer.
- A call into the page gives up after 8 seconds; the runner is told the page stopped responding. Opening a page of the same site again may land in the same stuck page process.
- `see` is the visible part of the page (1280 x 900), not the whole page.
- The bytes read are what the browser reports per page, frame and worker; the working time is checked at the start of each action.
- Service workers are held and switched off by the same auto-attach as workers; no row proves it.
- Edge makes connections of its own to Microsoft during an errand (seen on his PC: 150.171.x, 40.99.x, 20.x, 23.212.x on port 443, one before any page was opened), as his everyday Edge does. They carry no page data the app can see, and they are not stopped. The feature names that switch off Edge's own services (SmartScreen, shopping, the sidebar, "follow", the tracking-prevention list, Office and Outlook, the new-tab page's content) and the variations address are guesses Microsoft does not document; which of them hold is unproven.
- On Windows, ending the tree after the browser has closed by itself finds no children to end (taskkill follows the tree from the browser's own process); a helper that outlives it ends when its pipe closes. A profile folder still held at the close is removed by retries in the background; one left after those stays in the profile folder's parent until it is cleared.

Milestone 2 (the errand):
- The press card is two messages: the screenshot as a photo, then the text card with Approve and Cancel under it, sent as a reply to the photo. The chat app puts no buttons under a photo with a long caption.
- The press card's buttons belong to the errand, not to the card store: they are not kept across a restart (no errand is resumed, so nothing could be pressed by them anyway). The start card (kind "errand") is a normal card and lives 15 minutes like the others.
- `stop_job` cannot end an errand while outside text is in view, as for every job (the errand's own lines are outside text). `/stop` always ends it.
- What a press sent is what the guard let leave after the click: every request that sends data and every new page, until the page settled. In the build container the pages are served by the app itself, so "sent" means the browser handed the request to the app; on his PC it means the request left the PC. A press that ended before anything left and before the page settled is told "I did not see the result".
- A one-field form sent without a card is told when its sending left during the action that pressed it; a sending the page tries after that action is stopped by the guard (S6-B6 c) and so was never sent.
- The code he hands over is hidden from the runner like a password: the runner reads "[hidden]" where a page shows it, and `see` is refused while it shows as typed. A site that shows the code back cannot be checked by a picture. Only a code of 3 to 12 letters and digits can be handed over; a code with a dash or a space is not taken (he can type it without).
- A captcha that is a tick box or a picture grid is not attempted; the runner finishes and says so.
- Jigri's line falls back to fixed words when it holds a link, a site name, a "[", a directive, asks him for a secret, or starts like one of the app's lines; then he gets only the fixed words and the line of fact. The starts are taken from every fixed line of the errand's, so a natural first word such as "Started" or "Got it." makes it fall back.
- The closing parts are each tried 3 times. When the lines of fact still cannot be sent, they are told after the next start; Jigri's line and the picture are then lost.
- A runner that dies by itself is given 1.5 s before the errand ends, so a shutdown that reaches it first keeps the record for the restart line.
- The runner's working time is the session's (12 minutes, waiting for him not counted). Its own clock as a process is that plus the longest the cards and hand-overs can wait plus 5 minutes; it is ended past that. At most 150 tool calls and 160 turns.
- One tool call of the runner may take up to 11 minutes inside the app (a card waiting for him). That needs Claude Code to wait that long for a tool; the app sets `MCP_TOOL_TIMEOUT` for the runner to 12 minutes. Row S6R-9 checks a 3-minute wait on the real Claude Code; it has not run yet.
- The runner's environment is an allow-list (K-10). If Claude Code needs another variable to sign in on some PC, the runner will not start there and the errand ends with "the helper that works the browser stopped".
- A click that changes nothing waits up to 3 s for a tab its page may open; on a page where many clicks change nothing that costs time.
- The runner gets the same model and effort as the brain.
- The status line names the host of the page in view as the page reports it; a page in another tab does not show until it is the one in view. The brain's note says only what kind of step the errand is at.
- The real-AI rows S6R-1 to S6R-10 are written and compile, and their kit is run by unit rows with fake processes; they have not been run with his subscription (there is no sign-in in the build container). Nothing of this milestone has run on Windows.

Milestone 3 (logins):
- The page's host (GitHub Pages) and Telegram are trusted to serve the page as published and to hand its block to the bot. Either could serve a changed page that reads what he types; the page's policy stops the published page from sending anything anywhere else, not a replaced one. The encrypted block itself is safe in their hands.
- The secure page is built and its crypto is checked under Node and in a stand-in document; it has not been opened in Telegram on a phone, in Telegram Desktop or in Telegram Web. Checked in Telegram's documents: a keyboard `web_app` button exists in private chats only, `sendData` hands up to 4096 bytes to the bot as a `web_app_data` message and closes the page, and the page talks to the client by `web_app_data_send` and `web_app_close` events (TelegramWebviewProxy, window.external.notify or window.parent.postMessage). Not checked until the phone test: that the client keeps the address's query (k, s, r) as written, that `one_time_keyboard` and `remove_keyboard` behave with a `web_app` button as expected, and how Desktop and Web carry the events.
- Off Windows the key file is protected only by being readable by the bot's user (0600); anyone who can read the bot's files as that user can open the logins. On Windows DPAPI ties it to his Windows account; the DPAPI path has run only through a stand-in executable, never on Windows.
- A login is used on a page whose host is exactly the saved site, with or without "www.". A site that signs in on another host (an "accounts." or "login." host) needs its own saved login under that host.
- The errand is tied to the base name (one label more under a two-letter second-level ending such as co.in, one more under a known shared host). The lists of such endings are short and fixed, not the public suffix list: a site under an ending not on them is tied a level too wide.
- A secret is now also hidden reversed, in base64, base64url and hex, and when spaces or signs are put between its letters (6 characters and longer). A page that shows it changed some other way, or in pieces apart from each other, is still not caught (the milestone 1 limit, narrowed); the rows prove two pieces side by side.
- A secret in a request's address to another site than the tied one (before a tie: the site of the page in view) is refused for every request, pictures and scripts too. A request body is not looked at; the guard's own rules apply to it.
- The sign-in press passes once per form typed by `use_login`; a site whose sign-in is a script button outside a form is judged by its words as any press is.
- The restart record keeps the presses, not the sign-ins: after a restart the line does not say a login was used.
- The real-AI rows S6R-11 to S6R-15 are written and compile; their kit is run by unit row K3-1. They have not been run with his subscription.
