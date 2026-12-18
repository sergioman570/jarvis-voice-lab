/**
 * JARVIS VOICE LAB — application shell.
 *
 * Owns: bench navigation, the header's mic indicator, the shared capability
 * snapshot, the toast surface, and the hand-off into each bench. Every bench is
 * a separate module that receives a small context object, so none of them can
 * reach into another's DOM.
 */

import { detectCapabilities, queryMicPermission, permissionLabel } from './platform.js';
import { mic } from './mic.js';
import { el, qsa, toast, esc, ICONS, confirmModal } from './ui.js';
import { APP } from './content.js';
import { storageAvailable } from './store.js';
import { createWakeBench } from './benches/wake.js';
import { createMeasureBench } from './benches/measure.js';
import { createDictationBench } from './benches/dictation.js';
import { createVoiceBench } from './benches/voice.js';
import { createExportPanel } from './benches/exports-panel.js';
import { createDiagnostics } from './benches/diagnostics.js';
import { createAnalysisBench } from './benches/analysis.js';
import { openGuide } from './guide.js';

const BENCH_IDS = ['wake', 'measure', 'dictation', 'voice', 'analysis', 'export'];

const app = {
  caps: null,
  micState: { permission: 'unrequested', deviceLabel: null },
  benches: {},
  current: 'wake',
};

/* ------------------------------------------------------------------ *
 * Context handed to every bench
 * ------------------------------------------------------------------ */

const ctx = {
  get caps() { return app.caps; },
  get micState() { return app.micState; },
  /** Live bench state for the export panel — read at download time, never cached. */
  benchData: {
    wake: () => app.benches.wake?.getData?.() ?? null,
    measure: () => app.benches.measure?.getData?.() ?? null,
    dictation: () => app.benches.dictation?.getData?.() ?? null,
    voice: () => app.benches.voice?.getData?.() ?? null,
  },
  /** Full re-boot after a data wipe. */
  reload() {
    window.location.reload();
  },
  /** Ask the microphone for a stream, then update the header from the truth. */
  async openMic() {
    const info = await mic.ensureStream();
    app.micState.deviceLabel = info?.deviceLabel || null;
    app.micState.permission = 'granted';
    renderMicIndicator();
    notifyBenches('mic');
    return info;
  },
  /** Re-read the real permission state (cheap, no prompt). */
  async refreshPermission() {
    const state = await queryMicPermission();
    if (state === 'granted' && mic.isLive) app.micState.permission = 'granted';
    else if (state === 'denied' || state === 'granted' || state === 'unrequested') {
      app.micState.permission = state;
    }
    if (!mic.isLive && app.micState.permission !== 'denied') {
      app.micState.permission = state === 'unsupported' ? 'unrequested' : state;
    }
    if (mic.isLive) app.micState.deviceLabel = mic.deviceLabel;
    renderMicIndicator();
    return app.micState.permission;
  },
  deviceLabel() {
    return app.micState.deviceLabel || mic.deviceLabel || null;
  },
  notify(event) {
    notifyBenches(event);
    updateBadges();
  },
  go(target) {
    selectBench(target);
  },
  refreshAll() {
    for (const bench of Object.values(app.benches)) {
      if (bench && typeof bench.refresh === 'function') bench.refresh();
    }
    updateBadges();
  },
};

function notifyBenches(event) {
  for (const bench of Object.values(app.benches)) {
    if (bench && typeof bench.onContext === 'function') {
      try { bench.onContext(event); } catch (err) { console.error('bench context handler failed', err); }
    }
  }
}

/* ------------------------------------------------------------------ *
 * Header — real permission state only
 * ------------------------------------------------------------------ */

