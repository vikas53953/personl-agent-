# Personal agent

A private assistant you text, that will text you first. One owner, your own keys, running on a machine you control.

**Status:** Sprint 1, day one. The walking skeleton works end to end: you send a message on Telegram, Claude answers, and only you can talk to it. Memory, reminders, the morning brief and Gmail/Calendar come next in this sprint.

- Plan and decisions: [PIPELINE.md](PIPELINE.md)
- Research, architecture, spec, design, backlog: [docs/foundation](docs/foundation)
- Try it on your PC: [docs/TEST-DAY1.md](docs/TEST-DAY1.md)

## Run it

Needs Node.js 22.13 or newer.

```
npm install
copy .env.example .env      (macOS/Linux: cp .env.example .env)
npm start
```

Fill in `.env` first. The first start prints a 6-digit pairing code.

## Safety rules the code keeps

1. Owner only. Strangers get no reply and cause no model call.
2. No open port. The agent dials out to Telegram, Claude and, once you connect it, Google (read-only mail and calendar); nothing dials in.
3. Keys live in `.env` on your machine, which git ignores. They never go into a prompt or the audit log.
4. Every model call, send and dropped message is written to the audit log.

## Tests

```
npm test            fast checks with a scripted stand-in (a pre-check only)
npm run test:real   scripted conversations with the real Claude (needs credentials)
```

Only `test:real` plus the owner's own test counts as proof that a feature works.
