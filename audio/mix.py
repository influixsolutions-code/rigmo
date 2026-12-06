"""Final audio mix for a reel: voice + sound effects placed on the scene's cues, loudness-normalised and muxed.

    python mix.py <reel_dir> [--sfx sfx.json] [--video <reel_dir>/video.mp4] [--out <reel_dir>/final.mp4]

Inputs in <reel_dir>:
  video.mp4   the silent render (e.g. from rig-3d's render.mjs)
  voice.wav   the voice (optional: without it the mix is SFX-only, as a preview)
  cues.json   [{t, kind}] exported by the scene: every pop, whoosh, counter tick and x-ray reveal it animates
  end.txt     reel duration in seconds

sfx.json maps a cue kind to the sounds it may use:
  { "pop": { "files": ["sfx/pop1.wav", "sfx/pop2.wav"], "gain": -17, "maxlen": 0.6 }, ... }
  gain = peak level in dB relative to the voice peak; files rotate so the same sound never plays twice in a row.
  "SYN:heart", "SYN:ding" and "SYN:creak" are synthesised in code and need no file.

Rules: each SFX is trimmed so its onset lands exactly on the cue, capped in length, faded, given +-1.5 dB and a small
random pan from a seeded RNG (the same input always gives the same mix). Same-kind sounds closer than GAP are dropped,
so fast counters do not turn into machine-gun bursts. The mix gets a soft limiter only if it clips, then a 2-pass
ffmpeg loudnorm to -14 LUFS / -1.5 dBTP (Instagram/TikTok level), and is muxed with the video (H.264 copied, AAC 48 kHz).
"""
import argparse, json, os, re, subprocess, sys, wave
import numpy as np

SR = 48000
GAP = {'count': 0.12, 'bubble': 0.1, 'whoosh': 0.25, 'swipe': 0.25, 'tick': 0.065, 'type': 0.06}
MIN_GAP = 0.08
VPK = 0.89   # voice peak


def load(f, mono=False):
    """decode + resample with ffmpeg (wav/mp3, any rate) -> float [n, 2] at 48 kHz"""
    ch = 1 if mono else 2
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', f, '-f', 'f32le', '-ac', str(ch), '-ar', str(SR), '-'],
                         capture_output=True, check=True).stdout
    y = np.frombuffer(raw, np.float32).reshape(-1, ch).astype(np.float64)
    return np.repeat(y, 2, 1) if mono else y


def synth(name, maxlen):
    n = int(maxlen * SR); u = np.arange(n) / SR
    if name == 'heart':
        # low "lub-dub": two sine beats (58 -> 42 Hz) + 2nd harmonic and a short 1.8 kHz click so it reads on a phone speaker
        y = np.zeros(n)
        for t0, a in ((0.0, 1.0), (0.17, 0.7)):
            v = np.clip(u - t0, 0, None); m = u >= t0
            ph = 2 * np.pi * (42 * v + 16 * 0.05 * (1 - np.exp(-v / 0.05)))
            y += m * a * np.exp(-v / 0.09) * (np.sin(ph) + 0.45 * np.sin(2 * ph)) * (1 - np.exp(-v / 0.004))
            y += m * a * 0.35 * np.exp(-v / 0.006) * np.sin(2 * np.pi * 1800 * v)
    elif name == 'ding':
        # soft bell: 1318 Hz (E6) + quiet partials, 4 ms attack, ~0.25 s decay
        y = sum(a * np.exp(-u / d) * np.sin(2 * np.pi * f0 * u) for f0, a, d in ((1318.5, 1.0, 0.26), (2637, 0.22, 0.12), (3950, 0.08, 0.06)))
        y *= 1 - np.exp(-u / 0.004)
    elif name == 'creak':
        # comic joint creak: sparse friction impulses (~35-60/s) around 900 Hz under a 0.5 s envelope
        y = np.zeros(n); rng0 = np.random.default_rng(7); tt = 0.0
        while tt < 0.5:
            i0 = int(tt * SR); L = int(0.004 * SR); seg = np.arange(L) / SR
            if i0 + L < n: y[i0:i0 + L] += np.exp(-seg / 0.0012) * np.sin(2 * np.pi * (850 + 250 * rng0.random()) * seg)
            tt += 1 / (35 + 25 * np.sin(np.pi * tt / 0.5))
        y *= np.sin(np.pi * np.clip(u / 0.5, 0, 1)) ** 0.5
    else:
        raise ValueError('unknown synth ' + name)
    return np.repeat((y / (np.abs(y).max() + 1e-9))[:, None], 2, 1)


