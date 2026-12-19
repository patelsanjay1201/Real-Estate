#!/usr/bin/env python3
"""Adds a spoken voice-over to recorded demo flow videos.

Each flow saves `<flow>.captions.json` next to its video: the caption text and when it appeared.
This script turns every caption into speech with Kokoro (an open-source voice that runs locally,
free, no account), starts each line when its caption appears, holds the last frame of a step when
the line is longer than the step, shortens long stretches where nothing on screen moves, and
writes an MP4 with the narration plus a script of what is said and when.

    python narrate.py                                  # every video in ../out/videos
    python narrate.py ../out/videos/02-lead-capture-and-assignment.webm
    python narrate.py VIDEO --voice am_michael --speed 1.05
    python narrate.py VIDEO --detect                   # list caption changes found in the video
    python narrate.py VIDEO --lang hi --speed 0.9 --pause 1.0 --cards   # Hindi, slower, intro and closing card

See README.md in this folder.
"""
import argparse
import json
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
DEMO = HERE.parent
MODELS = HERE / 'models'
MODEL_URL = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/'
MODEL_FILES = ('kokoro-v1.0.int8.onnx', 'voices-v1.0.bin')

SR = 24000          # Kokoro's sample rate
LEAD = 0.3          # silence before each line, seconds
TAIL = 0.5          # silence after each line before the next step starts
STATIC_MAX = 3.0    # a stretch with nothing moving longer than this is shortened ...
STATIC_KEEP = 0.6   # ... to this
SNAP_BEFORE, SNAP_AFTER = 1.5, 1.0   # how far a logged caption time may move to match the video
HOLD_AFTER = 1.2    # a line longer than its step holds the frame this long after its caption appears

# The caption bar drawn by lib.js: bottom centre of a 1440x900 video.
BAR = dict(w=1300, h=90, x=70, y=805)


def run(cmd, **kw):
    return subprocess.run(cmd, check=True, **kw)


def probe(video):
    out = run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
               'stream=width,height:format=duration', '-of', 'json', str(video)],
              capture_output=True, text=True).stdout
    j = json.loads(out)
    s = j['streams'][0]
    return float(j['format']['duration']), s['width'], s['height']


def frames(video, vf, w, h, fps):
    raw = run(['ffmpeg', '-v', 'error', '-i', str(video), '-vf', f'fps={fps},{vf},format=gray',
               '-f', 'rawvideo', '-'], capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w)


def caption_changes(video, width, height):
    """Times (s) at which the caption bar's text changes, found from the pixels."""
    sx, sy = width / 1440, height / 900
    w, h = int(BAR['w'] * sx) // 2 * 2, int(BAR['h'] * sy) // 2 * 2
    a = frames(video, f"crop={w}:{h}:{int(BAR['x'] * sx)}:{int(BAR['y'] * sy)}", w, h, 10)
    bright, dark = a > 200, a < 70
    text = bright & (np.roll(dark, 3, axis=2) | np.roll(dark, -3, axis=2))   # white text on the dark bar
    times = []
    for i in range(1, len(text)):
        union = (text[i] | text[i - 1]).sum()
        if union and (text[i] ^ text[i - 1]).sum() / union > 0.5 and text[i].sum() > 200:
            times.append(i / 10)
    return times


def static_runs(video, duration):
    """(start, end) stretches where the whole frame stays still for longer than STATIC_MAX."""
    fps = 5
    a = frames(video, 'scale=160:100', 160, 100, fps).astype(np.int16)
    still = np.abs(np.diff(a, axis=0)).mean(axis=(1, 2)) < 0.3
    runs, start = [], None
    for i, s in enumerate(list(still) + [False]):
        if s and start is None:
            start = i
        elif not s and start is not None:
            a0, a1 = start / fps, min((i + 1) / fps, duration)
            if a1 - a0 > STATIC_MAX:
                runs.append((a0, a1))
            start = None
    return runs


