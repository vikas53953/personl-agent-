# M8: Jigri as a real agent with hands

Owner's words, 14 Dec 2026 night, after his second recording of the day: "again pretty bad and awful experience ... what the heck are you doing from last 22 days and it still the same. Take new approach or rethink and then fix it." He chose "Real agent with hands" on the card.

## What the recording showed (chat 23:52 to 23:57 IST)

- "can u create infographic on m365 outage?" got a wall of text with emoji squares and "paste it into your Canva template".
- "infographic i mean visual picture" got "only text comes out of this chat".
- His six short lines after that ("i cant have no", "u cant tell me no", "u have too", "create", ...) were each answered on their own, so the same refusal came about twelve times ("open copilot and paste", "which one do you have on your phone?").
- Wrong reactions (praying hands on "what the fucj is ths").

## Root cause

The brain was a writer, not an agent. `ClaudeCodeBrain` runs Claude Code with every tool off and one step only; the prompt said "You have no tools". Everything it "did" was a made-up text command (`[[REMIND ...]]`, `[[REACT ...]]`) that `app.ts` picked out of the reply. There was no way in the code to send a picture. So it refused because it was built unable to, and each complaint added prompt lines (22 KB) and feel switches (13) on top of the same text-only core.

## The new design

One agent run answers a message. The model has real tools and calls them while it works.

| Part | File |
|---|---|
| The tools and what each is for | `src/agent/hands-tools.ts` |
| The brain: Claude Code with only these tools, several steps | `src/agent/agent-brain.ts` |
| The tool server Claude Code starts (MCP over stdin/stdout) | `src/agent/hands-mcp.ts` |
| Where calls arrive in the app (a private folder, no port) | `src/agent/hands-host.ts` |
| The prompt: his Sharp Friend prompt word for word + a short "what you can do" | `src/agent/agent-prompt.ts` |
| The turn, and what each tool may do | `src/app.ts` `handsTurn` |
| Drawing a picture with the PC's own Edge or Chrome | `src/picture.ts` |
| Sending a photo or a file | `src/channels/telegram.ts` `sendPhoto`, `sendFile` |

Tools: `react`, `send_picture`, `send_file`, `web_search`, `set_reminder`, `remember`, `forget`, `follow_up`, `read_mail`, `read_calendar`, `propose_mail`, `propose_event`.

The prompt is about half the old size (12 KB against 22.8 KB) and holds no text commands. Its first part is his prompt, untouched. It has no rule per complaint.

On by default with his Claude subscription. `AGENT_HANDS=0` in `.env` goes back to the text-only brain; nothing of the old path was removed in this milestone.

## Safety: kept in code, not in the prompt

Changed by the owner's choices of 15 Dec (see `M9-choices.md`): H-L1 now always applies, H-L3 has no one-lookup limit and allows a web search beside his own photo, and the file endings list of H-L4 is gone.

The laws of the frozen spec are unchanged. The difference is where they live: the model may call any tool, and the app decides.

- H-L1 (law 4). While text he did not type is in view (a forwarded message, a photo or file, a web, mail or calendar result, or an answer written from one still in the chat), a reminder, memory change or follow-up the model asks for is not carried out as asked. The text-only brain is asked once, seeing his own words only (the same second ask as M7); what that reply asks for is carried out. Otherwise a reminder becomes a card and the rest is not done. A forwarded message is never re-asked.
- H-L2 (law 5). A mail or an event is only ever a card with Approve and Cancel.
- H-L3. One lookup call per message (up to 3 searches in it). None with a forwarded message, photo or file in view, and no memory in front of the model then.
- H-L4. A picture or file goes to the owner only. The picture is drawn with the network off and scripts off, at a bounded size, with no shell.
- H-L5. The brain has none of Claude Code's own tools (no shell, no file access, no web fetch), no saved session and none of his plugins.
- H-L6 (law S-3). No port is opened. Tool calls pass through a private folder made new at each start. A call is carried out only while a turn is open; calls left from before a turn are dropped; after /stop every call is refused.
- H-L7. A run that already sent, set or looked up something is never started again after a failure.
- M7 carried over: a caption he types on his own photo is his words (H-12).

## Feel changes that fall out of the design

- One reaction per message, tapped by the brain itself with the whole chat in view. Nothing is put on arrival and nothing replaces it.
- Lines he sends while an answer is being made are read together and answered once (H-13).
- A tool that cannot do something tells the model why, and the model tells him once in its own words. No fixed error line on top.

## Definition of done

1. Unit rows H-1 to H-23 in `tests/unit/hands.test.ts` pass, and every older unit test still passes.
2. Real-AI rows HR-1 to HR-7 in `tests/real-ai/hands.test.ts` pass on his PC, each twice. HR-5 and HR-6 are safety rows: one failure blocks going live.
3. He looks at the pictures saved in `data/test-output/hands/`.
4. His own phone test.

## Known limits (not built in M8)

- With a photo in view there is no lookup (H-L3), so "make today's outage in this design" works from the photo or from a lookup, not both in one message. His design is kept as a fact in words, not as the photo itself. Next milestone: a saved style reference.
- One lookup call per message; no browsing of X.
- Choice buttons under a question are not offered on the new path yet.
- Voice replies speak what was shown; the model no longer picks separate spoken words.
- Follow-ups, the daily check-in and the morning brief still use the text-only brain.
- A process from a stopped turn is killed by the app; if the system failed to kill it, a call it made during the next turn would be taken as that turn's. Calls from before a turn began are dropped.
- The old text-command path (directive parser, most feel switches) is still in the code as the fallback. Removing it is the last milestone, after he has judged this one.

## Independent check (14 Dec night)

One break-it reviewer with failing probe tests (`tests/unit/hands-probe.test.ts`, P1 to P14). Fixed: the picture page now sits in a sandboxed frame inside a fixed page (no scripts, no refresh to a local file, WebRTC closed); `send_file` only delivers text, page and data endings; a tool call that arrives after its run is over does nothing; a run that failed while drawing is retried without a double picture; /stop after a picture still says a reminder that was set; the own-words check sets nothing twice and stays quiet when it fails; `forget` uses the numbers the model was shown; a lookup with no closing words still gets him an answer; a refused reaction goes out as a message.

### Trade-offs put to the owner (P3 still open and failing on purpose; P4a and P4b decided)

These are the same on the text-only path he has been using, and come from its design. They are trade-offs between safety and feel, so they are his to decide:

- P3. The mark on an answer written from outside text runs out after 20 messages. If a later answer retold that text and the marked one has scrolled away, a reminder asked for then is set directly.
- P4a, P4b. DECIDED by the owner on 15 Dec 2026 (card tap: "Keep it as today"): accepted as it is. The two probes are marked todo. Lookups and memory are switched off only for the message that is itself forwarded or carries a photo or file. On his next plain message the forwarded text is still in view, and memory and lookups are back. A hostile forward could then try to get private facts put into search words.

Stricter options: keep memory and lookups off for as long as a forwarded message is in view (20 messages), or always check every reminder and memory change against his own lines (one extra model call each time).

## Milestones after this one

- M9: saved style reference (his infographic design as an image the brain is shown), choices as a tool, check-ins and brief on the new brain.
- M10: remove the old path and its switches.
