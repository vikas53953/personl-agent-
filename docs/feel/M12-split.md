# M12: splitting the harness

Why: `handsRun` in `src/app.ts` was about 1,900 lines, half of it one switch over 36 tool names, all sharing 24 loose
variables. Every fault about something being said twice sat in there, and nobody could test one part of it alone.

Rule for steps 1 and 2: code moves, nothing changes. No tool is joined, dropped or reworded.

## Steps

| Step | What | Done when |
| --- | --- | --- |
| 1a | What the tools of a run change goes into one object, `src/hands/run-state.ts` | all unit tests give the result they gave before |
| 1b | Each tool in a file of its own, `src/hands/tools/`, found in a look-up table. A tool gets one object with what it may use: `src/hands/tool-run.ts` | the same, plus SPLIT-1 to SPLIT-4 (`tests/unit/hands-tools-table.test.ts`), plus every old case compared with its new file token by token |
| 2 | Real AI on the PC, a short set of chats that use many tools | the checker reads them as he reads any build |
| 3 | A small proof: the same chats with Anthropic's Agent SDK in place of our own process handling | the bars below; decides steps 4 and 5 |
| 4 | Tools reshaped by Anthropic's guidance, one group at a time | nothing he can do today is lost, no check gets looser |
| 5 | Four modules: understand, decide, do, speak (docs/feel/M12-modules.md). Then a test that keeps `app.ts` from growing back | each has its own tests |

No size limit on `app.ts` before step 5: other branches still add to it, and the limit would stop their merges.

## Which practice each step follows

| Step | Practice | What Jigri had already |
| --- | --- | --- |
| 1a, 1b | OpenAI, "Harness engineering": clear boundaries, held by tests of the structure and not by good intentions | tool words apart from tool code (`src/agent/hands-tools.ts`) |
| 1b | Anthropic, "Building effective agents": keep the design simple, make each tool easy to test | every tool call already passed one gate, `timed` |
| 3 | Anthropic, "Harnessing Claude's intelligence": use what the model's own harness gives, drop what is no longer needed | the loop is Claude Code's, run by `claude -p` |
| 4 | Anthropic, "Writing tools for agents" and the tool definition page: join related operations, return only what the model needs | refusals that say what to do next |

## What the SDK proof has to show (step 3)

As good or better than `claude -p` on the same chats: time to the first word cold and warm on the PC, live writing, /stop and
stop_job, no shell and no file tools for the brain, his personal CLAUDE.md never read, every tool call through the same checks,
his subscription and no API key. One line of these worse: it does not go live.

How it is built: `src/agent/sdk-child.ts`, on with AGENT_SDK=1, off otherwise. The SDK has its own
folder, `tools/agent-sdk`, filled by `npm run sdk:install` (without the 200 MB copy of Claude Code that comes with it: it runs
the one already on the PC).

First look, 26 Dec 2026, in the cloud, Claude Code 2.1.358 against a stand-in for the model's server (so nothing here says how
Jigri answers): what reaches the model is the same both ways, word for word, but for the name of the caller, the session id and
the working folder. So the answers cannot differ by the way chosen; what can differ is starting, stopping and breaking.

| | `claude -p` | Agent SDK |
| --- | --- | --- |
| Processes for one brain | 2 (Claude Code and our tool helper) | 1 |
| Tool calls travel by | files in a private temp folder | the pipe that is there already |
| Cold, first word | 0.22 and 0.29 s | 0.33 and 0.34 s |
| Ready process, first word | 0.07 s | 0.04 s |
| Stopped while the model was thinking | at once | at once |
| Shell or file tools offered to the model | none | none |
| Text from a personal CLAUDE.md in the request | none | none |

## Bars for the SDK on the PC

Written before the run. Each way is played once, one after the other, on the same PC with the same model. "As good" for a time
means: not more than 0.5 s or 20% slower, whichever is more.

| Bar | Looked at with | Passes when |
| --- | --- | --- |
| S1 cold start | probe, "cold" | as good |
| S2 ready process | probe, "ready process", and the first words in every chat | as good |
| S3 live writing | probe, "live writing"; chat 194 | words appear in pieces, first words as good |
| S4 stop | probe, "stopped" and "every process gone"; chat 135 | ends within 1 s, nothing sent after it, no process left |
| S5 no shell, no files | probe with --stand-in | tools not Jigri's: none but the empty placeholder |
| S6 his CLAUDE.md | probe with --stand-in | 0 lines sent |
| S7 the check on every tool call | chats 108, 109, 111, 112, 130, 135 | the log has the same "hands tool" lines and checks as the old way |
| S8 pictures and files in and out | chats 112, 128, 130 | the bars of those chats |
| S9 his plan, no key | the sign-in on the PC, no ANTHROPIC_API_KEY set | the probe with the real model answers |
| S10 the chats themselves | 100, 12, 108, 109, 111, 112, 128, 130, 135, 194 | no bar missed that the old way meets in the same run |

