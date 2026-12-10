# PIPELINE: Personal agent                      updated: 2026-12-10 UTC

Working name: **Saathi** (placeholder, owner picks the real name).
Flow followed: owner's standard pipeline (A Foundation, B Sprint 1 = MVP, C sprint loop, D release).

| # | Phase | Status | Where |
|---|-------|--------|-------|
| A1 | Research | done | docs/foundation/01-research.md |
| A2 | Architecture + full feature map | done (draft) | docs/foundation/02-architecture.md |
| A3 | Spec + Definition of Done (MVP only) | done (draft, not frozen) | docs/foundation/03-spec-mvp.md |
| A4 | Design (chat flows, types, modules) | done (draft) | docs/foundation/04-design.md |
| A5 | Backlog + sprint plan | done (draft) | docs/foundation/05-backlog.md |
| B | Sprint 1 = MVP | **waiting: owner confirms the 3-4 MVP features** | foundation page |
| C | Sprint loop | blocked until B is confirmed | |
| D | Release | | |

No code exists yet. Nothing is built before the owner confirms the MVP picks.

## Decisions

| id | kind | question | answer | source |
|----|------|----------|--------|--------|
| D-01 | direction | What does "Instinct like agent" mean? | Reading taken: a private, single-owner, proactive assistant he texts, modelled on Instinct (instinct.com). Not a public multi-user service. | reading of owner's message 2026-12-10 "Build me Instinct like agent via whatsapp/ telegram / and iMessages"; **to be confirmed** |
| D-02 | mechanical | Language and runtime | TypeScript on Node.js 22 LTS | mechanical |
| D-03 | mechanical | Storage | One SQLite file on the host disk | mechanical |

## Open questions (waiting on owner)

1. Confirm the 4 MVP features (or swap one).
2. Confirm D-01: just for you, not a product for other people.
3. WhatsApp route: spare number linked like WhatsApp Web (works, small ban risk) or official Business API (policy grey area, proactive texts need paid templates).
4. iMessage route: do you own a Mac that can stay on? If not, a paid iMessage line (about $100 a month) or leave iMessage for later.
5. Where it lives after the first test on your PC: your PC only, or a small always-on server.
6. Repo is public today. Recommended: make it private before any build.
7. Name and personality of the agent.

## Owner setup items (only he can do these, needed at Sprint 1 start)

- Telegram bot token from @BotFather
- Anthropic API key with a monthly spend limit
- Google OAuth client (read-only Gmail and Calendar)
