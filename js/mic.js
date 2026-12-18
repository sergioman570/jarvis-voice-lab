/**
 * Microphone engine.
 *
 * One stream, one AudioContext, shared by every bench. Nothing here touches the
 * microphone until `ensureStream()` is called, and only a user gesture calls it.
 *
 * Design notes that matter for honesty:
 *  - `deviceLabel` comes from the live track's settings, so a measurement with
 *    no label is impossible: the label is part of the measurement.
 *  - Level is dBFS (relative to digital full scale). That is a real, meaningful
 *    unit for *comparison* and for headroom, but it is NOT sound-pressure level,
 *    so the UI never calls it dB SPL and never claims to know the room's real
 *    acoustic noise level.
 *  - Speech recognition is created per attempt and torn down in `finally`, so a
 *    second attempt can never inherit the first one's handler.
 */

import { dbfsFromBuffer, detectOnset } from './scoring.js';

const PREFERRED = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

export class MicEngine {
  constructor() {
    this.stream = null;
    this.ctx = null;
    this.source = null;
    this.analyser = null;
    this.deviceLabel = null;
    this.trackInfo = null;
    this._rafId = null;
    this._listeners = new Set();
    this._recorder = null;
    this._chunks = [];
    this._recorderStopResolve = null;
    this._peakHold = -Infinity;
    this._peakHoldAt = 0;
    this._frameBuffer = null;
  }

  /* ---------------- stream lifecycle ---------------- */

  get isLive() {
    return Boolean(this.stream && this.stream.getAudioTracks().some((t) => t.readyState === 'live'));
  }

