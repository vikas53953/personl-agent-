# A2. Architecture + full feature map

## Main parts

```
 Telegram ─┐                                        ┌─ Claude (Anthropic API)
 WhatsApp ─┼─ Channel adapters ─ Gate ─ Agent core ─┼─ Tools (reviewed code in this repo)
 iMessage ─┘   (one per app)    (who?)  (the brain) └─ Quarantined reader (no tools)
                                  │          │
                              Scheduler   Store (SQLite: messages, memory, jobs, audit)
                              (texts first)
```

| Part | Job | Notes |
|---|---|---|
| Channel adapter | Turns each app's messages into one common shape and back. `receive`, `send`, `identify`. | All app-specific rules stay inside the adapter. Adding WhatsApp or iMessage later touches no other part. |
| Gate | Drops every message that is not from the paired owner. | Default deny. Pairing by one-time code shown on the host console. |
| Agent core | Builds the context (profile, memory, recent chat), calls Claude, runs the tool loop, writes the reply. | One conversation thread across all channels. |
| Tools | What the agent can do. Each tool has a risk class: `read`, `write-local`, `outward`. | `outward` tools always pass through the approval step. |
| Quarantined reader | A separate model call with no tools that turns untrusted text (email bodies, web pages) into a short structured summary. | The main agent never sees raw untrusted text. |
| Scheduler | Wakes the agent at set times (reminders, daily brief, later a "does anything need attention?" check). | Jobs live in the store and survive restarts. |
| Store | One SQLite file. | Secrets are not in it. |
| Audit log | Append-only record of every tool call, approval and outgoing message. | Owner can ask "what did you do today?" |

## Data

| Table | Holds | Retention |
|---|---|---|
| `owner` | paired chat ids per channel | until unpaired |
| `messages` | chat history | 90 days, then summarised |
| `memories` | facts about the owner, each with the message it came from | until he deletes |
| `jobs` | reminders and schedules | until done or cancelled |
| `audit` | tool calls, approvals, sends | 1 year |
| `oauth_tokens` | Google refresh token, encrypted with a key from the OS keystore | until disconnected |

## Security rules (laws the build may not break)

1. **Owner only.** Unknown senders get no reply and no model call.
2. **No open port.** The agent dials out; nothing dials in.
3. **Content is data.** Text from email, web or files never becomes an instruction.
4. **Rule of Two.** A turn may combine at most two of: private data, untrusted content, a way to send data out. Enforced in code: once a turn has touched email, web fetch is switched off for that turn.
5. **Approve before outward.** Send, book, buy, delete: one tap on Approve, every time.
6. **Least privilege.** Read-only scopes first. Write scopes are added per feature.
7. **Secrets stay out of the model.** Keys are never placed in a prompt or a log.
8. **Everything is logged, and there is a stop word.** `/stop` halts all running and scheduled work.
9. **Spend cap.** A daily budget; at the cap the agent says so and waits.
10. **No third-party skills.** New abilities arrive as reviewed code.

## Riskiest areas (ranked)

| # | Risk | Why | First answer |
|---|---|---|---|
| 1 | Prompt injection via email and web | The agent reads text written by strangers | Laws 3, 4, 5; real-AI attack tests in the Definition of Done |
| 2 | iMessage | No official route, needs a Mac or a monthly fee | Decide route before Sprint 3; adapter interface proven on two channels first |
| 3 | WhatsApp | Official route barred or template-bound; unofficial route can lose the number | Spare number, owner-only, low volume |
| 4 | Always on | Proactive texts need the host running | First on his PC, then a small server or a mini PC |
| 5 | Proactive noise | An agent that texts too much gets muted | Quiet hours, a daily cap on unprompted texts, "nothing to report" stays silent |
| 6 | Cost | Scheduled checks call the model all day | Law 9, cheaper model for routine checks |

## Full feature map

`MVP` = proposed Sprint 1. Numbers are the suggested sprint.

| Area | Feature | Sprint |
|---|---|---|
| Channels | Telegram | **MVP** |
| | WhatsApp | 2 |
| | iMessage | 3 |
| | Voice notes in, voice notes out | 3 |
| | Group chats | later |
| Brain | Chat with real Claude, English / Hinglish / Punjabi | **MVP** |
| | Web search with sources | **MVP** (inside chat) |
| | Memory he can see and edit | **MVP** |
| | Photos and documents as input | 2 |
| Proactive | Reminders and schedules | **MVP** |
| | Morning brief | **MVP** |
| | "Anything need attention?" background check | 4 |
| | Watchers (mail from X, a price, a page change) | 4 |
| | Follow-ups on dropped threads | 4 |
| Connectors | Gmail + Google Calendar, read-only | **MVP** |
| | Drive, Notion, others through MCP | 5 |
| Actions | Draft and send email, create calendar events (with Approve) | 2 |
| | Browser errands in a sandbox (book, order, fill forms) | 5 |
| | Payments with one-time cards | later |
| | Phone calls | later |
| Trust | Owner pairing, audit log, `/stop`, spend cap | **MVP** (groundwork in every feature) |
| | Approval buttons for outward actions | 2 |
| | Encrypted credential vault | 5 |
| Ops | Runs on his PC, starts with one command | **MVP** |
| | Always-on host, health alert | 2 |
