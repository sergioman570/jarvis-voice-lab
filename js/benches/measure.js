/**
 * BENCH 2 — MICROPHONE MEASUREMENT.
 *
 * Four captures, in order: live level, noise floor, speech level, clap latency.
 *
 * Honesty contract for this file:
 *  - Levels are dBFS (relative to digital full scale). Real, comparable, and
 *    explicitly NOT dB SPL. Nothing here claims to know the room's absolute
 *    acoustic noise level, because no calibration exists.
 *  - The clap figure is called an estimate everywhere it appears, and the JSON
 *    carries `isEstimate: true` plus the method.
 *  - No measurement is stored without a device label. If the browser withholds
 *    the label, the capture is refused with an explanation instead of being
 *    saved anonymously — a measurement with no device is unusable downstream.
 */

import { SPEECH_SENTENCE } from '../content.js';
import { mic } from '../mic.js';
import { summariseFloor, summariseSpeech, headroomVerdict, floorVerdict, median } from '../scoring.js';
import { measureState } from '../store.js';
import { buildMeasurements, downloadJson, EXPORT_KINDS } from '../exports.js';
import { el, h, toast, esc, fixed, formatTime, ICONS } from '../ui.js';

const FLOOR_MS = 5000;
const SPEECH_MS = 10000;
const CLAP_TIMEOUT_MS = 4000;