def snap(captions, changes):
    """Moves each logged caption time onto the matching change seen in the video, when one is near."""
    out, used = [], set()
    for c in captions:
        near = [t for t in changes if c['t'] - SNAP_BEFORE <= t <= c['t'] + SNAP_AFTER and t not in used]
        t = min(near, key=lambda x: abs(x - c['t'])) if near else c['t']
        if near:
            used.add(t)
        out.append({'t': t, 'text': c['text']})
    return out


def spoken(text, lines, words):
    if text in lines:
        return lines[text]
    if words is None:   # a translated voice-over: every caption needs its own line
        raise KeyError(text)
    for k, v in words.items():
        text = re.sub(rf'(?<![\w]){re.escape(k)}(?![\w])', v, text)
    return text


def ensure_models():
    MODELS.mkdir(exist_ok=True)
    for f in MODEL_FILES:
        p = MODELS / f
        if not p.exists():
            print(f'downloading {f} (once) ...')
            urllib.request.urlretrieve(MODEL_URL + f, p.with_suffix('.part'))
            p.with_suffix('.part').rename(p)


def cards_dir(lang):
    """Intro and closing card wording: lines/en for English voices, lines/<lang> otherwise."""
    return HERE / 'lines' / ('en' if lang.startswith('en') else lang)


def card_clip(png, spec, args, tts, seconds, path):
    """A still title card with its narration, at least `seconds` long, encoded like the main video."""
    run(['node', str(HERE / 'card.js'), str(png), json.dumps(spec, ensure_ascii=False)])
    samples, _ = tts.create(spec['say'], voice=args.voice, speed=args.speed, lang=args.lang)
    total = max(seconds, LEAD + len(samples) / SR + args.pause)
    buf = np.zeros(int(round(total * SR)), np.float32)
    o = int(LEAD * SR)
    buf[o:o + len(samples)] = samples
    import soundfile as sf
    wav = path.with_suffix('.wav')
    sf.write(wav, buf, SR)
    run(['ffmpeg', '-v', 'error', '-y', '-loop', '1', '-framerate', '25', '-i', str(png), '-i', str(wav),
         '-filter_complex', f"[0:v]fade=in:st=0:d=0.5,fade=out:st={total - 0.5:.3f}:d=0.5,format=yuv420p[v];"
         '[1:a]loudnorm=I=-16:TP=-1.5,aresample=48000[a]',
         '-map', '[v]', '-map', '[a]', '-t', f'{total:.3f}', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
         '-c:a', 'aac', '-b:a', '160k', str(path)])
    return total


def add_cards(flow, main, out, work, args, tts):
    """Puts an intro card before the flow and a closing card (call to action) after it."""
    cards = json.loads((cards_dir(args.lang) / 'cards.json').read_text())
    meta = cards['flows'].get(flow)
    if not meta:
        sys.exit(f'{cards_dir(args.lang)}/cards.json has no title for {flow}')
    intro = dict(cards['intro'], title=meta['title'], say=cards['intro']['say'].format(say_title=meta['say']))
    t_in = card_clip(work / 'intro.png', intro, args, tts, args.intro_seconds, work / 'intro.mp4')
    t_end = card_clip(work / 'outro.png', cards['outro'], args, tts, 6.0, work / 'outro.mp4')
    run(['ffmpeg', '-v', 'error', '-y', '-i', str(work / 'intro.mp4'), '-i', str(main), '-i', str(work / 'outro.mp4'),
         '-filter_complex', '[0:v][0:a][1:v][1:a][2:v][2:a]concat=n=3:v=1:a=1[v][a]', '-map', '[v]', '-map', '[a]',
         '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-c:a', 'aac', '-b:a', '160k',
         '-movflags', '+faststart', str(out)])
    return t_in, t_end, intro['say'], cards['outro']['say']


def fmt(t):
    return f'{int(t // 60)}:{t % 60:04.1f}'


