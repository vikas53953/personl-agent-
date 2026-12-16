# M10: live (16 Dec 2026)

## What the owner saw (recording of 16 Dec, chat 23:51 to 00:06 IST)

He tested the M9 build and said: "engine too slow", "got stuck", and that it should feel like talking with a live person: start the moment he says something and show results at once, not queue his messages and answer them one by one. He asked for a review, a numbered list of problems, and fixes built by a team of agents with real-AI and stress tests.

1. Silent while it works: five minutes with no sign of life during a page and picture job.
2. His new messages wait in a line behind the job.
3. After the job each waiting line is answered on its own, minutes late and out of context.
4. Those late answers rebuilt and re-sent the file and the picture.
5. Pictures arrived blank white.
6. A wall of text beside the file; the Sources line did not match the text.
7. Long jobs are slow.
8. The "Reminder set" line came a minute after the reply.

Cause of 1 to 4: one message was fully finished before the next one started.

## What was built

- Runs side by side. A new message of his starts its own run at once beside a running job, up to 3 at a time; a 4th waits. The brain has 3 lanes, each with its own private call folder. No port is opened.
- The new run is told, in its context, what is still being worked on, since when, at which step, and that he is the one waiting. It answers the new line and does not redo the job. Delivery rows in the chat history now carry the time, the wait and the request they answered.
- `stop_job` ends a running job when he asks, in his own words, with no outside text in view. `/stop` ends every run.
- One live status line per job, silent, fed from the brain's step stream ("searching the web", "drawing the picture, 40s in"). It is shown only when a job is still running after 2 s and is removed when the answer lands. The answer is always a new message.
- Typing shows from the moment his message arrives and is kept alive through a job.
- Pictures: animations are drawn finished, a frame that was not painted yet is drawn again, an empty picture is refused to the brain and never sent. At most 2 pictures are drawn at once.
- Sooner: the own-words check for reminders and memory is asked at the start of the run, beside it, and carried out only when a tool asks (`AGENT_EARLY_CHECK=0` turns the early start off). The restart for more thinking time begins as soon as the step is seen, on a warm process. The searches of one lookup call run together.
- Sources under a web answer are picked from all searches of the run, the sites the answer names first.

## Safety

The laws of M8 as changed by M9 stand. New points, each with tests:

- Law 4 state is per run. A side run never sees a job's outside text; its own-words check carries out only his last message.
- `stop_job` is refused whenever text he did not type is in view of that run.
- A tool call is accepted only from the process that serves the current run (a random token per process). A late call from a stopped process is dropped.
- Cards of two runs stand side by side; an older job never replaces the card of a newer message. Only a tap approves.
- A typed line sent while a photo job runs is his own words; the photo is not attached to it again.

An independent checker found six defects after the first merge (LP-1 to LP-6 in `tests/unit/live-probe.test.ts`); all six are fixed.

## Tests

- Unit and stress: 1050 tests, 1048 pass, 2 todo (P4a, P4b, his choice of 15 Dec). New files: `live.test.ts`, `live-fast.test.ts`, `live-fixes.test.ts`, `live-probe.test.ts`, `live-stress.test.ts`, `live-status.test.ts`, `steps.test.ts`, `picture.test.ts`, `hands-token.test.ts`, `delivery.test.ts`.
- Real-AI: `tests/real-ai/live.test.ts` (LV-1 to LV-10), `live-fast.test.ts` (FR-1 to FR-3), `hands.test.ts` (HR-1 to HR-13). Results are in PIPELINE.md.

## Known limits

- A long job is still long. The answer to "is it stuck" is now fast, the job itself is not.
- Each message of his own words now starts one more small model call (the early check), usually cut short.
- More idle Claude Code processes wait on his PC (two warm lanes, each with a deep one).
- In a chat that holds outside text in its last 20 messages, "stop that" is refused to the brain and he is pointed to /stop.
- A page the model writes with a dark-mode rule is drawn dark on a PC that is set to dark mode.

## Found by the second real-AI run (16 Dec)

- The Claude Code processes read the owner's personal Claude instructions file from his user folder. Every process is now started with `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`; the sign-in still works. Rows CE-1, CE-2.
- On Windows the tool server outlived its parent and kept working folders in use. The whole process tree is now ended at close, and folders older than a day are swept 30 s after start (`src/temp-sweep.ts`, row TS-1).
- The brain guesses the height of its page; a longer page was cut off at the bottom. Each picture is now also drawn on a taller sheet, and a page that went on under the edge is drawn at the height it needs (up to 4000). A page that stretches with its sheet is left as asked. Costs one more drawing (2 to 3 s) per picture. Rows M10-pic-12 to 15.
