# M11: text like Poke (17 Dec 2026)

## Why

The owner said the way Jigri sends chat messages "is not looking good". Seven drawn style options did not
help ("almost same all are"). He then chose "Copy Poke and Instinct exactly": real Poke screens were put
beside a frame of his 15 Dec recording with eight measured differences (R1 to R8), and a second sheet listed
eight further things other agents do (X1 to X8). His typed decision: "pick all". His tap for the base:
"On today's live Jigri first" (branch ziwrhv, 8a8de98), not on top of Sprints 4 to 6.

Principle kept from 13 Dec: no rule per complaint. The look comes from (a) what the app sends around the
model's words and (b) a few lines in the prompt that say how a friend texts. Tests judge the feel with a
model against named faults, never by fixed words; hard checks are only for what the app itself sends.

## Milestone 1: the reply itself (built)

| Row | Before (8a8de98) | Now | Where |
|-|-|-|-|
| R1 reminder | friend line + app bubble "Reminder set: Wed 16 Dec, 12:04 am IST: drink water" + Undo button | one short bubble in Jigri's words that carries the time ("done, 12:04"); no receipt bubble; no Undo button | `App.pokeTail`, `act()`, prompt, `set_reminder` description |
| R2 length | 15 to 25 words a bubble | a few words for a done task; real answers stay as long as they need | prompt (`POKE_SWAPS`) |
| R3 count | up to 4 bubbles, 0.7 s apart | mostly 1, hard cap 3, 1.5 s apart | `MAX_BUBBLES_POKE`, `POKE_ON.bubbleMs` |
| R4 quotes | every answer that waited or was overtaken is quoted | no quote box when his message is still the newest one in the chat; quoted only when he has written again since | `App.quoteFor`, `App.newest` |
| R7 tease | a tease or question after most replies | a task is done and said; teasing, pushback and questions stay for conversation and his ideas | one sentence added to the prompt; none of his Sharp Friend lines removed |

How the time stays honest (R1): the time he reads must be the one the app stored, not the model's guess.
After the reply is written the app checks it. The receipt bubble is left out only when all of these hold:

- one reminder, due today, not repeating, not urgent;
- the reply has exactly one clock time in digits and it is the stored one (`saysTime`): with am or pm it must
  be the right half of the day; without, the hour must be the 24 hour one ("10:00" for 10 in the morning,
  "22:00" for 10 at night; "10 baje" is not enough for a 10 pm reminder);
- the reply names no other day ("tomorrow", "kal", a weekday, a date: `namesDay`) and has no "not" or "no".

In every other case the app adds its own short line (`shortWhen`): "12:04 am", "tomorrow 9:00 am: call the
plumber", "tue 22 dec, 7:30 am, every day: gym". When in doubt the line is shown: one bubble too many is the
cheap mistake. The chat history keeps the full line either way, so later turns know what was stored. If the
reply is cut short by /stop or a failed send, the full "Reminder set" line is still sent.

Quote boxes (R4): an answer is not quoted when it lands right under its own message. It is quoted when he
has written again since, when an answer to another message was sent in between, or after a tap.

Switch: `POKE_ON` in `src/feel.ts` is what `main.ts` runs. `AGENT_POKE=0` in `.env` gives the look before M11.

Known consequences, for the owner to judge on his phone:

- No Undo button under a reminder. On this base a reminder is cancelled with `/reminders`; cancelling in
  plain words is in Sprint 4, which is not live yet.
- "Saved: ..." after "remember that ..." is unchanged in this milestone.
- R8 (a link as its own message) moves to milestone 2 with the other content rows.

### Unit rows (tests/unit/poke.test.ts)

P-1 reply with the time: one bubble, no receipt, no button. P-2 time left out: the app adds it. P-3, P-3b
another day, repeating, a week away: the app's short line. P-4 a wrong time in the reply does not hide the
app's line. P-5 a kept fact still gets its line. P-6 no quote box for a quick answer; quoted once he has
written past it. P-6b the look before M11 is unchanged. P-7 never more than 3 bubbles. P-8 `saysTime`
(am/pm, noon, midnight, dates, prices, two times). P-8b `namesDay`. P-9 `shortWhen`. P-10 the prompt keeps
every Sharp Friend line. P-11 the tool description. P-12 wrong half of the day, another day, "not": the
stored time is shown. P-13 empty reply. P-14 urgent, two reminders, reminder with a kept fact. P-15 the model
is told to say the time only when a reminder was set. P-16 /stop between two bubbles. P-17 an answer under
another message's answer is quoted. P-18 a forwarded message sets nothing. P-19 the switch.

An independent check of the first commit found the gaps behind P-8 (am/pm), P-12, P-13, P-15, P-16 and P-17;
all are fixed.

### Real-AI rows (tests/real-ai/poke.test.ts, owner's PC, 3 runs each)

