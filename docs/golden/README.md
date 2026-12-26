# Golden chats (Step 0, 18 Dec 2026)

The owner's approved page (version 10) defines the goal, the constraints and what "done" means. The golden
chats turn that page into something measured on the real bot.

- `tests/golden/chats.ts`: the 30 golden chats, the bars each must meet and the goal lines it checks.
  Chats marked `reference` are also sent to the reference apps; the others are played on the bot only. Every line is made up.
- `tests/golden/transcript.ts`: the recording format. One JSON file per app and chat: every bubble, reaction and
  status line with its time since his first message. Transcripts are recorded from the real apps only.
- `tests/golden/judge.ts`: the blind judge. Bars per chat, a blind A/B pick against each reference app, and the
  emoji grader on reactions that stayed. Every verdict is a real model call through his Claude sign-in.
- `tests/golden/score.ts`: the scorecard, one line per goal: pass, fail or not measured. Not measured is never a pass.
- `tests/golden/run.ts`: `node dist/tests/golden/run.js <folder of transcripts>` writes `scorecard.md` and `verdicts.json`.

Rules (his words, 18 Dec): every test uses the real AI through his Claude subscription; no fake or mocked tests;
nothing counts as done on the strength of a fake test. Done is measured on the live Telegram bot, and only after
his own yes on his phone.

State: the judge has been type-checked and its plain parts (reading, timing, blinding, counting) checked by hand.
It has NOT yet been run with real AI, and no transcript has been recorded yet.
