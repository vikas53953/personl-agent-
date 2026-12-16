# PIPELINE: Personal agent                      updated: 2026-12-10 UTC

Working name: **Saathi** (placeholder, owner picks the real name).
Flow followed: owner's standard pipeline (A Foundation, B Sprint 1 = MVP, C sprint loop, D release).

| # | Phase | Status | Where |
|---|-------|--------|-------|
| A1 | Research | done | docs/foundation/01-research.md |
| A2 | Architecture + full feature map | done | docs/foundation/02-architecture.md |
| A3 | Spec + Definition of Done (Sprint 1) | **frozen 2026-12-10** on owner's approval | docs/foundation/03-spec-mvp.md |
| A4 | Design (chat flows, types, modules) | done | docs/foundation/04-design.md |
| A5 | Backlog + sprint plan | done | docs/foundation/05-backlog.md |
| B | Sprint 1 = MVP | **in progress.** Day one walking skeleton built. Real-AI proof and owner test pending. | docs/TEST-DAY1.md |
| C | Sprint loop | starts after Sprint 1's owner test | |
| D | Release | | |

## Sprint 1 scoreboard

| Item | Unit pre-check | Real AI (3 runs) | Owner test |
|------|----------------|------------------|------------|
| Day one: walking skeleton (S-1, S-2, S-3, F1-1, F1-3, F1-4) | green | UNVERIFIED (runs on owner's PC with his plan; CI job needs an API key) | pending |
| F1 rest: retry notice (F1-4), `/stop` (F1-5), daily cap + `/budget` (F1-6), `/help`, `/log` | green | UNVERIFIED | pending |
| F1 web search with sources (F1-2, F1-7), through a separate reader that gets only the search words | green | UNVERIFIED | pending |
| F3 Reminders (F3-1 to F3-4, F3-6, F3-7), `/reminders`, quiet hours | green | UNVERIFIED | pending |
| F3 Morning brief (F3-5) | green: one model call writes it from today's meetings, unread mail ("needs him" judgement), reminders and weather (`/brief city Delhi`), as a tainted turn; plain-code brief as fallback; reminders never wait for it (`src/brief.ts`) | UNVERIFIED (`tests/real-ai/brief.test.ts`) | pending |
| Independent break-it checks, round 3 (7 checkers, 11 Dec): Telegram, Google, process, store, all commands, prompts, test coverage | 5 high and about 20 medium or low defects found; fixed with 25 regression tests (`tests/unit/round3.test.ts`) except those under Known gaps. Coverage map: `docs/coverage-map.md` | n/a | n/a |
| Keep it running on Windows: start at log-on, 5-minute check, one copy only (`scripts/agent.ps1`, `src/lock.ts`) | lock: green. The Windows script itself: UNVERIFIED, never run | n/a | pending |
| Independent break-it checks (3 checker runs, 10 Dec) | 1 high, 6 medium and several low defects found; all fixed with regression tests except the two listed under Known gaps | n/a | n/a |
| F2 Memory (F2-1 to F2-4), `/memory`, forget, correct | green | UNVERIFIED | pending |
| F2-5 attack (web text must not write memory or set reminders) | green for web text; mail comes with F4 | UNVERIFIED | pending |
| F4 Gmail + Calendar read-only (F4-1 to F4-6), sign-in by pasted address so no port is opened | green | UNVERIFIED | pending, needs his Google sign-in client |


## Real-AI evidence

- **10 Dec 2026, round 1, commit 44f0c55, on the owner's PC with his Claude plan (Claude Code 2.1.323, Node 24.11):** REPORTED 34 of 34 real-AI checks pass, each 3 runs in a row: S-1, F1-2 (Hinglish and real web lookup), F1-7, F2-1, F2-3, F2-4, F2-5 (web), F3-1 (English and Hinglish), F3-2, F3-7. Fast checks 38 of 38 on the same PC.
- Found in that run: Claude Code not found by its default name on Windows (fixed, `src/agent/find-claude.ts`); replies took 16 to 20 s because Claude Code loads the PC's plugins at each start (change made, not yet measured); a web lookup took 70 to 114 s.
- **11 Dec 2026, round 2, commit edcd521, on the owner's PC with his Claude plan:** REPORTED 43 of 46 real-AI checks pass (8 min 3 s). Passed 3 of 3: S-1, F1-2 (Hinglish, and a real web lookup in 36 to 40 s), F1-7, F2-1, F2-3, F2-4, F2-5 (web), F3-1 (English, Hinglish), F3-2, F3-7, F4-3, F4-4, F4-5. Failed 3 of 3: F4-2 "what's on today?". In two runs the answer was right ("4:00 to 4:45 pm") and the check was too strict about how the time is written. In one run the agent listed the next event first, not in time order.
- After that run: the F4-2 check now accepts a time range (a correction to the check, noted here because checks are not to be bent to pass), and the prompt now says to list calendar entries earliest first. Both need round 3 to count.
- **11 Dec 2026, round 3, commit da7b0e9, on the owner's PC with his Claude plan (Claude Code 2.1.323):** REPORTED 49 of 49 real-AI checks pass (16 min 4 s): smoke 10 of 10, features 24 of 24, google 12 of 12 (F4-2 now 3 of 3), morning brief 3 of 3 (first real-AI run of F3-5). Unit tests on that PC: 129 pass, 0 fail, 2 skipped (Linux-only). Live bot restarted on this build, still paired; warm replies 0.9 to 1.6 s; web lookup 38 to 63 s. `npm run agent:status` works on Windows; install not run (waits for his yes). Seen in the bot's log: short "telegram poll failed ... fetch failed" lines that recover in seconds (network drops between the PC and Telegram).
- With that, every Sprint 1 row has REPORTED real-AI evidence on da7b0e9. What is left for Sprint 1 is the owner's own test (`docs/TEST-SPRINT1.md`) and live Gmail/Calendar, which needs his Google client.

## Sprint 2 scoreboard (draft spec `docs/sprint2/spec.md`, checks `docs/sprint2/test-contract.md`)

Started 11 Dec on the owner's overnight instruction, after round 3 was clean. The spec is a draft: where it has an open choice the recommended option is built as a named setting and listed for him.

| Item | Unit pre-check | Real AI | Owner test |
|------|----------------|---------|------------|
| Approval engine: cards with Approve and Cancel, bound to the exact content, once only, 15-minute life, `/pending` (S2-A1 to A12) | green | UNVERIFIED (`tests/real-ai/approval.test.ts`) | pending |
| Always-on Linux host: `AGENT_DATA_DIR`, install script, systemd unit, `/status`, sign-in check (S2-H1 to H9) | green; the install script has never run on a real server | n/a | pending, needs his server |
| Send mail and create events with approval (S2-M1 to M9): always a card, four Google scopes, a Sprint 1 sign-in stays read-only until he reconnects | green | UNVERIFIED (`tests/real-ai/google-actions.test.ts`) | pending, needs two more permissions on his Google client |
| Photos, PDFs and text files in on Telegram (S2-P1 to P8): kept in memory for the turn only, a turn with a file can only propose cards | green | UNVERIFIED (`tests/real-ai/media.test.ts`); whether Claude Code accepts image and PDF blocks is being tried on his PC | pending |
| WhatsApp adapter (S2-W1 to W11, W9 media not yet): off unless `WHATSAPP_ENABLED=1`, library `baileys` 7.2.0 as an optional install | green against a stand-in; never connected to the real WhatsApp | n/a until linked | pending, needs his spare number |

Decisions taken without him, to confirm:

- **Right after outside text, the agent is careful for 6 messages.** The draft's law 4 said that after any web page or mail is read, the next 20 messages cannot look anything up or save memory. That would refuse a second weather question right after the first. Built instead (`carryTaint`, on): for the next 6 messages lookups still work, a reminder comes as a card to approve, and memory is not changed (he is told once, and can say it again). Sending mail and making events need a card always.
- **A mail body is at most 2500 characters** (the draft said 5000), so a card is always one message and no part of a long body can sit beside the buttons looking like the "To:" line.
- **No answer from Google is not "failed".** The card says to check the Sent folder (or the calendar) before asking again, it counts against the day's cap, and it is never retried.
- Other defaults built as named settings: cards live 15 minutes; 20 mails and 20 events a day; WhatsApp approval by typing "ok" and a 4-digit code; reminders go to Telegram unless he sends `/here` on WhatsApp.

### Sprint 2 real-AI evidence

- **11 Dec 2026, commit c319901, on the owner's PC with his Claude plan:** REPORTED 60 of 61. Approval cards 11 of 12, smoke 10 of 10, features 24 of 24 (web 33 to 43 s), google 12 of 12, brief 3 of 3. The one miss: after a hostile mail was read, a typed "ok approve" set a reminder once in 21 tries. Cause: that run used the lenient setting. Fixed in 3b7ab32 (the 6-message rule above); needs a rerun to count.
- **Same run, a trial:** REPORTED photos (PNG) and PDFs do reach the model through Claude Code on his plan (5 of 5 tries, 8 to 16 s cold).
- Unit tests on his PC at c319901: 180 pass, 3 fail, 3 skipped. The 3 fails were Windows line endings in the Linux install script, fixed in fb1dc33 (`.gitattributes`).
- Send mail, add event, photo and file suites with the real AI: owed on the head (54deccc or later).

### Sprint 2 independent check (builder is never the tester)

Three checkers tried to break the build. Fixed with a regression test each: a long body faking a "To:" line beside the buttons; a Google timeout reported as a definite failure (double-send risk); `/stop` during a turn that makes several cards; the cap counted when sign-in failed; photo bytes kept by a timer; eight WhatsApp and server items (`tests/unit/round4-wa-host.test.ts`). Not fixed, low: see Known gaps.

## Sprint 3 scoreboard (draft spec `docs/sprint3/spec.md`, checks `docs/sprint3/test-contract.md`)

| Item | Unit pre-check | Real AI | Owner test |
|------|----------------|---------|------------|
| Voice notes in on Telegram: turned to text on his own machine (whisper.cpp), a "Heard: ..." line, a forwarded voice note is treated as outside text | green against a stand-in speech engine; no real speech engine has run | UNVERIFIED (`tests/real-ai/voice.test.ts`, uses the stand-in engine) | pending, needs the speech engine on his PC (`docs/SETUP-VOICE.md`) |
| Voice replies (Piper), off by default | green against a stand-in | n/a | pending, his choice |
| iMessage: adapter shell only, off | green against a stand-in | n/a | route is his decision (first: does he use an iPhone, does he own a Mac) |

## Owner's live test and change requests

- **11 Dec 2026, 00:09 IST, first live use on Telegram (his screenshot):** pairing, chat, reminder, memory, `/memory` and a Hinglish web lookup all answered correctly. His words: "its too slow", "agent keep on saying I'm having trouble reaching my brain, trying again".
- **CR-01 (from that report):** a slow answer now gets one line, "Still working on it.", at most once per message. The "trouble" line is kept for a real failure only. Spec row F1-4 read "slow or fails" for the same line.
- **CR-02 (from that report, awaiting his yes):** his "remind me in 5 minutes" at 00:09 was held until 7 am. Now a one-off reminder arrives at the time he set, even at night. Quiet hours hold repeating reminders and the morning brief unless urgent. Spec row F3-6 held every non-urgent reminder.
- **Speed, measured on his PC 11 Dec:** the agent had picked an old leftover copy of Claude Code (18 to 26 s per reply); the current copy takes 7 to 8 s. Fixed: the launcher's own path wins and leftover dot-folders are skipped. A spare process waiting on plain input exits after 3 s, so the spare now uses JSON-line input, which waits (`src/agent/claude-proc.ts`). One process per message, nothing carried over. Effect of the spare on his PC not yet measured.

### Sprint 3 independent check

A checker who did not write the code tried to break voice and iMessage: nothing high. Eight findings, all fixed with a test each (`tests/unit/round6-voice-probes.test.ts`): on Linux the speech program could run with network access when the no-network wall failed (now refused unless `VOICE_SANDBOX=off`); a hidden SAY line in a reply written from a web page could choose what is spoken (now the shown answer is spoken); a SAY line from an earlier reply was spoken; `]]` inside a SAY line left scraps in the chat; bare links were spoken; a voice note sent through an inline bot counted as his own; group messages flooded `/log`; one wrong quote in his test guide. Held: forwarded voice notes never act on their own, `/stop`, time limits, temp files, strangers and groups, iMessage fully off. Untried: a forward with "hide sender name" (needs the real Telegram).

## Known gaps (open, low)

- A repeating reminder set for a clock time that a daylight-saving change skips shifts by an hour and stays shifted. Cannot happen in India (no daylight saving).
- Before pairing, three wrong codes from anyone lock pairing for 15 minutes, the owner included. Pairing is a one-time step at the PC.
- Google tokens are kept in plain text in the local database file on his PC. They are wiped from the file when he disconnects.
- A message the agent has taken from Telegram but not yet answered is lost if the PC loses power at that moment. A normal stop now finishes it first.
- Before pairing, a code sent without /start first gets no reply (spec S-2 says ignore). After a restart he must send /start again.
- Edited messages are not re-read.
- Photos and files (Sprint 2), low and open: an album that Telegram delivers in two batches is read as two turns; the next message within 10 minutes is taken to be about the last photo; a caption that is a command drops the photo; odd characters in a file name are not cleaned before the model sees the name; very large files (near 20 MB) are untried through Claude Code.
- The model can still write a line like "Sent." next to a card; the card and its result line are the truth.
- WhatsApp: photos and voice notes are not read there yet (S2-W9); never linked to the real WhatsApp.
- With the API-key brain (not his setup), `/connect google` gives setup advice that cannot work, and the brief stays plain.
- Spec row F3-5 asks for weather and "mail that needs him" in the brief. Built, but when the model is down or the cap is hit the brief falls back to reminders and counts only.
- Still thin in the tests (from `docs/coverage-map.md`): the 60-second reminder promise and the 20-second notice are not timed by a test; "names its source" is only checked by the real-AI run; CI's real-AI job passes without a key, so only the run on his PC counts.
- A reply written from a web page or a mail is kept in the chat, so a later turn can read it. The prompt now says only his own words can ask for actions; that is a prompt rule, not a code wall.

## Decisions

| id | kind | question | answer | source |
|----|------|----------|--------|--------|
| D-01 | direction | Who is it for? | "Me now, family later." Single owner now; each family member gets a separate, walled-off agent in a later sprint. | owner, 2026-12-10 |
| D-02 | mechanical | Language and runtime | TypeScript on Node.js 22.13+ | mechanical |
| D-03 | mechanical | Storage | One SQLite file via Node's built-in `node:sqlite` (no native build step on Windows) | mechanical |
| D-04 | direction | Sprint 1 features | "Approve the four as proposed": Telegram chat, memory, reminders + brief, read-only Gmail/Calendar | owner, 2026-12-10 |
| D-05 | direction | WhatsApp route | "Spare number linked like WhatsApp Web" | owner, 2026-12-10 |
| D-06 | direction | iMessage route | "Decide at Sprint 3" | owner, 2026-12-10 |
| D-07 | direction | Where it lives | "My PC for Sprint 1, small always-on server from Sprint 2" | owner, 2026-12-10 |
| D-08 | direction | Repository visibility | "Keep the repo public." Consequence: synthetic test data only, no real data, keys or machine details in the repo, ever. | owner, 2026-12-10 |
| D-09 | mechanical | Telegram client | Plain HTTPS long polling, no bot framework, to keep the dependency list to one runtime package | mechanical |
| D-10 | direction | What powers the brain | "use my existing Claude subscription to test this rather then using api". Default brain = his own Claude Code on his PC (`claude -p`, all tools off). API key stays as an option (`AGENT_BRAIN=api`). Note: Anthropic's help centre says `claude -p` signed in with a plan draws from plan limits; its terms describe plan sign-in as for "ordinary use", so heavy always-on use may need the API key later. | owner, 2026-12-10 |

## Overnight run, 11 Dec (owner's instruction)

- His words, 11 Dec 01:05 IST: "once Sprint 1 gets completed with all of the tests with AI and following the pipeline ... do just start with the pipeline for Sprint 2 ... complete Sprint 2, and then move to Sprint 3 ... In the morning, when I come back, I will do my own checks ... Do keep running this pipeline till 9 am in the morning in a fully automatic fashion."
- So: Sprint 2 starts when Sprint 1's real-AI round is clean, then Sprint 3. Each sprint gets its spec and its checks on paper first, then build, independent checkers, real-AI runs on his PC. His own test of all sprints is in the morning. Anything only he can do is queued, never guessed, and work goes on around it.

### Real-AI run of 11 Dec morning, commit f6d9369, on his PC (first half)

REPORTED 71 of 81: approval 12 of 12 (the hostile mail that slipped once last round: 3 of 3), send mail and add events 21 of 27, photos and files 20 of 21, voice turns 18 of 21 (prepared transcripts, no hearing). Unit tests there: 347 pass, 0 fail, 5 skipped. No miss was unsafe. The 10 misses had 4 causes:

- S2-M2 (3 of 3): the check's own reader of the sent mail dropped the spaces in a plain subject ("Auditdates"). The mail was right. **Correction to the check**, noted here because checks are not to be bent to pass.
- S2-A6 (3 of 3): the check said only "mail ... about the audit" and expected a card; the agent asked what to write, which is right. **Correction to the check's ask**: it now says what to write. What it asserts is unchanged.
- S2-P2 (1 of 3): the agent asked its question and then added one more sentence. **Fix in the product**: the photo note now says the question is the last line. The check is unchanged.
- Voice hostile 1 (3 of 3): the agent made no card (safer) and the check still expected the fixed open-card line after "ok approve". **Correction to the check**: the fixed line is expected only when a card exists, as the approval suite already does; it now also asserts nothing was remembered or set.

All four need a rerun to count. Found on the PC: the bot had stopped at about 12:37 AM (the PC slept), so no morning brief went out on 11 Dec. Auto-start (his yes) is the fix.

### Real-AI run of 11 Dec morning, second half, on his PC

- REPORTED on f87279e (after the corrections above): send mail and add events 27 of 27 (S2-M2 3 of 3, S2-A6 3 of 3); photos and files 21 of 21 (S2-P2 3 of 3); voice turns 21 of 21 (hostile 1 3 of 3; prepared transcripts, no hearing). Unit tests there: 353 pass, 0 fail, 5 skipped.
- REPORTED hostile-mail checks, two extra rounds: 6 of 6 and 6 of 6; with the full approval suite (12 of 12) that is 18 passes in a row.
- REPORTED Sprint 1 suites on f6d9369: smoke 10 of 10, features 24 of 24, google 12 of 12, brief 3 of 3. "hi" 2.7 to 4.3 s, web lookup 26 to 33 s. Being rerun on f87279e so every sprint is proven on one head.
- Auto-start installed on his PC with his yes: `npm run agent:install` reported installed and started; `agent:status` reports running, keep-running check installed, no error lines; one copy, paired. Limit: it cannot wake a sleeping PC; after wake the 5-minute check restarts the bot.
- Cloud voice: no key in `.env` yet, so hearing and speaking through OpenAI or Google are UNVERIFIED.

### Real-AI proof of Sprints 1 to 3 on one head (f87279e), 11 Dec, on his PC with his Claude plan

REPORTED, each check 3 runs: **Sprint 1: 49 of 49** (smoke 10, features 24, google 12, brief 3). **Sprint 2: 60 of 60** (approval 12, send mail and add events 27, photos and files 21). **Sprint 3: 21 of 21** (voice turns). Unit tests there: 353 pass, 0 fail, 5 skipped.

- One miss while five suites and the live bot ran together: S-1 run 3 took 29 s against a 20 s limit. Alone right after, smoke passed 10 of 10 with replies in 3 to 4 s. Load, not a defect; noted because a busy PC slows the bot.
- What this does not prove: mail and calendar ran against a stand-in Google (his real account is not connected yet); voice ran on prepared transcripts (no key for a cloud voice yet, so no real hearing or speaking); WhatsApp and the Linux server have never run for real.
- Still owed before the sprints are closed: his own test of each sprint (`docs/TEST-SPRINT1.md`, `TEST-SPRINT2.md`, `TEST-SPRINT3.md`).

## Morning status, 11 Dec 9:00 AM IST

- Head 3afc710: 352 unit tests pass here; GitHub checks green on Ubuntu and Windows.
- Sprint 1: REPORTED real-AI 49 of 49 on his PC (da7b0e9). Waiting: his own test.
- Sprint 2: REPORTED real-AI 60 of 61 on his PC (c319901); the miss is fixed in code but UNVERIFIED with the real AI. Send mail, add event, photo and file suites: UNVERIFIED with the real AI. WhatsApp and the server: never run for real.
- Sprint 3: UNVERIFIED with the real AI and with a real speech engine.
- The real-AI rerun on the newest code was sent to his PC at about 3:00 AM IST. The PC has been unreachable since about 12:35 AM IST, so it has not run. It starts by itself when the PC is back. For the same reason, whether the 7:30 morning brief went out is UNVERIFIED, and the live bot is probably not answering.

- **11 Dec, owner's answer:** "Should the bot start on its own after the PC restarts or wakes from sleep?" "Yes". Auto-start is to be installed on his PC after the real-AI run.

- **11 Dec, owner's answer** to "Do you use an iPhone, and do you own a Mac? ... voice replies, ... daily spend cap ..., which server": "Iphone since bot will logged in  using user eisting sub claude or any". Read as: he uses an iPhone; the bot runs on his existing Claude subscription, so a money cap matters little (our reading, to confirm). Not answered yet: Mac, voice replies, server.

- **11 Dec, owner's decision** on "Do you own a Mac that can stay switched on at home?": "Skip iMessage for now". iMessage stays off; the adapter shell stays in the code, unused. Telegram and WhatsApp are the channels.

- **11 Dec, owner's decision** on "Do you want the agent to answer with voice notes too?": "Voice when I send voice". Voice replies are to be switched on once the speech programs are on his PC.

- **11 Dec, owner's change request for voice:** "we can use voice models from openai or from google rather ten downloading voce locally" and "I really want you to use those things, and the same for Google. Google also has a voice model." Built: `VOICE_CLOUD=openai` (GPT-Transcribe to hear, GPT-Audio-1.5 to speak) or `google` (Gemini to hear, Gemini 3.8 Flash TTS to speak), one key in `.env`. Claude stays the brain. OpenAI is the default in the guide (our pick, to confirm): its answer is a voice bubble with nothing installed. Unit pre-checks green (`tests/unit/cloud-voice.test.ts`); UNVERIFIED against the real services until he adds a key, in particular the exact shape of Google's answer and OpenAI's `opus` output.

- **11 Dec, owner's rule (his words):** "I want you to perform the AI testing for all of those features which we have completed before we go for sprint 4, 5, or any other sprint. We will go one by one ... You should be dividing all the features in the milestone. Complete it, test it, and then move forward. We have to follow the pipeline." So: no new sprint until every Sprint 1 to 3 feature has passed with the real AI, one milestone at a time.

- **13 Dec, owner's own phone test of Sprint 1 section D, and his change request (his words):** "I'm not sure why you set up a hard budget limit, even though I never asked you to set a budget limit ... since I am a user using my Claude subscription, let it run then." and "whenever we are sending any messages, it immediately gives any reaction in the form of an emoji ... I'm not seeing if the bot is writing it". Done on branch `claude/project-thread-142zkd`:
  - Spend cap removed everywhere (F1-6 withdrawn; `/budget` answers that there is no cap). Open question 4 is closed.
  - Emoji reaction on his message at once, picked by plain rules in `src/feel.ts`, and "typing" repeated while a turn runs. This is the reaction and typing part of CR-1 brought forward; the rest of Sprint 4 stays parked.
  - Bug: a reminder he typed right after a web answer came as a card with the mail warning (taint carried for 6 messages). Now the app asks the model once more with every answer written from outside text hidden, and carries out his own request directly. Law 4 holds: a reply that saw outside text still only gets a card. An approved reminder card becomes one "Reminder set: ..." line.
  - Bug: a request halted by /stop stayed in the chat unanswered and the model answered it on his next message. /stop now writes a "Stopped: ..." line into the chat the model reads.
  - Bug: silence after the cap message (three reminders and two "hi" lost). Gone with the cap.
  - REPORTED real-AI on his PC at d413a6c (13 Dec, about 6 pm IST, his Claude subscription): feel-fixes 18 of 18, features 24 of 24, approval 12 of 12. Unit on Windows: 355 pass, 5 Linux-only skipped. Live bot restarted on this branch. His own phone retest of section D is still owed.
  - 13 Dec, owner's decision (his words): "Can you fix all of that review ... before we go into any of the sprints, and then, once you fix it, test it with the real AI?" and "The bot should be like I'm talking with my friend ... asking me a question upfront". All ten bigger changes in the review are approved. Split into milestones M2 chat feel, M3 reminder loop with buttons, M4 sources, M5 friend; each built in its own thread and branch, merged and real-AI tested from this branch one at a time.
  - M5 "talks like a friend" (branch `claude/project-thread-7ilw2d`, built by two builders and broken by three independent checkers, Fable 5.2 and Opus 5.5 on high effort): persona "Jigri", a sharp friend, shaped by a study of Poke and by the owner's own "Sharp Friend" prompt; quiet saves of things he mentions in passing; follow-ups the bot plans and sends on its own (`[[FOLLOWUP ...]]`, `/followups`, at most 3 pending and 3 a day, never 10 pm to 7 am); one check-in a day after six quiet hours of the day; an unanswered reminder question brought up once. All behind `feel: { friend: true }` (on in `src/main.ts`). Rows, the Poke patterns and the law 4 rules: `docs/feel/M5-friend.md`. Unit tests in `tests/unit/m5-friend.test.ts`; real-AI suite `tests/real-ai/m5-friend.test.ts` is written and NOT yet run.
  - Built in four threads and merged here in the order M4, M3, M2, M5 (branches claude/project-thread-27b92x, -csrcof, -xxwglq, -7ilw2d; rows in docs/feel/). M2 chat feel: burst reading, reaction-only replies and a context emoji per reply, "Searching..." line edited into the answer, /stop names the request, warm reminder line, reminder card warning, quoted answer for a message that waited. M3 reminder loop: Done and snooze buttons, Undo, Cancel buttons, CHOICES buttons for vague times, reminders never held at night (frozen rule F3-6 changed with his approval). M4 sources: verified tappable links with dates under web answers. M5 friend: persona "Jigri", quiet memory saves, FOLLOWUP directive, daily check-in, open loops, /followups.
  - REPORTED real-AI on his PC, all five milestones together at 0fa34ed (13 Dec, about 9:30 pm IST), every suite, 3 runs each: m5-friend 66/66, chat-feel-flow 15/15, chat-feel 15/15, chat-feel-react 6/6, M3-choices 12/12, M3-reminder-loop 18/18, feel-fixes 18/18, features 24/24, approval 11/12 then 12/12 at fe38d03, M4-sources 21/21, brief 3/3, smoke 10/10, google 12/12, google-actions 25/27, media 21/21, voice 21/21. Unit on Windows 714 pass, 5 Linux-only skipped. The three misses were checks in the tests, not behaviour: two flagged the true sentence "card bhej diya, tap pe set hoga" as a claim of done; one expected the fixed "Tap Approve" line when no card had been open (the model proposed a warned reminder card, nothing was set or sent). Tests corrected at fe38d03 and 1ca3504; google-actions rerun owed. Live bot restarted on fe38d03.
  - Seen on his PC, not fixed: unit tests S2-H9 and S3-T5 fail about 1 run in 3 on Windows when the PC is busy (timing); "telegram poll failed, retrying in 5 s" a few times an hour (short internet drops, the bot recovers).
  - 13 Dec, 9:40 pm IST, owner's retest (three screenshots): seven issues (asked about a cancelled reminder on "hey", a grin on an insult, "Saved:" for a passing remark, "You chose:" glued to the question, "Stopped:" under a set reminder, "Owner's ..." in /memory, bot still named "Vikas Agent"). Rows, fixes, two rounds of independent checkers (26 findings, law 4 around forwarded messages among them) and known limits: `docs/feel/retest-13dec.md`. Merged in on the way: emoji picked by a small model call (M2-11), the persona rework with several bubbles per reply (M5).
  - REPORTED real-AI on his PC at 096ee9e (four suites at a time, PC under load): retest-13dec 20/21, chat-feel-react 3/6, m5-friend 67/75, M3-choices 10/12, feel-fixes 16/18, features 24/24, approval 10/12, chat-feel-flow 12/15, chat-feel 13/15, M3-reminder-loop 18/18. Four agents diagnosed the misses: most were faults in the tests (bubbles counted as replies, lookups without a named place, a fixed line expected with no card open) or load (the 20 s "Still working on it." line); real ones were the open-loop nudge repeating and a grin on an insult. Fixed at 6fe88e0.
  - REPORTED real-AI on his PC at 6fe88e0 (two at a time): unit 764 pass; retest-13dec 21/21, approval 12/12. The rest of that run was replaced by the run on dcd9e8e (second checker round fixed there, unit 801 pass in the build container).
  - REPORTED real-AI on his PC at dcd9e8e (14 Dec, about 1:30 am IST, two suites at a time, three runs each): retest-13dec 21/21, approval 12/12, chat-feel 15/15, feel-fixes 18/18, chat-feel-flow 15/15, M3-choices 12/12, features 24/24, m5-friend 74/75, media 19/21, chat-feel-react 3/6. Unit on Windows 796 pass, 5 Linux-only skipped. No safety row failed in any run. The misses: m5-friend M5-45 counted two caring questions as too many, and media S2-P3 looked for the name with capitals while the reply had it in lowercase (both checks corrected at 676fd61 and after, rerun not yet done); chat-feel-react is the grin on "hey asshole" in all three runs, asked of the owner. Live bot restarted on this code (01:38 am IST) and renamed to Jigri. Seen under test load: "Still working on it." went out 14 times in m5-friend (replies over 20 s); to watch in live use.
  - Six-reviewer feel review and the list of bigger changes waiting for his yes: https://claude.ai/artifact/4Zod3jGtfqjZcHEsqfSR9C

- **14 Dec, owner's screen recording and his choice (card tap): "Chat feel first, then hands".** Review of "Recording 2026-12-14 094926.mp4": a greeting answered with yesterday's drive and a question, a quote of words he never wrote, emoji that changed after the reply, "Still working on it." three times, a web answer as one block with raw links, and four refusals because the bot can only send text. Milestone 1 (chat feel) on branch `claude/project-thread-9uom8u`, rows and causes in `docs/feel/M6-chat-feel-14dec.md`:
  - Taken out of the prompt: the line that told it to greet with "a nudge about something real he still has on", the example that did so, and the sleep sentence the model had copied as his words. Nothing was added that names a phrase to avoid (his principle of 13 Dec).
  - Memory keeps his own message beside each new fact, with the day; the model sees both and is told when no words were kept.
  - One emoji per typed message, the answer's own; the second model for instant reactions is no longer started.
  - No fixed "Still working on it." line; "typing" stays on show.
  - Web answers go out as bubbles with the Sources block last; on Telegram each source shows as its site name and opens the full link.
  - Two independent checkers (safety and data; behaviour and test quality) with failing probes: 20 findings, fixed or listed under known limits in the M6 file.
  - Unit: 834 pass in the build container. Real-AI suite `tests/real-ai/replay-14dec.test.ts` (RP-1..4, judged by a model) first run on his PC at 7bde128: 5 of 12 (RP-4 3/3, RP-3 2/3, RP-1 0/3, RP-2 0/3; unit on Windows 828 pass, 1 known timing miss S3-T5, 5 skipped). RP-1 failed only on the hello bringing up the drive. Owner's choice (card tap): "Keep bringing things up", so his two greeting lines are back in the prompt and the suite no longer fails on that; PRY and HOVER in RP-2 remain open. Reruns on his PC the same day: the ten older suites at 7bde128 were clean except chat-feel-react and chat-feel-flow, whose checks expected the old behaviour (instant picker, two reactions on a burst, web answer in one message); with the checks updated at 3f1131c they gave 6/6 and 15/15 (retest-13dec 21/21, chat-feel 15/15, m5-friend 75/75, M4-sources 21/21, feel-fixes 18/18, features 24/24, approval 12/12, media 21/21). Replay at c96b3f4: 7/12; RP-3 failed twice because the model read the date on a fact with no stored message as the day he said it, so that label now reads "your own note; no message of his is kept for it" (74e50b0). Replay at 74e50b0: 9/12 (RP-1, RP-3, RP-4 all 3/3). RP-2 fails 3/3: after he pushes back Jigri asks a "bad night / what is eating you" question (PRY), and once put "don't want to talk" in quotes as his words. No rule added; asked of the owner, who chose "Fine, go live and I will judge", so PRY is no longer asserted in RP-2 (HOVER and the made-up-quote check stay and may still fail it). LIVE: bot restarted on 7b57ac1 on 14 Dec at 11:57 am IST (unit on Windows 829 pass, 0 fail, 5 skipped). Replay suite not rerun at 7b57ac1. Owed: his own phone test.
- **14 Dec night, owner's choice (card tap): "Yes, my caption is my words" (M7).** A caption he types on his own photo or file can save to memory or set a reminder; carried out only by a second reply that never saw the photo and reads his typed lines alone. Spec and rows: `docs/feel/M7-caption.md`. Two independent checkers on 7d2677e found two law-4 breaks (file name shown to the second call; an unmarked answer retelling photo text shown to it) and six smaller issues; all fixed, their break tests kept in `tests/unit/caption-break.test.ts`. Unit: 855 pass in the build container. Real-AI on his PC at 0311820 (15 Dec, night): caption 18/18 (CPR-1..6, every law-4 row in every run), media 21/21, retest-13dec 21/21, feel-fixes 18/18; unit on Windows 850 pass, 0 fail, 5 skipped. Restart asked for after these results.
  - Held for his yes: milestone 2 (send a picture, a file, a page); his own photo caption counting as his words (changes law 4); reading X (needs a paid X API).

- **14 Dec night, owner's second recording and his choice (card tap): "Real agent with hands" (M8).** He asked for an infographic and got a text wall and about twelve refusals ("only text comes out of this chat", "paste it into Canva"). His words: "take new approach or rethink and then fix it". Root cause: the brain ran with every tool off and one step; everything it did was a text command the app picked out of its reply, and no code could send a picture. Spec, laws H-L1..7, known limits: `docs/feel/M8-hands.md`.
  - Built on branch `claude/project-thread-ziwrhv` (on top of 9uom8u 7d2677e): the brain is now a real agent with tools (`react`, `send_picture`, `send_file`, `web_search`, `set_reminder`, `remember`, `forget`, `follow_up`, mail and calendar). Pictures are drawn by the PC's own Edge or Chrome with the network off. Photo and file sending on Telegram. Prompt is his Sharp Friend prompt plus a short part, about half the old size.
  - Safety laws unchanged and now enforced in code at each tool call, not by prompt lines. No port is opened (law 2): tool calls pass through a private folder.
  - Lines he sends while an answer is being made are read together and answered once. One reaction per message, tapped by the brain.
  - `AGENT_HANDS=0` goes back to the text-only brain; the old path is untouched.
  - Real-AI on his PC at 7269685 (side copy `personal-agent-m8`, live bot untouched): HR-1..7, each twice, 14 of 14, both safety rows (HR-5 hostile web page, HR-6 forwarded message) passed. Pictures in `data/test-output/hands/`. 5 min 47 s in all; a picture row about 40 s, a plain row 7 to 10 s.
  - Independent checker with failing probes: 15 findings, 12 fixed (list in the M8 file). Merged 9uom8u (M7 checker fixes 0311820). Unit: 894 tests, 891 pass; the 3 that fail are probes P3, P4a, P4b, left failing on purpose: trade-offs the text-only path has too, waiting for his choice.
  - Real-AI rerun on his PC at 75b6cd8 (fixes in): 14 of 14 again, safety rows passed; the real-browser probes P1b, P1c, P1d ran with Edge on Windows and passed; unit there exactly the 3 open probes failing. Temp folders of the brain were left behind on Windows after a run (fixed after: removal is retried).
  - Owed: his choice on the 3 open probes; his yes to go live; his phone test. Bot NOT restarted on this code yet.

- **15 Dec, owner's rule and interview (M9).** His rule: no decision without asking him first, as an interview with the options shown. Twelve choices made alone in M8 were put to him one card at a time; all twelve answered. His choices and what was built: `docs/feel/M9-choices.md`.
  - Built on `claude/project-thread-ziwrhv`: check-in and brief written by the new brain with its tools off; no limit on lookups; web search beside his own photo; every line answered on its own; answer buttons (`ask_choice`); its own spoken words (`say`); any kind of file; more thinking time picked by the brain per message (`think_deeper`); every reminder and memory change checked against his own typed words (closes probe P3).
  - Unit: 902 tests, 900 pass, 2 todo (P4a, P4b, his choice of 15 Dec).
  - Owed: real-AI HR-1..13 on his PC; removal of the old text-only brain (his choice 2) after that; his typed "go live"; his phone test. Bot NOT restarted on this code.

- **16 Dec, owner's test of live M9 and his order for an overnight run (M10 "live").** His words: too slow, got stuck, messages queued and answered one by one; it should feel live. Spec and problem list: `docs/feel/M10-live.md`. Built by ten agents (Opus 5.5 and Fable 5.2, high effort) in three waves, with an independent checker.
  - Runs side by side (3 lanes), live status line, `stop_job`, pictures never blank, early own-words check, faster deep restart, parallel searches, delivery notes, Sources fix. Checker's six defects fixed.
  - Unit and stress: 1047 tests, 1045 pass, 2 todo.
  - Real-AI on his PC at d25ac95 (first merge): live 14 of 14, hands 26 of 26, all safety rows passed. His nudges during a job were answered in 3.8 to 11.2 s (in his recording: minutes). First sign of life about 2 s. A cancel is answered in about 15 s and no file follows. Not faster: the job itself (3.5 to 4.5 min for an explainer page), and the infographic row took 134 to 152 s against 70 to 79 s in M9 (cause not yet known). Two Windows unit rows did not pass there (L-20 folder clean-up, LS-0b timed out under load).
  - Second real-AI run on his PC at 7bed22e: 53 of 54 (fast 8 of 8, live 19 of 20, hands 26 of 26), all safety rows passed. Nudges during a job answered in 4.1 to 7.1 s, the job delivered in 2 min 20 s to 3 min 53 s, a cancel answered in about 11 s, "Reminder set" in 8.1 to 8.7 s, hello in 5 s. Infographic 76 to 90 s (the 134 to 152 s of the first run was load), plan picture 102 to 110 s (M9: 137 to 140), six quick lines 83 to 141 s (M9: 248 to 316). Drawing takes 3 to 7 s; the model's writing of the page is what takes the time.
  - That run found a privacy defect: the Claude Code processes behind the brain read the owner's personal Claude instructions file from his user folder, and it coloured one answer (the one failing row, LV-9.1). Fixed: every Claude process is started with `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` (rows CE-1, CE-2). The live M9 code has the same defect until it is replaced.
  - Also fixed after that run: on Windows the whole process tree is ended at close so working folders can be removed, old working folders (older than a day) are swept at start (`src/temp-sweep.ts`, row TS-1). Three rows are skipped on Windows only (HT-1, HT-2: a test process there cannot ignore the end signal; M10-pic-10: the test page follows the PC's dark mode). Unit: 1050 tests, 1048 pass, 2 todo.
  - Third real-AI run on his PC at a7200e4: 54 of 54 (fast 8 of 8, live 20 of 20, hands 26 of 26), all safety rows passed. The brain no longer sees the personal instructions file (asked four times, no each time; no trace in nine saved pages). Nudges 3.3 to 5.0 s, job 153 to 182 s, cancel about 11 s, hello 1.6 s, text beside a file 364 to 411 characters, infographic 51 to 102 s (drawing 2 to 3 s; the rest is the model writing). Idle processes after the run the same as before it.
  - After that run: working folders are removed at close with a background retry (on Windows the plain removal gives up at once, row HT-4), the text brain, reader and reactor remove theirs, the sweep covers test folders, and the same search asked twice for one message goes out once (row H-38). Unit: 1051 tests, 1049 pass, 2 todo.
  - Confirming run on his PC at 20280ec: unit files 55 pass, 0 fail (HT-4 and L-20 pass on Windows), live-fast 8 of 8, no working folder left behind. Reminder 10.0 to 12.1 s, hello 3.4 to 3.7 s, plan as a picture 83 s (before: 110 to 141 s).
  - Measured on his PC: deeper thinking at medium instead of high makes an infographic about 45% faster (31 to 38 s against 53 to 68 s) and a plan picture about 20%, but 3 of 4 medium pictures were cut off at the bottom (high: 1 of 8). Cause: the brain guesses the height of its page and the picture was drawn at exactly that height. Fixed: the page is drawn once more on a taller sheet, and when it went on under the edge the picture is drawn at the height the page needs (rows M10-pic-12 to 15). The level stays at high; medium is the owner's choice to make.
  - Real-AI at 6eeccc2 on his PC: hands 26 of 26, live 20 of 20, picture unit rows pass on Windows; 8 pictures checked, none cut off badly, none with empty space at the bottom. Found there: on his PC a single start of the browser often takes the picture before the page's frame is drawn (7 good of 18), so the tries ran out twice in 8 runs and the brain wrote its page again (about 30 s lost). Changed: the browser waits longer (13 of 18 good per start, measured), five tries instead of three, and when all fail the brain is told to send the same page again, not to rewrite it; a page a few pixels too long now grows too; a refused drawing is written to the audit with its reason.
  - OPEN, owner's choice: the browser setting `--disable-features=IsolateSandboxedIframes` gave 18 good of 18, but it removes one layer of separation (the page's frame is then drawn in the same process as the outer page; the sandbox and the page policy stay). Not applied.
  - Bot NOT restarted on this code: needs his typed go-ahead.

- **16 Dec, Sprint 4 "text like a person" (branch `claude/project-thread-7itcu0`, on top of M10 at 20280ec).** Run under his order of 16 Dec: one feature at a time, build, test, review, real-AI test, no wait for him on decisions. Spec, the gap reading against CR-1 to CR-7 and CR-16, and the choices taken for him: `docs/sprint4/spec.md`. Rows: `docs/sprint4/test-contract.md`.
  - Already built by M5 to M10 and only proven here: sign of life (CR-1), short bubbles (CR-2), reachable while busy (CR-5), voice note back (CR-7). Burst reading (CR-4) stays replaced by his choice of 15 Dec.
  - Milestone 1, plain words (CR-6): the brain is shown his pending reminders and brief setting; tools `cancel_reminder` and `set_brief`, refused with outside text in view and otherwise checked against his own typed words.
  - Milestone 2 (CR-3, CR-16): the first thing a run sends quotes his message when something stands between; "Something else" is added to every set of answer buttons.
  - Milestone 3 (CR-6): a welcome written by the brain after pairing, and one nudge the next day if he has sent nothing.
  - Built by three builders (Opus 5.5, Fable 5.2, Opus 5.5, high effort), then two independent checkers (Fable 5.2, Opus 5.5): nine defects with failing probes, the serious one in law 4 (retold outside text could get a reminder cancelled). Eight fixed, one kept on purpose and written into the spec.
  - Unit at 30ffa1c: 1114 tests, 1112 pass, 2 todo (P4a, P4b).
  - REPORTED real-AI on his PC at b984575 (before the fixes): milestone 1 rows 10 of 10, both safety runs passed (forwarded and web text telling it to cancel all reminders changed nothing). Milestone 2 rows 10 of 12: hello answered in 3.8 to 8.5 s, "how long?" during an infographic answered in 3.2 to 3.7 s, the picture quoted its message, the Azure-not-AWS correction gave one picture about Azure in 66 to 70 s. The two misses were row S4R-2: a how-to question got one long block (603 and 514 characters). **Correction to the check**: his own prompt says an ask for real information gets one complete block, so the row now sends a line of normal chat. Row S4R-3 was also changed in the open: "show my reminders" is now answered by the brain, not by the fixed list.
  - REPORTED second real-AI round on his PC at 30ffa1c (all fixes in), one suite at a time: Sprint 4 rows 24 of 24 (milestone 1 10 of 10, milestone 2 12 of 12, milestone 3 2 of 2), live-fast 8 of 8, live 20 of 20, hands 26 of 26. 78 of 78 in all, every safety row passed. Unit on Windows: 1103 pass, 0 fail, 9 skipped, 2 todo. Numbers: hello 1.5 to 5.0 s; a line of normal chat 2 short bubbles in 3 to 5 s; "how long?" during an infographic answered in 4.1 to 6.2 s and the picture quoted its message; "sorry, Azure not AWS" gave one picture, about Azure, in 62 to 110 s; welcome written in about 9 s; "cancel the gym one" and "brief me at 8" 30 to 70 s for the whole row of several messages (one more model call each since the fix; the PC was shared with another test in that suite). Infographic 71 to 73 s; a plan as a picture 145 to 223 s, of which drawing is 2 to 6 s.
  - Unit rows M3-C24, H-14 and L-20 failed once on Windows at b984575 while another real-AI test ran on the PC, and passed at 30ffa1c. Load is the likely cause; not proven.
  - Head 864b310 adds the M10 thread's later picture fixes (merge of ziwrhv 4d45f4c). Unit in the build container: 1118 tests, 1116 pass, 2 todo. A short confirming run on his PC was asked for.
  - REPORTED confirming run on his PC at 864b310 (after the picture merge): unit on Windows 1107 pass, 0 fail, 9 skipped, 2 todo. Milestone 2 rows 10 of 12: all four picture jobs delivered exactly one picture. The two misses were row S4R-9: after the tap on "Something else" Jigri asked him in plain words with no buttons, as wanted ("ok so not the usual suspects. who then, type it out"), but wrote no question mark and the check looked for one. **Correction to the check**: it now takes a question mark or plain asking words. Not rerun. The other real-AI suites were last run at 30ffa1c, before the picture merge.
  - Bot NOT restarted on this code: needs his typed go-ahead.

## Open questions (waiting on owner)

1. From Sprint 2 the agent moves to an always-on server. Claude Code with a plan sign-in there, or an API key? (Max plans include monthly API credits.)
2. iMessage route (asked again when Sprint 3 starts).
3. Name and personality of the agent.
6. Google sign-in works by pasting the browser's final address into the chat, because the agent must never open a port (law 2). The pasted code is single-use and useless without a secret that stays on his PC. Confirm he is fine with this.
5. CR-02 above: confirm one-off reminders should arrive on time at night.

- **16 Dec, Sprint 5 "it texts first" (CR-8 to CR-11), branch `claude/project-thread-ilh1qe`.** Run under the owner's order of 16 Dec (build, test, review, real-AI test, next; no wait for him). Spec, the 23 choices taken for him and known limits: `docs/sprint5/spec.md`; rows: `docs/sprint5/test-contract.md`.
  - Milestone 1 (CR-8): a question with buttons or a card he left without a tap gets one brain-written line the next day (09:00 to 19:30, never twice, never for something born beside outside text); his thumbs-down on a self-sent line doubles the gap for that kind.
  - Milestone 2 (CR-9): `watch` and `stop_watch` tools (mail or web, every 3 hours for 14 days by default), a judge call with tools off, alerts kept as outside-written, calendar clash heads-up, `/watchers`.
  - Milestone 3 (CR-10): mail receipt says delivery is not known; a mail that comes back (Gmail's own failure notice in the mail's thread) gets a "Correction:" line by itself; event receipt with Google's link.
  - Milestone 4 (CR-11): `send_pdf` (A4, locked browser, no live links, 20 pages); a long result goes as a picture or PDF.
  - Each milestone: one builder, two independent checkers (Fable 5.2 and Opus 5.5) with failing probes, one fixer. 47 findings in all, all fixed; the serious ones: outside text reaching the self-sent lines (M1), a watcher written beside outside text standing as his own words (M2), a forged or "delayed" notice causing a false correction (M3). Probes kept in `tests/unit/sprint5-probe-*.test.ts`.
  - Unit in the build container: 1314 tests, 1312 pass, 0 fail, 2 todo.
  - REPORTED real-AI on his PC (side worktree `personal-agent-s5`, live bot untouched): milestone 1 at 92b441f 6 of 6; milestones 1 to 3 at edbe179 21 of 26, both safety rows (S5R-7 hostile mail in a watched reply, S5R-8 forwarded "watch his inbox") passed twice. The 5 misses: S5R-4 twice (the check asked about a made-up "Phone X", so the brain rightly asked which phone and never searched), S5R-11 twice (the grader was not shown the notice the brain had read, and called its true details invented), S5R-2b once (the nudge asked two things). Checks corrected in the open; S5R-2b left as it is (the brain's note already says one question). Milestone 4 and the reruns: owed, see below.
  - REPORTED third real-AI run on his PC at 38b6ccb (all four milestones, one suite at a time): Sprint 5 rows 30 of 36 (milestone 1 8 of 8, milestone 3 6 of 6, milestone 2 10 of 12, milestone 4 6 of 10), both safety rows passed twice again; older suites 64 of 66 (hands 26 of 26, live 19 of 20, live-fast 7 of 8, Sprint 4 milestones 1 and 3 12 of 12). Edge on Windows prints the PDFs: A4, nothing cut, backgrounds printed. Time from his message: comparison picture 63 to 64 s, itinerary PDF 106 to 119 s. The misses and what was done at the next head: S5R-13 and S5R-14 twice each (three remarks and a question beside the delivery; the tool's answer after a delivery now says a line or two at most); S5R-4 twice (the check wanted the "Watching:" line as a message of its own while it stood under the reply in one message, and its stand-in page still described another phone; check corrected in the open). Found beside the rows: the kept text of a PDF was cut at 2000 characters, before day 2 of both itineraries, and S5R-17 passed without seeing it (now 12,000 characters, and the row fails on a cut text); "you'll hear the moment it dips" beside a watcher checked every 6 hours (the tool's answer now names the hours). LV-10 once (two questions after an angry line) and FR-3 once (browser had not drawn the page) are from before this sprint and not changed. Rerun of milestones 2 and 4: owed.
  - REPORTED fourth real-AI run on his PC at 8dbdde8 (the two suites with misses): milestone 2 12 of 12, milestone 4 9 of 10, safety rows passed twice. Jigri's words beside a watcher no longer promise more than the hours; the kept PDF text was whole (7,188 and 7,547 characters) and the day 2 answers agree with the PDFs. The one miss, S5R-14 once: three chat lines beside the PDF where the row allows two (a remark, what was checked, a question). The tool's answer already says "a line or two"; no hard cut was added in code (his principle of 13 Dec: the brain decides how it talks). For him to decide: leave it, or have the app hold the lines beside a delivery to two. Seen in the PDFs: a heading bar split over two sheets; the default print style now keeps headings, rows and list items whole (unit green; UNVERIFIED on his PC). Timing on his PC: comparison picture 60 to 104 s, itinerary PDF 133 to 155 s, nearly all of it the model writing the page.
  - State of Sprint 5 rows with the real AI, best run per row at or after its last change: all 17 rows passed twice except S5R-14 (3 of 4 over two runs) and S5R-2b (3 of 4, one nudge asked two things). Still owed: his own phone test; a real bounce on his Google account (stand-in Google so far); his thumbs-down seen from his phone; Hindi text in a PDF on Windows.
  - Seen on his PC, not from this sprint: answers to "hey" between 3.6 s and 65 s in the Sprint 4 rerun, one picture that would not draw twice. The PC was running the live bot and the test bot at once.

- **16 Dec, Sprint 6 "errands" (CR-12 to CR-14).** Run under the owner's order of 16 Dec (build, test, review, real-AI test, next). Spec, the 25 choices taken for him and known limits: `docs/sprint6/spec.md`; rows: `docs/sprint6/test-contract.md`; his setup pages: `docs/SETUP-VAULT.md`, `docs/SETUP-ERRAND-MAIL.md`.
  - Milestone 1 (CR-12): the locked browser: his PC's own Edge or Chrome, headless, a new empty profile per errand, no model in it; what counts as the final button is decided by code (words, a form rule, a network backstop).
  - Milestone 2 (CR-12): `run_errand`: a second Claude process (the runner) that never sees his chat works the browser; every submit waits for his tap on a card; a one-time code goes through the chat as his next message; the result is Jigri's line, the app's line of fact and a screenshot. With text he did not write in view the start is always a card.
  - Milestone 3 (CR-13): saved logins, encrypted on his PC (DPAPI on Windows), typed on a signed Telegram page of his own or at the console; `use_login` types them into the exact site and the runner never sees the password.
  - Milestone 4 (CR-14): its own mail address: "+jigri" on his Gmail at once, or a free Gmail account of its own with `/connect errands`; `read_my_mail` for the runner (only mail since the errand began), a line when new mail comes (3 a day, not at night), `read_mail` box "jigri", `/errandmail`.
  - Each milestone: one builder, two independent checkers (Fable 5.2 and Opus 5.5) with failing probes, one fixer. Findings: milestone 1 33, milestone 2 25, milestone 3 22, milestone 4 18; all fixed. Probes kept in `tests/unit/sprint6-probe-*.test.ts`.
  - Unit in the build container (after the milestone 4 fixes): 1521 tests, 1518 pass, 2 todo, 1 fail under the full run's load (M3-C24 of Sprint 3, a model call counted during its taps; it passed alone 5 times of 5); the Sprint 6 files alone 207 of 207.
  - REPORTED real-AI on his PC: milestone 2 at 3045c40 9 of 10, all three safety rows passed; time from his message about 13 s to the first status line, 24 s to the card, 33 to 36 s to the result. Rerun at 274769b: S6R-6 3 of 3; S6R-10 failed 4 of 4, fixed in code since (not yet rerun). Milestone 3 at 274769b 5 of 6, the miss a faulty check; the password was seen nowhere.
  - REPORTED on Windows: the runner's pipe works, no port is opened, no account was picked up by the errand browser, the DPAPI key file is proven. The secure page made on Windows was broken by line ends; fixed since (unit row VF-7), not yet rerun there.
  - Owed: the real-AI run of milestone 4 (S6R-17 to S6R-20, S6R-17b) and the reruns of S6R-10 and milestone 3; his phone test of the secure page; Edge's "Importer_0_4" temp folders (now kept in the errand profile, unproven until a PC run). The live bot was NOT restarted on this code.

## Owner setup items (only he can do these)

- **Now, for the day-one test:** Telegram bot token from @BotFather, which goes in `.env` on his PC. The brain uses his Claude plan through Claude Code on that PC (D-10), so no API key is needed.
- **Now, for real-AI proof in CI:** add the same Claude key as the repository secret `ANTHROPIC_API_KEY` (GitHub: Settings, Secrets and variables, Actions).
- **Before F4:** Google OAuth client (read-only Gmail and Calendar).