def narrate(video, args, tts):
    video = Path(video)
    flow = re.sub(r'\.(webm|mp4|mov)$', '', video.name)
    cap_file = Path(args.captions) if args.captions else video.with_name(flow + '.captions.json')
    if not cap_file.exists():
        sys.exit(f'{cap_file} not found. Record the flow again (lib.js saves it), or write one by hand '
                 f'with --detect to find the times.')
    captions = [c for c in json.loads(cap_file.read_text()) if c['text'].strip()]
    duration, width, height = probe(video)

    # Lines: per-flow wording (lines/<flow>.json) wins; otherwise the caption with pronunciation fixes.
    english = args.lang.startswith('en')
    lines_file = HERE / 'lines' / ('' if english else args.lang) / f'{flow}.json'
    lines = json.loads(lines_file.read_text()) if lines_file.exists() else {}
    words = json.loads((HERE / 'pronunciations.json').read_text()) if english else None
    if not english:
        missing = sorted({c['text'] for c in captions} - set(lines))
        if missing:
            sys.exit(f'{lines_file} has no {args.lang} line for:\n  ' + '\n  '.join(missing))
    captions = snap(captions, caption_changes(video, width, height))
    captions = [c for i, c in enumerate(captions) if i == 0 or c['text'] != captions[i - 1]['text']]
    statics = [] if args.keep_pauses else static_runs(video, duration)

    out = Path(args.out) if args.out else DEMO / 'out' / 'voiceover' / f'{flow}.mp4'
    out.parent.mkdir(parents=True, exist_ok=True)
    work = out.with_suffix('.work')
    work.mkdir(exist_ok=True)

    pieces, audio, plan, t_out = [], [], [], 0.0
    for i, c in enumerate(captions):
        a = 0.0 if i == 0 else c['t']
        b = captions[i + 1]['t'] if i + 1 < len(captions) else duration
        b -= 0.08                                   # stop before the next caption is drawn
        if b - a < 0.2:
            continue
        # Keep this step's footage, minus the long still stretches.
        keep, cur = [], a
        for s0, s1 in statics:
            s0, s1 = max(s0, a), min(s1, b)
            if s1 - s0 > STATIC_MAX and s0 >= cur:
                keep.append((cur, s0 + STATIC_KEEP))
                cur = s1
        keep.append((cur, b))
        keep = [(x, y) for x, y in keep if y - x > 0.04]
        seg = sum(y - x for x, y in keep)

        say = spoken(c['text'], lines, words)
        samples, sr = tts.create(say, voice=args.voice, speed=args.speed, lang=args.lang)
        assert sr == SR
        need = LEAD + len(samples) / SR + args.pause
        hold = max(0.0, need - seg)
        total = seg + hold
        buf = np.zeros(int(round(total * SR)), np.float32)
        o = int(LEAD * SR)
        buf[o:o + len(samples)] = samples[:len(buf) - o]
        audio.append(buf)
        # Hold the frame shortly after the caption appears: that is the screen the line talks about.
        # Later in a step the flow is often already moving to the next page.
        at = min(a + HOLD_AFTER, keep[-1][1]) if hold else None
        for x, y in keep:
            if at is not None and at < y:
                at = max(at, x + 0.05)   # inside this piece, even when the point fell in a shortened still
                pieces.append(f'[0:v]trim={x:.3f}:{at:.3f},setpts=PTS-STARTPTS,'
                              f'tpad=stop_mode=clone:stop_duration={hold:.3f}[v{len(pieces)}]')
                if y - at > 0.04:
                    pieces.append(f'[0:v]trim={at:.3f}:{y:.3f},setpts=PTS-STARTPTS[v{len(pieces)}]')
                at = None
            else:
                pieces.append(f'[0:v]trim={x:.3f}:{y:.3f},setpts=PTS-STARTPTS[v{len(pieces)}]')
        plan.append({'at': round(t_out, 2), 'caption': c['text'], 'say': say,
                     'held': round(hold, 2), 'cut': round((b - a) - seg, 2)})
        t_out += total

    import soundfile as sf
    sf.write(work / 'narration.wav', np.concatenate(audio), SR)
    graph = ';'.join(pieces) + ';' + ''.join(f'[v{i}]' for i in range(len(pieces))) + \
        f'concat=n={len(pieces)}:v=1:a=0,fps=25,format=yuv420p[v];[1:a]loudnorm=I=-16:TP=-1.5,aresample=48000[a]'
    main = work / 'main.mp4' if args.cards else out
    run(['ffmpeg', '-v', 'error', '-y', '-i', str(video), '-i', str(work / 'narration.wav'),
         '-filter_complex', graph, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'medium',
         '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-shortest', str(main)])
    t_in = 0.0
    if args.cards:
        t_in, t_end, say_in, say_end = add_cards(flow, main, out, work, args, tts)
        plan = [{'at': 0.0, 'caption': '(intro card)', 'say': say_in, 'held': 0.0, 'cut': 0.0}] + \
            [dict(p, at=round(p['at'] + t_in, 2)) for p in plan] + \
            [{'at': round(t_in + t_out, 2), 'caption': '(closing card)', 'say': say_end, 'held': 0.0, 'cut': 0.0}]
        t_out += t_in + t_end

    md = [f'# Voice-over: {flow}', '',
          f'Voice `{args.voice}` ({args.lang}), speed {args.speed}, pause {args.pause}s. {fmt(duration)} recorded, {fmt(t_out)} narrated.',
          '', '| At | Said | Held | Cut |', '| --- | --- | --- | --- |']
    md += [f"| {fmt(p['at'])} | {p['say']} | {p['held']:.1f}s | {p['cut']:.1f}s |" for p in plan]
    out.with_suffix('.script.md').write_text('\n'.join(md) + '\n')
    for f in work.iterdir():
        f.unlink()
    work.rmdir()
    print(f'{out}  ({fmt(t_out)}, {len(plan)} lines)')


