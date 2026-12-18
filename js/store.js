/**
 * Local persistence. One namespace, versioned keys, every read defensive:
 * a corrupted or half-written record must degrade to "no data yet", never to a
 * page that throws on load.
 */

const NS = 'jvl.v1';
const localStorageUnavailable = (() => {
  try {
    const probe = `${NS}.probe`;
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return false;
  } catch {
    return true;
  }
})();

export const storageAvailable = !localStorageUnavailable;

function key(name) {
  return `${NS}.${name}`;
}

export function read(name, fallback) {
  if (localStorageUnavailable) return fallback;
  try {
    const raw = window.localStorage.getItem(key(name));
    if (raw == null) return fallback;
    const parsed = JSON.parse(raw);
    if (parsed == null) return fallback;
    return parsed;
  } catch {
    return fallback;
  }
}

export function write(name, value) {
  if (localStorageUnavailable) return { ok: false, reason: 'storage-unavailable' };
  try {
    window.localStorage.setItem(key(name), JSON.stringify(value));
    return { ok: true };
  } catch (err) {
    // Quota is the realistic failure here (Safari private mode, full disk).
    const reason = err && err.name === 'QuotaExceededError' ? 'quota-exceeded' : 'write-failed';
    return { ok: false, reason };
  }
}

export function remove(name) {
  if (localStorageUnavailable) return;
  try {
    window.localStorage.removeItem(key(name));
  } catch {
    /* nothing useful to do */
  }
}

/** Wipe every key this app owns and nothing else. */
export function clearAll() {
  if (localStorageUnavailable) return 0;
  const doomed = [];
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(`${NS}.`)) doomed.push(k);
    }
    for (const k of doomed) window.localStorage.removeItem(k);
  } catch {
    /* nothing useful to do */
  }
  return doomed.length;
}

/* ------------------------------------------------------------------ *
 * Session shapes — one place that defines what a valid record looks like
 * ------------------------------------------------------------------ */

export const micState = {
  load() {
    const s = read('mic', {});
    return {
      deviceLabel: typeof s.deviceLabel === 'string' ? s.deviceLabel : null,
      lastUsedAt: typeof s.lastUsedAt === 'string' ? s.lastUsedAt : null,
    };
  },
  save(patch) {
    const next = { ...micState.load(), ...patch };
    write('mic', next);
    return next;
  },
};

export const wakeState = {
  load() {
    const s = read('wake', {});
    const attempts = Array.isArray(s.attempts) ? s.attempts.filter(isValidAttempt) : [];
    return {
      attempts,
      mode: s.mode === 'auto' || s.mode === 'manual' ? s.mode : null,
      condition: CONDITIONS_IDS.includes(s.condition) ? s.condition : 'normal',
      autoUnavailableReason: typeof s.autoUnavailableReason === 'string' ? s.autoUnavailableReason : null,
      // True only when the last automatic scoring genuinely ran on-device.
      onDevice: s.onDevice === true,
      // The phrase you were last rehearsing, so a reload returns you to it.
      phrase: s.phrase && typeof s.phrase === 'object' && typeof s.phrase.text === 'string' && s.phrase.text.trim()
        ? { id: String(s.phrase.id || 'custom'), text: s.phrase.text.slice(0, 80), custom: s.phrase.custom === true }
        : null,
    };
  },
  save(next) {
    return write('wake', next);
  },
};

const CONDITIONS_IDS = ['normal', 'tv', 'across-room'];

function isValidAttempt(a) {
  return a && typeof a === 'object'
    && typeof a.id === 'string'
    && typeof a.phrase === 'string'
    && (a.verdict === 'match' || a.verdict === 'near' || a.verdict === 'miss')
    && (a.mode === 'auto' || a.mode === 'manual');
}

export const measureState = {
  load() {
    const s = read('measure', {});
    return {
      deviceLabel: typeof s.deviceLabel === 'string' ? s.deviceLabel : null,
      floor: numOrNull(s.floor),
      floorPeak: numOrNull(s.floorPeak),
      floorAt: isoOrNull(s.floorAt),
      speech: numOrNull(s.speech),
      speechPeak: numOrNull(s.speechPeak),
      speechAt: isoOrNull(s.speechAt),
      latencyMs: numOrNull(s.latencyMs),
      latencySamples: Array.isArray(s.latencySamples) ? s.latencySamples.filter(Number.isFinite) : [],
      latencyAt: isoOrNull(s.latencyAt),
    };
  },
  save(next) {
    return write('measure', next);
  },
};

function numOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
function isoOrNull(v) {
  return typeof v === 'string' && v.length ? v : null;
}

export const dictationState = {
  load() {
    const s = read('dictation', {});
    const best = {};
    if (s.best && typeof s.best === 'object') {
      for (const [id, rec] of Object.entries(s.best)) {
        if (rec && Number.isFinite(rec.wer) && rec.wer >= 0) {
          best[id] = {
            wer: rec.wer,
            mode: rec.mode === 'auto' ? 'auto' : 'manual',
            at: typeof rec.at === 'string' ? rec.at : null,
            deviceLabel: typeof rec.deviceLabel === 'string' ? rec.deviceLabel : null,
          };
        }
      }
    }
    const results = Array.isArray(s.results)
      ? s.results.filter((r) => r && typeof r.passageId === 'string' && Number.isFinite(r.wer))
      : [];
    return { best, results };
  },
  save(next) {
    return write('dictation', next);
  },
};

export const voiceState = {
  load() {
    const s = read('voice', {});
    const ratings = {};
    if (s.ratings && typeof s.ratings === 'object') {
      for (const [voice, perLine] of Object.entries(s.ratings)) {
        if (!perLine || typeof perLine !== 'object') continue;
        const clean = {};
        for (const [lineId, value] of Object.entries(perLine)) {
          if (typeof value === 'number' && value >= 1 && value <= 5) clean[lineId] = value;
        }
        if (Object.keys(clean).length) ratings[voice] = clean;
      }
    }
    const failed = {};
    if (s.failed && typeof s.failed === 'object') {
      for (const [voice, entry] of Object.entries(s.failed)) {
        if (entry && typeof entry === 'object') failed[voice] = { at: isoOrNull(entry.at), reason: String(entry.reason || '') };
      }
    }
    const notes = {};
    if (s.notes && typeof s.notes === 'object') {
      for (const [voice, note] of Object.entries(s.notes)) {
        if (typeof note === 'string' && note.trim()) notes[voice] = note.slice(0, 400);
      }
    }
    return {
      ratings,
      notes,
      failed,
      favourite: typeof s.favourite === 'string' ? s.favourite : null,
      rate: clampNum(s.rate, 0.5, 2, 1),
      pitch: clampNum(s.pitch, 0, 2, 1),
      customLine: typeof s.customLine === 'string' ? s.customLine : '',
    };
  },
  save(next) {
    return write('voice', next);
  },
};

function clampNum(v, min, max, fallback) {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
