"""Word timings for a reel, always on the words of the SCRIPT (<reel_dir>/script.txt), not on what whisper heard.

    python align.py <reel_dir>                         -> PROVISIONAL timings (~3.3 words/s, +0.12 s after a comma,
                                                          +0.3 s between sentences) so animation can start before
                                                          the voice exists; voice.wav is not written
    python align.py <reel_dir> voice.mp3 [--keep 0.22] [--tempo 1.0]
                                                       -> shortens long pauses -> <reel_dir>/voice.wav, transcribes with
                                                          faster-whisper large-v3 (word timestamps) and aligns -> timings.json

Output: [{"w", "t0", "t1"}], one entry per script token (voice-direction tags like [hyped] are not spoken and are
not tokens). Token indices are stable, so a scene can anchor animation to "word #17" and the same scene works with
provisional timings, take 1 or take 5: after recording, only align.py -> cues -> render is re-run.

Alignment: both the script and the whisper transcript are reduced to letters (whisper digits such as "30" become
"thirty"), then SequenceMatcher runs on characters. Each script word takes t0/t1 from the whisper words its letters
matched, so it does not matter if whisper splits or merges words. A word needs >= 50% of its letters matched,
otherwise one stray letter could steal another word's time ("a", "is", "on"); unmatched words are interpolated.
"""
import difflib, json, os, re, subprocess, sys


def script_tokens(reel):
    txt = open(os.path.join(reel, 'script.txt'), encoding='utf-8').read()
    txt = re.sub(r'\[[^\]]*\]', ' ', txt)
    return txt.split()


def letters(s):
    return re.sub(r'[^a-z]', '', s.lower())


ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split()
TENS = 'x x twenty thirty forty fifty sixty seventy eighty ninety'.split()


def num_words(n):
    if n < 20: return ONES[n]
    if n < 100: return TENS[n // 10] + ('' if n % 10 == 0 else ONES[n % 10])
    return str(n)


def norm_whisper(w):
    w = w.lower()
    w = re.sub(r'\d+', lambda m: num_words(int(m.group())), w)
    return letters(w)


def write(reel, tim):
    with open(os.path.join(reel, 'timings.json'), 'w', encoding='utf-8') as f:
        json.dump(tim, f, ensure_ascii=False, indent=0)
        f.write('\n')
    print('timings.json: %d words, last t1 = %.2f s' % (len(tim), tim[-1]['t1']))


def provisional(reel):
    toks = script_tokens(reel)
    L = [max(1, len(letters(w))) for w in toks]
    mean = sum(L) / len(L)
    base = 1 / 3.3
    t, out = 0.05, []
    for w, n in zip(toks, L):
        d = base * (0.55 + 0.45 * n / mean)
        out.append({'w': w, 't0': round(t, 3), 't1': round(t + 0.92 * d, 3)})
        t += d
        if w[-1] in '.?!': t += 0.3
        elif w[-1] in ',;:': t += 0.12
    write(reel, out)


def real(reel, mp3, keep=0.22, tempo=1.0):
    wav = os.path.join(reel, 'voice.wav')
    # pauses longer than ~0.35 s are shortened to `keep` s; the speech itself is untouched
    af = 'silenceremove=stop_periods=-1:stop_duration=0.2:stop_threshold=-40dB:stop_silence=%.2f' % keep
    if tempo != 1.0: af += ',atempo=%.3f' % tempo
    subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', mp3, '-af', af, '-ar', '48000', '-ac', '1', wav], check=True)
    from faster_whisper import WhisperModel
    model = WhisperModel('large-v3', device='cpu', compute_type='int8')
    segs, _ = model.transcribe(wav, language='en', word_timestamps=True, beam_size=5)
    ww = [(w.word.strip(), w.start, w.end) for s in segs for w in (s.words or [])]
    print('whisper:', ' '.join(w for w, _, _ in ww))
    toks = script_tokens(reel)
    sa, ia = [], []
    for i, w in enumerate(toks):
        for c in letters(w): sa.append(c); ia.append(i)
    sb, ib = [], []
    for j, (w, _, _) in enumerate(ww):
        for c in norm_whisper(w): sb.append(c); ib.append(j)
    sm = difflib.SequenceMatcher(None, ''.join(sa), ''.join(sb), autojunk=False)
    hit, cnt = {}, {}
    for a, b, n in sm.get_matching_blocks():
        for k in range(n):
            hit.setdefault(ia[a + k], set()).add(ib[b + k]); cnt[ia[a + k]] = cnt.get(ia[a + k], 0) + 1
    for i in list(hit):
        if cnt.get(i, 0) < 0.5 * len(letters(toks[i])): del hit[i]
    tim = []
    for i, w in enumerate(toks):
        js = hit.get(i)
        if js: tim.append({'w': w, 't0': round(min(ww[j][1] for j in js), 3), 't1': round(max(ww[j][2] for j in js), 3)})
        else: tim.append({'w': w, 't0': None, 't1': None})
    n = len(tim)
    for i in range(n):   # unmatched words: interpolate between neighbours
        if tim[i]['t0'] is not None: continue
        a = i - 1
        while a >= 0 and tim[a]['t0'] is None: a -= 1
        b = i + 1
        while b < n and tim[b]['t0'] is None: b += 1
        ta = tim[a]['t1'] if a >= 0 else 0.0
        tb = tim[b]['t0'] if b < n else ta + 0.35 * (b - a - 1)
        k = (i - a) / (b - a)
        t0 = ta + (tb - ta) * (k - 0.5 / (b - a))
        tim[i]['t0'] = round(max(ta, t0), 3); tim[i]['t1'] = round(max(ta, t0) + max(0.05, (tb - ta) / (b - a) * 0.9), 3)
        print('  unmatched: #%d %s -> %.2f' % (i, toks[i], tim[i]['t0']))
    for i in range(1, n):   # monotonic: whisper sometimes returns equal or backwards starts
        if tim[i]['t0'] < tim[i - 1]['t0']: tim[i]['t0'] = tim[i - 1]['t0']
        if tim[i]['t1'] < tim[i]['t0']: tim[i]['t1'] = tim[i]['t0']
    write(reel, tim)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    args, skip = [], False
    for a in sys.argv[1:]:
        if skip: skip = False; continue
        if a.startswith('--'): skip = True; continue
        args.append(a)
    opt = lambda k, d: float(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
    if not args: sys.exit(__doc__)
    if len(args) > 1: real(args[0], args[1], keep=opt('--keep', 0.22), tempo=opt('--tempo', 1.0))
    else: provisional(args[0])