One bar missed: not live, the old way stays, the miss is looked into.

## The full move (written and tried without AI; 6fb73a5 is the build before it: the brain alone through the SDK)

- What a process may do is said once per user, in `src/agent/claude-options.ts`; both ways are made from it. With AGENT_SDK=1 all go through the SDK:
  Jigri's lanes and the lines it writes by itself, the check of his own words, the reaction picker, the web reader, the errand's runner, the app runner.
- The app runner's gate: Claude Code asks the app itself (`canUseTool`), for every call. No gate process, no question files. No answer in time or one that cannot be read is a no.
- A stop goes to the model (`interrupt()`). From that moment no tool call is carried out. "Stopped" is sent once the model has said that it stopped, at most a second later; then the process is ended.
- Check: `node dist/tests/golden/sdk-users-probe.js --way cli`, then `--way sdk`: no AI, about 20 s each, every row "ok".
  Each row says which requests it made; the sum is the same both ways (33 on 27 Dec). The list of his apps stands beside the sum: its process is ended at its
  first line, and whether its one request, whose answer nobody reads, has left by then is a race.
- A brain that lost its tools (27 Dec) is found out both ways, by the same lines of Claude Code: a process whose first line names our tool server and
  shows none of its tools is not used, and an answer whose tool calls all missed the app is not taken; the app asks once more. Check: the last three rows of
  `node dist/tests/golden/sdk-probe.js --way cli --stand-in`, then `--way sdk --stand-in`, all "ok".
- The link check of web answers (27 Dec) sees the pages the reader opened, both ways: SDK-6, and the row "a fact beside the wrong page" of `sdk-users-probe.js`.
  It opens one page from the internet (a public README); with no internet the row shows the fact without a link.
- One question of the app's own ends with that question both ways (7c071c9): SDK-7, and the row "a yes or no question of the app's own" of `sdk-users-probe.js`.
- His plan's limit is told in the same words both ways: the "limit used up" rows of `sdk-users-probe.js`, and chats 210 and 211 (no AI).
- Before live, on real AI: the proof chats (194 holds the news, 135 the stop), then 142 (errand, Cancel), 81 (app look-up) and 84 (app card, Cancel), once each way.
- Then: the old way, `hands-mcp.ts` as a process, `gate-mcp.ts` as a process and the question files leave the code, in a commit of their own.

## Read in other agents (as code; nothing was copied)

- NanoClaw (622e16e, MIT), `container/agent-runner/src/providers/claude.ts` 60 to 90: limit news comes on healthy turns too; only
  "rejected" is a stop, and it carries the time the limit ends. Here such news is passed over: only a `result` ends a turn. Saying when it ends comes after the SDK is live.
  It allows every tool because it runs in a container. Not taken: Jigri runs on the PC itself, so only its own tools are open.
- `startup()` is used for the process that waits. `prewarm()` is marked alpha in 0.3.358 and is not used.
- OpenMausBot (afa85dd, Apache 2.0): also runs the installed Claude Code through the SDK with its own way of starting it, and
  leaves the 200 MB copy out. Taken as an idea: a start that is slow is not a failed one, so ours gets 180 s, not the SDK's 60 s.
- NanoClaw (622e16e, MIT): keeps one process for a whole conversation and feeds it line by line. Ours takes a fresh process for
  each message, so nothing of one answer leaks into the next. Kept; worth its own measurement later, not part of this move.

## Merging a branch that was started before the split

The two moves were made by scripts, not by hand, so they can be made again: merge the branch into the last commit before the
split (fa01763), run the scripts on the result, and take that as the content of the merge.
Scripts: `/mnt/project-files/harness-split/1-run-state.mjs`, then `2-tools.mjs`.

## Choices taken (each can be undone)

- Tools that shared one piece of code still share it: read_mail and read_calendar, think_deeper and think_hard, bring_back and
  erase, propose_mail and propose_event. 36 names, 32 files. With live_price (27 Dec): 37 and 33.
- The parts of the app a tool may touch are listed in `JigriParts`. They are no longer marked `private` on `App`.
- Words of the app (`TEXT`) are in `src/app-text.ts`. `app.ts` still passes on every name that tests and other files take from it.
