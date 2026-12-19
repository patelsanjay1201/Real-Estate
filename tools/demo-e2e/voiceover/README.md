# Voice-over for the demo videos

Adds a spoken English voice-over to the recorded demo flow videos. Each caption is read aloud when it
appears on screen. When a line is longer than its step, the video holds that step's last frame until
the line ends, and stretches where nothing on screen moves (pages loading) are shortened. The
result is an MP4 plus a script listing what is said and when.

The voice is [Kokoro](https://github.com/thewh1teagle/kokoro-onnx), an open-source voice that runs
on your own computer: free, no account, no API key. The model (about 120 MB) is downloaded from
GitHub the first time.

## Setup (once)

Needs Python 3.10 or later and ffmpeg (`brew install ffmpeg` on a Mac).

```bash
cd tools/demo-e2e
npm run voiceover:setup
```

## Narrate

Record the flows first (`npm run demo`, see the main README). Every flow saves
`out/videos/<flow>.webm` and `out/videos/<flow>.captions.json` (each caption and when it appeared).
Then:

```bash
npm run voiceover                                          # every flow in out/videos
npm run voiceover -- out/videos/02-lead-capture-and-assignment.webm   # one flow
```

Output goes to `out/voiceover/<flow>.mp4` and `out/voiceover/<flow>.script.md`.

| Option | Default | Meaning |
| --- | --- | --- |
| `--voice` | `af_heart` (`hf_alpha` for Hindi) | Kokoro voice. Female US: `af_heart`, `af_bella`, `af_nicole`. Male US: `am_michael`, `am_fenrir`. British: `bf_emma`, `bm_george`. Hindi: `hf_alpha`, `hf_beta` (female), `hm_omega`, `hm_psi` (male) |
| `--speed` | `1.0` | Speaking speed, for example `1.1` for a little faster |
| `--lang` | from the voice | `en-us`, `en-gb` or `hi`. Hindi uses `lines/hi/<flow>.json`, which must have a line for every caption |
| `--pause` | `0.5` | Silence after each line before the screen moves on, in seconds |
| `--cards` | off | Adds an intro card (at least 10 s) and a closing "Book a live demo" card; wording in `lines/en/cards.json` or `lines/hi/cards.json` |
| `--keep-pauses` | off | Do not shorten stretches where nothing moves |
| `-o FILE` | `out/voiceover/<flow>.mp4` | Output file (one video only) |
| `--captions FILE` | `<video>.captions.json` | Caption times written by hand, for a video recorded before captions were saved |
| `--detect` | | Only print the times at which the caption bar changes in a video |

## Changing what is said

- **Wording for one flow:** `lines/<flow>.json` maps a caption, exactly as written in the flow, to
  the sentence to say instead. Captions not listed are read as written. `lines/02-lead-capture-and-assignment.json`
  is the reviewed sample.
- **Pronunciation everywhere:** `pronunciations.json` maps a word to how to say it, for example
  `"Neha": "Nayha"` or `"CRM": "C R M"`. It applies to captions without a line of their own.

## Older videos

A video recorded before `captions.json` existed (such as the first run's MP4s) can be narrated with
a hand-written caption file: `[{ "t": 1.8, "text": "Lead assignment: ..." }, ...]`. Use `--detect`
to find the times, then pass the file with `--captions`.

## Presenting pace and Hindi

The recorded demo set uses a slower pace, a pause at each screen change, and title cards:

```bash
# English
npm run voiceover -- out/videos/02-lead-capture-and-assignment.webm --speed 0.9 --pause 1.0 --cards
# Hindi: record with Hindi captions first (CAPTION_LANG=hi npm run demo), then
npm run voiceover -- out/videos/02-lead-capture-and-assignment.webm --lang hi --speed 0.9 --pause 1.0 --cards
```

When a line is longer than its step, the frame shortly after the caption appears is held (that is the
screen the line describes), and the rest of the step plays afterwards. The cards are drawn by
`card.js` in a browser, so Hindi text is shaped properly; it needs a Devanagari font (macOS has one;
on Linux install Noto Sans Devanagari).
