/**
 * BENCH 4 — VOICE WALL (text-to-speech comparison).
 *
 * A grid: lines across the top, voices down the side, one play button per cell.
 * Ratings are 1–5 stars on one consistent control, per voice per line, plus a
 * single overall favourite.
 *
 * The honesty rule that matters here: `speechSynthesis` fails silently on some
 * platforms — a voice can simply never fire `onstart`. Every speak is therefore
 * raced against a start timeout, and a voice that does not speak is marked
 * FAILED on its own card and recorded as failed. It is never quietly skipped,
 * and a failed voice can never be rated as though it had been heard.
 */

import { TTS_LINES, DEFAULT_CUSTOM_LINE } from '../content.js';
import { voiceState } from '../store.js';
import { buildVoicePicks, downloadJson } from '../exports.js';
import { el, h, toast, esc, debounce, ICONS } from '../ui.js';

const START_TIMEOUT_MS = 1800;
const WATCHDOG_MS = 24000;

export function createVoiceBench(ctx) {
  let state = voiceState.load();
  let voices = [];
  let speaking = null;          // { voice, lineId, utterance }
  let watchdog = null;
  let pendingStart = null;
  let loadAttempts = 0;

  const nodes = {
    notice: el('voice-notice'),
    wall: el('voice-wall'),
    empty: el('voice-empty'),
    countNote: el('voice-count-note'),
    rate: el('voice-rate'),
    rateOut: el('voice-rate-out'),
    pitch: el('voice-pitch'),
    pitchOut: el('voice-pitch-out'),
    custom: el('voice-custom-line'),
    langFilter: el('voice-lang-filter'),
    search: el('voice-search'),
    stopAll: el('voice-stop-all'),
    rescan: el('voice-rescan'),
    clear: el('voice-clear'),
  };

  function lines() {
    const custom = nodes.custom.value.trim();
    const base = TTS_LINES.map((l) => ({ ...l, custom: false }));
    if (custom) base.push({ id: 'custom', label: 'Your line', text: custom, custom: true, why: 'The line you actually want to hear.' });
    return base;
  }

  /* ---------------- notice ---------------- */

  function renderNotice() {
    nodes.notice.innerHTML = '';
    const tts = ctx.caps?.tts;
    if (!tts?.available) {
      nodes.notice.append(notice('bad', 'NO SPEECH SYNTHESIS',
        `${tts?.reason || 'This browser cannot speak.'} Nothing is faked in its place: the wall needs a speaking browser, so here it says so instead.`));
      return;
    }
    if (!voices.length) {
      nodes.notice.append(notice('warn', 'NO VOICES REPORTED YET',
        'The browser has not listed any voices. Some browsers only populate the list after the first interaction — tap Rescan voices. On Linux, installing speech-dispatcher and a voice package usually fixes it.'));
      return;
    }
    nodes.notice.append(notice('neutral', 'LOCAL SPEECH',
      `${voices.length} voice${voices.length === 1 ? '' : 's'} available. Speech synthesis runs in your browser; on most systems the voices are installed locally. Ratings are yours alone and are never uploaded.`));
  }

  function notice(tone, title, body) {
    const node = h('div', { class: 'notice', dataset: { tone } });
    node.innerHTML = `<span class="notice-icon">${tone === 'warn' || tone === 'bad' ? ICONS.alert : ICONS.info}</span><div><strong>${esc(title)}</strong>${esc(body)}</div>`;
    return node;
  }

  /* ---------------- voice discovery ---------------- */

  function loadVoices() {
    if (!ctx.caps?.tts?.available) return;
    let list = [];
    try {
      list = window.speechSynthesis.getVoices() || [];
    } catch {
      list = [];
    }
    // Deduplicate by name + lang: Chrome and Safari both repeat entries.
    const seen = new Set();
    voices = list
      .filter((v) => v && v.name)
      .filter((v) => {
        const key = `${v.name}::${v.lang}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => {
        if (a.default !== b.default) return a.default ? -1 : 1;
        if (a.localService !== b.localService) return a.localService ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .map((v) => ({
        name: v.name,
        lang: v.lang || '',
        localService: Boolean(v.localService),
        default: Boolean(v.default),
        raw: v,
      }));

    if (!voices.length && loadAttempts < 6) {
      loadAttempts += 1;
      setTimeout(() => {
        loadVoices();
        render();
      }, 350 * loadAttempts);
    }
    render();
  }

  /* ---------------- wall rendering ---------------- */

  /** Voices that pass the language and name filters. */
  function visibleVoices() {
    const lang = nodes.langFilter ? nodes.langFilter.value : '';
    const query = nodes.search ? nodes.search.value.trim().toLowerCase() : '';
    return voices.filter((v) => {
      if (lang && v.lang !== lang) return false;
      if (query && !v.name.toLowerCase().includes(query) && !v.lang.toLowerCase().includes(query)) return false;
      return true;
    });
  }

  function renderLangFilter() {
    if (!nodes.langFilter) return;
    const current = nodes.langFilter.value;
    const langs = [...new Set(voices.map((v) => v.lang).filter(Boolean))].sort();
    nodes.langFilter.innerHTML = '<option value="">All languages</option>';
    for (const lang of langs) {
      const count = voices.filter((v) => v.lang === lang).length;
      const opt = document.createElement('option');
      opt.value = lang;
      opt.textContent = `${lang} (${count})`;
      nodes.langFilter.append(opt);
    }
    nodes.langFilter.value = langs.includes(current) ? current : '';
  }

  function render() {
    renderNotice();
    renderLangFilter();
    const shown = visibleVoices();
    nodes.countNote.textContent = voices.length
      ? (shown.length === voices.length ? `${voices.length} voices` : `${shown.length} of ${voices.length} voices`)
      : 'no voices yet';
    nodes.wall.innerHTML = '';
    nodes.empty.innerHTML = '';

    if (!ctx.caps?.tts?.available) {
      nodes.empty.innerHTML = `<div class="empty-state"><div class="empty-title">Voice wall unavailable</div>This browser has no speech synthesis.</div>`;
      return;
    }

    const allLines = lines();
    if (!voices.length) {
      nodes.empty.innerHTML = `<div class="empty-state"><div class="empty-title">No voices to show</div>Tap Rescan voices. If it stays empty, this browser has no speech voices installed.</div>`;
      return;
    }
    if (!shown.length) {
      nodes.empty.innerHTML = `<div class="empty-state"><div class="empty-title">No voice matches that filter</div>Clear the language filter or the search box to see all ${voices.length} voices.</div>`;
      return;
    }

    // Column template: one label column + one per line.
    nodes.wall.style.gridTemplateColumns = `minmax(168px, 210px) repeat(${allLines.length}, minmax(168px, 210px))`;

    // Header row.
    nodes.wall.append(h('div', { class: 'wall-corner' }, 'Voice \\ Line'));
    for (const line of allLines) {
      const head = h('div', { class: 'wall-line-head' });
      head.innerHTML = `<span class="wl-label">${esc(line.label)}</span><span class="wl-text">${esc(line.text)}</span>`;
      head.title = line.text;
      nodes.wall.append(head);
    }

    for (const voice of shown) {
      const failed = state.failed[voice.name];
      const avg = averageFor(voice.name);
      const head = h('div', {
        class: 'wall-voice-head',
        dataset: {
          fav: String(state.favourite === voice.name),
          failed: String(Boolean(failed)),
        },
      });
      head.innerHTML = `
        <span class="wv-name">${esc(voice.name)}</span>
        <span class="wv-lang">${esc(voice.lang)}${voice.localService ? ' · local' : ' · network'}${voice.default ? ' · default' : ''}</span>
        ${avg != null ? `<span class="wv-avg">★ ${avg.toFixed(1)} avg</span>` : '<span class="wv-avg mute">unrated</span>'}
        <button type="button" class="fav-btn" data-fav="${esc(voice.name)}" data-on="${state.favourite === voice.name}">
          ${state.favourite === voice.name ? '★ FAVOURITE' : '☆ make favourite'}
        </button>
        ${failed ? `<span class="cell-fail">FAILED ${esc(failed.reason || '')}</span>` : ''}`;
      nodes.wall.append(head);

      for (const line of allLines) {
        nodes.wall.append(buildCell(voice, line));
      }
    }

    // Delegate every interactive element in one place.
    nodes.wall.onclick = onWallClick;
  }

  function buildCell(voice, line) {
    const rating = state.ratings[voice.name]?.[line.id] || 0;
    const failed = state.failed[voice.name];
    const isSpeaking = speaking && speaking.voice === voice.name && speaking.lineId === line.id;

    const cell = h('div', {
      class: 'wall-cell',
      dataset: { failed: String(Boolean(failed)) },
    });

    const play = h('button', {
      type: 'button',
      class: 'cell-play',
      dataset: {
        speak: voice.name,
        line: line.id,
        speaking: String(Boolean(isSpeaking)),
      },
    });
    play.innerHTML = `${isSpeaking ? ICONS.stop : ICONS.speaker} ${isSpeaking ? 'Stop' : 'Play'}`;
    cell.append(play);

    if (failed) {
      cell.append(h('span', { class: 'cell-fail' }, 'did not speak'));
      return cell;
    }

    const stars = h('div', { class: 'stars', role: 'group', 'aria-label': `Rate ${voice.name} on ${line.label}` });
    for (let i = 1; i <= 5; i += 1) {
      const star = h('button', {
        type: 'button',
        class: 'star-btn',
        dataset: { rate: voice.name, line: line.id, value: String(i), on: String(i <= rating) },
        'aria-label': `${i} star${i === 1 ? '' : 's'}`,
        title: `${i} / 5`,
      });
      star.innerHTML = i <= rating ? ICONS.star : ICONS.starOutline;
      stars.append(star);
    }
    cell.append(stars);

    if (rating) {
      cell.append(h('span', { class: 'tiny mute mono' }, `${rating}/5`));
    }
    return cell;
  }

  function averageFor(voiceName) {
    const perLine = state.ratings[voiceName];
    if (!perLine) return null;
    const values = Object.values(perLine).filter((v) => typeof v === 'number');
    if (!values.length) return null;
    return values.reduce((a, b) => a + b, 0) / values.length;
  }

  /* ---------------- interaction ---------------- */

  async function onWallClick(event) {
    const speakBtn = event.target.closest('[data-speak]');
    const rateBtn = event.target.closest('[data-rate]');
    const favBtn = event.target.closest('[data-fav]');

    if (speakBtn) {
      const voiceName = speakBtn.dataset.speak;
      const lineId = speakBtn.dataset.line;
      if (speaking && speaking.voice === voiceName && speaking.lineId === lineId) {
        stopSpeaking();
        return;
      }
      await speak(voiceName, lineId);
      return;
    }

    if (rateBtn) {
      const voiceName = rateBtn.dataset.rate;
      const lineId = rateBtn.dataset.line;
      const value = Number(rateBtn.dataset.value);
      applyRating(voiceName, lineId, value);
      return;
    }

    if (favBtn) {
      const voiceName = favBtn.dataset.fav;
      state.favourite = state.favourite === voiceName ? null : voiceName;
      voiceState.save(state);
      render();
      toast(state.favourite ? `Favourite voice: ${voiceName}.` : 'Favourite cleared.', 'ok');
    }
  }

  function applyRating(voiceName, lineId, value) {
    if (state.failed[voiceName]) {
      toast(`${voiceName} failed to speak, so it cannot be rated. Fix the voice or rescan.`, 'warn');
      return;
    }
    if (!state.ratings[voiceName]) state.ratings[voiceName] = {};
    // Tapping the current rating clears it, so a mis-tap is reversible.
    if (state.ratings[voiceName][lineId] === value) {
      delete state.ratings[voiceName][lineId];
      if (!Object.keys(state.ratings[voiceName]).length) delete state.ratings[voiceName];
    } else {
      state.ratings[voiceName][lineId] = value;
    }
    voiceState.save(state);
    render();
    ctx.notify('voice-updated');
  }

  /* ---------------- speaking ---------------- */

  async function speak(voiceName, lineId) {
    if (!ctx.caps?.tts?.available) {
      toast('This browser cannot speak text.', 'warn');
      return;
    }
    const voice = voices.find((v) => v.name === voiceName);
    const line = lines().find((l) => l.id === lineId);
    if (!voice || !line) {
      toast('That voice or line is no longer available.', 'warn');
      return;
    }

    stopSpeaking();

    const utterance = new SpeechSynthesisUtterance(line.text);
    utterance.voice = voice.raw;
    utterance.lang = voice.lang || 'en-US';
    utterance.rate = state.rate;
    utterance.pitch = state.pitch;

    const session = { voice: voiceName, lineId, utterance, started: false, failed: false };
    speaking = session;

    // Fail fast: speechSynthesis can accept a speak() and never emit anything.
    // This is the only way a voice gets marked failed — it is not a guess
    // from a slow start.
    pendingStart = setTimeout(() => {
      if (speaking === session && !session.started) {
        session.failed = true;
        markFailed(voiceName, 'No audio started within 1.8 s');
        stopSpeaking();
      }
    }, START_TIMEOUT_MS);

    watchdog = setTimeout(() => {
      if (speaking === session) {
        toast(`${voiceName} never finished speaking — stopped.`, 'warn');
        stopSpeaking();
      }
    }, WATCHDOG_MS);

    utterance.onstart = () => {
      session.started = true;
      if (pendingStart) { clearTimeout(pendingStart); pendingStart = null; }
      if (state.failed[voiceName]) {
        delete state.failed[voiceName];
        voiceState.save(state);
      }
      render();
    };

    utterance.onend = () => {
      // An utterance that finished is proof it spoke. Some engines never fire
      // onstart, so a start timeout is not taken as a failure once it ends.
      if (speaking === session) {
        if (session.failed && state.failed[voiceName]) {
          delete state.failed[voiceName];
          voiceState.save(state);
        }
        clearTimers();
        speaking = null;
        render();
      } else if (session.failed && state.failed[voiceName]) {
        // It did speak, just after the timeout: un-mark it.
        delete state.failed[voiceName];
        voiceState.save(state);
        render();
      }
    };

    utterance.onerror = (event) => {
      const reason = event && event.error ? event.error : 'unknown error';
      if (event && (event.error === 'interrupted' || event.error === 'canceled')) {
        if (speaking === session) { clearTimers(); speaking = null; render(); }
        return;
      }
      markFailed(voiceName, `Speech error: ${reason}`);
      stopSpeaking();
    };

    render();

    try {
      window.speechSynthesis.speak(utterance);
    } catch (err) {
      markFailed(voiceName, `speak() threw: ${err?.message || err}`);
      stopSpeaking();
    }
  }

  function markFailed(voiceName, reason) {
    state.failed[voiceName] = { at: new Date().toISOString(), reason };
    // A failed voice cannot hold ratings that were never heard.
    delete state.ratings[voiceName];
    if (state.favourite === voiceName) state.favourite = null;
    voiceState.save(state);
    toast(`${voiceName}: ${reason}. Marked failed on the wall.`, 'bad', { duration: 7000 });
    render();
  }

  function clearTimers() {
    if (pendingStart) { clearTimeout(pendingStart); pendingStart = null; }
    if (watchdog) { clearTimeout(watchdog); watchdog = null; }
  }

  function stopSpeaking() {
    clearTimers();
    try { window.speechSynthesis.cancel(); } catch { /* nothing queued */ }
    speaking = null;
    render();
  }

  /* ---------------- settings ---------------- */

  function wireSettings() {
    nodes.rate.value = String(state.rate);
    nodes.rateOut.textContent = Number(state.rate).toFixed(2);
    nodes.pitch.value = String(state.pitch);
    nodes.pitchOut.textContent = Number(state.pitch).toFixed(2);
    nodes.custom.value = state.customLine || '';

    const saveSettings = debounce(() => {
      state.rate = Number(nodes.rate.value);
      state.pitch = Number(nodes.pitch.value);
      state.customLine = nodes.custom.value.trim();
      voiceState.save(state);
    }, 200);

    nodes.rate.addEventListener('input', () => {
      nodes.rateOut.textContent = Number(nodes.rate.value).toFixed(2);
      saveSettings();
    });
    nodes.pitch.addEventListener('input', () => {
      nodes.pitchOut.textContent = Number(nodes.pitch.value).toFixed(2);
      saveSettings();
    });
    nodes.custom.addEventListener('input', debounce(() => {
      state.customLine = nodes.custom.value.trim();
      voiceState.save(state);
      render();
    }, 320));

    nodes.langFilter?.addEventListener('change', render);
    nodes.search?.addEventListener('input', debounce(render, 120));

    nodes.stopAll.addEventListener('click', () => {
      stopSpeaking();
      toast('Stopped.', 'info');
    });

    nodes.rescan.addEventListener('click', () => {
      loadAttempts = 0;
      loadVoices();
      toast('Rescanning voices.', 'info');
    });

    nodes.clear.addEventListener('click', () => {
      const any = Object.keys(state.ratings).length || state.favourite;
      if (!any) {
        toast('No ratings to clear.', 'info');
        return;
      }
      state.ratings = {};
      state.favourite = null;
      state.failed = {};
      voiceState.save(state);
      render();
      toast('Voice ratings cleared.', 'ok');
    });
  }

  function init() {
    wireSettings();
    if (ctx.caps?.tts?.available) {
      loadVoices();
      // Chrome populates voices asynchronously.
      window.speechSynthesis.addEventListener?.('voiceschanged', () => loadVoices());
      if ('onvoiceschanged' in window.speechSynthesis) {
        window.speechSynthesis.onvoiceschanged = () => loadVoices();
      }
    } else {
      render();
    }
  }

  function refresh() {
    render();
  }

  /**
   * Re-read storage. Called on show and after a data wipe, so a session written
   * by another tab — or restored after this bench booted — is never invisible.
   */
  function hydrate() {
    const next = voiceState.load();
    state = next;
    return state;
  }

  return {
    init,
    hydrate,
    onShow() {
      if (ctx.caps?.tts?.available && !voices.length) loadVoices();
      render();
    },
    onContext() { render(); },
    refresh,
    count() { return Object.keys(state.ratings).length; },
    getData() { return { ...state, lines: lines() }; },
  };
}