CACHE = {}
def sfx(f, maxlen):
    """trim silence at both ends (onset exactly on the cue), cap length, short fades, peak = 1"""
    k = (f, maxlen)
    if k in CACHE: return CACHE[k]
    if f.startswith('SYN:'):
        CACHE[k] = synth(f[4:], maxlen); return CACHE[k]
    y = load(f); env = np.abs(y).max(1); thr = env.max() * 10 ** (-50 / 20)
    idx = np.nonzero(env > thr)[0]; y = y[max(0, idx[0] - 48): idx[-1] + 1]
    y = y[:int(maxlen * SR)].copy()
    fo = min(len(y), int(0.04 * SR)); y[-fo:] *= np.linspace(1, 0, fo)[:, None]
    fi = min(len(y), 48); y[:fi] *= np.linspace(0, 1, fi)[:, None]
    CACHE[k] = y / (np.abs(y).max() + 1e-9)
    return CACHE[k]


def write_wav(path, x):
    pcm = (np.clip(x, -1, 1) * 32767).astype('<i2').tobytes()
    with wave.open(path, 'wb') as w: w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('reel')
    ap.add_argument('--sfx', default='sfx.json')
    ap.add_argument('--video'); ap.add_argument('--out')
    ap.add_argument('--hook-boost', type=float, default=2.5, help='seconds at the start where hits/whooshes/pops play +5 dB')
    a = ap.parse_args()
    R = a.reel; base = os.path.dirname(os.path.abspath(a.sfx))
    UI = {k: ([f if f.startswith('SYN:') else os.path.join(base, f) for f in v['files']], v['gain'], v['maxlen'])
          for k, v in json.load(open(a.sfx, encoding='utf-8')).items() if not k.startswith('_')}
    DUR = float(open(os.path.join(R, 'end.txt')).read()); N = int(round(DUR * SR))

    VW = os.path.join(R, 'voice.wav')
    if os.path.exists(VW):
        voice = load(VW, mono=True)
        voice = voice[:N] if len(voice) >= N else np.pad(voice, ((0, N - len(voice)), (0, 0)))
        voice *= VPK / max(np.abs(voice).max(), 1e-9)
    else:
        print('note: no voice.wav -> SFX-only preview'); voice = np.zeros((N, 2))

    cues = json.load(open(os.path.join(R, 'cues.json'), encoding='utf-8'))
    rng = np.random.default_rng(1)
    last, idx, placed, skipped = {}, {}, [], 0
    out = np.zeros((N, 2))
    for c in sorted(cues, key=lambda c: c['t']):
        k, t = c['kind'], c['t']
        if k not in UI or t >= DUR: skipped += 1; continue
        if t - last.get(k, -9) < GAP.get(k, MIN_GAP): skipped += 1; continue
        files, g, ml = UI[k]
        i = idx.get(k, int(rng.integers(len(files)))); idx[k] = i + 1
        f = files[i % len(files)]
        gj = g + rng.uniform(-1.5, 1.5)
        if t < a.hook_boost and k in ('hit', 'whoosh', 'pop'): gj += 5   # the hook hits harder
        y = sfx(f, ml) * VPK * 10 ** (gj / 20)
        pan = rng.uniform(-0.15, 0.15); y = y * np.array([1 - pan, 1 + pan])
        s = int(t * SR); e = min(N, s + len(y)); out[s:e] += y[:e - s]
        last[k] = t; placed.append((t, k, os.path.basename(f), round(gj, 1)))

    mix = voice + out
    pk = np.abs(mix).max()
    if pk > 0.98: mix = np.tanh(mix / pk * 1.2) / np.tanh(1.2) * 0.98
    od = os.path.join(R, 'out'); os.makedirs(od, exist_ok=True)
    write_wav(os.path.join(od, 'sfx.wav'), out); MIX = os.path.join(od, 'mix.wav'); write_wav(MIX, mix)
    with open(os.path.join(od, 'sfx-placed.txt'), 'w', encoding='utf-8') as fh:
        fh.write('\n'.join('%6.3f  %-7s %-28s %5.1f dB' % p for p in placed) + '\n')

    LN = 'loudnorm=I=-14:TP=-1.5:LRA=11'
    r = subprocess.run(['ffmpeg', '-hide_banner', '-i', MIX, '-af', LN + ':print_format=json', '-f', 'null', '-'], capture_output=True, text=True)
    m = json.loads(re.findall(r'\{[^{}]*\}', r.stderr)[-1])
    ln2 = (LN + ':measured_I=%s:measured_TP=%s:measured_LRA=%s:measured_thresh=%s:offset=%s:linear=true'
           % (m['input_i'], m['input_tp'], m['input_lra'], m['input_thresh'], m['target_offset']))
    VID = a.video or os.path.join(R, 'video.mp4'); FIN = a.out or os.path.join(R, 'final.mp4')
    if not os.path.exists(VID):
        print('no video at %s: wrote %s only' % (VID, MIX)); return
    subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', VID, '-i', MIX, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy',
                    '-af', ln2 + ',aresample=48000', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', '%.3f' % DUR,
                    '-movflags', '+faststart', FIN], check=True)
    print('ok: %d sfx placed, %d skipped; input I=%s LUFS TP=%s; %.3f s -> %s' % (len(placed), skipped, m['input_i'], m['input_tp'], DUR, FIN))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()
