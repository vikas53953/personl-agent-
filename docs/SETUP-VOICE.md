# Voice notes: setup

This lets you send the agent a voice note on Telegram instead of typing. There are two ways. With a cloud speech service (Sarvam, OpenAI or Google, below) your voice notes are sent to that company. With the on-your-PC way at the end of this page, your voice never leaves the PC.

Marks: **(PC)** means do it on the computer where the agent runs. **(Phone)** means do it in Telegram on your phone.

It needs about 1 GB of downloads and about 2 GB of free memory while a voice note is being heard.

## Sarvam (the pick taken on 19 Dec; made for mixed Hindi and English)

Nothing to download. Sarvam, an Indian speech company, listens to your voice note and speaks the answer in an Indian voice. Claude, on your plan, still decides what the answer is. Your voice notes are sent to Sarvam. You get Rs 100 of free credit at sign-up; after that a voice note with a spoken answer costs about Rs 1. There is no monthly fee.

1. **(Computer)** Sign up at dashboard.sarvam.ai and create an API key.
2. **(PC)** Open the `.env` file in the agent's folder and add these lines, with your key after the last `=`:

   ```
   VOICE_ENABLED=1
   VOICE_CLOUD=sarvam
   SARVAM_API_KEY=
   ```

3. **(PC)** Save and restart the agent. Never send the key in a chat.
4. **(Phone)** Send a voice note. Jigri answers it, and a voice note comes back with the answer. Send `/voice off` if you want text only.

To try another voice, add `VOICE_CLOUD_VOICE=` with a voice name from Sarvam's voice list, and restart. `VOICE_CLOUD_TTS_MODEL=bulbul:v3` switches to the older voice model, which has its own voice names.

## The quick way: a cloud voice model (your choice, 11 Dec)

Nothing to download. A voice model at OpenAI or Google listens to your voice note and speaks the answer. Claude, on your plan, still decides what the answer is. Your voice notes are sent to the company you pick, and each one costs a little (well under one US cent for a short note).

1. **(Computer)** Make a key.
   - OpenAI: sign in at platform.openai.com, add a little credit, open "API keys", create a key.
   - Google: sign in at aistudio.google.com, press "Get API key". The free tier is enough to start; on the free tier Google may use what you send to improve its products.
2. **(PC)** Open the `.env` file in the agent's folder and add these lines, with your key after the `=`:

   For OpenAI:

   ```
   VOICE_ENABLED=1
   VOICE_CLOUD=openai
   OPENAI_API_KEY=
   ```

   For Google:

   ```
   VOICE_ENABLED=1
   VOICE_CLOUD=google
   GEMINI_API_KEY=
   ```

3. **(PC)** Save and restart the agent. Never send the key in a chat.
4. **(Phone)** Send a voice note. You get the answer, and a voice note with the answer comes back too. Send `/voice off` for text only.

With OpenAI the spoken answer is a normal voice bubble. With Google it arrives as a small sound file you tap to play, unless FFmpeg (below) is installed too.

To switch company, change the two lines and restart. The rest of this page is the other way: everything on your own PC, with nothing sent anywhere.

## What you download

| What | Why | Size |
|---|---|---|
| whisper.cpp for Windows (`whisper-bin-x64.zip`) | the program that listens | about 10 MB |
| `ggml-large-v3-turbo-q8_0.bin` | the listening model (Hindi, English, Punjabi in one) | 874 MB |
| `ggml-silero-v6.2.0.bin` | cuts out silence, so it does not invent words | about 1 MB |
| FFmpeg "essentials" for Windows | turns Telegram's voice note into the sound file the listener reads | about 90 to 100 MB |

If your PC is slow, the smaller model `ggml-small-q8_0.bin` (264 MB) is faster but much weaker at Hindi.

## Steps

