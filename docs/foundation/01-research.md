# A1. Research

Checked 2026-12-10. Evidence labels: [site] vendor's own page, [press] news or review, [docs] official docs, [paper] research paper.

## 1. The problem

One person wants an assistant that lives in the chat apps he already opens all day, remembers him, texts first when something needs attention, and can act for him, without handing his mail, calendar and logins to a startup's cloud.

## 2. The reference: Instinct

| Fact | Detail | Evidence |
|---|---|---|
| What it is | "A personal assistant that understands what you're working on and what's important to you." No app. You text or call it. | [site] instinct.com |
| Channels | iMessage, SMS, WhatsApp, phone calls, email | [press] The Verge 2026-10-09, Built In 2026-10-21 |
| How it acts | Runs on a persistent cloud computer with a browser and saved logins. Uses official APIs for Google Workspace, and reads screens and clicks for sites with no API. | [press] Sacra, Vellum via jonathanai.io |
| Signature trait | Proactive. It starts the conversation: flight check-in, forgotten reservations, dropped threads. | [press] the-ai-future.com review, eesel |
| Other features | Credential vault, 2-step codes, its own email address, one-time payment cards (Stripe Link), concierge phone calls, group chats, agent-to-agent network, shareable "Files" pages | [press] TechCrunch 2026-09/10, cellcog.ai |
| Access and price | Invite-only beta, free, no price list | [press] aissist.io 2026-12-07 |
| Weak spots | Model training on by default. Disconnecting an account does not delete its data. Reports of actions taken without confirmation. Terms put most risk on the user. | [press] TechCrunch 2026-08-24, jonathanai.io |

What makes it feel good, in order: (1) no new interface, (2) it texts first, (3) it finishes the job instead of giving instructions, (4) short replies, more action than talk.

## 3. What already exists

| Product | Channels | Model | Lesson for us |
|---|---|---|---|
| Instinct | iMessage, SMS, WhatsApp, calls | Hosted, free beta | Target feel. Deep access is also its biggest risk. |
| Poke | iMessage, RCS, Telegram, WhatsApp (some markets) | Hosted, free / $19 / $199 | "Recipes" = plain-text automations. Uses a paid iMessage relay (Linq). |
| Martin | SMS, WhatsApp, email, Slack | Hosted, from $21/mo | Daily summary of what needs attention. |
| Meta Muse | WhatsApp | Hosted | Meta keeps WhatsApp for its own general assistant. |
| OpenClaw | WhatsApp, Telegram, iMessage + 26 more | Open source, self-hosted | Closest to what we are building. Proves the gateway + channel adapter + automations shape. Also proves how it goes wrong (section 5). |
| Hermes Agent | Telegram, WhatsApp, Slack | Open source, self-hosted | Built-in cron, sandbox back ends. |

## 4. The three channels (this decides the plan)

| | Telegram | WhatsApp | iMessage |
|---|---|---|---|
| Official bot route | Bot API. Free. AI bots welcome. [docs] | Business Platform. General-purpose AI assistants barred since 2026-01-15, at Meta's sole discretion. [docs/press] | None. Messages for Business needs an approved provider and a live human agent. [docs] |
| Can it text first? | Yes, any time after you press Start once | Only inside 24 h of your last message. After that, paid pre-approved templates. | Depends on route |
| Unofficial route | not needed | Link a number like WhatsApp Web (Baileys library). Against WhatsApp terms for bots; number can be banned. OpenClaw does this and advises a dedicated number. | A Mac signed in to Messages (tools: `imsg`, `imessage-kit`). Needs Full Disk Access. Basic send/receive works without weakening macOS security. |
| Paid route | not needed | none that fixes the policy | Hosted line: Sendblue about $100 per line per month, Linq about $250 |
| Inbound ports needed | None (long polling) | None with linked device; a public webhook with the official API | None on a local Mac |
| Risk | Low | Medium (ban of the spare number) | High (needs Apple hardware or a monthly fee) |

Conclusion: Telegram is the only channel that is free, allowed, proactive and needs no open port. It goes first. WhatsApp second on a spare number. iMessage third and needs a hardware or money decision.

## 5. What goes wrong with this kind of agent

| Failure | Evidence | Our rule |
|---|---|---|
| Prompt injection through content the agent reads (email, web pages). A spoofed email got an OpenClaw agent to send its config file with all keys. | [press] Snyk 2026-01-27 | Content is never instructions. Email is read by a model call that has no tools. |
| "Lethal trifecta": private data + untrusted content + a way to send data out, all in one turn | [paper] arXiv 2605.23330 (Rule of Two) | At most two of the three in any turn, enforced in code, not in the prompt. |
| Exposed control panels: 21,000+ OpenClaw gateways reachable from the internet | [paper] CSA research note | No listening port at all in the MVP. |
| Malicious add-on skills: 341 found in two days, about 12% of the marketplace | [paper] CSA / Trend Micro | No third-party skills. Tools are code in this repo, reviewed in a PR. |
| Poisoned memory keeps the attack alive across restarts | [paper] arXiv 2604.04759 | Memory is written only from the owner's own words, and he can list and delete it. |
| Actions nobody confirmed | [press] TechCrunch 2026-08-24 | Anything that leaves the machine (send, book, buy, delete) needs a tap on Approve. |
| Compounding errors: 10 steps at 97% each succeed 74% of the time | [press] the-ai-future.com | Short tasks first. Long browser errands come last. |

## 6. Constraints

- The first test host is a Windows PC. iMessage cannot run from it.
- The agent must be small enough for its owner to audit end to end.
- Security posture: default deny, least privilege, audit trail.
