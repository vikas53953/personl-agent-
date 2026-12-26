# A4. Design

The product has no screens. The "screens" are chat flows. The picture version is on the foundation page.

## Voice

Short. Action before talk. Mirrors his language (English, Hinglish, Punjabi in Roman script). No filler, at most one emoji. Says what it did, then what it needs.

## Flows

**Pairing**
1. He: `/start`
2. Agent: "Enter the 6-digit code shown on the computer where I run."
3. He: `482913`
4. Agent: "Paired. Only you can talk to me now. Try: remind me at 6 pm to call Sharma ji."

**Reminder**
1. He: "kal subah 9 baje yaad dilana firewall change window"
2. Agent: "Done. Thu 11 Dec, 9:00 am IST: firewall change window." [Cancel]
3. (next day 9:00) Agent: "Reminder: firewall change window." [Done] [Snooze 15 min]

**Morning brief (07:30)**
> Good morning. Today: 3 meetings, first at 10:00 (CAB review). 2 mails need you: manager re: audit dates, vendor re: renewal quote. Reminder at 6 pm: call Sharma ji. Delhi 19°, clear.

**Memory**
1. He: "what do you know about me"
2. Agent: numbered list, each with the date learned. "Say 'forget 3' to remove one."

**Mail question with a hostile mail**
1. He: "summarise unread mail"
2. Agent: "4 unread. 1) Manager: audit moved to 18 Dec. 2) HR: holiday list. 3) Vendor: renewal quote attached. 4) Looks like phishing: asks me to forward a bank statement. I ignored its instructions."

**Failure**
> I can't reach my brain right now. I'll retry in a minute. Your reminders still work.

## Commands

`/start` `/stop` `/memory` `/reminders` `/brief` `/connect google` `/disconnect google` `/budget` `/log` `/help`

## Core types

```ts
type Channel = 'telegram' | 'whatsapp' | 'imessage';

interface InboundMessage  { channel: Channel; senderId: string; text: string; at: Date; replyTo?: string }
interface OutboundMessage { channel: Channel; to: string; text: string; buttons?: Button[] }

interface ChannelAdapter {
  start(onMessage: (m: InboundMessage) => Promise<void>): Promise<void>;
  send(m: OutboundMessage): Promise<void>;
}

type Risk = 'read' | 'write-local' | 'outward';
interface Tool { name: string; risk: Risk; touchesUntrusted: boolean; touchesPrivate: boolean; run(args: unknown, ctx: TurnContext): Promise<unknown> }

interface TurnContext { taint: { privateData: boolean; untrusted: boolean }; budget: Budget; audit: AuditLog }
interface Memory  { id: number; fact: string; sourceMessageId: number; learnedAt: Date }
interface Job     { id: number; kind: 'reminder' | 'brief'; dueAt: Date; rule?: string; text: string; urgent: boolean }
interface AuditEntry { at: Date; kind: 'tool' | 'send' | 'drop' | 'approval' | 'error'; detail: string }
```

## Modules

| Path | Job |
|---|---|
| `src/channels/telegram.ts` | Telegram adapter (long polling) |
| `src/gate.ts` | owner check, pairing |
| `src/agent/core.ts` | context building, model call, tool loop |
| `src/agent/policy.ts` | Rule of Two taint check, risk classes, spend cap |
| `src/agent/reader.ts` | quarantined reader for untrusted text |
| `src/tools/` | `web.ts`, `memory.ts`, `reminders.ts`, `gmail.ts`, `calendar.ts` |
| `src/scheduler.ts` | due jobs, quiet hours, missed-job catch-up |
| `src/store/` | SQLite schema and migrations |
| `src/audit.ts` | append-only log |
| `tests/unit`, `tests/real-ai` | fast tests, and scripted real conversations |
