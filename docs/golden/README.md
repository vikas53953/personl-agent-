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

## Memory scripts (G11, G17), 18 Dec 2026

- `tests/golden/memory-script.ts`: what the owner sends. Week script (chat 19): 20 invented things said in passing
  inside ordinary messages, filler chat between them, a restart of the bot, then 20 questions in other words.
  Correction script (chat 61): 10 things told and then corrected or withdrawn in plain words ("that's wrong, it's
  may 2027", "forget that"), a restart, "what all do you know about me?", then 10 questions.
- `tests/golden/memory-judge.ts`: the judge (a real model call) and the score in the page's terms.
  G11 passes at 19 of 20 with no form-like line; G17 at 10 of 10 with the view clear, complete, clean and plain.
- `tests/golden/memory-run.ts`: `node dist/tests/golden/memory-run.js <folder>` scores recorded transcripts.
  In a recording the restart is one event of kind `state` whose text starts with `@restart`. The shared player (`play.ts`) plays them as chats 19, 60, 61 and 62 (`--chats 19,60,61,62`).
- `tests/real-ai/memory.test.ts`: the quick loop on the owner's PC with real Claude. It drives the App directly, not
  the Telegram path, so it never counts as done; done is the same scripts recorded on the live Telegram bot.
