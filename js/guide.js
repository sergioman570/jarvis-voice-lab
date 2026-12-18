/**
 * GUIDE — how the lab works, in the app rather than in a README nobody opens.
 *
 * The guide is the honesty contract made readable: what each bench measures,
 * what it cannot measure, what "manual" means, and what leaves the device
 * (nothing). It is a plain modal, reachable from the header at any time.
 */

import { modal, esc, ICONS } from './ui.js';
import { EXPORT_KINDS } from './exports.js';

export function openGuide() {
  const m = modal({
    title: 'How JARVIS VOICE LAB works',
    subtitle: 'A bench, not a product. It measures your voice and your room so the real builds can be tuned instead of guessed at.',
    build: () => {
      const wrap = document.createElement('div');
      wrap.className = 'stack';

      wrap.innerHTML = `
        <section class="stack-sm">
          <h4 style="font-size: 0.9rem; color: var(--cyan)">The order to run it in</h4>
          <ol class="small dim" style="margin: 0; padding-left: 20px; line-height: 1.7">
            <li><strong>Bench 2 first.</strong> Capture the noise floor, then your speech level. The headroom figure tells you whether this microphone and this room can carry a wake-word model at all. The clap test gives a latency estimate.</li>
            <li><strong>Bench 1 next.</strong> Rehearse each wake phrase five to fifteen times, in normal conditions and again with the difficult-conditions toggle on. The summary shows the confidence floor beside each rate.</li>
            <li><strong>Bench 3.</strong> Dictate the passages. The JARVIS vocabulary and course-name passages are where the recogniser breaks — a low score there is a finding, not a failure.</li>
            <li><strong>Bench 4.</strong> Rate the voices on the lines JARVIS will actually say, one star scale for every cell, then star a favourite.</li>
            <li><strong>Bench 5 and Export.</strong> Read the analysis, then download the three files.</li>
          </ol>
        </section>

        <section class="stack-sm">
          <h4 style="font-size: 0.9rem; color: var(--cyan)">Two ways of scoring, and neither pretends to be the other</h4>
          <p class="small dim" style="line-height: 1.6">
            <strong style="color: var(--text)">Automatic</strong> scores with the browser's own speech recognition.
            <strong style="color: var(--text)">Manual</strong> means you mark it yourself — Heard, Nearly or Missed.
            Every record says which one it used, and the export carries that label on every row.
            When this browser has no recogniser, every bench says so once and opens the manual path,
            rather than producing numbers it could not take.
          </p>
        </section>

        <section class="stack-sm">
          <h4 style="font-size: 0.9rem; color: var(--cyan)">The numbers, and the units</h4>
          <ul class="small dim" style="margin: 0; padding-left: 20px; line-height: 1.7">
            <li><strong>Levels are dBFS</strong> — decibels relative to digital full scale, measured in the browser's audio graph. A true, comparable unit for headroom and before/after checks. It is <em>not</em> dB SPL: no acoustic calibration was performed.</li>
            <li><strong>Headroom</strong> is your speech level minus the room's noise floor. It is the single most useful number here.</li>
            <li><strong>Latency is an estimate</strong>, from the clap test, and says so in every place it appears.</li>
            <li><strong>WER</strong> is word error rate: substitutions + deletions + insertions, divided by the words in the target. 0% is perfect; above 100% means the recogniser invented words.</li>
            <li><strong>Confidence floor</strong> is the 95% Wilson lower bound. Four hits from five is an 80% rate but a floor near 38% — quote the floor.</li>
            <li><strong>Hit rate</strong> counts both match and near for a wake phrase, and says which is which.</li>
          </ul>
        </section>

        <section class="stack-sm">
          <h4 style="font-size: 0.9rem; color: var(--cyan)">What leaves this device</h4>
          <p class="small dim" style="line-height: 1.6">
            Nothing. The page is shipped with a Content-Security-Policy of
            <code class="kbd">connect-src 'none'</code>, which blocks fetch, XHR, WebSocket and sendBeacon outright,
            so no code path here can upload anything. Recordings and measurements are kept in this browser only
            (localStorage for the numbers, IndexedDB for the clips) and are written to disk only when you press a
            download button. Audio is never included in an export — only the measurements and the text.
          </p>
          <p class="small mute" style="line-height: 1.6">
            One caveat stated plainly: where this browser's speech recognition is a cloud service, the recogniser itself
            may process audio off-device. The diagnostics panel on the Export bench says which engine is in use; use
            manual scoring if that matters to you.
          </p>
        </section>

        <section class="stack-sm">
          <h4 style="font-size: 0.9rem; color: var(--cyan)">The three files</h4>
          <div class="table-wrap">
            <table>
              <thead><tr><th>File</th><th>Holds</th></tr></thead>
              <tbody>
                <tr><td class="mono small">${esc(EXPORT_KINDS.measurements.filename)}</td><td class="small dim">Bench 2: device, noise floor, speech level, headroom, latency estimate, date — with units stated.</td></tr>
                <tr><td class="mono small">${esc(EXPORT_KINDS.fixtures.filename)}</td><td class="small dim">Every scored dictation pair and every wake attempt, each with its mode and device label.</td></tr>
                <tr><td class="mono small">${esc(EXPORT_KINDS.voicePicks.filename)}</td><td class="small dim">Bench 4: ratings, average, the favourite, and any voice that failed to speak.</td></tr>
              </tbody>
            </table>
          </div>
        </section>

        <section class="stack-sm">
          <h4 style="font-size: 0.9rem; color: var(--cyan)">Shortcuts</h4>
          <p class="small dim" style="line-height: 1.7">
            <span class="kbd">Alt</span> + <span class="kbd">1</span>…<span class="kbd">6</span> switches bench.
            <span class="kbd">⌘</span>/<span class="kbd">Ctrl</span> + <span class="kbd">Enter</span> scores a manual dictation.
            <span class="kbd">Esc</span> closes this dialog.
          </p>
        </section>

        <div class="notice" data-tone="ok">
          <span class="notice-icon">${ICONS.info}</span>
          <div><strong>Clearing data is permanent</strong>Use CLEAR ALL DATA on the Export bench to wipe the measurements, the attempts, the ratings and the stored clips. Nothing was ever copied anywhere else.</div>
        </div>`;
      return wrap;
    },
    actions: [{ label: 'Close', class: 'btn btn-primary', onClick: (close) => close() }],
  });
  return m;
}
