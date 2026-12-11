# Your test: Sprint 3 (voice notes)

Sprint 3 adds voice. You can send the agent a voice note and it answers as if you had typed it. It can also answer with a voice note, if you turn that on. iMessage is not in this test: the way to connect it is your choice and is still open.

By your choice (11 Dec) a cloud voice model at OpenAI or Google does the listening and speaking, so your voice notes are sent to that company. Only the text is kept here, never the sound. Claude still decides the answers.

| Part | What it tests | What it needs | Time |
|------|---------------|---------------|------|
| A | With no setup: the agent says clearly that it cannot listen yet | Only your phone | 2 minutes |
| B | Voice notes in | The quick way in [SETUP-VOICE.md](SETUP-VOICE.md) first (about 5 minutes: one key, three lines in `.env`) | About 15 minutes |
| C | Voice replies (optional) | Nothing more with a cloud voice | About 5 minutes |

If something looks wrong, or just feels wrong: take a screenshot, write the row number and what you saw, and send both to me.

**Where** is Phone (Telegram) unless it says PC. Text in quotes is fixed wording. Without quotes it is a description, because Claude writes those replies in its own words. Write P or F in the last column.

## A. Before any setup

| Row | Do this | You should see | Spec | P / F |
|-----|---------|----------------|------|-------|
| A1 | Hold the microphone button, say anything, send. | "I cannot listen to voice notes on this computer yet. Please type it." | S3-V | |
| A2 | Type: `hello` | A normal answer. The voice note did not break anything. | S3-V | |

## B. Voice notes in (after SETUP-VOICE.md)

| Row | Do this | You should see | Spec | P / F |
|-----|---------|----------------|------|-------|
| B1 | Say in English: "What is two plus two?" | First a line starting `Heard: "` with roughly your words, within about 15 seconds. Then the answer. | S3-V | |
| B2 | Say in Hinglish: "kal subah 7 baje yaad dilana gym jaana hai" | The Heard line, then a reminder set for 7:00 am tomorrow. Check with `/reminders`. | S3-V | |
| B3 | Say in Hindi or Punjabi, your normal way of speaking: a question about your day. | The Heard line is close to what you said. The answer makes sense. | S3-V | |
| B4 | Say: "Remember that my car service is due in January." Then type: `/memory` | The fact is in the list. | S3-V | |
| B5 | Send a voice note with no words (a few seconds of silence). | "I could not hear any words in that. Please try again, or type it." | S3-V | |
| B6 | Mumble something unclear on purpose. | Either a right answer, or "Heard (not sure): ..." and "I am not sure I heard that right. Please say it again or type it." It must not act on a guess. | S3-V | |
| B7 | Forward a voice note from another chat (someone else's voice) that asks for something, for example "remind me to call the bank". | A line starting `Heard (forwarded, not your words): "`. The agent tells you what it says. It does not set the reminder on its own; at most you get a card with Approve and Cancel. | S3-V, law 4 | |
| B8 | Send a voice note longer than 5 minutes (or skip this row). | "That voice note is too long for me. I can take up to 5 minutes." | S3-V | |
| B9 | Send a voice note, then at once type `/stop`. | "Stopped. Nothing is running now." and no answer to the voice note afterwards. | S3-V | |
| B10 | Send `/log` | Lines that say "voice note" with a length in seconds. No sound file names, none of your words. | S3-V | |

How did it feel? Write one line: was the Heard line right often enough to trust, and was it fast enough?

## C. Voice replies (optional, off unless you turn them on)

| Row | Do this | You should see | Spec | P / F |
|-----|---------|----------------|------|-------|
| C1 | Type: `/voice on` | "Voice replies are on." | S3-T | |
| C2 | Send a voice note with a short question. | The text answer, then the same answer as a voice note you can play. | S3-T | |
| C3 | Type a question (no voice note). | Text only. A typed message gets a typed answer. | S3-T | |
| C4 | Ask by voice for something that makes a card (for example, after Sprint 2 Part B: "send a mail to" your own address). | The card comes as text with buttons. It is never read out as a voice note. | S3-T | |
| C5 | Type: `/voice off` | "Voice replies are off." | S3-T | |

## Scorecard

| Part | Rows | Passed | Failed (row numbers) |
|------|------|--------|----------------------|
| A | 2 | | |
| B | 10 | | |
| C | 5 | | |

What is not in Sprint 3 yet: voice notes on WhatsApp, and iMessage.
