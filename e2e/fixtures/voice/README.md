# Voice test audio

Generated locally on macOS with Samantha, 180 words/minute. All WAVs are
16 kHz, mono, signed 16-bit PCM and shorter than four seconds, except
`phrases.wav` (under six seconds).

For each phrase:

```sh
say -v Samantha -r 180 -o /tmp/cate-phrase.aiff 'testing one two three, Cate voice'
afconvert -f WAVE -d LEI16@16000 -c 1 /tmp/cate-phrase.aiff testing.wav
```

- `testing.wav`: “testing one two three, Cate voice”
- `dictate.wav`: “Send the recording to everyone who registered.”
- `add-bugs.wav`: “Add a bugs child under this node.”
- `phrases.wav`: 0.3 s of silence, “the first phrase of words”, 1.0 s of
  silence, “and here is a second phrase”, 1.2 s of silence. The pauses let the
  phrase cutter in `src/main/voice/speechPhrases.ts` send two phrases.
- `silence.wav`: Python `wave`, one channel, sample width 2, rate 16000,
  `writeframes(bytes(16000 * 2 * 3))`.

Only opt-in live tests send these fixtures to a provider. Default tests use
Chromium fake capture and the local server in `../voiceFakes.ts`.
