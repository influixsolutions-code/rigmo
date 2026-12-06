"""Voice takes -> trimmed voice.wav + word timings.

    python voice.py <reel_dir> take1.mp3 [take2.mp3 ...] [--tempo 1.05] [--pick N]

For every take (e.g. several ElevenLabs generations of the same script):
  - shortens long pauses (silenceremove: keeps ~0.07 s, removes anything over 0.14 s below -40 dB)
  - optional atempo (default 1.05)
  - word timestamps with faster-whisper small.en (CPU, int8)
Writes <reel_dir>/takes/takeN.mp3, takeN-trim.wav, takeN-trim.json and prints duration + transcript of each take,
so the best one can be picked by ear. --pick N copies takeN-trim.wav -> <reel_dir>/voice.wav and its timings ->
<reel_dir>/timings.json ([{w, t0, t1}]). For exact script-word timings use align.py instead.
"""
import argparse, json, shutil, subprocess, sys
from pathlib import Path

TRIM = "silenceremove=stop_periods=-1:stop_duration=0.14:stop_threshold=-40dB:stop_silence=0.07"


def dur(p):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(p)], capture_output=True, text=True)
    return float(r.stdout.strip())


def words(wav, model):
    segs, _ = model.transcribe(str(wav), word_timestamps=True, language="en")
    return [{"w": w.word.strip(), "t0": round(w.start, 3), "t1": round(w.end, 3)} for s in segs for w in (s.words or [])]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("reel")
    ap.add_argument("mp3", nargs="*")
    ap.add_argument("--pick", type=int)
    ap.add_argument("--tempo", type=float, default=1.05)
    a = ap.parse_args()
    reel = Path(a.reel)
    td = reel / "takes"
    td.mkdir(parents=True, exist_ok=True)
    if a.mp3:
        from faster_whisper import WhisperModel
        model = WhisperModel("small.en", device="cpu", compute_type="int8")
        for i, src in enumerate(a.mp3, 1):
            mp3 = td / f"take{i}.mp3"
            shutil.copyfile(src, mp3)
            wav = td / f"take{i}-trim.wav"
            af = TRIM + (f",atempo={a.tempo}" if a.tempo != 1 else "")
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(mp3), "-af", af, "-ar", "44100", "-ac", "1", str(wav)], check=True)
            w = words(wav, model)
            (td / f"take{i}-trim.json").write_text(json.dumps(w), encoding="utf-8")
            print(f"take{i}: {dur(mp3):.2f} s -> {dur(wav):.2f} s, {len(w)} words")
            print("   ", " ".join(x["w"] for x in w))
    if a.pick:
        shutil.copyfile(td / f"take{a.pick}-trim.wav", reel / "voice.wav")
        shutil.copyfile(td / f"take{a.pick}-trim.json", reel / "timings.json")
        print(f"picked take{a.pick}: voice.wav {dur(reel / 'voice.wav'):.2f} s")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