def main():
    p = argparse.ArgumentParser(description='Add a spoken voice-over to demo flow videos.')
    p.add_argument('videos', nargs='*', help='flow videos (default: every video in out/videos)')
    p.add_argument('--captions', help='caption times file (default: <video>.captions.json)')
    p.add_argument('--voice', default=None,
                   help='Kokoro voice, e.g. af_heart, am_michael, bf_emma; Hindi hf_alpha, hf_beta, hm_omega, hm_psi')
    p.add_argument('--lang', default=None, choices=['en-us', 'en-gb', 'hi'],
                   help='en-us, en-gb or hi (default: from the voice name). hi reads lines/hi/<flow>.json')
    p.add_argument('--pause', type=float, default=TAIL, help='silence after each line before the screen moves on, seconds')
    p.add_argument('--cards', action='store_true', help='add an intro card and a closing call-to-action card (lines/<lang>/cards.json)')
    p.add_argument('--intro-seconds', type=float, default=10.0, help='shortest intro card, seconds')
    p.add_argument('--speed', type=float, default=1.0)
    p.add_argument('--keep-pauses', action='store_true', help='do not shorten stretches where nothing moves')
    p.add_argument('--detect', action='store_true', help='only list the caption changes found in the video')
    p.add_argument('-o', '--out', help='output file (one video only)')
    args = p.parse_args()

    videos = args.videos or sorted(str(v) for v in (DEMO / 'out' / 'videos').glob('*.webm'))
    if not videos:
        sys.exit('No videos given and none in out/videos. Record the flows first (npm run demo).')
    if args.out and len(videos) > 1:
        sys.exit('--out works with one video only.')
    if args.detect:
        for v in videos:
            _, w, h = probe(v)
            print(v, ' '.join(f'{t:.1f}' for t in caption_changes(v, w, h)))
        return
    if not args.lang:
        v = args.voice or 'a'
        args.lang = 'hi' if v.startswith('h') else 'en-gb' if v.startswith('b') else 'en-us'
    args.voice = args.voice or {'hi': 'hf_alpha'}.get(args.lang, 'af_heart')
    if args.cards and not (cards_dir(args.lang) / 'cards.json').exists():
        sys.exit(f'--cards needs {cards_dir(args.lang)}/cards.json')

    ensure_models()
    from kokoro_onnx import Kokoro
    tts = Kokoro(str(MODELS / MODEL_FILES[0]), str(MODELS / MODEL_FILES[1]))
    for v in videos:
        narrate(v, args, tts)


if __name__ == '__main__':
    main()