1. **(PC)** In the agent folder, open the `data` folder and make a new folder in it called `voice`.
2. **(PC)** Open github.com/ggml-org/whisper.cpp/releases, open the newest release, download `whisper-bin-x64.zip`, and unzip it into `data\voice\whisper`. Inside it, find the file `whisper-cli.exe` and note its full path.
3. **(PC)** Open huggingface.co/ggerganov/whisper.cpp, go to "Files", and download `ggml-large-v3-turbo-q8_0.bin` into `data\voice`. It is large, so wait for it to finish.
4. **(PC)** Download the silence model `ggml-silero-v6.2.0.bin` into `data\voice` (link in `scripts/spike-voice.md`, step 1.3).
5. **(PC)** Open gyan.dev/ffmpeg/builds, download `ffmpeg-release-essentials.zip`, and unzip it into `data\voice\ffmpeg`. Find `ffmpeg.exe` inside its `bin` folder and note its full path.
6. **(PC)** Open the `.env` file in the agent folder with Notepad and add these lines at the end. Change each path to where the file really is on your PC:

   ```
   VOICE_ENABLED=1
   VOICE_ENGINE=C:\agent\data\voice\whisper\Release\whisper-cli.exe
   VOICE_MODEL=C:\agent\data\voice\ggml-large-v3-turbo-q8_0.bin
   VOICE_VAD_MODEL=C:\agent\data\voice\ggml-silero-v6.2.0.bin
   VOICE_FFMPEG=C:\agent\data\voice\ffmpeg\bin\ffmpeg.exe
   VOICE_LANG=auto
   ```

   Use full paths, starting with the drive letter. Save the file.
7. **(PC)** Restart the agent: `npm run agent:restart`.

## Test it with one voice note

8. **(Phone)** In your chat with the bot, hold the microphone button and say: "kal subah 7 baje yaad dilana gym jaana hai". Let go to send.
9. **(Phone)** Within about 15 seconds you should get the normal answer: a reminder for 7:00 am tomorrow. There is no line showing what was heard; if the answer does not fit what you said, it was heard wrong.
10. **(Phone)** If you see "I cannot listen to voice notes on this computer yet. Please type it.", one of the paths in step 6 is wrong or the line `VOICE_ENABLED=1` is missing. Check each path, save, and restart.
11. **(Phone)** If you see "I could not understand that voice note just now", send `/log` and tell us what the last lines say.

## Good to know

- A voice note you record yourself counts as your own words. A voice note you forward from someone else, or a music or sound file, is treated like a stranger's document: the agent tells you what it says but does not act on it without a card you approve.
- Voice notes up to 5 minutes. Longer ones get "That voice note is too long for me."
- Only the text is kept, never the sound.
- On a Linux server the speech program is run with no network access. If the server cannot do that, voice notes get "I could not understand that voice note just now" and `/log` shows a speech engine error. You can add `VOICE_SANDBOX=off` to `.env` to run it without that wall; ask us first.
- If Hindi keeps being heard as Urdu, change `VOICE_LANG=auto` to `VOICE_LANG=hi` and restart.

## Voice replies (optional, off by default)

The agent can also answer with a voice note, using a separate program called Piper. Whether the Hindi voice sounds good enough is your call.

12. **(PC)** Download Piper for Windows and two voices, `en_US-lessac-medium` and `hi_IN-priyamvada-medium` (each about 60 MB; the Hindi voice is for personal use only), into `data\voice\piper`.
13. **(PC)** Add to `.env`, with your real paths, then restart:

    ```
    VOICE_TTS=C:\agent\data\voice\piper\piper.exe
    VOICE_TTS_EN=C:\agent\data\voice\piper\en_US-lessac-medium.onnx
    VOICE_TTS_HI=C:\agent\data\voice\piper\hi_IN-priyamvada-medium.onnx
    ```

14. **(Phone)** Type "kal ka plan bol ke batao". You get the text, then a voice note. A voice note you send always gets a voice answer; send `/voice off` to stop that and `/voice on` to bring it back.
