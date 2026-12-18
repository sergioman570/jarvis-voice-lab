/**
 * Exports. Three files, always built from live session state at the moment of
 * download, so an export can never disagree with the screen.
 *
 * Hard rule enforced here, not in a template: a payload with no records is
 * refused. `buildExport` returns { ok: false, reason } and the caller shows
 * "nothing to export yet" instead of downloading an empty file.
 */

import { APP } from './content.js';
import { formatWer } from './scoring.js';

export const EXPORT_KINDS = {
  measurements: {
    id: 'measurements',
    filename: 'jarvis-voice-lab-measurements.json',
    label: 'Measurement Report',
    bench: 2,
  },
  fixtures: {
    id: 'fixtures',
    filename: 'jarvis-voice-lab-fixtures.json',
    label: 'Fixture Pack',
    bench: 3,
  },
  voicePicks: {
    id: 'voicePicks',
    filename: 'jarvis-voice-lab-voice-picks.json',
    label: 'Voice Picks',
    bench: 4,
  },
};

function nowIso() {
  return new Date().toISOString();
}

function baseEnvelope(kind) {
  const about = {
    measurements: APP.aboutMeasurements,
    fixtures: APP.aboutFixtures,
    voicePicks: APP.aboutVoicePicks,
  }[kind] || APP.aboutMeasurements;
  return {
    _about: about,
    _app: APP.name,
    _appVersion: APP.version,
    _kind: kind,
    _generatedAt: nowIso(),
    _note: 'Generated locally in the browser. No audio is included and no data left the device.',
  };
}

/* ------------------------------------------------------------------ *
 * 1. Measurement report
 * ------------------------------------------------------------------ */

/**
 * @param {Object} measure  measureState.load() shape
 * @param {Object} mic      { deviceLabel, trackInfo }
 * @param {Object} caps     capability snapshot
 */
export function buildMeasurements(measure, micInfo, caps) {
  const hasAny = measure.floor != null || measure.speech != null || measure.latencyMs != null;
  if (!hasAny) {
    return { ok: false, reason: 'Bench 2 has no measurements yet — measure the room first.' };
  }

  const headroom = (measure.speech != null && measure.floor != null)
    ? round1(measure.speech - measure.floor)
    : null;

  const recorded = [measure.floorAt, measure.speechAt, measure.latencyAt].filter(Boolean).sort();
  const oldest = recorded[0] || nowIso();

  const payload = {
    ...baseEnvelope('measurements'),
    device: {
      label: measure.deviceLabel || micInfo?.deviceLabel || 'Unlabelled input device',
      sampleRate: micInfo?.trackInfo?.settings?.sampleRate ?? null,
      channelCount: micInfo?.trackInfo?.settings?.channelCount ?? null,
      processing: {
        echoCancellation: micInfo?.trackInfo?.settings?.echoCancellation ?? null,
        noiseSuppression: micInfo?.trackInfo?.settings?.noiseSuppression ?? null,
        autoGainControl: micInfo?.trackInfo?.settings?.autoGainControl ?? null,
      },
    },
    measuredAt: oldest,
    units: {
      level: 'dBFS',
      levelNote: 'Decibels relative to digital full scale, measured in the browser audio graph. This is a true relative unit and valid for comparison and headroom. It is NOT dB SPL: no absolute acoustic calibration was performed.',
      latency: 'milliseconds, onset-to-detection inside the browser',
    },
    noiseFloor: measure.floor == null ? null : {
      averageDbfs: round1(measure.floor),
      peakDbfs: round1(measure.floorPeak ?? measure.floor),
      capturedAt: measure.floorAt,
    },
    speechLevel: measure.speech == null ? null : {
      averageDbfs: round1(measure.speech),
      peakDbfs: round1(measure.speechPeak ?? measure.speech),
      capturedAt: measure.speechAt,
      sourceText: 'Supplied dictation sentence from Bench 2.',
    },
    headroomDb: headroom,
    latencyEstimate: measure.latencyMs == null ? null : {
      milliseconds: round1(measure.latencyMs),
      samples: measure.latencySamples?.length ? measure.latencySamples.map(round1) : null,
      capturedAt: measure.latencyAt,
      isEstimate: true,
      method: 'Estimate from the clap test: onset-to-detection offset measured in the browser audio graph. Includes the analysis hop and buffering. It is not a physical acoustic latency.',
    },
    capabilities: {
      micApi: caps?.mic?.available ?? false,
      webAudio: caps?.hasAudioContext ?? false,
      deviceLabelsVisible: true,
    },
  };

  return { ok: true, kind: 'measurements', filename: EXPORT_KINDS.measurements.filename, payload };
}

/** Readable card for the export screen — exactly what the file holds. */
export function describeMeasurements(payload) {
  if (!payload) return [];
  const rows = [
    ['Device', payload.device.label],
    ['Unit', 'dBFS (relative — not dB SPL)'],
    ['Noise floor, average', payload.noiseFloor ? `${fixed(payload.noiseFloor.averageDbfs)} dBFS` : 'not measured'],
    ['Noise floor, peak', payload.noiseFloor ? `${fixed(payload.noiseFloor.peakDbfs)} dBFS` : 'not measured'],
    ['Speech level, average', payload.speechLevel ? `${fixed(payload.speechLevel.averageDbfs)} dBFS` : 'not measured'],
    ['Speech level, peak', payload.speechLevel ? `${fixed(payload.speechLevel.peakDbfs)} dBFS` : 'not measured'],
    ['Headroom', payload.headroomDb == null ? 'not computable — needs both floor and speech' : `${fixed(payload.headroomDb)} dB`],
    ['Latency estimate', payload.latencyEstimate ? `${fixed(payload.latencyEstimate.milliseconds)} ms (estimate)` : 'not measured'],
    ['Measured', payload.measuredAt],
  ];
  return rows;
}