  /**
   * Open (or reuse) the microphone. Must be called from a user gesture.
   * Rejects with a typed error the UI can translate into plain language.
   */
  async ensureStream() {
    if (this.isLive) return this.trackInfo;

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw micError('unsupported', 'This browser has no microphone API.');
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: PREFERRED });
    } catch (err) {
      // Retry once with "default audio" — some devices reject the constraint set.
      if (err && (err.name === 'OverconstrainedError' || err.name === 'ConstraintNotSatisfiedError')) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch (err2) {
          throw micErrorFromDom(err2);
        }
      } else {
        throw micErrorFromDom(err);
      }
    }

    this.stream = stream;
    this._readTrackInfo();

    if (!this.ctx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) throw micError('unsupported', 'This browser has no Web Audio support.');
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {});

    this.source = this.ctx.createMediaStreamSource(stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.6;
    this._frameBuffer = new Float32Array(this.analyser.fftSize);
    this.source.connect(this.analyser);
    // Deliberately not connected to destination: no monitoring, no feedback.

    return this.trackInfo;
  }

  _readTrackInfo() {
    const track = this.stream?.getAudioTracks?.()[0] || null;
    if (!track) {
      this.deviceLabel = null;
      this.trackInfo = { deviceLabel: null, trackLabel: null, settings: {} };
      return;
    }
    const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
    // getSettings().deviceId is stable per origin but not human-readable.
    // The track label is the browser's best name for the device.
    const label = (track.label || '').trim();
    this.deviceLabel = label || 'Unnamed input device';
    this.trackInfo = {
      deviceLabel: this.deviceLabel,
      trackLabel: label || null,
      settings: {
        sampleRate: settings.sampleRate ?? null,
        channelCount: settings.channelCount ?? null,
        echoCancellation: settings.echoCancellation ?? null,
        noiseSuppression: settings.noiseSuppression ?? null,
        autoGainControl: settings.autoGainControl ?? null,
        latency: settings.latency ?? null,
      },
      capturedAt: new Date().toISOString(),
    };
  }

  /** Re-ask for the track info after a permission grant (labels appear then). */
  refreshLabel() {
    if (this.isLive) this._readTrackInfo();
    return this.deviceLabel;
  }

  stop() {
    this.stopMeter();
    if (this._recorder && this._recorder.state !== 'inactive') {
      try { this._recorder.stop(); } catch { /* already stopping */ }
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try { track.stop(); } catch { /* gone */ }
      }
    }
    this.stream = null;
    this.source = null;
    this.analyser = null;
    this._recorder = null;
    this._chunks = [];
  }

  /* ---------------- level metering ---------------- */

  /**
   * Start pushing level frames to `onFrame`.
   * The callback receives { db, peak, peakAt } at animation-frame rate.
   */
  startMeter(onFrame) {
    if (!this.analyser) throw micError('not-live', 'Open the microphone first.');
    this._listeners.add(onFrame);
    if (this._rafId != null) return;

    this._peakHold = -Infinity;
    this._peakHoldAt = 0;

    const tick = () => {
      if (!this.analyser) return;
      const buffer = this._frameBuffer;
      this.analyser.getFloatTimeDomainData(buffer);
      const db = dbfsFromBuffer(buffer);
      // Peak hold: jump instantly to a new maximum, then fall away slowly so
      // the mark stays readable. Purely visual; never used as a measurement.
      if (db >= this._peakHold) {
        this._peakHold = db;
        this._peakHoldAt = performance.now();
      } else {
        this._peakHold -= 0.35;
        if (this._peakHold < db) this._peakHold = db;
      }
      const frame = { db, peak: this._peakHold, at: performance.now() };
      for (const listener of this._listeners) {
        try { listener(frame); } catch { /* a bad frame must not stop the meter */ }
      }
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  stopMeter(onFrame) {
    if (onFrame) this._listeners.delete(onFrame);
    else this._listeners.clear();
    if (this._listeners.size === 0 && this._rafId != null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  /** One instantaneous dBFS reading. */
  readLevel() {
    if (!this.analyser) return null;
    this.analyser.getFloatTimeDomainData(this._frameBuffer);
    return dbfsFromBuffer(this._frameBuffer);
  }

  /**
   * Capture `durationMs` of frames and return them.
   * Resolves with { frames, hopMs, startedAt, endedAt }, or rejects on timeout.
   */
  async captureFrames(durationMs, { onProgress } = {}) {
    if (!this.analyser) throw micError('not-live', 'Open the microphone first.');
    const hopMs = 20;
    const frames = [];
    const startedAt = performance.now();
    const total = Math.max(1, Math.round(durationMs / hopMs));

    return new Promise((resolve, reject) => {
      let idx = 0;
      const interval = setInterval(() => {
        if (!this.analyser) {
          clearInterval(interval);
          reject(micError('not-live', 'The microphone closed during the capture.'));
          return;
        }
        const db = this.readLevel();
        if (db != null) frames.push(db);
        idx += 1;
        if (onProgress) { try { onProgress(idx / total, db); } catch { /* ignore */ } }
        if (idx >= total) {
          clearInterval(interval);
          resolve({
            frames,
            hopMs,
            startedAt,
            endedAt: performance.now(),
            deviceLabel: this.deviceLabel,
          });
        }
      }, hopMs);
    });
  }

  /**
   * Clap test. Listens for a rising edge for up to `timeoutMs` and reports the
   * offset from the start of listening. This is an ESTIMATE: it measures
   * onset-to-detection inside the browser's audio graph, which includes
   * buffering and the analysis hop — it is not a physical acoustic measurement.
   */
  async captureClap({ timeoutMs = 4000, floorDb = -60, onTick } = {}) {
    if (!this.analyser) throw micError('not-live', 'Open the microphone first.');
    const hopMs = 4; // 4 ms resolution: fine for a clap, cheap enough to run
    const frames = [];
    const startedAt = performance.now();

    return new Promise((resolve, reject) => {
      const interval = setInterval(() => {
        if (!this.analyser) {
          clearInterval(interval);
          reject(micError('not-live', 'The microphone closed during the clap test.'));
          return;
        }
        const db = this.readLevel();
        const elapsed = performance.now() - startedAt;
        if (db != null) frames.push(db);
        if (onTick) { try { onTick(elapsed, db); } catch { /* ignore */ } }
        if (elapsed >= timeoutMs) {
          clearInterval(interval);
          const onset = detectOnset(frames, { floorDb, overFloorDb: 12, minRiseDb: 8, hopMs });
          resolve({
            detected: Boolean(onset),
            latencyMs: onset ? Math.round(onset.offsetMs * 10) / 10 : null,
            onset,
            frames,
            hopMs,
            floorDb,
            deviceLabel: this.deviceLabel,
            windowMs: Math.round(elapsed),
          });
        }
      }, hopMs);
    });
  }

  /* ---------------- recording ---------------- */

  /**
   * Start capturing a clip. Resolves once MediaRecorder is actually recording.
   * Returns a controller with `stop()` -> Promise<{blob, mimeType, durationMs}>.
   */
  async startRecording() {
    if (!this.stream) throw micError('not-live', 'The microphone is not open.');
    if (typeof MediaRecorder !== 'function') {
      throw micError('unsupported', 'This browser cannot record audio clips.');
    }
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    const mimeType = candidates.find((t) => {
      try { return MediaRecorder.isTypeSupported(t); } catch { return false; }
    }) || '';

    let recorder;
    try {
      recorder = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    } catch {
      recorder = new MediaRecorder(this.stream);
    }

    this._chunks = [];
    const startedAt = performance.now();
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) this._chunks.push(event.data);
    };
    this._recorder = recorder;
    recorder.start(120);

    const controller = {
      mimeType: recorder.mimeType || mimeType || 'audio/webm',
      startedAt,
      stop: () => new Promise((resolve) => {
        const finish = () => {
          const durationMs = performance.now() - startedAt;
          const blob = new Blob(this._chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
          this._chunks = [];
          this._recorder = null;
          resolve({ blob, mimeType: blob.type, durationMs, size: blob.size });
        };
        if (recorder.state === 'inactive') { finish(); return; }
        recorder.onstop = finish;
        try { recorder.stop(); } catch { finish(); }
      }),
      get elapsedMs() { return performance.now() - startedAt; },
    };
    return controller;
  }
}

/* ------------------------------------------------------------------ *
 * Speech recognition session
 * ------------------------------------------------------------------ */

/**
 * Describe the recognition engine this browser provides.
 *
 * This matters for an app that promises nothing leaves the device: Chrome's
 * default SpeechRecognition is a CLOUD service, so using it silently would
 * break that promise. Chrome 138+ can run recognition on-device via
 * `processLocally`, and exposes `available()` to ask. We use it when present
 * and report plainly which engine actually ran.
 */
export async function describeRecognitionEngine() {
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Ctor) {
    return {
      supported: false,
      engine: 'none',
      onDevice: false,
      reason: 'This browser has no built-in speech recognition.',
    };
  }

  const supportsProcessLocally = 'processLocally' in Ctor.prototype
    || 'processLocally' in (new Ctor());

  let available = null;
  if (typeof Ctor.available === 'function') {
    try {
      available = await Ctor.available({
        langs: ['en-US'],
        processLocally: supportsProcessLocally,
      });
    } catch {
      available = null;
    }
  }

  if (supportsProcessLocally && available === 'available') {
    return {
      supported: true,
      engine: 'device',
      onDevice: true,
      reason: null,
    };
  }

  if (supportsProcessLocally && (available === 'downloadable' || available === 'downloading')) {
    return {
      supported: true,
      engine: 'device-pending',
      onDevice: false,
      canDownload: available !== 'downloading',
      reason: 'On-device recognition is supported but its language pack is not installed yet.',
    };
  }

  return {
    supported: true,
    engine: 'browser-service',
    onDevice: false,
    reason: 'This browser\'s recogniser is a service that may send audio off the device. The bench says so rather than pretending otherwise; use manual scoring if that matters to you.',
  };
}

/**
 * One-shot recognition session.
 *
 * Resolves with a structured result — never rejects — because "the browser gave
 * us nothing" is an ordinary outcome the bench must score as a miss, not crash.
 *
 * @returns {{controller: {stop: Function}, result: Promise<Object>}}
 */
export function runRecognition({
  lang = 'en-US',
  interim = true,
  timeoutMs = 9000,
  stopSignal = null,
  preferOnDevice = true,
} = {}) {
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  const startedAt = performance.now();

  const base = {
    supported: Boolean(Ctor),
    finals: [],
    interims: [],
    transcripts: [],
    firstResultAt: null,
    stopAt: null,
    elapsedMs: null,
    error: Ctor ? null : 'unsupported',
    endedNaturally: false,
    onDevice: false,
  };

  if (!Ctor) {
    return { controller: { stop() {} }, result: Promise.resolve({ ...base }) };
  }

  let recognition;
  try {
    recognition = new Ctor();
  } catch (err) {
    return {
      controller: { stop() {} },
      result: Promise.resolve({ ...base, error: 'init-failed', message: String(err && err.message ? err.message : err) }),
    };
  }

  recognition.lang = lang;
  recognition.continuous = false;
  recognition.interimResults = interim;
  recognition.maxAlternatives = 3;

  // Ask for the on-device engine where the browser supports it, so audio is
  // not silently shipped to a cloud recogniser. Where it is unsupported this
  // line does nothing and `engineUsed` records the truth.
  let usedOnDevice = false;
  if (preferOnDevice && 'processLocally' in recognition) {
    try {
      recognition.processLocally = true;
      usedOnDevice = true;
    } catch {
      usedOnDevice = false;
    }
  }

  const state = { ...base, onDevice: usedOnDevice };
  let settled = false;
  let timeoutHandle = null;

  const result = new Promise((resolve) => {
    const settle = () => {
      if (settled) return;
      settled = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      state.elapsedMs = performance.now() - startedAt;
      resolve({ ...state, transcripts: dedupe([...state.finals, ...state.interims]) });
    };

    timeoutHandle = setTimeout(() => {
      if (settled) return;
      state.error = state.error || 'timeout';
      try { recognition.stop(); } catch { /* already stopped */ }
      // Give the engine a moment to flush a final result, then settle anyway.
      setTimeout(settle, 400);
    }, timeoutMs);

    recognition.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const text = (res[0]?.transcript || '').trim();
        if (!text) continue;
        if (state.firstResultAt == null) state.firstResultAt = performance.now() - startedAt;
        if (res.isFinal) state.finals.push(text);
        else state.interims.push(text);
      }
    };

    recognition.onerror = (event) => {
      const code = event && event.error ? event.error : 'unknown';
      // 'no-speech' and 'aborted' are ordinary: a silent attempt is a miss.
      state.error = code;
      if (code === 'not-allowed' || code === 'service-not-allowed') state.permissionDenied = true;
    };

    recognition.onend = () => {
      state.endedNaturally = true;
      state.stopAt = performance.now() - startedAt;
      settle();
    };

    try {
      recognition.start();
    } catch (err) {
      state.error = 'start-failed';
      state.message = String(err && err.message ? err.message : err);
      settle();
    }
  });

  const controller = {
    stop() {
      try { recognition.stop(); } catch { /* already stopped */ }
      try { recognition.abort(); } catch { /* already aborted */ }
    },
    abort() {
      try { recognition.abort(); } catch { /* already aborted */ }
    },
  };

  if (stopSignal && typeof stopSignal.then === 'function') {
    stopSignal.then(() => controller.stop()).catch(() => {});
  }

  return { controller, result };
}

function dedupe(values) {
  const seen = new Set();
  const out = [];
  for (const v of values) {
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Errors
 * ------------------------------------------------------------------ */

export function micError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.friendly = message;
  return err;
}

function micErrorFromDom(err) {
  const name = err && err.name ? err.name : 'unknown';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return micError('denied', 'Microphone permission was refused. Every manual path is still open.');
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return micError('no-device', 'No microphone was found on this machine.');
    case 'NotReadableError':
    case 'TrackStartError':
      return micError('busy', 'The microphone is in use by another app and cannot be opened.');
    case 'AbortError':
      return micError('aborted', 'The microphone request was interrupted.');
    default:
      return micError('failed', `The microphone could not be opened (${name}).`);
  }
}

/** One engine for the whole app. */
export const mic = new MicEngine();
