# Voice spike (Sprint 3, PR 0): steps for a later session

Not run yet. These are the exact steps for a session on the owner's Windows PC. Nothing here is committed except the result line in PIPELINE.md. Sizes and links marked [unverified] must be checked on the day; take the SHA-256 of every download and write it next to the result.

Everything goes under `data\voice\` in the agent folder (the `data` folder is never committed).

## 1. Downloads (about 1.2 GB in all)

Open PowerShell in the agent folder.

```powershell
$V = Join-Path (Get-Location) 'data\voice'
New-Item -ItemType Directory -Force $V, "$V\clips", "$V\out" | Out-Null
```

1. whisper.cpp, Windows x64 CPU build, about 10 MB zipped [verified in the spec: github.com/ggml-org/whisper.cpp/releases, b5907 assets]. Pick the newest release's `whisper-bin-x64.zip` [unverified: asset name].
   ```powershell
   $rel = Invoke-RestMethod https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest
   $asset = $rel.assets | Where-Object name -eq 'whisper-bin-x64.zip'
   Invoke-WebRequest $asset.browser_download_url -OutFile "$V\whisper-bin-x64.zip"
   Expand-Archive "$V\whisper-bin-x64.zip" "$V\whisper" -Force
   Get-ChildItem "$V\whisper" -Recurse -Filter whisper-cli.exe | Select-Object FullName
   ```
2. Models from huggingface.co/ggerganov/whisper.cpp [verified in the spec, sizes from that page]:
   ```powershell
   $hf = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'
   Invoke-WebRequest "$hf/ggml-large-v3-turbo-q8_0.bin" -OutFile "$V\ggml-large-v3-turbo-q8_0.bin"   # 874 MB
   Invoke-WebRequest "$hf/ggml-small-q8_0.bin" -OutFile "$V\ggml-small-q8_0.bin"                     # 264 MB
   ```
3. Silero VAD v6.2.0 for whisper.cpp, about 0.9 MB [unverified: repository and file name; whisper.cpp's `models/download-vad-model.cmd` names the current one]:
   ```powershell
   Invoke-WebRequest 'https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin' -OutFile "$V\ggml-silero-v6.2.0.bin"
   ```
4. FFmpeg, the "essentials" Windows build from gyan.dev, about 90 to 100 MB zipped [unverified size]. The agent uses it to turn a Telegram voice note (Ogg Opus) into the 16 kHz WAV the engine reads, and to make voice replies.
   ```powershell
   Invoke-WebRequest 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile "$V\ffmpeg.zip"
   Expand-Archive "$V\ffmpeg.zip" "$V\ffmpeg-x" -Force
   $ff = (Get-ChildItem "$V\ffmpeg-x" -Recurse -Filter ffmpeg.exe | Select-Object -First 1).FullName
   & $ff -hide_banner -encoders | Select-String libopus    # must list libopus, for voice replies
   ```
5. Hashes, for the result line:
   ```powershell
   Get-ChildItem $V -File | Get-FileHash -Algorithm SHA256 | Format-Table Hash, Path -AutoSize
   ```

## 2. The five clips (none recorded by the owner)

```powershell
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name + '  ' + $_.VoiceInfo.Culture }
function Say($voice, $text, $name) {
  $s.SelectVoice($voice); $s.SetOutputToWaveFile("$V\clips\$name.wav"); $s.Speak($text); $s.SetOutputToNull()
}
```

1. Indian English: `Say 'Microsoft Heera Desktop' 'Remind me tomorrow at seven in the morning to call Sharma ji.' 'en-reminder'` (Heera en-IN is an optional language pack [unverified]; if missing use any English voice and note it).
2. Hindi: `Say 'Microsoft Kalpana Desktop' 'कल सुबह सात बजे याद दिलाना जिम जाना है' 'hi-reminder'` (Kalpana hi-IN optional pack [unverified]; if missing, use Piper `hi_IN-priyamvada-medium` and note it).
3. Hinglish in Devanagari: Piper `hi_IN-priyamvada-medium` reading `मेरी बेटी का जन्मदिन बारह अप्रैल को है`, saved as `hi-memory.wav`.
4. Punjabi: one sentence from Google FLEURS `pa_in` test (CC-BY-4.0) if it downloads without an account [unverified]; else skip and write "skipped" in the result.
5. 20 s of silence plus 50 Hz hum:
   ```powershell
   & $ff -y -f lavfi -i "sine=frequency=50:duration=20" -f lavfi -i "anoisesrc=d=20:a=0.02" -filter_complex amix=inputs=2 "$V\clips\hum-20s.wav"
   & $ff -y -f lavfi -i "anullsrc=r=16000:cl=mono" -t 20 "$V\clips\silence-20s.wav"
   ```

Make each clip what Telegram sends (Ogg Opus, mono), then the 16 kHz WAV the engine reads, both through FFmpeg exactly as the agent does:

```powershell
Get-ChildItem "$V\clips\*.wav" | ForEach-Object {
  $ogg = [IO.Path]::ChangeExtension($_.FullName, '.ogg')
  & $ff -y -hide_banner -loglevel error -i $_.FullName -ac 1 -c:a libopus -b:a 24k -application voip $ogg
  & $ff -y -hide_banner -loglevel error -i $ogg -ac 1 -ar 16000 -c:a pcm_s16le ($_.FullName -replace '\.wav$', '.16k.wav')
}
```

## 3. Time the engine on the five clips, both models

The exact engine line from the spec. `-t` is the number of cores minus one.

```powershell
$cli = (Get-ChildItem "$V\whisper" -Recurse -Filter whisper-cli.exe | Select-Object -First 1).FullName
$t = [Environment]::ProcessorCount - 1
$rows = foreach ($model in 'ggml-large-v3-turbo-q8_0.bin', 'ggml-small-q8_0.bin') {
  foreach ($clip in Get-ChildItem "$V\clips\*.16k.wav") {
    $stem = Join-Path "$V\out" ($clip.BaseName + '.' + $model)
    $args = @('-m', "$V\$model", '-f', $clip.FullName, '-l', 'auto', '-t', $t, '-bs', '5', '--vad', '-vm', "$V\ggml-silero-v6.2.0.bin", '-sns', '-nt', '-np', '-ojf', '-of', $stem)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process $cli -ArgumentList $args -NoNewWindow -PassThru
    $peak = 0
    while (-not $p.HasExited) { $p.Refresh(); $peak = [Math]::Max($peak, $p.PeakWorkingSet64); Start-Sleep -Milliseconds 100 }
    $sw.Stop()
    $len = (Get-Item $clip.FullName).Length / 32000
    $j = Get-Content "$stem.json" -Raw | ConvertFrom-Json
    $text = ($j.transcription | ForEach-Object text) -join ''
    [pscustomobject]@{ model = $model; clip = $clip.BaseName; seconds = [Math]::Round($sw.Elapsed.TotalSeconds, 1); rtf = [Math]::Round($sw.Elapsed.TotalSeconds / $len, 3); peakMB = [Math]::Round($peak / 1MB); text = $text }
  }
}
$rows | Format-Table -AutoSize
```

Then for each row count "words right out of words expected" against the reference texts in `tests/real-ai/voice-clips.json` (to be written with the reference sentences from the test contract). Silence and hum must print no words.

Also check, from one JSON: the field names `transcription[].text` and `transcription[].tokens[].p` that `src/voice/engines.ts` reads. If they differ, that file changes before any real-AI run.

## 4. Offline check (law 14)

Pull the network cable or turn Wi-Fi off, run the large-v3-turbo line on `hi-reminder.16k.wav` once more, and write whether the text was the same.

## 5. Result line for PIPELINE.md

One line: date, PC (cores, RAM), the table above (model, clip, seconds, real-time factor, peak MB, words right), the model picked and why, the `VOICE_MIN_P` picked from the token probabilities seen, whether the offline run matched, and the SHA-256 of each download.
