/**
 * BENCH 3 — DICTATION BENCH.
 *
 * Scored drills against known text. This bench is the fixture factory: every
 * attempt stores the target, the recognised (or self-reported) text, and the
 * word error rate computed by js/scoring.js.
 *
 * Auto and manual are separate recorded modes. A manual attempt scores Sam's
 * own recollection of what he said, and the export says so — it is never mixed
 * into a figure labelled automatic.
 */

import { PASSAGES } from '../content.js';
import { mic, runRecognition } from '../mic.js';
import { wordErrorRate, formatWer } from '../scoring.js';
import { dictationState } from '../store.js';
import { el, h, toast, esc, formatTime, fixed, ICONS, percent } from '../ui.js';

const MAX_RESULTS = 200;

export function createDictationBench(ctx) {
  let state = dictationState.load();
  let currentId = PASSAGES[0].id;
  let listening = false;
  let recognizer = null;
  let stopTimer = null;
  let lastResult = null;

  const nodes = {
    notice: el('dictation-notice'),
    passages: el('dict-passages'),
    badge: el('dict-badge'),
    modeNote: el('dict-mode-note'),
    target: el('dict-target'),
    why: el('dict-why'),
    record: el('dict-record'),
    readBtn: el('dict-read'),
    stopBtn: el('dict-stop'),
    nextBtn: el('dict-next'),
    status: el('dict-status'),
    manual: el('dict-manual'),
    manualText: el('dict-manual-text'),
    manualScore: el('dict-manual-score'),
    result: el('dict-result'),
    summary: el('dict-summary'),
    summaryNote: el('dict-summary-note'),
    clear: el('dict-clear'),
  };

  /* ---------------- notice ---------------- */

  function renderNotice() {
    nodes.notice.innerHTML = '';
    const asr = ctx.caps?.asr;
    if (!asr?.available) {
      nodes.notice.append(notice('warn', 'MANUAL MODE',
        `${asr?.reason || 'No speech recognition in this browser.'} Type what you actually said after dictating out loud — the bench scores your text against the target and marks the record manual. The drill is identical; only the source of the transcript differs.`));
      nodes.modeNote.textContent = 'manual scoring';
      return;
    }
    if (ctx.micState.permission === 'denied') {
      nodes.notice.append(notice('warn', 'MICROPHONE DENIED',
        'The recogniser needs the microphone. You can still run every drill in manual mode: dictate out loud, then type what you said.'));
      nodes.modeNote.textContent = 'manual available';
      return;
    }
    nodes.modeNote.textContent = 'automatic where the browser allows';
  }

  function notice(tone, title, body) {
    const node = h('div', { class: 'notice', dataset: { tone } });
    node.innerHTML = `<span class="notice-icon">${tone === 'warn' || tone === 'bad' ? ICONS.alert : ICONS.info}</span><div><strong>${esc(title)}</strong>${esc(body)}</div>`;
    return node;
  }

  /* ---------------- passage list ---------------- */

  function current() {
    return PASSAGES.find((p) => p.id === currentId) || PASSAGES[0];
  }

  function renderPassages() {
    nodes.passages.innerHTML = '';
    for (const passage of PASSAGES) {
      const best = state.best[passage.id];
      const btn = h('button', {
        type: 'button',
        class: 'passage-item',
        role: 'option',
        'aria-current': String(passage.id === currentId),
        onclick: () => selectPassage(passage.id),
      });
      btn.innerHTML = `
        <span class="p-body">
          <span class="p-title">${esc(passage.title)} <span class="p-kind">${esc(passage.kind)}</span></span>
          <span class="p-why">${esc(passage.why)}</span>
        </span>
        <span class="p-score">${best ? `${formatWer(best.wer)}<span class="of">BEST</span>` : '<span class="of">not tried</span>'}</span>`;
      btn.style.display = 'flex';
      nodes.passages.append(btn);
    }
    const tried = Object.keys(state.best).length;
    nodes.badge.textContent = `${tried}/${PASSAGES.length} tried`;
  }

  function selectPassage(id) {
    if (listening) {
      toast('Finish the current drill first.', 'warn');
      return;
    }
    currentId = id;
    renderPassages();
    renderTarget();
    nodes.result.innerHTML = '';
    nodes.manual.classList.add('hidden');
    nodes.nextBtn.hidden = true;
    lastResult = null;
    nodes.status.textContent = 'Ready';
  }

  function renderTarget() {
    const passage = current();
    nodes.target.textContent = passage.text;
    nodes.why.textContent = passage.why;
  }

  /* ---------------- auto drill ---------------- */

  async function startDrill() {
    if (listening) return;
    const passage = current();

    if (!ctx.caps?.asr?.available) {
      toast('No speech recognition here — run this drill in manual mode.', 'warn', { duration: 6000 });
      openManual('');
      return;
    }

    try {
      await ctx.openMic();
    } catch (err) {
      toast(err?.friendly || 'The microphone could not be opened.', 'bad', { duration: 6000 });
      ctx.refreshPermission().catch(() => {});
      openManual('');
      return;
    }

    listening = true;
    nodes.record.disabled = true;
    nodes.stopBtn.hidden = false;
    nodes.status.textContent = 'LISTENING — dictate the passage now';
    nodes.manual.classList.add('hidden');
    nodes.result.innerHTML = '';

    recognizer = runRecognition({ timeoutMs: 25000 });

    // Safety stop so a forgotten drill cannot hold the microphone open.
    stopTimer = setTimeout(() => {
      if (listening) {
        toast('Drill stopped after 25 seconds.', 'warn');
        finishDrill();
      }
    }, 25200);

    const result = await recognizer.result;
    const transcripts = result.transcripts || [];
    const text = result.finals.join(' ').trim() || result.interims.join(' ').trim();

    if (!text) {
      finishDrill();
      const reason = result.error === 'not-allowed'
        ? 'The recogniser was refused the microphone.'
        : result.error === 'network'
          ? 'The recogniser needs a network connection this page does not grant.'
          : 'The recogniser heard nothing usable.';
      toast(`${reason} Type what you said instead.`, 'warn', { duration: 6500 });
      openManual('');
      return;
    }

    scoreDrill(passage, text, 'auto', result);
    finishDrill();
  }

  function finishDrill() {
    listening = false;
    nodes.record.disabled = false;
    nodes.stopBtn.hidden = true;
    if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
    if (recognizer) {
      try { recognizer.controller.stop(); } catch { /* stopped */ }
      recognizer = null;
    }
    nodes.status.textContent = 'Ready';
  }

  function scoreDrill(passage, recognised, mode, recognitionResult) {
    const scored = wordErrorRate(passage.text, recognised);
    const record = {
      id: `dict-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      passageId: passage.id,
      mode,
      target: passage.text,
      recognised,
      wer: scored.wer,
      refWords: scored.refWords,
      hypWords: scored.hypWords,
      subs: scored.s,
      dels: scored.d,
      ins: scored.i,
      deviceLabel: ctx.deviceLabel() || null,
      at: new Date().toISOString(),
    };

    state.results.push(record);
    if (state.results.length > MAX_RESULTS) state.results.splice(0, state.results.length - MAX_RESULTS);

    const previous = state.best[passage.id];
    const isBest = !previous || record.wer < previous.wer;
    if (isBest) {
      state.best[passage.id] = {
        wer: record.wer,
        mode: record.mode,
        at: record.at,
        deviceLabel: record.deviceLabel,
      };
    }
    dictationState.save(state);

    lastResult = { record, scored, passage, isBest, onDeviceWord: recognitionResult?.onDevice };
    renderResult(lastResult);
    nodes.nextBtn.hidden = PASSAGES.length < 2;
    renderPassages();
    renderSummary();
    ctx.notify('dictation-updated');

    if (isBest) toast(`New best on “${passage.title}”: ${formatWer(record.wer)}`, 'ok');
    else toast(`Scored ${formatWer(record.wer)}${previous ? ` — best stays ${formatWer(previous.wer)}` : ''}.`, 'info');
  }

  /* ---------------- manual drill ---------------- */

  function openManual(prefill) {
    nodes.manual.classList.remove('hidden');
    nodes.manualText.value = prefill || '';
    nodes.status.textContent = 'Manual scoring — type what you said';
    nodes.manualText.focus();
  }

  function submitManual() {
    const text = nodes.manualText.value.trim();
    if (!text) {
      toast('Type what you said first.', 'warn');
      nodes.manualText.focus();
      return;
    }
    scoreDrill(current(), text, 'manual', null);
    nodes.manual.classList.add('hidden');
    nodes.manualText.value = '';
    nodes.status.textContent = 'Ready';
  }

  /* ---------------- result rendering ---------------- */

  function renderResult(payload) {
    if (!payload) { nodes.result.innerHTML = ''; return; }
    const { record, scored, passage, isBest } = payload;
    const band = record.wer <= 0.1 ? 'good' : record.wer <= 0.3 ? 'warn' : 'bad';

    const container = h('div', { class: 'stack' });

    const head = h('div');
    head.innerHTML = `
      <div class="wer-display">
        <span class="wer-number" data-band="${band}">${formatWer(record.wer)}</span>
        <span class="wer-caption">word error rate<br>
          <span class="chip" data-tone="${record.mode === 'auto' ? 'ok' : 'warn'}">${record.mode.toUpperCase()}</span>
          ${isBest ? '<span class="chip" data-tone="ok">BEST</span>' : ''}
        </span>
      </div>`;
    container.append(head);

    const counts = h('div', { class: 'quickfacts' });
    counts.innerHTML = `
      <div class="stat"><span class="stat-label">Substitutions</span><span class="stat-value">${scored.s}</span></div>
      <div class="stat"><span class="stat-label">Missed</span><span class="stat-value">${scored.d}</span></div>
      <div class="stat"><span class="stat-label">Invented</span><span class="stat-value">${scored.i}</span></div>
      <div class="stat"><span class="stat-label">Words</span><span class="stat-value">${scored.refWords}</span></div>`;
    container.append(counts);

    const legend = h('div', { class: 'legend-row' });
    legend.innerHTML = `
      <span class="lg"><span class="sw ok"></span>correct</span>
      <span class="lg"><span class="sw sub"></span>substituted</span>
      <span class="lg"><span class="sw del"></span>missed</span>
      <span class="lg"><span class="sw ins"></span>invented</span>`;
    container.append(legend);

    const diff = h('div', { class: 'diff-text' });
    diff.setAttribute('aria-label', 'Word by word comparison');
    for (const op of scored.ops) {
      if (op.type === 'match') {
        diff.append(span(op.hyp ?? op.target, 'ok'));
      } else if (op.type === 'sub') {
        diff.append(span(op.target, 'sub'));
        if (op.hyp) diff.append(span(op.hyp, 'ins'));
      } else if (op.type === 'del') {
        diff.append(span(op.target, 'del'));
      } else if (op.type === 'ins') {
        diff.append(span(op.hyp, 'ins'));
      }
    }
    container.append(diff);

    if (payload.onDeviceWord === false) {
      container.append(h('p', { class: 'tiny mute' },
        'Scored by a recogniser that may process audio off-device. The record says automatic; it does not claim the audio stayed local.'));
    }
    if (record.mode === 'manual') {
      container.append(h('p', { class: 'tiny mute' },
        'Manual record: this scores your own recollection of what you said, not a machine transcript. Exported as mode "manual".'));
    }

    nodes.result.innerHTML = '';
    nodes.result.append(container);
  }

  function span(text, kind) {
    const node = document.createElement('span');
    node.className = `tok ${kind}`;
    node.textContent = text;
    return node;
  }

  /* ---------------- summary ---------------- */

  function renderSummary() {
    const attempted = PASSAGES.filter((p) => state.best[p.id]);
    nodes.summaryNote.textContent = `${attempted.length}/${PASSAGES.length} passages scored`;
    if (!attempted.length) {
      nodes.summary.innerHTML = `<div class="empty-state"><div class="empty-title">No drills scored yet</div>Run one passage. Every scored pair becomes a fixture you can export.</div>`;
      return;
    }
    const rows = attempted
      .map((p) => ({ passage: p, best: state.best[p.id] }))
      .sort((a, b) => a.best.wer - b.best.wer);

    const wrap = h('div', { class: 'table-wrap' });
    wrap.innerHTML = `
      <table>
        <thead><tr><th>Passage</th><th class="num">Best WER</th><th>Mode</th><th class="num">When</th><th></th></tr></thead>
        <tbody>
          ${rows.map(({ passage, best }) => {
            const band = best.wer <= 0.1 ? 'ok' : best.wer <= 0.3 ? 'warn' : 'bad';
            return `<tr>
              <td>${esc(passage.title)}</td>
              <td class="num"><span class="chip" data-tone="${band}">${formatWer(best.wer)}</span></td>
              <td><span class="chip" data-tone="${best.mode === 'auto' ? 'ok' : 'warn'}">${best.mode.toUpperCase()}</span></td>
              <td class="num mute tiny">${esc(formatTime(best.at))}</td>
              <td><button type="button" class="play-btn" data-reset-passage="${esc(passage.id)}" title="Forget this passage's best and its attempts">${ICONS.trash}</button></td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`;

    wrap.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-reset-passage]');
      if (!btn) return;
      const id = btn.dataset.resetPassage;
      delete state.best[id];
      state.results = state.results.filter((r) => r.passageId !== id);
      dictationState.save(state);
      if (lastResult && lastResult.record.passageId === id) {
        lastResult = null;
        nodes.result.innerHTML = '';
      }
      renderPassages();
      renderSummary();
      ctx.notify('dictation-updated');
      toast('Passage reset. Its attempts will no longer export.', 'ok');
    });

    nodes.summary.innerHTML = '';
    nodes.summary.append(wrap);
  }

  /* ---------------- read aloud ---------------- */

  function readAloud() {
    if (!ctx.caps?.tts?.available) {
      toast('This browser cannot speak text.', 'warn');
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(current().text);
    utterance.rate = 0.95;
    window.speechSynthesis.speak(utterance);
  }

  /* ---------------- init ---------------- */

  function init() {
    renderNotice();
    renderPassages();
    renderTarget();
    renderSummary();

    nodes.record.addEventListener('click', startDrill);
    nodes.stopBtn.addEventListener('click', () => {
      if (recognizer) {
        try { recognizer.controller.stop(); } catch { /* already */ }
      }
      // Let the pending result resolve; if it does not, open manual.
      setTimeout(() => {
        if (listening) {
          finishDrill();
          openManual('');
        }
      }, 1400);
    });
    nodes.readBtn.addEventListener('click', readAloud);
    nodes.nextBtn.addEventListener('click', () => {
      const index = PASSAGES.findIndex((p) => p.id === currentId);
      const next = PASSAGES[(index + 1) % PASSAGES.length];
      if (next) selectPassage(next.id);
    });
    nodes.manualScore.addEventListener('click', submitManual);
    nodes.manualText.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        submitManual();
      }
    });

    nodes.clear.addEventListener('click', () => {
      if (!state.results.length && !Object.keys(state.best).length) {
        toast('Nothing to clear.', 'info');
        return;
      }
      state = { best: {}, results: [] };
      dictationState.save(state);
      renderPassages();
      renderSummary();
      nodes.result.innerHTML = '';
      lastResult = null;
      toast('Dictation results cleared.', 'ok');
    });

    // Ctrl/Cmd+Enter in manual box is the fast path; mention it once.
    nodes.manualText.addEventListener('focus', () => {
      nodes.status.textContent = 'Manual scoring — ⌘↵ to score';
    });
  }

  /**
   * Re-read storage. Called on show and after a data wipe, so a session written
   * by another tab — or restored after this bench booted — is never invisible.
   */
  function hydrate() {
    const next = dictationState.load();
    state = next;
    return state;
  }

  return {
    hydrate,
    onShow() { hydrate(); renderPassages(); renderSummary(); },
    onContext() { renderNotice(); },
    refresh() { renderPassages(); renderSummary(); },
    count() { return Object.keys(state.best).length; },
    getData() { return state; },
    init,
  };
}
