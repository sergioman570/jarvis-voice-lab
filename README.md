# JARVIS VOICE LAB

A standalone voice workbench for JARVIS — the bench where three of JARVIS's voice
builds get measured instead of guessed at.

Four benches, each producing scored, exportable results:

1. **Wake rehearsal** — practise the wake phrase the way you actually say it.
   Records every attempt, scores it automatically where the browser can, or lets
   you mark it yourself. Both modes are first-class.
2. **Microphone measurement** — noise floor, speech level, headroom, and a clap
   latency estimate, with the device label attached to every number.
3. **Dictation bench** — scored drills against known text, producing word error
   rate and a word-by-word diff. These scored pairs are the fixtures.
4. **Voice wall** — every text-to-speech voice this browser offers, against the
   lines JARVIS will actually say. Rate them, star a favourite, export the picks.

## Open it

No build step, no dependencies, no server. Open `index.html` in a browser.

For the microphone to work you need a **secure context**: `https://` or
`localhost`. Opening the file directly (`file://`) blocks microphone access in
most browsers — the app will say so on every bench that needs it and keep the
manual paths open.

To serve it locally:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

## What it will never do

- **No audio leaves the device.** The page ships a Content-Security-Policy with
  `connect-src 'none'`, so `fetch`, `XMLHttpRequest`, WebSocket and
  `sendBeacon` are blocked outright. There is no code path that could upload
  anything, even by accident.
- **No faked numbers.** If a capability is missing, the bench says so and offers
  the manual alternative. Levels are reported in dBFS and labelled as *not*
  dB SPL. The latency figure is labelled an estimate everywhere it appears.
- **No empty exports.** A bench with no data says "nothing to export yet"
  instead of producing a file with nothing in it.
- **No accounts, no keys, no tracking.**

## The three exports

All three are generated in the browser at the moment you download them, from
live session state — never from a cached snapshot.

### `jarvis-voice-lab-measurements.json`
Bench 2's report: device label, sample rate, noise floor (average and peak),
speech level (average and peak), headroom in dB, latency estimate with its
method, and a capability snapshot. Levels carry an explicit `units.levelNote`
saying they are dBFS and not calibrated SPL.

### `jarvis-voice-lab-fixtures.json`
Every scored dictation pair from Bench 3 and every wake attempt from Bench 1, in
one file. Each record carries:
`bench`, `target`, `recognised`, `mode` (`auto` or `manual`), `score` (WER for
dictation, verdict for wake), and `deviceLabel` where one was available.
Manual records are never mixed into a figure labelled automatic.

### `jarvis-voice-lab-voice-picks.json`
Bench 4's ratings per voice per line, the average, the chosen favourite, and any
voices that failed to speak (recorded, not silently dropped).

## Using it well

- Do the four Bench 2 captures **in order**. Headroom needs both the floor and
  the speech level, and the clap test needs the floor to know what "loud" means.
- Five attempts is not a hit rate. The per-phrase summary shows a 95% Wilson
  lower bound next to the raw rate, because 4/5 and 400/500 are not the same
  claim.
- Expect low scores on the JARVIS vocabulary and course-name passages. That is
  the finding, not a failure.

## Tests

The pure layers are dependency-free and tested in plain Node — no framework,
no install:

```sh
node tests/scoring.test.mjs    # normalisation, WER, alignment, levels, confidence
node tests/insights.test.mjs   # wake ranking, mic verdicts, shortlist, readiness
node tests/exports.test.mjs    # the three payloads, their guards and units
node tests/store.test.mjs      # corrupt JSON, quota, junk records, clamping
```

All four suites must pass before a change is worth keeping.

## Structure

```
index.html            shell: header, bench navigation, four benches, export
css/styles.css        brand layer — navy, cyan, instrumentation
css/benches.css       bench-specific components
js/app.js             shell: navigation, header state, bench wiring
js/scoring.js         text normalisation, WER, alignment, dB maths, confidence
js/mic.js             microphone engine: stream, analyser, recorder, recognition
js/platform.js        capability detection and real permission state
js/store.js           localStorage persistence, defensive reads
js/audio-store.js     IndexedDB clip storage with in-memory fallback
js/content.js         phrases, passages, TTS lines — all real text
js/exports.js         the three payload builders and the JSON download
js/insights.js         wake ranking, mic verdicts, shortlist, readiness
js/guide.js           the in-app guide (the honesty contract, readable)
js/benches/           one module per bench
tests/                scoring, insights, exports, store — plain Node
```