export function createMeasureBench(ctx) {
  let state = measureState.load();
  let busy = null;            // 'floor' | 'speech' | 'clap' | null
  let meterListener = null;
  let live = false;

  const nodes = {
    notice: el('measure-notice'),
    fill: el('measure-fill'),
    peakMark: el('measure-peakmark'),
    now: el('measure-now'),
    peak: el('measure-peak'),
    openMic: el('measure-open-mic'),
    resetPeak: el('measure-reset-peak'),
    deviceLine: el('measure-device-line'),
    // floor
    floorBtn: el('measure-floor-btn'),
    floorBar: el('floor-bar'),
    floorResult: el('floor-result'),
    floorChip: el('floor-chip'),
    // speech
    speechBtn: el('measure-speech-btn'),
    speechBar: el('speech-bar'),
    speechResult: el('speech-result'),
    speechChip: el('speech-chip'),
    speechSentence: el('speech-sentence'),
    // clap
    clapBtn: el('measure-clap-btn'),
    clapTarget: el('clap-target'),
    clapResult: el('clap-result'),
    clapChip: el('clap-chip'),
    // stats
    statHeadroom: el('stat-headroom'),
    statFloor: el('stat-floor'),
    statFloorNote: el('stat-floor-note'),
    statSpeech: el('stat-speech'),
    statSpeechNote: el('stat-speech-note'),
    statLatency: el('stat-latency'),
    verdict: el('measure-verdict'),
    report: el('measure-report'),
    exportBtn: el('measure-export'),
    printBtn: el('measure-print'),
    clearBtn: el('measure-clear'),
  };

  /* ---------------- notice ---------------- */

  function renderNotice() {
    nodes.notice.innerHTML = '';
    const micCap = ctx.caps?.mic;
    if (!micCap?.available) {
      nodes.notice.append(notice('bad', 'MICROPHONE NOT AVAILABLE',
        `${micCap?.reason || 'This browser offers no microphone access.'} Bench 2 needs a real microphone, so it cannot run here. Benches 1, 3 and 4 still work in manual mode.`));
      return;
    }
    if (ctx.micState.permission === 'denied') {
      nodes.notice.append(notice('warn', 'MICROPHONE DENIED',
        'Permission was refused. Re-allow the microphone in your browser\'s site settings, then reload. Until then this bench cannot take a measurement — and it will not show a made-up one.'));
      return;
    }
    if (!live) {
      nodes.notice.append(notice('neutral', 'MICROPHONE CLOSED',
        'The microphone opens only when you tap OPEN MICROPHONE or start a capture. Nothing is recorded before that, and nothing is sent anywhere ever.'));
    }
    if (!ctx.caps?.hasAudioContext) {
      nodes.notice.append(notice('bad', 'NO WEB AUDIO',
        'This browser has no Web Audio support, so levels cannot be measured.'));
    }
  }

  function notice(tone, title, body) {
    const node = h('div', { class: 'notice', dataset: { tone } });
    node.innerHTML = `<span class="notice-icon">${tone === 'bad' || tone === 'warn' ? ICONS.alert : ICONS.info}</span><div><strong>${esc(title)}</strong>${esc(body)}</div>`;
    return node;
  }

  /* ---------------- meter ---------------- */

  async function openMic() {
    if (live) return true;
    try {
      await ctx.openMic();
      live = true;
      meterListener = (frame) => paintMeter(frame);
      mic.startMeter(meterListener);
      nodes.openMic.textContent = 'MICROPHONE LIVE';
      nodes.openMic.disabled = true;
      renderNotice();
      renderDevice();
      return true;
    } catch (err) {
      handleMicError(err);
      return false;
    }
  }

  function paintMeter(frame) {
    if (!nodes.fill) return;
    const position = dbToPercent(frame.db);
    nodes.fill.style.width = `${position}%`;
    nodes.peakMark.style.left = `${dbToPercent(frame.peak)}%`;
    nodes.now.textContent = `${fixed(frame.db)} dBFS`;
    nodes.peak.textContent = `${fixed(frame.peak)} dBFS`;
  }

  function dbToPercent(db) {
    const floor = -80;
    const clamped = Math.max(floor, Math.min(0, db));
    return ((clamped - floor) / -floor) * 100;
  }

  function handleMicError(err) {
    ctx.refreshPermission().catch(() => {});
    if (err?.code === 'denied') {
      toast('Microphone denied. This bench cannot measure without it — and will not invent a number.', 'bad', { duration: 7000 });
    } else {
      toast(err?.friendly || 'The microphone could not be opened.', 'bad', { duration: 6000 });
    }
    renderNotice();
  }

  async function requireDevice() {
    if (!live) {
      const ok = await openMic();
      if (!ok) return false;
    }
    const label = ctx.deviceLabel() || mic.refreshLabel();
    if (!label) {
      toast('The browser has not given a device name yet. Allow the microphone once, then try again — a measurement without a device label is not useful.', 'warn', { duration: 6000 });
      return false;
    }
    return true;
  }

  /* ---------------- noise floor ---------------- */

  async function measureFloor() {
    if (busy) return;
    if (!(await requireDevice())) return;
    busy = 'floor';
    setBusyUI('floor', true);
    nodes.floorChip.textContent = 'measuring…';
    nodes.floorChip.dataset.tone = 'mute';
    nodes.floorResult.innerHTML = '<span class="lbl">Listening — stay quiet…</span>';

    try {
      const capture = await mic.captureFrames(FLOOR_MS, {
        onProgress: (ratio, db) => {
          nodes.floorBar.style.width = `${Math.round(ratio * 100)}%`;
        },
      });
      const summary = summariseFloor(capture.frames);
      if (!summary) throw new Error('No frames were captured.');

      state.floor = round(summary.average);
      state.floorPeak = round(summary.peak);
      state.floorAt = new Date().toISOString();
      state.deviceLabel = capture.deviceLabel || ctx.deviceLabel() || state.deviceLabel;
      measureState.save(state);

      renderFloor();
      renderStats();
      renderVerdict();
      renderReport();
      toast(`Noise floor: ${fixed(state.floor)} dBFS average.`, 'ok');
    } catch (err) {
      nodes.floorResult.innerHTML = '<span class="lbl" style="color: var(--bad)">Capture failed</span>';
      toast(err?.friendly || err?.message || 'The floor capture failed.', 'bad');
    } finally {
      busy = null;
      setBusyUI('floor', false);
      nodes.floorBar.style.width = '0%';
    }
  }

  /* ---------------- speech level ---------------- */

  async function measureSpeech() {
    if (busy) return;
    if (!(await requireDevice())) return;
    busy = 'speech';
    setBusyUI('speech', true);
    nodes.speechChip.textContent = 'measuring…';
    nodes.speechChip.dataset.tone = 'mute';
    nodes.speechResult.innerHTML = '<span class="lbl">Listening — read the sentence at dictation volume…</span>';

    try {
      const capture = await mic.captureFrames(SPEECH_MS, {
        onProgress: (ratio) => {
          nodes.speechBar.style.width = `${Math.round(ratio * 100)}%`;
        },
      });
      const summary = summariseSpeech(capture.frames);
      if (!summary) throw new Error('No speech was detected in that window.');

      if (summary.activeRatio < 0.08) {
        toast('Almost no speech was detected. Move closer to the microphone and read the sentence again.', 'warn', { duration: 6500 });
        nodes.speechResult.innerHTML = '<span class="lbl" style="color: var(--warn)">Too quiet to measure — try again</span>';
        return;
      }

      state.speech = round(summary.level);
      state.speechPeak = round(summary.peak);
      state.speechAt = new Date().toISOString();
      state.deviceLabel = capture.deviceLabel || ctx.deviceLabel() || state.deviceLabel;
      measureState.save(state);

      renderSpeech();
      renderStats();
      renderVerdict();
      renderReport();
      toast(`Speech level: ${fixed(state.speech)} dBFS average.`, 'ok');
    } catch (err) {
      nodes.speechResult.innerHTML = '<span class="lbl" style="color: var(--bad)">Capture failed</span>';
      toast(err?.friendly || err?.message || 'The speech capture failed.', 'bad');
    } finally {
      busy = null;
      setBusyUI('speech', false);
      nodes.speechBar.style.width = '0%';
    }
  }

  /* ---------------- clap latency ---------------- */

  async function measureClap() {
    if (busy) return;
    if (!(await requireDevice())) return;
    busy = 'clap';
    setBusyUI('clap', true);
    nodes.clapTarget.dataset.live = 'true';
    nodes.clapTarget.innerHTML = 'LISTENING';
    nodes.clapChip.textContent = 'listening…';
    nodes.clapChip.dataset.tone = 'mute';
    nodes.clapResult.innerHTML = '<span class="lbl">Clap once now…</span>';

    const floor = Number.isFinite(state.floor) ? state.floor : -60;

    try {
      const result = await mic.captureClap({
        timeoutMs: CLAP_TIMEOUT_MS,
        floorDb: floor,
      });

      if (!result.detected) {
        nodes.clapTarget.innerHTML = 'NO<br>CLAP';
        nodes.clapResult.innerHTML = '<span class="lbl" style="color: var(--warn)">No onset above the floor. Clap louder, or re-measure the floor first.</span>';
        nodes.clapChip.textContent = 'no onset';
        nodes.clapChip.dataset.tone = 'warn';
        toast('No clap detected. Try again with a sharper, louder clap.', 'warn');
        return;
      }

      nodes.clapTarget.dataset.live = 'false';
      nodes.clapTarget.dataset.hit = 'true';
      nodes.clapTarget.innerHTML = 'HIT';

      const samples = [...(state.latencySamples || []), round(result.latencyMs)].slice(-12);
      state.latencySamples = samples;
      state.latencyMs = round(median(samples));
      state.latencyAt = new Date().toISOString();
      state.deviceLabel = result.deviceLabel || ctx.deviceLabel() || state.deviceLabel;
      measureState.save(state);

      renderClap();
      renderStats();
      renderReport();
      toast(`Onset detected — estimate ${fixed(state.latencyMs)} ms${samples.length > 1 ? ` (median of ${samples.length})` : ''}.`, 'ok');

      setTimeout(() => {
        if (nodes.clapTarget) {
          nodes.clapTarget.dataset.hit = 'false';
          nodes.clapTarget.innerHTML = 'ARM<br>&amp;<br>CLAP';
        }
      }, 2400);
    } catch (err) {
      nodes.clapTarget.dataset.live = 'false';
      nodes.clapTarget.innerHTML = 'ERROR';
      toast(err?.friendly || 'The clap test failed.', 'bad');
    } finally {
      busy = null;
      setBusyUI('clap', false);
    }
  }

  /* ---------------- render ---------------- */

  function setBusyUI(which, isBusy) {
    nodes.floorBtn.disabled = Boolean(busy) && busy !== 'floor';
    nodes.speechBtn.disabled = Boolean(busy) && busy !== 'speech';
    nodes.clapBtn.disabled = Boolean(busy) && busy !== 'clap';
    if (isBusy) {
      nodes.floorBtn.disabled = true;
      nodes.speechBtn.disabled = true;
      nodes.clapBtn.disabled = true;
    } else {
      nodes.floorBtn.disabled = false;
      nodes.speechBtn.disabled = false;
      nodes.clapBtn.disabled = false;
    }
    nodes.floorBtn.textContent = which === 'floor' && isBusy ? 'MEASURING…' : 'MEASURE SILENCE';
    nodes.speechBtn.textContent = which === 'speech' && isBusy ? 'MEASURING…' : 'MEASURE SPEECH';
    nodes.clapBtn.textContent = which === 'clap' && isBusy ? 'LISTENING…' : 'ARM CLAP TEST';
  }

  function renderFloor() {
    if (state.floor == null) {
      nodes.floorChip.textContent = 'not captured';
      nodes.floorChip.dataset.tone = 'mute';
      nodes.floorResult.innerHTML = '<span class="lbl">No capture yet</span>';
      el('measure-step-floor').classList.remove('is-done');
      return;
    }
    const verdict = floorVerdict(state.floor);
    nodes.floorChip.textContent = verdict.label.toLowerCase();
    nodes.floorChip.dataset.tone = verdict.tone;
    nodes.floorResult.innerHTML = `
      <span class="big">${fixed(state.floor)}</span>
      <span class="lbl">dBFS average · peak ${fixed(state.floorPeak)} · ${formatTime(state.floorAt)}</span>`;
    el('measure-step-floor').classList.add('is-done');
  }

  function renderSpeech() {
    if (state.speech == null) {
      nodes.speechChip.textContent = 'not captured';
      nodes.speechChip.dataset.tone = 'mute';
      nodes.speechResult.innerHTML = '<span class="lbl">No capture yet</span>';
      el('measure-step-speech').classList.remove('is-done');
      return;
    }
    nodes.speechChip.textContent = 'captured';
    nodes.speechChip.dataset.tone = 'ok';
    nodes.speechResult.innerHTML = `
      <span class="big">${fixed(state.speech)}</span>
      <span class="lbl">dBFS average · peak ${fixed(state.speechPeak)} · ${formatTime(state.speechAt)}</span>`;
    el('measure-step-speech').classList.add('is-done');
  }

  function renderClap() {
    if (state.latencyMs == null) {
      nodes.clapChip.textContent = 'not measured';
      nodes.clapChip.dataset.tone = 'mute';
      nodes.clapResult.innerHTML = '<span class="lbl">No measurement yet</span>';
      el('measure-step-clap').classList.remove('is-done');
      return;
    }
    nodes.clapChip.textContent = 'estimate';
    nodes.clapChip.dataset.tone = 'warn';
    const n = state.latencySamples?.length || 0;
    nodes.clapResult.innerHTML = `
      <span class="big">${fixed(state.latencyMs)}</span>
      <span class="lbl">ms estimate${n > 1 ? ` · median of ${n}` : ''} · ${formatTime(state.latencyAt)}</span>`;
    el('measure-step-clap').classList.add('is-done');
  }

  function renderStats() {
    const hasFloor = state.floor != null;
    const hasSpeech = state.speech != null;
    const headroom = hasFloor && hasSpeech ? round(state.speech - state.floor) : null;

    if (headroom == null) {
      nodes.statHeadroom.className = 'stat-value is-empty';
      nodes.statHeadroom.textContent = 'not yet';
    } else {
      const verdict = headroomVerdict(headroom);
      nodes.statHeadroom.className = 'stat-value';
      nodes.statHeadroom.innerHTML = `${fixed(headroom)}<span class="unit">dB</span>`;
      nodes.statHeadroom.style.color = verdict.tone === 'ok' ? 'var(--ok)'
        : verdict.tone === 'warn' ? 'var(--warn)'
          : verdict.tone === 'bad' ? 'var(--bad)' : 'var(--cyan)';
    }

    if (hasFloor) {
      nodes.statFloor.className = 'stat-value';
      nodes.statFloor.innerHTML = `${fixed(state.floor)}<span class="unit">dBFS</span>`;
      nodes.statFloorNote.textContent = `average · peak ${fixed(state.floorPeak)}`;
    } else {
      nodes.statFloor.className = 'stat-value is-empty';
      nodes.statFloor.textContent = '—';
      nodes.statFloorNote.textContent = 'average, dBFS';
    }

    if (hasSpeech) {
      nodes.statSpeech.className = 'stat-value';
      nodes.statSpeech.innerHTML = `${fixed(state.speech)}<span class="unit">dBFS</span>`;
      nodes.statSpeechNote.textContent = `average · peak ${fixed(state.speechPeak)}`;
    } else {
      nodes.statSpeech.className = 'stat-value is-empty';
      nodes.statSpeech.textContent = '—';
      nodes.statSpeechNote.textContent = 'average, dBFS';
    }

    if (state.latencyMs != null) {
      nodes.statLatency.className = 'stat-value';
      nodes.statLatency.innerHTML = `${fixed(state.latencyMs)}<span class="unit">ms</span>`;
    } else {
      nodes.statLatency.className = 'stat-value is-empty';
      nodes.statLatency.textContent = '—';
    }
  }

  function renderVerdict() {
    const hasFloor = state.floor != null;
    const hasSpeech = state.speech != null;

    if (!hasFloor || !hasSpeech) {
      const missing = [];
      if (!hasFloor) missing.push('the noise floor');
      if (!hasSpeech) missing.push('your speech level');
      nodes.verdict.innerHTML = `<p class="small mute">Still needed: ${missing.join(' and ')}. The headroom verdict appears once both exist — it is not guessed.</p>`;
      return;
    }

    const headroom = round(state.speech - state.floor);
    const verdictHeadroom = headroomVerdict(headroom);
    const verdictFloor = floorVerdict(state.floor);

    nodes.verdict.innerHTML = '';
    const stack = h('div', { class: 'stack-sm' });

    const head = h('div', { class: 'row' });
    head.innerHTML = `<span class="verdict" data-tone="${verdictHeadroom.tone}">${esc(verdictHeadroom.label)}</span>
      <span class="mono" style="font-size: 1.1rem; color: var(--text)">${fixed(headroom)} dB headroom</span>`;
    stack.append(head);
    stack.append(h('p', { class: 'small dim' }, verdictHeadroom.text));

    const floorRow = h('div', { class: 'row' });
    floorRow.innerHTML = `<span class="verdict" data-tone="${verdictFloor.tone}">${esc(verdictFloor.label)}</span>
      <span class="small dim">${esc(verdictFloor.text)}</span>`;
    stack.append(floorRow);

    if (state.latencyMs != null) {
      stack.append(h('p', { class: 'small mute' },
        `Latency estimate: ${fixed(state.latencyMs)} ms. This is onset-to-detection inside the browser's audio graph, including analysis buffering. It is not the room's acoustic delay and should be treated as a relative figure.`));
    }

    nodes.verdict.append(stack);
  }

  function renderDevice() {
    const label = ctx.deviceLabel() || state.deviceLabel;
    nodes.deviceLine.innerHTML = '';
    const tag = h('div', { class: 'device-tag', dataset: { state: label ? 'present' : 'missing' } });
    tag.innerHTML = `${ICONS.device}<span>${label
      ? `Active input: <span class="device-name">${esc(label)}</span>`
      : 'No device name yet — it appears once the microphone is open.'}</span>`;
    nodes.deviceLine.append(tag);
  }

  function renderReport() {
    const built = buildMeasurements(state, { deviceLabel: ctx.deviceLabel() || state.deviceLabel, trackInfo: mic.trackInfo }, ctx.caps);
    nodes.report.innerHTML = '';
    if (!built.ok) {
      nodes.report.innerHTML = `
        <div class="report-head"><span class="rt">Measurement report</span></div>
        <div class="empty-state"><div class="empty-title">Nothing measured yet</div>${esc(built.reason)}</div>`;
      nodes.exportBtn.disabled = true;
      return;
    }
    nodes.exportBtn.disabled = false;
    const p = built.payload;

    const rows = [
      ['Device', p.device.label],
      ['Date', formatTime(p.measuredAt)],
      ['Noise floor', p.noiseFloor ? `${fixed(p.noiseFloor.averageDbfs)} dBFS avg · ${fixed(p.noiseFloor.peakDbfs)} peak` : 'not measured'],
      ['Speech level', p.speechLevel ? `${fixed(p.speechLevel.averageDbfs)} dBFS avg · ${fixed(p.speechLevel.peakDbfs)} peak` : 'not measured'],
      ['Headroom', p.headroomDb == null ? 'not computable' : `${fixed(p.headroomDb)} dB`],
      ['Latency estimate', p.latencyEstimate ? `${fixed(p.latencyEstimate.milliseconds)} ms` : 'not measured'],
      ['Units', 'dBFS — relative, not dB SPL'],
    ];

    nodes.report.innerHTML = `
      <div class="report-head">
        <span class="rt">Measurement report</span>
        <span class="chip" data-tone="ok">ready</span>
        <span class="spacer" style="flex:1"></span>
        <span class="tiny mute mono">${esc(EXPORT_KINDS.measurements.filename)}</span>
      </div>
      <div class="report-body">
        ${rows.map(([k, v]) => `<div class="report-row"><span class="rk">${esc(k)}</span><span class="rv">${esc(v)}</span></div>`).join('')}
      </div>
      <div class="report-foot">
        Levels are dBFS: decibels relative to digital full scale, measured in this browser. They are a true relative unit, valid for headroom and comparison, but they are not dB SPL — no absolute acoustic calibration was performed.
      </div>`;
  }

  /* ---------------- wire ---------------- */

  function init() {
    nodes.speechSentence.textContent = SPEECH_SENTENCE.text;
    nodes.openMic.addEventListener('click', openMic);
    nodes.resetPeak.addEventListener('click', () => {
      mic._peakHold = -Infinity;
      toast('Peak hold reset.', 'info');
    });
    nodes.floorBtn.addEventListener('click', measureFloor);
    nodes.speechBtn.addEventListener('click', measureSpeech);
    nodes.clapBtn.addEventListener('click', measureClap);

    nodes.exportBtn.addEventListener('click', () => {
      const built = buildMeasurements(state, { deviceLabel: ctx.deviceLabel() || state.deviceLabel, trackInfo: mic.trackInfo }, ctx.caps);
      if (!built.ok) {
        toast(built.reason, 'warn');
        return;
      }
      downloadJson(built.filename, built.payload);
      toast(`Downloaded ${built.filename}.`, 'ok');
    });

    nodes.printBtn.addEventListener('click', () => {
      if (state.floor == null && state.speech == null) {
        toast('Nothing to print yet.', 'warn');
        return;
      }
      window.print();
    });

    nodes.clearBtn.addEventListener('click', () => {
      state = {
        deviceLabel: ctx.deviceLabel() || state.deviceLabel,
        floor: null, floorPeak: null, floorAt: null,
        speech: null, speechPeak: null, speechAt: null,
        latencyMs: null, latencySamples: [], latencyAt: null,
      };
      measureState.save(state);
      renderAll();
      toast('Measurements cleared.', 'ok');
    });

    renderAll();
  }

  function renderAll() {
    renderFloor();
    renderSpeech();
    renderClap();
    renderStats();
    renderVerdict();
    renderReport();
    renderDevice();
    renderNotice();
  }

  async function onShow() {
    renderDevice();
    if (!live && ctx.micState.permission === 'granted') {
      // Permission already granted earlier in the session: open quietly.
      try {
        await ctx.openMic();
        live = true;
        meterListener = (frame) => paintMeter(frame);
        mic.startMeter(meterListener);
        nodes.openMic.textContent = 'MICROPHONE LIVE';
        nodes.openMic.disabled = true;
        renderNotice();
        renderDevice();
      } catch { /* leave it closed; the button still works */ }
    }
  }

  /**
   * Re-read storage. Called on show and after a data wipe.
   */
  function hydrate() {
    state = measureState.load();
    renderAll();
    return state;
  }

  return {
    init,
    hydrate,
    onShow,
    onContext() { renderDevice(); },
    refresh() { renderDevice(); },
    count() {
      const n = [state.floor, state.speech, state.latencyMs].filter((v) => v != null).length;
      return n;
    },
    getData() { return state; },
  };
}

function round(n) {
  return Math.round(n * 10) / 10;
}
