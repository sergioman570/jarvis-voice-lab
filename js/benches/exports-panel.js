/**
 * EXPORT PANEL.
 *
 * Shows exactly what each file will contain before it is written, builds the
 * payload from live bench state at the moment of download, and refuses to
 * produce an empty file. The "nothing to export yet" state is a real state, not
 * a disabled button with no explanation.
 */

import { buildMeasurements, buildFixtures, buildVoicePicks, downloadJson, byteSize, formatBytes, EXPORT_KINDS } from '../exports.js';
import { PASSAGES } from '../content.js';
import { readiness } from '../insights.js';
import { el, h, toast, esc, formatTime, fixed, ICONS, confirmModal } from '../ui.js';
import { clearAll } from '../store.js';
import { clearClips } from '../audio-store.js';

export function createExportPanel(ctx) {
  const nodes = {
    grid: el('export-grid'),
    report: el('export-report'),
    exportAll: el('export-all'),
    exportAllNote: el('export-all-note'),
    clearAll: el('clear-all-data'),
  };

  /* ---------------- build all three ---------------- */

  function buildAll() {
    const wake = ctx.benchData?.wake?.() || { attempts: [], condition: 'normal', mode: null };
    const measure = ctx.benchData?.measure?.() || {};
    const dict = ctx.benchData?.dictation?.() || { best: {}, results: [] };
    const voice = ctx.benchData?.voice?.() || { ratings: {}, failed: {}, favourite: null, rate: 1, pitch: 1 };

    const deviceLabel = ctx.deviceLabel?.() || wake.attempts.find((a) => a.deviceLabel)?.deviceLabel || null;

    return {
      measurements: buildMeasurements(measure, { deviceLabel, trackInfo: null }, ctx.caps),
      fixtures: buildFixtures(wake, dict, PASSAGES, deviceLabel),
      voicePicks: buildVoicePicks(voice, voice.lines || []),
    };
  }

  /* ---------------- card rendering ---------------- */

  function render() {
    const built = buildAll();
    nodes.grid.innerHTML = '';

    nodes.grid.append(card({
      id: 'measurements',
      title: 'Measurement Report',
      subtitle: 'Bench 2 — the room and the microphone.',
      built: built.measurements,
      preview: previewMeasurements(built.measurements),
    }));

    nodes.grid.append(card({
      id: 'fixtures',
      title: 'Fixture Pack',
      subtitle: 'Bench 1 attempts and Bench 3 scored pairs.',
      built: built.fixtures,
      preview: previewFixtures(built.fixtures),
    }));

    nodes.grid.append(card({
      id: 'voicePicks',
      title: 'Voice Picks',
      subtitle: 'Bench 4 ratings and your favourite.',
      built: built.voicePicks,
      preview: previewVoicePicks(built.voicePicks),
    }));

    const ready = Object.values(built).filter((b) => b.ok).length;
    nodes.exportAllNote.textContent = ready === 3
      ? 'All three files have data. EXPORT ALL downloads every one.'
      : ready === 0
        ? 'Nothing to export yet — use a bench first. EXPORT ALL will tell you which are empty.'
        : `${ready} of 3 ready. EXPORT ALL downloads the ${ready === 1 ? 'one that has' : 'ones that have'} data and says which are empty.`;
    nodes.exportAll.disabled = ready === 0;

    renderReport(built.measurements);
    updateHeaderButton(ready);
  }

  function updateHeaderButton(ready) {
    const btn = el('header-export');
    if (!btn) return;
    btn.title = ready ? `${ready} of 3 exports ready` : 'Nothing to export yet';
  }

  function card({ id, title, subtitle, built, preview }) {
    const wrap = h('div', { class: 'export-card', dataset: { ready: String(built.ok) } });

    const head = h('div', { class: 'ex-head' });
    head.innerHTML = `
      <span class="ex-title">${esc(title)}</span>
      <span class="spacer" style="flex:1"></span>
      <span class="chip" data-tone="${built.ok ? 'ok' : 'mute'}">${built.ok ? 'READY' : 'EMPTY'}</span>`;
    wrap.append(head);

    wrap.append(h('p', { class: 'small dim' }, subtitle));

    if (!built.ok) {
      wrap.append(h('div', { class: 'notice', dataset: { tone: 'warn' }, html:
        `<span class="notice-icon">${ICONS.alert}</span><div><strong>Nothing to export yet</strong>${esc(built.reason || 'This bench has no data.')}</div>` }));
      const btn = h('button', { type: 'button', class: 'btn btn-block', disabled: true }, 'Nothing to export yet');
      wrap.append(btn);
      return wrap;
    }

    const meta = h('div', { class: 'ex-meta' });
    const bytes = byteSize(built.payload);
    meta.innerHTML = `<span>${esc(built.filename)}</span><span>${formatBytes(bytes)}</span>`;
    wrap.append(meta);

    wrap.append(h('div', { class: 'tiny mute', style: 'margin: -4px 0 0' }, 'Contents'));
    const list = h('div', { class: 'preview-list' });
    for (const [k, v] of preview) {
      const row = h('div', { class: 'preview-row' });
      row.innerHTML = `<span class="pk">${esc(k)}</span><span class="pv">${esc(v)}</span>`;
      list.append(row);
    }
    wrap.append(list);

    const btn = h('button', { type: 'button', class: 'btn btn-primary btn-block' }, `Download ${EXPORT_KINDS[id].label}`);
    btn.addEventListener('click', () => {
      const fresh = buildAll()[id];
      if (!fresh.ok) {
        toast(fresh.reason, 'warn');
        render();
        return;
      }
      downloadJson(fresh.filename, fresh.payload);
      toast(`Downloaded ${fresh.filename}.`, 'ok');
    });
    wrap.append(btn);

    // Copy instead of download, for pasting straight into a build chat.
    const copyBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm' }, 'Copy JSON');
    copyBtn.addEventListener('click', async () => {
      const fresh = buildAll()[id];
      if (!fresh.ok) { toast(fresh.reason, 'warn'); return; }
      const text = `${JSON.stringify(fresh.payload, null, 2)}\n`;
      try {
        await navigator.clipboard.writeText(text);
        toast(`Copied ${fresh.filename} to the clipboard.`, 'ok');
      } catch {
        // Non-secure contexts and some browsers refuse the clipboard API.
        try {
          const area = document.createElement('textarea');
          area.value = text;
          area.style.position = 'fixed';
          area.style.opacity = '0';
          document.body.append(area);
          area.select();
          const ok = document.execCommand('copy');
          area.remove();
          toast(ok ? `Copied ${fresh.filename} to the clipboard.` : 'Copy failed — use Download instead.', ok ? 'ok' : 'warn');
        } catch {
          toast('Copy failed — use Download instead.', 'warn');
        }
      }
    });
    wrap.append(copyBtn);
    return wrap;
  }

  /* ---------------- previews: what is actually inside ---------------- */

  function previewMeasurements(built) {
    if (!built.ok) return [];
    const p = built.payload;
    return [
      ['_about', p._about],
      ['device.label', p.device.label],
      ['noiseFloor.averageDbfs', p.noiseFloor ? `${fixed(p.noiseFloor.averageDbfs)} dBFS` : 'null'],
      ['speechLevel.averageDbfs', p.speechLevel ? `${fixed(p.speechLevel.averageDbfs)} dBFS` : 'null'],
      ['headroomDb', p.headroomDb == null ? 'null' : `${fixed(p.headroomDb)} dB`],
      ['latencyEstimate.milliseconds', p.latencyEstimate ? `${fixed(p.latencyEstimate.milliseconds)} ms (estimate)` : 'null'],
      ['measuredAt', formatTime(p.measuredAt)],
      ['units.level', p.units.level],
    ];
  }

  function previewFixtures(built) {
    if (!built.ok) return [];
    const p = built.payload;
    const wakeManual = p.wake.filter((w) => w.mode === 'manual').length;
    const wakeAuto = p.wake.length - wakeManual;
    const dictManual = p.dictation.filter((d) => d.mode === 'manual').length;
    const dictAuto = p.dictation.length - dictManual;
    return [
      ['_about', p._about],
      ['counts.total', String(p.counts.total)],
      ['wake records', `${p.counts.wake} (${wakeAuto} auto, ${wakeManual} manual)`],
      ['dictation records', `${p.counts.dictation} (${dictAuto} auto, ${dictManual} manual)`],
      ['deviceLabel', p.deviceLabel || 'null'],
      ['record fields', 'bench, target, recognised, mode, score, deviceLabel'],
      ['wer', 'substitutions + deletions + insertions ÷ target words'],
    ];
  }

  function previewVoicePicks(built) {
    if (!built.ok) return [];
    const p = built.payload;
    return [
      ['_about', p._about],
      ['voices rated', String(p.voices.length)],
      ['favourite', p.favourite || 'none chosen'],
      ['rating scale', p.ratingScale],
      ['playback', `rate ${p.playbackSettings.rate}, pitch ${p.playbackSettings.pitch}`],
      ['failed voices', p.failedVoices.length ? p.failedVoices.map((f) => f.voice).join(', ') : 'none'],
    ];
  }

  /* ---------------- readable report ---------------- */

  function renderReport(built) {
    nodes.report.innerHTML = '';
    if (!built.ok) {
      nodes.report.innerHTML = `<div class="empty-state"><div class="empty-title">No measurement report yet</div>${esc(built.reason)}</div>`;
      return;
    }
    const p = built.payload;
    const rows = [
      ['Device', p.device.label],
      ['Measured', formatTime(p.measuredAt)],
      ['Noise floor', p.noiseFloor ? `${fixed(p.noiseFloor.averageDbfs)} dBFS avg · ${fixed(p.noiseFloor.peakDbfs)} peak` : 'not measured'],
      ['Speech level', p.speechLevel ? `${fixed(p.speechLevel.averageDbfs)} dBFS avg · ${fixed(p.speechLevel.peakDbfs)} peak` : 'not measured'],
      ['Headroom', p.headroomDb == null ? 'not computable' : `${fixed(p.headroomDb)} dB`],
      ['Latency estimate', p.latencyEstimate ? `${fixed(p.latencyEstimate.milliseconds)} ms` : 'not measured'],
      ['Sample rate', p.device.sampleRate == null ? 'not reported' : `${p.device.sampleRate} Hz`],
      ['Units', 'dBFS — relative, not dB SPL'],
    ];
    const wakeData = ctx.benchData?.wake?.() || { attempts: [] };
    const dictData = ctx.benchData?.dictation?.() || { best: {} };
    const voiceData = ctx.benchData?.voice?.() || { ratings: {} };
    const byPhrase = new Map();
    for (const a of wakeData.attempts || []) byPhrase.set(a.phrase, (byPhrase.get(a.phrase) || 0) + 1);
    const ready = readiness({
      wakeCount: (wakeData.attempts || []).length,
      phrasesWithEvidence: [...byPhrase.values()].filter((n) => n >= 5).length,
      measure: ctx.benchData?.measure?.() || {},
      passagesScored: Object.keys(dictData.best || {}).length,
      voicesRated: Object.keys(voiceData.ratings || {}).filter((v) => Object.keys(voiceData.ratings[v]).length).length,
      hasLatency: (ctx.benchData?.measure?.() || {}).latencyMs != null,
    });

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
      <div class="report-row"><span class="rk">Import readiness (all benches)</span><span class="rv">${ready.score}% ${esc(ready.label)}</span></div>
      <div class="report-foot">${esc(p.units.levelNote)} ${esc(ready.summary)}</div>`;
  }

  /* ---------------- export all ---------------- */

  async function exportAll() {
    const built = buildAll();
    const labels = { measurements: 'Measurement Report', fixtures: 'Fixture Pack', voicePicks: 'Voice Picks' };
    const ready = [];
    const empty = [];
    for (const [id, result] of Object.entries(built)) {
      if (result.ok) ready.push({ id, result });
      else empty.push(labels[id]);
    }

    if (!ready.length) {
      toast('Nothing to export yet — every bench is empty.', 'warn', { duration: 6000 });
      render();
      return;
    }

    // Stagger downloads: browsers drop simultaneous programmatic downloads.
    for (let i = 0; i < ready.length; i += 1) {
      const { result } = ready[i];
      setTimeout(() => {
        downloadJson(result.filename, result.payload);
      }, i * 420);
    }

    const summary = `${ready.length} file${ready.length === 1 ? '' : 's'} downloaded${empty.length ? ` · not included: ${empty.join(', ')} (no data)` : ''}.`;
    toast(summary, empty.length ? 'warn' : 'ok', { duration: 6000 });
    render();
  }

  /* ---------------- clear all ---------------- */

  async function clearEverything() {
    const ok = await confirmModal({
      title: 'Clear all data?',
      subtitle: 'This wipes every wake attempt, measurement, dictation score, voice rating and stored audio clip. It cannot be undone, and nothing was ever copied anywhere else.',
      confirmLabel: 'Clear everything',
      cancelLabel: 'Keep my data',
      danger: true,
    });
    if (!ok) return;

    clearAll();
    await clearClips();
    ctx.reload?.();
    toast('All lab data cleared.', 'ok');
  }

  function init() {
    nodes.exportAll.addEventListener('click', exportAll);
    nodes.clearAll.addEventListener('click', clearEverything);
    render();
  }

  return {
    init,
    onShow() { render(); },
    onContext(event) {
      if (event === 'wake-updated' || event === 'dictation-updated' || event === 'voice-updated' || event === 'mic') {
        render();
      }
    },
    refresh: render,
    count() { return 0; },
  };
}
