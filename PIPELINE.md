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
| F1 Chat on Telegram (web search, /stop, spend cap) | | | |
| F3 Reminders + morning brief | | | |
| F2 Memory | | | |
| F4 Gmail + Calendar read-only | | | |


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

## Open questions (waiting on owner)

1. From Sprint 2 the agent moves to an always-on server. Claude Code with a plan sign-in there, or an API key? (Max plans include monthly API credits.)
2. iMessage route (asked again when Sprint 3 starts).
3. Name and personality of the agent.

## Owner setup items (only he can do these)

- **Now, for the day-one test:** Telegram bot token from @BotFather; Claude API key with a monthly spend limit. Both go in `.env` on his PC.
- **Now, for real-AI proof in CI:** add the same Claude key as the repository secret `ANTHROPIC_API_KEY` (GitHub: Settings, Secrets and variables, Actions).
- **Before F4:** Google OAuth client (read-only Gmail and Calendar).
