# A5. Backlog + sprint plan

A sprint is a few days and ends with a test on the owner's PC. Each feature is built in its own worktree and branch, one small PR each, never on main, at most 5 lanes. The builder model is never the tester.

## Sprint 1 = MVP (waiting for owner's confirmation)

| Order | Item | Why this order |
|---|---|---|
| Day 1 | Walking skeleton: Telegram "hi" to real Claude and back, on his PC, CI, one real-AI test | Proves the riskiest plumbing first |
| 2 | F1 Chat on Telegram, owner only | Everything else rides on it |
| 3 | F3 Reminders + morning brief | First time it texts first |
| 4 | F2 Memory he can see and edit | Makes it personal |
| 5 | F4 Gmail + Calendar read-only | Makes the brief worth reading; carries the injection tests |
| End | Private test build + his test script | Owner test gates Sprint 2 |

## Later sprints (drafts, reordered freely until picked)

| Sprint | Theme | Features |
|---|---|---|
| 2 | Second channel + first actions | WhatsApp adapter; Approve buttons; send email and create events with approval; photos and documents in; always-on host |
| 3 | Third channel + voice | iMessage adapter (route decided first); voice notes in and out |
| 4 | Real proactivity | Background "anything need attention?" check; watchers; follow-ups on dropped threads |
| 5 | Errands | Sandboxed browser for booking and forms; credential vault; MCP connectors |
| Release | v1.0 | Installer smoke test on the target machine, a short pause window, then one week of daily use with no major bug |

## Backlog (unscheduled)

Group chats, payments with one-time cards, phone calls, agent-to-agent, shareable pages, health and smart-home connectors, multi-user.

## Parked on purpose

- Third-party skill marketplace: main source of malware in look-alike projects.
- Open control panel on a port: main source of exposed installs.