PK-1 reminder for later today. PK-2 daily reminder. PK-3 hello, two small tasks, thanks: judged for RECEIPT
(a line that reads like a form), TAIL (a joke, comment or unneeded question after a done task), SPEECH (too
long for what was asked). PK-4 lines from his 15 Dec recording: the older faults (`judgeFeel`) are not back,
and a real question still gets a real answer. PK-5 a forwarded message sets no reminder (law 4).
Counts of bubbles and words are saved under `data/test-output/poke/counts.txt`.

## Milestone 2: what a reply contains (built)

- X1 one fact per bubble: the prompt says a time, a gate, a number each get their own line. More than 3
  lines still go out as one message with line breaks (the cap of R3 wins).
- X2 "also remember": one sentence in the prompt. When something Jigri already knows bears on what he just
  asked (a kept note, a due reminder, something just read in his calendar or mail), it adds one short line.
  Law 4 is unchanged and said in the same sentence: never as something to do because other people's text
  said so.
- R8 a link on a line of its own is always its own message (`bubbles(..., poke)`), also when the words
  around it are folded into one message. Bold marks (`**x**`) are taken off chat lines, because the chat app shows
  them as asterisks; blocks, lists, code such as `2**10` and web addresses are left as written. A link
  that stands alone can be one message more than the cap of 3.

Unit rows: P-20 link alone. P-21 bold marks. P-22 facts and link through the app. P-23 the prompt lines.
Real-AI rows: PK-6 a kept fact comes up when it bears on his next line (2 of 3 chats). PK-7 a link answer.

## Milestone 3: signs of life (built)

- X4 eyes: the "seen" eyes go on his message (typed, forwarded, photo or file) the moment it arrives (`feel.eyes`), with no model asked.
  The emoji the answer itself picks takes their place; if it picks none, the eyes are taken off when the
  answer is there (`Channel.unreact`). Not on a command or a tap. This reverses "one emoji per message,
  nothing before the answer" of 14 Dec, as he chose.
- R5 no status message for short jobs: the live status line appears only when a job is older than 20 s
  (`feel.statusHoldMs`; before: 2 s). Until then typing dots and the eyes show it is alive.
- R6 a reaction alone as the whole reply: was already allowed (M2-2); nothing changed.
- X5 live writing: an answer of 80 characters or more is shown while it is written, with Telegram's
  `sendMessageDraft` (Bot API 9.5, private chats), updated at most once a second. Words written before a tool call are not the answer: the
  preview then shows "..." until the answer is written into it. Telegram takes a preview away by itself
  after 30 seconds or when a message is sent; previews go out in order and the answer waits for the last one. It is a preview: the
  answer is still sent the usual way when it is complete. Since 26 Dec 2026 (Vikas: "if theirs shows it while it writes, ours
  should too") also after news, a look-up, a photo or a file. Held back until the finished answer is checked: every link, site
  name, mail address and @name (shown as "…"), the app's control lines and block tags, and words that other work is
  still going on. No preview for a message he forwarded or an ask to erase. The log line "live writing: N preview(s) shown" tells
  how often. Unit rows P-28 to P-28i; golden chats 194 to 196.
  If Telegram does not know the method (400 or 404), it is not tried again until the app restarts.
- X6 fast messages read as one: already live since M2 (`burstMs` 2000: lines typed within 2 s of each other
  are one turn). A line sent while a job is running still gets its own answer (his choice of 15 Dec), which
  is also what the real Poke screens show. Nothing changed here.

Unit rows: P-24 eyes on, then off. P-25 the answer's emoji stays. P-26 none with the old look or on a
command. P-27 a long answer is previewed, a short one is not. P-28 nothing previewed from a forward.
P-29 `draftText`, `textOf`. P-30 switches. P-31 the Telegram calls. P-32 bold marks and code. P-33 link
under a long answer; a forward. P-34 words before a tool call. P-35 eyes with two jobs, joined lines.
A second independent check found no law 4 leak and 14 smaller defects in milestones 2 and 3 (eyes left
on or taken off too early, a preview of words that were never sent, bold stripping that changed code);
all are fixed.
Real-AI rows: PK-8 eyes within a second, then replaced or taken off. PK-9 a long answer is previewed in
2 of 3 chats, with no control line in any preview and none after the answer. Live writing cannot be seen by a test: it needs his phone
(whether the preview bubble looks right and gives way cleanly to the sent answer).

## Not in this build

- X3 right-moment texts with a source link, X7 personality at the first hello: built in Sprints 5 and 4;
  they arrive when those go live.
- X8 live calls: needs a paid phone number. Cost estimate first, then his yes.

## Definition of done per milestone

Unit rows for every table row; an independent check; the real-AI rows above on his PC with the safety suites
(hands, live) still green; then his phone test. The live bot changes only after he types "go live".