/* ------------------------------------------------------------------ *
 * 2. Fixture pack
 * ------------------------------------------------------------------ */

/**
 * @param {Object} wake    wakeState.load() shape
 * @param {Object} dict    dictationState.load() shape
 * @param {Object} passages PASSAGES content
 * @param {string|null} deviceLabel
 */
export function buildFixtures(wake, dict, passages, deviceLabel) {
  const wakeRecords = (wake.attempts || []).map((a, index) => ({
    bench: 'wake',
    index: index + 1,
    phrase: a.phrase,
    customPhrase: Boolean(a.customPhrase),
    attempt: a.attemptNumber,
    condition: a.condition,
    mode: a.mode,               // 'auto' | 'manual'
    result: a.verdict,          // 'match' | 'near' | 'miss'
    target: a.phrase,
    recognised: a.recognised ?? null,
    similarity: a.similarity == null ? null : round3(a.similarity),
    latencyMs: a.latencyMs == null ? null : round1(a.latencyMs),
    latencyKind: a.latencyMs == null ? 'manual' : 'estimated',
    deviceLabel: a.deviceLabel || deviceLabel || null,
    hasClip: Boolean(a.clipId),
    at: a.at,
  }));

  const dictRecords = (dict.results || []).map((r) => {
    const passage = passages.find((p) => p.id === r.passageId);
    return {
      bench: 'dictation',
      passageId: r.passageId,
      passageTitle: passage ? passage.title : r.passageId,
      passageKind: passage ? passage.kind : null,
      mode: r.mode,             // 'auto' | 'manual'
      target: r.target,
      recognised: r.recognised,
      wer: round3(r.wer),
      werPercent: round1(r.wer * 100),
      werDisplay: formatWer(r.wer),
      refWords: r.refWords ?? null,
      hypWords: r.hypWords ?? null,
      substitutions: r.subs ?? null,
      deletions: r.dels ?? null,
      insertions: r.ins ?? null,
      deviceLabel: r.deviceLabel || deviceLabel || null,
      at: r.at,
    };
  });

  if (!wakeRecords.length && !dictRecords.length) {
    return { ok: false, reason: 'No scored attempts yet — run a wake attempt or a dictation drill first.' };
  }

  const payload = {
    ...baseEnvelope('fixtures'),
    counts: { wake: wakeRecords.length, dictation: dictRecords.length, total: wakeRecords.length + dictRecords.length },
    deviceLabel: deviceLabel || null,
    legend: {
      mode: 'auto = scored by browser speech recognition; manual = self-marked by Sam.',
      wer: 'Word error rate = (substitutions + deletions + insertions) / target word count. 0 is perfect. Above 1.0 means the recogniser invented words.',
      latencyMs: 'null where the attempt was scored manually.',
    },
    wake: wakeRecords,
    dictation: dictRecords,
  };

  return { ok: true, kind: 'fixtures', filename: EXPORT_KINDS.fixtures.filename, payload };
}

/* ------------------------------------------------------------------ *
 * 3. Voice picks
 * ------------------------------------------------------------------ */

/**
 * @param {Object} voice   voiceState.load() shape
 * @param {Array}  lines   TTS_LINES (+ custom when it has text)
 */
export function buildVoicePicks(voice, lines) {
  const voiceNames = Object.keys(voice.ratings || {});
  const hasFavourite = Boolean(voice.favourite);
  const hasAnyRating = voiceNames.some((v) => Object.keys(voice.ratings[v]).length > 0);

  if (!hasAnyRating && !hasFavourite) {
    return { ok: false, reason: 'No voice ratings yet — rate at least one voice on the wall.' };
  }

  const rated = voiceNames
    .map((name) => {
      const perLine = voice.ratings[name];
      const values = Object.entries(perLine)
        .filter(([, v]) => typeof v === 'number')
        .map(([lineId, value]) => {
          const line = lines.find((l) => l.id === lineId);
          return { lineId, lineLabel: line ? line.label : lineId, stars: value };
        });
      if (!values.length) return null;
      const mean = values.reduce((sum, v) => sum + v.stars, 0) / values.length;
      return {
        voice: name,
        favourite: voice.favourite === name,
        ratings: values,
        averageStars: round2(mean),
        linesRated: values.length,
        note: voice.notes?.[name] || null,
        failed: voice.failed?.[name] ? voice.failed[name] : null,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.averageStars - a.averageStars);

  const payload = {
    ...baseEnvelope('voicePicks'),
    ratingScale: '1-5 stars, 5 best. One control for every voice and line.',
    playbackSettings: { rate: voice.rate, pitch: voice.pitch },
    favourite: voice.favourite || null,
    favouriteRated: voice.favourite ? Boolean(voice.ratings?.[voice.favourite]) : false,
    voices: rated,
    failedVoices: Object.entries(voice.failed || {}).map(([name, entry]) => ({
      voice: name, reason: entry.reason, at: entry.at,
    })),
  };

  return { ok: true, kind: 'voicePicks', filename: EXPORT_KINDS.voicePicks.filename, payload };
}

/* ------------------------------------------------------------------ *
 * download
 * ------------------------------------------------------------------ */

export function downloadJson(filename, payload) {
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke after the click has been consumed.
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { filename, bytes: blob.size };
}

export function byteSize(payload) {
  try {
    return new Blob([JSON.stringify(payload, null, 2)]).size;
  } catch {
    return 0;
  }
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function round1(n) { return Math.round(n * 10) / 10; }
function round2(n) { return Math.round(n * 100) / 100; }
function round3(n) { return Math.round(n * 1000) / 1000; }
function fixed(n, digits = 1) {
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
}
