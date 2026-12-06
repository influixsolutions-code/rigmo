# Audio: voice, timing and sound design

**From a written script to a finished, loudness-normalised Instagram reel: AI voice, word-level timings, automatic
sound design and the final mix.**

This is the audio and timing half of how the reels for a fitness Instagram account are made. The visuals come from
[the 3D engine](../engine) (a three.js mascot rendered frame by frame); this folder makes the words, the animation and the
sound effects land on the same frame.

<p>
  <img src="docs/reel-hook.gif" width="260" alt="Reel hook: title card and the mascot doing push-ups">
  <img src="docs/reel-mid.gif" width="260" alt="Reel middle: exercise counters animated on the spoken words">
</p>

*(GIFs are silent; the real reels have voice and SFX.)*

## How it works

```mermaid
flowchart LR
  S[script.txt<br/>with voice tags] --> P[align.py<br/>provisional timings]
  P --> A[scene animates on<br/>word indices]
  S --> V[ElevenLabs takes] --> T[voice.py<br/>trim + transcribe]
  T --> AL[align.py<br/>script-to-voice alignment]
  AL --> A
  A --> C[export-cues.mjs<br/>cues.json]
  A --> R[render<br/>video.mp4]
  C --> M[mix.py<br/>SFX + loudnorm]
  T --> M
  R --> M --> F[final.mp4]
```

1. **Write the script** with voice-direction tags (`[hyped] Can you pass the soldier test?`). The tags steer
   ElevenLabs v3/v4 delivery and are ignored everywhere else.
2. **Animate before the voice exists.** `align.py <dir>` writes provisional timings (about 3.3 words/s plus pauses
   at punctuation). Scenes anchor animation to *word indices*, not seconds, so nothing has to be re-timed later.
3. **Record and pick a take.** `voice.py` shortens long pauses, optionally speeds the take up and transcribes every
   take with faster-whisper, so the best one can be chosen by ear and by length.
4. **Align the real voice to the script.** `align.py <dir> voice.mp3` transcribes with whisper large-v3 and aligns on
   *letters*, not words, with `difflib.SequenceMatcher`. Whisper can split, merge or spell numbers as digits
   ("30" vs "thirty") and every script word still gets the right start and end. Unmatched words are interpolated,
   and timings are forced monotonic.
5. **Sound design from the animation.** The scene pushes a cue every time it animates something audible (a card pops,
   a counter ticks, x-ray switches on). `export-cues.mjs` reads them from the page.
6. **Mix.** `mix.py` places each SFX with its onset exactly on the cue, rotates through files so no sound repeats
   back to back, rate-limits fast cues, adds seeded level and pan variation (re-renders are identical), soft-limits
   only if needed, runs a 2-pass `loudnorm` to -14 LUFS / -1.5 dBTP and muxes with the video.

## Try it

Needs Python 3.10+, ffmpeg on `PATH` and, for `export-cues.mjs`, Node 18+ and Chrome.

```bash
pip install -r requirements.txt

# provisional timings from the example script
python align.py example

# SFX-only preview mix of the example reel's real cues, using only synthesised sounds
python mix.py example --sfx sfx.synth-only.json      # -> example/out/mix.wav
```

`example/` holds the script, real word timings and the 300+ cues of one published reel (37.9 s).
To use your own sounds, copy `sfx.example.json` to `sfx.json` and point it at your files in `sfx/`
(both are git-ignored: sound libraries are not redistributed here).

## Stack

Python · NumPy · faster-whisper (CTranslate2) · ffmpeg (silenceremove, atempo, loudnorm) · ElevenLabs (voice) ·
Node.js + Puppeteer (cue export)

## License

MIT for the code (see the root LICENSE). The example script and timings are from my own reel.