function renderMicIndicator() {
  const wrap = el('mic-indicator');
  const text = el('mic-indicator-text');
  if (!wrap || !text) return;
  const state = app.micState.permission;
  wrap.dataset.state = state;
  text.textContent = permissionLabel(state);
  const label = app.micState.deviceLabel;
  wrap.title = state === 'granted' && label
    ? `Microphone live: ${label}`
    : state === 'denied'
      ? 'Microphone permission was refused. Manual scoring is still available.'
      : 'Microphone not requested yet. Nothing is captured until you tap a record or measure control.';
}

/* ------------------------------------------------------------------ *
 * Navigation
 * ------------------------------------------------------------------ */

function selectBench(id) {
  if (!BENCH_IDS.includes(id)) return;
  app.current = id;
  for (const benchId of BENCH_IDS) {
    const tab = el(`tab-${benchId}`);
    const panel = el(`bench-${benchId}`);
    const active = benchId === id;
    if (tab) {
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    if (panel) panel.classList.toggle('is-active', active);
  }
  const bench = app.benches[id];
  if (bench && typeof bench.onShow === 'function') {
    try { bench.onShow(); } catch (err) { console.error(err); }
  }
  // Downstream benches read the others' state, so refresh the ones that derive.
  if (id === 'analysis' || id === 'export') {
    app.benches[id]?.refresh?.();
  }
  // Keep the URL honest without triggering a reload.
  try {
    history.replaceState(null, '', `#${id}`);
  } catch { /* file:// may refuse; harmless */ }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/** Alt/⌥ + 1..6 jumps straight to a bench from anywhere. */
function wireShortcuts() {
  document.addEventListener('keydown', (event) => {
    if (!event.altKey || event.ctrlKey || event.metaKey) return;
    const index = Number(event.key);
    if (!Number.isInteger(index) || index < 1 || index > BENCH_IDS.length) return;
    event.preventDefault();
    const target = BENCH_IDS[index - 1];
    selectBench(target);
    el(`tab-${target}`)?.focus();
  });
}

function wireNavigation() {
  for (const id of BENCH_IDS) {
    const tab = el(`tab-${id}`);
    if (!tab) continue;
    tab.addEventListener('click', () => selectBench(id));
    tab.addEventListener('keydown', (event) => {
      const index = BENCH_IDS.indexOf(id);
      let next = null;
      if (event.key === 'ArrowRight') next = BENCH_IDS[(index + 1) % BENCH_IDS.length];
      else if (event.key === 'ArrowLeft') next = BENCH_IDS[(index - 1 + BENCH_IDS.length) % BENCH_IDS.length];
      else if (event.key === 'Home') next = BENCH_IDS[0];
      else if (event.key === 'End') next = BENCH_IDS[BENCH_IDS.length - 1];
      if (!next) return;
      event.preventDefault();
      selectBench(next);
      el(`tab-${next}`)?.focus();
    });
  }
}

/* ------------------------------------------------------------------ *
 * Badges — one number per bench, only when there is something there
 * ------------------------------------------------------------------ */

function updateBadges() {
  const set = (id, value) => {
    const badge = el(`badge-${id}`);
    if (!badge) return;
    if (value == null || value === 0) {
      badge.hidden = true;
      badge.textContent = '';
    } else {
      badge.hidden = false;
      badge.textContent = String(value);
    }
  };
  try {
    set('wake', app.benches.wake?.count?.() ?? 0);
    set('measure', app.benches.measure?.count?.() ?? 0);
    set('dictation', app.benches.dictation?.count?.() ?? 0);
    set('voice', app.benches.voice?.count?.() ?? 0);
  } catch (err) {
    console.error('badge update failed', err);
  }
}

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */

async function boot() {
  el('footer-build').textContent = `v${APP.version}`;

  app.caps = detectCapabilities();

  // The header indicator reflects the real permission where the browser will
  // tell us, and stays at NOT REQUESTED where it will not. It never prompts.
  const permission = await queryMicPermission();
  app.micState.permission = permission === 'unsupported' ? 'unrequested' : permission;
  renderMicIndicator();

  el('mic-indicator').addEventListener('click', async () => {
    if (mic.isLive) {
      toast(`Microphone is live on ${app.micState.deviceLabel || 'the default input'}.`, 'ok');
      return;
    }
    if (app.micState.permission === 'denied') {
      toast('Microphone permission is denied. Use the manual path on any bench, or re-allow the mic in your browser settings and reload.', 'warn', { duration: 7000 });
      return;
    }
    try {
      await ctx.openMic();
      app.micState.deviceLabel = mic.refreshLabel();
      renderMicIndicator();
      ctx.notify('mic');
      toast(`Microphone open: ${app.micState.deviceLabel || 'default input'}.`, 'ok');
    } catch (err) {
      app.micState.permission = err.code === 'denied' ? 'denied' : app.micState.permission;
      renderMicIndicator();
      toast(err.friendly || 'The microphone could not be opened.', 'bad', { duration: 6000 });
    }
  });

  // Benches.
  app.benches.wake = createWakeBench(ctx);
  app.benches.measure = createMeasureBench(ctx);
  app.benches.dictation = createDictationBench(ctx);
  app.benches.voice = createVoiceBench(ctx);
  app.benches.export = createExportPanel(ctx);
  app.benches.analysis = createAnalysisBench(ctx);
  app.benches.diagnostics = createDiagnostics(ctx);

  for (const [name, bench] of Object.entries(app.benches)) {
    if (bench && typeof bench.init === 'function') {
      try { bench.init(); } catch (err) { console.error(`bench ${name} failed to initialise`, err); }
    }
  }

  wireNavigation();
  wireShortcuts();

  const hash = (window.location.hash || '').replace('#', '');
  selectBench(BENCH_IDS.includes(hash) ? hash : 'wake');

  el('header-export').addEventListener('click', () => {
    selectBench('export');
  });

  el('header-guide').addEventListener('click', () => {
    openGuide();
  });

  if (!storageAvailable) {
    toast('This browser will not store data (private mode or storage blocked). Everything works, but nothing persists across a reload.', 'warn', { duration: 9000 });
  }

  // Re-read permission when the tab comes back: the user may have changed it
  // in browser settings while the app was in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      ctx.refreshPermission().catch(() => {});
    }
  });

  if (app.caps.hasPermissionsApi && navigator.permissions?.query) {
    try {
      const status = await navigator.permissions.query({ name: 'microphone' });
      status.addEventListener('change', () => {
        ctx.refreshPermission().catch(() => {});
      });
    } catch { /* Firefox/Safari refuse this name */ }
  }

  updateBadges();
  ctx.refreshAll();

  if (!app.caps.asr.available) {
    // Stated once, here, so every bench does not repeat it.
    console.info('[JARVIS VOICE LAB] Speech recognition unavailable:', app.caps.asr.reason);
  }

  // Any uncaught error becomes visible: a silent failure in a measuring tool is
  // the worst possible outcome, because it looks like a measurement of nothing.
  window.addEventListener('error', (event) => {
    console.error(event.error || event.message);
    toast('Something failed in the background. The numbers already shown are unaffected.', 'bad', { duration: 6000 });
  });
  window.addEventListener('unhandledrejection', (event) => {
    console.error(event.reason);
    toast('A background task failed. Nothing was recorded from it.', 'warn', { duration: 6000 });
  });

  // Let the export panel notice new data as benches change.
  window.addEventListener('beforeunload', () => {
    try { mic.stop(); } catch { /* nothing to do */ }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  boot().catch((err) => {
    console.error(err);
    toast('The lab failed to start fully. Reload the page; your saved data is untouched.', 'bad', { duration: 10000 });
    const main = el('main');
    if (main && !main.querySelector('.bench.is-active')) {
      main.innerHTML = `<div class="notice" data-tone="bad">${ICONS.alert} <div><strong>Startup error</strong>${esc(err.message)}</div></div>`;
    }
  });
});

export { confirmModal };
