/**
 * BENCH 1 — WAKE REHEARSAL.
 *
 * Two first-class scoring modes:
 *   auto   — browser speech recognition scores the attempt against the target
 *   manual — Sam marks it Heard / Near / Missed himself after playback
 *
 * The mode is never inferred to flatter the numbers: it is stored per attempt
 * and repeated in the export.
 */

import { WAKE_PHRASES, CONDITIONS } from '../content.js';
import { mic, runRecognition } from '../mic.js';
import { classifyWakeAttempt, verdictRank, wilsonInterval, evidenceLevel, latencyStats, nextActions } from '../scoring.js';
import { wakeState, micState } from '../store.js';
import { putClip, getClip, deleteClip } from '../audio-store.js';
import { el, qs, qsa, toast, esc, h, uid, formatTime, formatClock, percent, ICONS } from '../ui.js';

const MAX_ATTEMPTS = 300;

export function createWakeBench(ctx) {
  let state = wakeState.load();
  let selectedPhrase = state.phrase
    || { id: WAKE_PHRASES[0].id, text: WAKE_PHRASES[0].text, custom: false };
  let recording = null;         // { controller, recognizer, startedAt, raf }
  let pendingAttempt = null;    // { clipId, blobUrl, durationMs, mode, ... }
  let phase = 'idle';           // idle | recording | scoring | manual | saving
  let timerRaf = null;
  let currentAudio = null;
  let currentRecognition = null;

  const nodes = {
    phraseSet: el('wake-phrase-set'),
    custom: el('wake-custom'),
    customHint: el('wake-custom-hint'),
    pad: el('wake-pad'),
    padPhrase: el('wake-pad-phrase'),
    padStatus: el('wake-pad-status'),
    recordBtn: el('wake-record'),
    recordTimer: el('wake-timer'),
    transcript: el('wake-transcript'),
    stopBtn: el('wake-stop'),
    manualSlot: el('wake-manual-score'),
    log: el('wake-log'),
    logNote: el('wake-log-note'),
    summary: el('wake-summary'),
    quick: el('wake-quick'),
    device: el('wake-device'),
    next: el('wake-next'),
    handAdd: el('wake-hand-add'),
    manualAdd: el('wake-manual-add'),
    notice: el('wake-mode-notice'),
    attemptCount: el('wake-attempt-count'),
    difficult: el('wake-difficult'),
    condition: el('wake-condition'),
    clearBtn: el('wake-clear'),
  };

  /* ---------------- rendering: phrase set ---------------- */

  function renderPhrases() {
    nodes.phraseSet.innerHTML = '';
    for (const phrase of WAKE_PHRASES) {
      const stats = phraseStats(phrase.text);
      const btn = h('button', {
        type: 'button',
        class: 'phrase-option',
        role: 'radio',
        'aria-checked': String(!selectedPhrase.custom && selectedPhrase.id === phrase.id),
        onclick: () => selectPhrase({ id: phrase.id, text: phrase.text, custom: false }),
      });
      btn.innerHTML = `
        <span class="phrase-radio" aria-hidden="true"></span>
        <span class="phrase-body">
          <span class="phrase-text">${esc(phrase.text)}</span>
          <span class="phrase-note">${esc(phrase.note)}</span>
        </span>
        <span class="phrase-stats">
          ${stats.attempts ? `<span class="rate">${percent(stats.hitRate)}</span><br>${stats.attempts} tried` : '<span class="mute">untried</span>'}
        </span>`;
      nodes.phraseSet.append(btn);
    }
    // Custom option, shown only once a custom phrase exists.
    if (selectedPhrase.custom && selectedPhrase.text) {
      const stats = phraseStats(selectedPhrase.text);
      const btn = h('button', {
        type: 'button',
        class: 'phrase-option',
        role: 'radio',
        'aria-checked': 'true',
        onclick: () => selectPhrase(selectedPhrase),
      });
      btn.innerHTML = `
        <span class="phrase-radio" aria-hidden="true"></span>
        <span class="phrase-body">
          <span class="phrase-text">${esc(selectedPhrase.text)}</span>
          <span class="phrase-note">Custom target</span>
        </span>
        <span class="phrase-stats">${stats.attempts ? `<span class="rate">${percent(stats.hitRate)}</span><br>${stats.attempts} tried` : '<span class="mute">untried</span>'}</span>`;
      nodes.phraseSet.append(btn);
    }
  }

  function selectPhrase(next) {
    if (phase === 'recording' || phase === 'scoring') {
      toast('Finish the current attempt first.', 'warn');
      return;
    }
    selectedPhrase = next;
    state.phrase = next;
    wakeState.save(state);
    nodes.padPhrase.textContent = next.text;
    nodes.padPhrase.dataset.custom = String(Boolean(next.custom));
    renderPhrases();
    resetPad();
  }

  /* ---------------- conditions ---------------- */

  /**
   * The "difficult conditions" toggle owns whether an attempt is labelled
   * normal or not. Turning it on reveals the two honest test modes Sam needs —
   * TV in the background, and across the room. The bench only labels; Sam
   * positions himself.
   */
  function renderConditions() {
    const difficult = state.condition !== 'normal';
    nodes.difficult.checked = difficult;

    nodes.condition.innerHTML = '';
    nodes.condition.classList.toggle('hidden', !difficult);
    if (!difficult) return;

    for (const condition of CONDITIONS.filter((c) => c.id !== 'normal')) {
      const btn = h('button', {
        type: 'button',
        'aria-pressed': String(state.condition === condition.id),
        title: condition.hint,
        onclick: () => {
          state.condition = condition.id;
          wakeState.save(state);
          renderConditions();
          renderPad();
          toast(`Next attempts are labelled “${condition.label}”.`, 'info');
        },
      }, condition.label);
      nodes.condition.append(btn);
    }
  }

  /* ---------------- mode notice ---------------- */

  function renderModeNotice() {
    nodes.notice.innerHTML = '';
    const asr = ctx.caps?.asr;

    if (state.mode === 'manual') {
      const reason = state.autoUnavailableReason || asr?.reason || 'Automatic scoring is unavailable.';
      nodes.notice.append(notice({
        tone: 'warn',
        title: 'MANUAL SCORING',
        body: `${esc(reason)} Every attempt still records and plays back — you mark each one Heard, Near or Missed yourself. Both modes are equal here; this one is labelled manual in every export.`,
        action: ctx.caps?.asr?.available
          ? { label: 'Try automatic scoring', onClick: retryAuto }
          : null,
      }));
      return;
    }

    if (state.mode === 'auto') {
      // The stored on-device flag describes the LAST attempt. When this browser
      // has no recogniser at all right now, a stored "on-device" claim would be
      // a stale claim about a different environment, so it is not repeated.
      const canRunNow = Boolean(asr?.available);
      const onDevice = canRunNow && state.onDevice;
      const engineText = !canRunNow
        ? 'Automatic attempts are already recorded, but this browser has no recogniser right now, so new attempts will be scored manually.'
        : onDevice
          ? 'Scored on this device by the browser\'s on-device recogniser.'
          : 'Scored by the browser\'s speech recogniser. Note: this engine may process audio off-device — the bench tells you rather than pretending it is local.';
      nodes.notice.append(notice({
        tone: onDevice ? 'ok' : canRunNow ? 'neutral' : 'warn',
        title: onDevice ? 'AUTOMATIC SCORING · ON-DEVICE' : 'AUTOMATIC SCORING',
        body: `${esc(engineText)} You can override any result with manual scoring if the recogniser clearly misheard you.`,
        action: { label: 'Switch to manual scoring', onClick: () => switchMode('manual') },
      }));
      return;
    }

    // Undecided: the bench has not tried recognition yet.
    nodes.notice.append(notice({
      tone: 'neutral',
      title: 'Scoring mode not set yet',
      body: asr?.available
        ? 'Your first attempt will try automatic scoring. If the recogniser cannot run, the bench switches to manual scoring and says so.'
        : `${esc(asr?.reason || 'This browser has no speech recognition.')} The bench will use manual scoring — you mark each attempt yourself.`,
      action: asr?.available ? null : { label: 'Use manual scoring', onClick: () => switchMode('manual') },
    }));
  }

  function notice({ tone = 'neutral', title, body, action }) {
    const node = h('div', { class: 'notice', dataset: { tone } });
    const icon = tone === 'warn' ? ICONS.alert : tone === 'ok' ? ICONS.info : ICONS.info;
    node.innerHTML = `<span class="notice-icon">${icon}</span><div><strong>${esc(title)}</strong>${esc(body)}</div>`;
    if (action) {
      const btn = h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: action.onClick }, action.label);
      const wrap = h('div', { class: 'row', style: 'margin-top:8px; flex: 0 0 auto; align-items: flex-start' });
      wrap.append(btn);
      node.append(wrap);
    }
    return node;
  }

  function switchMode(mode) {
    state.mode = mode;
    if (mode === 'manual') state.autoUnavailableReason = null;
    wakeState.save(state);
    renderModeNotice();
    renderPad();
  }

  async function retryAuto() {
    state.mode = null;
    state.autoUnavailableReason = null;
    wakeState.save(state);
    renderModeNotice();
    toast('Automatic scoring will be tried on your next attempt.', 'ok');
  }

  /* ---------------- stats ---------------- */

  function phraseStats(text) {
    const attempts = state.attempts.filter((a) => normalisePhrase(a.phrase) === normalisePhrase(text));
    if (!attempts.length) return { attempts: 0, hits: 0, hitRate: 0, avgLatency: null };
    const hits = attempts.filter((a) => a.verdict === 'match' || a.verdict === 'near').length;
    const latencies = attempts.map((a) => a.latencyMs).filter((v) => Number.isFinite(v));
    return {
      attempts: attempts.length,
      hits,
      hitRate: hits / attempts.length,
      avgLatency: latencies.length ? latencies.reduce((x, y) => x + y, 0) / latencies.length : null,
    };
  }

  function normalisePhrase(text) {
    return String(text || '').trim().toLowerCase().replace(/[.,!?]+$/g, '');
  }

  /* ---------------- hand-logged attempt (no microphone) ---------------- */

  /**
   * A wake rehearsal is still a rehearsal when the machine has no microphone.
   * You say the phrase out loud and mark what you heard — this records that
   * with no clip and mode "manual", so the session table and the fixture pack
   * are complete on a machine that cannot record.
   */
  function openHandLog() {
    nodes.handAdd.innerHTML = '';
    const wrap = h('div', { class: 'manual-score' });
    wrap.innerHTML = `<span style="color: var(--warn)">${ICONS.info}</span>
      <div class="small" style="flex: 1 1 200px">
        <strong style="display: block; color: var(--text)">Log “${esc(selectedPhrase.text)}” by hand</strong>
        Say it out loud, then mark what happened. No audio is stored; the record is saved as manual with no clip.
      </div>`;

    const row = h('div', { class: 'btn-row' });
    const choices = [
      { verdict: 'match', label: 'Heard it' },
      { verdict: 'near', label: 'Nearly' },
      { verdict: 'miss', label: 'Missed' },
    ];
    for (const choice of choices) {
      const btn = h('button', { type: 'button', class: `btn btn-sm ${choice.verdict === 'match' ? 'btn-primary' : 'btn-ghost'}` }, choice.label);
      btn.addEventListener('click', () => {
        pendingAttempt = { clipId: null, durationMs: 0, persisted: false, mimeType: null };
        const attempt = buildAttempt({
          verdict: choice.verdict,
          mode: 'manual',
          recognised: null,
          similarity: null,
          latencyMs: null,
          transcripts: [],
          durationMs: 0,
        });
        commitAttempt(attempt);
        toast(`Attempt ${attempt.attemptNumber} logged by hand.`, choice.verdict === 'miss' ? 'warn' : 'ok');
        nodes.handAdd.innerHTML = '';
      });
      row.append(btn);
    }
    const cancel = h('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, 'Cancel');
    cancel.addEventListener('click', () => { nodes.handAdd.innerHTML = ''; });
    row.append(cancel);

    wrap.append(row);
    nodes.handAdd.append(wrap);
    if (!state.mode) {
      // A hand-logged attempt is manual by definition: say so once.
      state.mode = 'manual';
      state.autoUnavailableReason = 'Hand-logged attempts are marked by ear.';
      wakeState.save(state);
      renderModeNotice();
    }
  }

  /* ---------------- summary + log ---------------- */

  function renderSummary() {
    const byPhrase = new Map();
    for (const attempt of state.attempts) {
      const key = attempt.phrase;
      if (!byPhrase.has(key)) byPhrase.set(key, []);
      byPhrase.get(key).push(attempt);
    }

    if (!byPhrase.size) {
      nodes.summary.innerHTML = `<div class="empty-state"><div class="empty-title">No attempts yet</div>Pick a phrase and record one. The summary fills in per phrase.</div>`;
      return;
    }

    const rows = [...byPhrase.entries()].map(([phrase, attempts]) => {
      const hits = attempts.filter((a) => a.verdict === 'match').length;
      const nears = attempts.filter((a) => a.verdict === 'near').length;
      const misses = attempts.filter((a) => a.verdict === 'miss').length;
      const manual = attempts.filter((a) => a.mode === 'manual').length;
      // Wilson lower bound: the honest floor on what this rate really is.
      const ci = wilsonInterval(hits + nears, attempts.length);
      return { phrase, attempts, hits, nears, misses, manual, ci };
    }).sort((a, b) => b.attempts.length - a.attempts.length);

    const table = h('div', { class: 'table-wrap' });
    table.innerHTML = `
      <table>
        <thead><tr>
          <th>Phrase</th><th class="num">Tries</th><th class="num">Heard</th><th class="num">Rate</th><th class="num">Floor</th><th></th>
        </tr></thead>
        <tbody>
          ${rows.map((r) => `
            <tr>
              <td>${esc(r.phrase)}${r.manual ? ` <span class="tiny mute">(${r.manual} manual)</span>` : ''}</td>
              <td class="num">${r.attempts.length}</td>
              <td class="num">${r.hits}${r.nears ? ` <span class="mute tiny">+${r.nears} near</span>` : ''}</td>
              <td class="num"><span class="mono" style="color: var(--cyan); font-weight: 700">${percent(r.ci.rate)}</span></td>
              <td class="num"><span class="mono mute" title="95% Wilson lower bound — the rate you can actually defend">${percent(r.ci.low)}</span></td>
              <td style="width: 1%"><button type="button" class="play-btn" data-clear-phrase="${esc(r.phrase)}" title="Remove every attempt on this phrase" aria-label="Remove every attempt on ${esc(r.phrase)}">${ICONS.trash}</button></td>
            </tr>`).join('')}
        </tbody>
      </table>`;

    table.addEventListener('click', async (event) => {
      const btn = event.target.closest('[data-clear-phrase]');
      if (!btn) return;
      const phrase = btn.dataset.clearPhrase;
      const doomed = state.attempts.filter((a) => a.phrase === phrase);
      for (const attempt of doomed) if (attempt.clipId) await deleteClip(attempt.clipId);
      state.attempts = state.attempts.filter((a) => a.phrase !== phrase);
      wakeState.save(state);
      refreshAll();
      toast(`Cleared ${doomed.length} attempt${doomed.length === 1 ? '' : 's'} on “${phrase}”.`, 'ok');
    });
    nodes.summary.innerHTML = '';
    nodes.summary.append(table);

    const total = state.attempts.length;
    const ev = evidenceLevel(total);
    const note = h('p', { class: 'tiny mute', style: 'margin-top: 10px; line-height: 1.5' });
    note.innerHTML = `<strong style="color: var(--text-dim)">${esc(ev.label)}</strong> — ${esc(ev.text)}
      The confidence floor is the 95% Wilson lower bound: the rate you could defend if someone argued with you.
      A raw ${percent(wilsonInterval(4, 5).rate)} from five tries has a floor near ${percent(wilsonInterval(4, 5).low)}.`;
    nodes.summary.append(note);
  }

  function renderNextActions() {
    const byPhrase = new Set(state.attempts.map((a) => a.phrase));
    const actions = nextActions({
      wakeAttempts: state.attempts.length,
      phrasesTried: byPhrase.size,
      passagesTried: ctx.benchData?.dictation?.() ? Object.keys(ctx.benchData.dictation().best || {}).length : 0,
      hasFloor: false,
      hasSpeech: false,
      hasLatency: false,
      voicesRated: 0,
    });
    // Only show the wake-relevant subset here; Bench 2 and 4 own their own.
    const mine = actions.filter((a) => /wake|phrase/i.test(a.text));
    nodes.next.innerHTML = '';
    if (!mine.length) {
      nodes.next.append(h('p', { class: 'small mute' }, 'Enough wake evidence for a first read. Export it and let the import speak for itself.'));
      return;
    }
    const list = h('div', { class: 'stack-sm' });
    for (const action of mine) {
      const row = h('div', { class: 'readout' });
      row.innerHTML = `<span class="rv" style="font-family: var(--sans); font-size: 0.84rem; font-weight: 500; color: var(--text-dim)">${esc(action.text)}</span>`;
      list.append(row);
    }
    nodes.next.append(list);
  }

  function renderQuick() {
    const n = state.attempts.length;
    if (!n) {
      nodes.quick.innerHTML = `<div class="stat"><span class="stat-label">Attempts</span><span class="stat-value is-empty">none yet</span></div>`;
      return;
    }
    const hits = state.attempts.filter((a) => a.verdict === 'match' || a.verdict === 'near').length;
    const latencies = state.attempts.map((a) => a.latencyMs).filter((v) => Number.isFinite(v));
    const avgLat = latencies.length ? latencies.reduce((x, y) => x + y, 0) / latencies.length : null;

    nodes.quick.innerHTML = `
      <div class="stat">
        <span class="stat-label">Attempts</span>
        <span class="stat-value">${n}</span>
        <span class="stat-note">${state.attempts.filter((a) => a.mode === 'manual').length} manual</span>
      </div>
      <div class="stat">
        <span class="stat-label">Hit rate</span>
        <span class="stat-value">${percent(hits / n)}</span>
        <span class="stat-note">match + near</span>
      </div>
      <div class="stat">
        <span class="stat-label">Your latency</span>
        <span class="stat-value">${avgLat == null ? '—' : `${Math.round(avgLat)}<span class="unit">ms</span>`}</span>
        <span class="stat-note">${avgLat == null ? 'no automatic samples' : 'first-result estimate'}</span>
      </div>`;
  }

  function renderDevice() {
    const label = ctx.deviceLabel();
    nodes.device.innerHTML = '';
    const tag = h('div', {
      class: 'device-tag',
      dataset: { state: label ? 'present' : 'missing' },
    });
    tag.innerHTML = `${ICONS.device}<span>${label ? `Input: <span class="device-name">${esc(label)}</span>` : 'No device label yet — one appears the first time you record.'}</span>`;
    nodes.device.append(tag);
    if (!label) {
      nodes.device.append(h('p', { class: 'tiny mute', style: 'margin-top:8px' },
        'Attempts recorded before a device label exists are exported with a null device label rather than a guess.'));
    }
  }

  function renderLog() {
    const attempts = [...state.attempts].reverse();
    nodes.logNote.textContent = attempts.length
      ? `${attempts.length} logged${attempts.length >= MAX_ATTEMPTS ? ' · oldest dropped' : ''}`
      : '';
    nodes.attemptCount.textContent = `${state.attempts.length} attempt${state.attempts.length === 1 ? '' : 's'}`;

    if (!attempts.length) {
      nodes.log.innerHTML = `<div class="empty-state"><div class="empty-title">The log is empty</div>Every attempt lands here with its phrase, result, latency and condition.</div>`;
      return;
    }

    const wrap = h('div', { class: 'table-wrap', style: 'max-height: 420px; overflow-y: auto' });
    wrap.innerHTML = `
      <table>
        <thead><tr>
          <th>#</th><th>Phrase</th><th>Result</th><th>Mode</th><th class="num">Latency</th><th>Condition</th><th>Audio</th><th></th>
        </tr></thead>
        <tbody>
          ${attempts.map((a) => `
            <tr data-id="${esc(a.id)}">
              <td class="num mute">${a.attemptNumber}</td>
              <td>${esc(a.phrase)}${a.customPhrase ? ' <span class="chip" data-tone="mute">custom</span>' : ''}</td>
              <td><span class="result-pill" data-verdict="${a.verdict}">${a.verdict === 'match' ? 'MATCH' : a.verdict === 'near' ? 'NEAR' : 'MISS'}</span></td>
              <td><span class="chip" data-tone="${a.mode === 'auto' ? 'ok' : 'warn'}">${a.mode.toUpperCase()}</span></td>
              <td class="num">${a.latencyMs != null ? `${Math.round(a.latencyMs)} ms` : '<span class="mute">manual</span>'}</td>
              <td><span class="tiny dim">${conditionLabel(a.condition)}</span></td>
              <td>
                <button type="button" class="play-btn" data-play="${esc(a.id)}" ${a.clipId ? '' : 'disabled'} title="${a.clipId ? 'Play this attempt' : 'No audio was captured'}">
                  ${ICONS.play}
                </button>
              </td>
              <td>
                <button type="button" class="play-btn" data-del="${esc(a.id)}" title="Delete this attempt">${ICONS.trash}</button>
              </td>
            </tr>`).join('')}
        </tbody>
      </table>`;

    wrap.addEventListener('click', async (event) => {
      const playBtn = event.target.closest('[data-play]');
      const delBtn = event.target.closest('[data-del]');
      if (playBtn && !playBtn.disabled) {
        await playClip(playBtn.dataset.play);
        return;
      }
      if (delBtn) {
        const id = delBtn.dataset.del;
        const attempt = state.attempts.find((a) => a.id === id);
        if (!attempt) return;
        if (attempt.clipId) await deleteClip(attempt.clipId);
        state.attempts = state.attempts.filter((a) => a.id !== id);
        wakeState.save(state);
        refreshAll();
        toast('Attempt deleted.', 'ok');
      }
    });

    nodes.log.innerHTML = '';
    nodes.log.append(wrap);
  }

  function conditionLabel(id) {
    return CONDITIONS.find((c) => c.id === id)?.label || 'Normal';
  }

  async function playClip(attemptId) {
    const attempt = state.attempts.find((a) => a.id === attemptId);
    if (!attempt || !attempt.clipId) {
      toast('That attempt has no stored audio.', 'warn');
      return;
    }
    const blob = await getClip(attempt.clipId);
    if (!blob) {
      toast('The audio for that attempt is gone — clip storage may have been cleared.', 'warn');
      return;
    }
    stopPlayback();
    currentAudio = new Audio(URL.createObjectURL(blob));
    currentAudio.addEventListener('ended', () => {
      URL.revokeObjectURL(currentAudio.src);
      currentAudio = null;
    });
    try {
      await currentAudio.play();
    } catch {
      toast('Playback was blocked by the browser. Tap the play button again.', 'warn');
    }
  }

  function stopPlayback() {
    if (currentAudio) {
      try { currentAudio.pause(); } catch { /* ignore */ }
      URL.revokeObjectURL(currentAudio.src);
      currentAudio = null;
    }
  }

  /* ---------------- pad state ---------------- */

  function resetPad() {
    phase = 'idle';
    nodes.pad.dataset.state = 'idle';
    nodes.padStatus.textContent = 'Idle';
    nodes.padPhrase.textContent = selectedPhrase.text;
    nodes.recordTimer.textContent = '0.0s';
    nodes.recordTimer.classList.remove('is-live');
    nodes.transcript.textContent = '';
    nodes.stopBtn.hidden = true;
    nodes.recordBtn.disabled = false;
    nodes.recordBtn.dataset.recording = 'false';
    nodes.recordBtn.setAttribute('aria-label', 'Record attempt');
    nodes.manualSlot.innerHTML = '';
    if (timerRaf) { cancelAnimationFrame(timerRaf); timerRaf = null; }
  }

  function renderPad() {
    nodes.padPhrase.textContent = selectedPhrase.text;
    nodes.padPhrase.dataset.custom = String(Boolean(selectedPhrase.custom));
  }

  /* ---------------- recording ---------------- */

  async function startAttempt() {
    if (phase === 'recording') return;
    if (phase === 'scoring') {
      toast('Still scoring the last attempt.', 'warn');
      return;
    }

    resetPad();
    phase = 'recording';
    nodes.pad.dataset.state = 'recording';
    nodes.recordBtn.dataset.recording = 'true';
    nodes.recordBtn.setAttribute('aria-label', 'Stop and score');
    nodes.padStatus.textContent = 'RECORDING';
    nodes.recordTimer.classList.add('is-live');

    const startedAt = performance.now();
    const tick = () => {
      if (phase !== 'recording') return;
      nodes.recordTimer.textContent = `${formatClock(performance.now() - startedAt)}`;
      timerRaf = requestAnimationFrame(tick);
    };
    timerRaf = requestAnimationFrame(tick);

    let controller = null;
    let recognizer = null;

    try {
      await ctx.openMic();
      controller = await mic.startRecording();
    } catch (err) {
      phase = 'idle';
      nodes.pad.dataset.state = 'idle';
      nodes.recordBtn.dataset.recording = 'false';
      nodes.recordTimer.classList.remove('is-live');
      nodes.stopBtn.hidden = true;
      nodes.padStatus.textContent = 'MICROPHONE UNAVAILABLE';
      handleMicFailure(err);
      return;
    }

    // Try recognition only if the bench is in auto mode (or undecided).
    if (state.mode !== 'manual' && ctx.caps?.asr?.available) {
      recognizer = runRecognition({ timeoutMs: 6500 });
      nodes.stopBtn.hidden = false;
      recognizer.result.then((result) => {
        currentRecognition = result;
        if (phase === 'recording') {
          const shown = result.finals.join(' ').trim() || result.interims.join(' ').trim();
          if (shown) nodes.transcript.textContent = `heard: “${shown}”`;
          // Recognition ending on its own is the normal end of an attempt.
          if (result.endedNaturally && (result.finals.length || result.interims.length)) {
            setTimeout(() => { if (phase === 'recording') finishAttempt({ recognizerResult: result }); }, 260);
          }
        }
      }).catch(() => {});
      currentRecognition = null;
    } else {
      // Manual mode: the attempt is ended by Sam tapping stop.
      nodes.stopBtn.hidden = false;
      nodes.padStatus.textContent = 'RECORDING · tap STOP & SCORE when done';
    }

    recording = {
      controller,
      recognizer,
      startedAt,
    };

    // Guard against a runaway recording.
    setTimeout(() => {
      if (phase === 'recording') {
        toast('Attempt ended automatically after 15 seconds.', 'warn');
        finishAttempt({});
      }
    }, 15000);
  }

  function handleMicFailure(err) {
    const code = err?.code || 'failed';
    if (code === 'denied') {
      ctx.refreshPermission().catch(() => {});
      nodes.manualSlot.innerHTML = '';
      nodes.manualSlot.append(manualFallbackNotice('Microphone permission was refused.'));
      switchMode('manual');
      toast('Microphone denied. Manual scoring is still open — record nothing, mark attempts yourself.', 'warn', { duration: 7000 });
      return;
    }
    toast(err?.friendly || 'The microphone could not be opened.', 'bad', { duration: 6000 });
  }

  function manualFallbackNotice(reason) {
    const node = h('div', { class: 'notice', dataset: { tone: 'warn' } });
    node.innerHTML = `<span class="notice-icon">${ICONS.alert}</span><div><strong>No audio captured</strong>${esc(reason)} You can still log an attempt by hand — mark what happened so the session table is complete. It is exported as a manual attempt with no clip.</div>`;
    const row = h('div', { class: 'btn-row', style: 'margin-top:10px' });
    const btn = h('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, 'Log a manual attempt');
    btn.addEventListener('click', () => showManualScoring({ noAudio: true }));
    row.append(btn);
    node.append(row);
    return node;
  }

  async function finishAttempt({ recognizerResult = null } = {}) {
    if (phase !== 'recording' || !recording) return;
    phase = 'scoring';
    nodes.padStatus.textContent = 'SAVING…';
    nodes.recordBtn.dataset.recording = 'false';
    nodes.stopBtn.hidden = true;
    if (timerRaf) { cancelAnimationFrame(timerRaf); timerRaf = null; }

    const { controller, recognizer } = recording;
    const startedAt = recording.startedAt;
    let clip = null;
    try {
      clip = await controller.stop();
    } catch {
      clip = null;
    }

    let result = recognizerResult || currentRecognition;
    if (recognizer && !result) {
      // Give recognition a brief grace period to settle.
      result = await Promise.race([
        recognizer.result,
        new Promise((resolve) => setTimeout(() => resolve(null), 1200)),
      ]);
    }
    if (recognizer && !result) {
      try { recognizer.controller.stop(); } catch { /* already stopped */ }
    }

    const durationMs = performance.now() - startedAt;
    const clipId = clip && clip.size > 0 ? uid('clip') : null;
    let persisted = false;
    if (clipId) {
      const saved = await putClip(clipId, clip.blob);
      persisted = saved.persisted;
      pendingAttempt = { clipId, durationMs, persisted, mimeType: clip.mimeType };
    } else {
      pendingAttempt = { clipId: null, durationMs, persisted: false, mimeType: null };
    }

    recording = null;
    currentRecognition = null;

    const transcripts = result?.transcripts || [];
    const decision = decideScoring(result, transcripts);

    if (decision.mode === 'auto') {
      saveAutoAttempt(decision, result, durationMs);
      return;
    }

    // Manual path: play the clip back and let Sam mark it.
    showManualScoring({
      noAudio: !clipId,
      reason: decision.reason,
      transcripts,
      result,
      durationMs,
      hasClip: Boolean(clipId),
    });
  }

  function decideScoring(result, transcripts) {
    if (state.mode === 'manual') return { mode: 'manual', reason: 'Manual scoring is selected.' };
    if (!ctx.caps?.asr?.available) {
      return { mode: 'manual', reason: ctx.caps?.asr?.reason || 'No speech recognition in this browser.' };
    }
    if (!result) return { mode: 'manual', reason: 'The recogniser did not respond in time.' };
    if (result.error === 'not-allowed' || result.permissionDenied) {
      return { mode: 'manual', reason: 'The recogniser was refused permission to listen.' };
    }
    if (result.error === 'network') {
      return { mode: 'manual', reason: 'The recogniser needs a network connection this page does not grant.' };
    }
    if (!transcripts.length) {
      return { mode: 'manual', reason: 'The recogniser returned nothing for that attempt — that is a miss, but mark it yourself to be sure.' };
    }
    return { mode: 'auto', reason: null };
  }

  function nextAttemptNumber(phrase) {
    const forPhrase = state.attempts.filter((a) => normalisePhrase(a.phrase) === normalisePhrase(phrase));
    return forPhrase.length + 1;
  }

  function saveAutoAttempt(decision, result, durationMs) {
    const transcripts = result?.transcripts || [];
    const classification = classifyWakeAttempt(selectedPhrase.text, transcripts);
    // Record what the engine actually did, not what we hoped it would do.
    state.onDevice = Boolean(result?.onDevice);
    const attempt = buildAttempt({
      verdict: classification.verdict,
      mode: 'auto',
      recognised: classification.transcript,
      similarity: classification.similarity,
      latencyMs: result?.firstResultAt ?? null,
      transcripts,
      durationMs,
      onDevice: Boolean(result?.onDevice),
    });
    commitAttempt(attempt);
    toast(
      `Attempt ${attempt.attemptNumber}: ${classification.verdict.toUpperCase()}${attempt.latencyMs != null ? ` · ~${Math.round(attempt.latencyMs)} ms` : ''}`,
      classification.verdict === 'miss' ? 'warn' : 'ok',
    );
  }

  function buildAttempt({ verdict, mode, recognised, similarity, latencyMs, transcripts, durationMs, onDevice = false }) {
    return {
      id: uid('att'),
      phrase: selectedPhrase.text,
      customPhrase: Boolean(selectedPhrase.custom),
      attemptNumber: nextAttemptNumber(selectedPhrase.text),
      condition: state.condition,
      mode,
      verdict,
      recognised: recognised ?? null,
      similarity: Number.isFinite(similarity) ? similarity : null,
      latencyMs: Number.isFinite(latencyMs) ? latencyMs : null,
      transcripts: transcripts || [],
      durationMs: Math.round(durationMs),
      onDevice: mode === 'auto' ? Boolean(onDevice) : null,
      clipId: pendingAttempt?.clipId || null,
      clipPersisted: Boolean(pendingAttempt?.persisted),
      deviceLabel: ctx.deviceLabel() || null,
      at: new Date().toISOString(),
    };
  }

  function commitAttempt(attempt) {
    state.attempts.push(attempt);
    if (state.attempts.length > MAX_ATTEMPTS) {
      const dropped = state.attempts.splice(0, state.attempts.length - MAX_ATTEMPTS);
      for (const old of dropped) if (old.clipId) deleteClip(old.clipId);
      toast(`Kept the newest ${MAX_ATTEMPTS} attempts. ${dropped.length} older attempt${dropped.length === 1 ? ' was' : 's were'} removed.`, 'warn');
    }
    wakeState.save(state);
    pendingAttempt = null;
    resetPad();
    refreshAll();
  }

  /* ---------------- manual scoring UI ---------------- */

  function showManualScoring({ noAudio = false, reason = null, transcripts = [], result = null, durationMs = 0, hasClip = false } = {}) {
    phase = 'manual';
    nodes.pad.dataset.state = 'idle';
    nodes.padStatus.textContent = 'MANUAL SCORING';
    nodes.recordBtn.dataset.recording = 'false';
    nodes.stopBtn.hidden = true;

    if (!state.mode) {
      state.mode = 'manual';
      state.autoUnavailableReason = reason;
      wakeState.save(state);
      renderModeNotice();
    }

    const slot = nodes.manualSlot;
    slot.innerHTML = '';

    const wrap = h('div', { class: 'stack-sm' });
    const head = h('div', { class: 'manual-score' });
    head.innerHTML = `<span style="color: var(--warn)">${ICONS.info}</span>
      <div class="small" style="flex:1; min-width: 180px">
        <strong style="display:block; color: var(--text)">Mark this attempt</strong>
        ${esc(reason || 'Listen back, then decide.')}
      </div>`;
    wrap.append(head);

    if (hasClip) {
      const playRow = h('div', { class: 'btn-row' });
      const playBtn = h('button', { type: 'button', class: 'btn btn-sm' }, 'Play it back');
      playBtn.addEventListener('click', () => {
        if (pendingAttempt?.clipId) playPendingClip(pendingAttempt.clipId);
        else toast('No audio was captured for this attempt.', 'warn');
      });
      playRow.append(playBtn);
      if (pendingAttempt && !pendingAttempt.persisted) {
        playRow.append(h('span', { class: 'tiny mute' }, 'Audio is session-only (storage refused it) — still playable now.'));
      }
      wrap.append(playRow);
    }

    if (transcripts.length) {
      const t = h('p', { class: 'tiny mute' });
      t.innerHTML = `The recogniser offered: <span class="mono" style="color: var(--text-dim)">${esc(transcripts.slice(0, 2).join(' | '))}</span>`;
      wrap.append(t);
    }

    const row = h('div', { class: 'btn-row' });
    const options = [
      { verdict: 'match', label: 'Heard', tone: 'ok', hint: 'It caught the phrase' },
      { verdict: 'near', label: 'Near', tone: 'warn', hint: 'Partly there' },
      { verdict: 'miss', label: 'Missed', tone: 'bad', hint: 'Nothing usable' },
    ];
    for (const option of options) {
      const btn = h('button', {
        type: 'button',
        class: `btn btn-sm ${option.verdict === 'match' ? 'btn-primary' : 'btn-ghost'}`,
      }, option.label);
      btn.title = option.hint;
      btn.addEventListener('click', () => {
        const attempt = buildAttempt({
          verdict: option.verdict,
          mode: 'manual',
          recognised: transcripts[0] || null,
          similarity: null,
          latencyMs: null,
          transcripts,
          durationMs,
        });
        commitAttempt(attempt);
        toast(`Attempt ${attempt.attemptNumber} marked ${option.label.toLowerCase()}.`, option.verdict === 'miss' ? 'warn' : 'ok');
      });
      row.append(btn);
    }

    const cancel = h('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, 'Discard');
    cancel.addEventListener('click', async () => {
      if (pendingAttempt?.clipId) await deleteClip(pendingAttempt.clipId);
      pendingAttempt = null;
      resetPad();
      toast('Attempt discarded.', 'info');
    });
    row.append(cancel);
    wrap.append(row);

    slot.append(wrap);
  }

  async function playPendingClip(clipId) {
    const blob = await getClip(clipId);
    if (!blob) {
      toast('The audio is no longer available.', 'warn');
      return;
    }
    stopPlayback();
    currentAudio = new Audio(URL.createObjectURL(blob));
    currentAudio.addEventListener('ended', () => {
      URL.revokeObjectURL(currentAudio.src);
      currentAudio = null;
    });
    await currentAudio.play().catch(() => toast('Playback was blocked. Try again.', 'warn'));
  }

  function stopAttempt() {
    if (phase !== 'recording') return;
    finishAttempt({});
  }

  /* ---------------- refresh ---------------- */

  function refreshAll() {
    renderPhrases();
    renderSummary();
    renderQuick();
    renderLog();
    renderDevice();
    renderNextActions();
    renderModeNotice();
    ctx.notify('wake-updated');
  }

  function init() {
    renderPhrases();
    renderConditions();
    renderPad();
    nodes.difficult.addEventListener('change', () => {
      state.condition = nodes.difficult.checked ? 'tv' : 'normal';
      wakeState.save(state);
      renderConditions();
      if (state.condition !== 'normal') {
        toast(`Attempts will be labelled “${conditionLabel(state.condition)}”.`, 'info');
      } else {
        toast('Back to normal conditions.', 'info');
      }
    });

    if (selectedPhrase.custom) {
      nodes.custom.value = selectedPhrase.text;
      nodes.customHint.textContent = `Target: “${selectedPhrase.text}”`;
    }

    nodes.custom.addEventListener('input', () => {
      const text = nodes.custom.value.trim();
      if (!text) {
        nodes.customHint.textContent = 'Type a phrase and it becomes the active target. Up to 80 characters.';
        if (selectedPhrase.custom) selectPhrase({ id: WAKE_PHRASES[0].id, text: WAKE_PHRASES[0].text, custom: false });
        return;
      }
      nodes.customHint.textContent = `Target: “${text}”`;
      selectedPhrase = { id: 'custom', text, custom: true };
      renderPad();
      renderPhrases();
    });

    nodes.recordBtn.addEventListener('click', () => {
      if (phase === 'recording') stopAttempt();
      else startAttempt();
    });
    nodes.stopBtn.addEventListener('click', stopAttempt);

    nodes.manualAdd.addEventListener('click', () => {
      if (phase === 'recording' || phase === 'scoring') {
        toast('Finish the current attempt first.', 'warn');
        return;
      }
      openHandLog();
    });

    nodes.clearBtn.addEventListener('click', async () => {
      if (!state.attempts.length) {
        toast('Nothing to clear.', 'info');
        return;
      }
      for (const attempt of state.attempts) {
        if (attempt.clipId) await deleteClip(attempt.clipId);
      }
      state.attempts = [];
      wakeState.save(state);
      resetPad();
      refreshAll();
      toast('All wake attempts cleared.', 'ok');
    });

    nodes.padPhrase.textContent = selectedPhrase.text;
    refreshAll();
  }

  /**
   * Re-read storage. Called on show and after a data wipe, so a session written
   * by another tab — or restored after this bench booted — is never invisible.
   */
  function hydrate() {
    const next = wakeState.load();
    state = next;
    return state;
  }

  return {
    hydrate,
    onShow() { hydrate(); refreshAll(); },
    onContext() { renderDevice(); },
    refresh: refreshAll,
    count() {
      const n = state.attempts.length;
      return n || 0;
    },
    /** For the export panel. */
    getData() {
      return { attempts: state.attempts, condition: state.condition, mode: state.mode };
    },
    init,
  };
}
