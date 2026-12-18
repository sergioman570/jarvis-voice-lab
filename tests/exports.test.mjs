/**
 * Tests for the three export payloads. Run with:  node tests/exports.test.mjs
 */
import assert from 'node:assert/strict';
import { buildMeasurements, buildFixtures, buildVoicePicks } from '../js/exports.js';
import { PASSAGES, TTS_LINES } from '../js/content.js';

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push({ name, err }); }
}

const measure = {
  deviceLabel: 'MacBook Pro Microphone', floor: -64.2, floorPeak: -58, floorAt: '2026-12-18T03:00:00.000Z',
  speech: -21.5, speechPeak: -12.3, speechAt: '2026-12-18T03:01:00.000Z',
  latencyMs: 142.5, latencySamples: [138, 141, 148], latencyAt: '2026-12-18T03:02:00.000Z',
};
const trackInfo = { settings: { sampleRate: 48000, channelCount: 1 } };
const caps = { mic: { available: true }, hasAudioContext: true };

const wake = { attempts: [
  { id: 'a1', phrase: 'Hey Jarvis', customPhrase: false, attemptNumber: 1, condition: 'normal', mode: 'auto',
    verdict: 'match', recognised: 'hey jarvis', similarity: 1, latencyMs: 131, transcripts: ['hey jarvis'],
    durationMs: 1600, onDevice: true, clipId: 'c1', clipPersisted: true,
    deviceLabel: 'MacBook Pro Microphone', at: '2026-12-18T03:03:00.000Z' },
  { id: 'a2', phrase: 'Jarvis', customPhrase: false, attemptNumber: 1, condition: 'tv', mode: 'manual',
    verdict: 'miss', recognised: null, similarity: null, latencyMs: null, transcripts: [],
    durationMs: 1200, onDevice: null, clipId: null, clipPersisted: false,
    deviceLabel: 'MacBook Pro Microphone', at: '2026-12-18T03:04:00.000Z' },
], condition: 'normal', mode: 'auto' };

const dict = { best: { 'plain-01': { wer: 0.045, mode: 'auto', at: '2026-12-18T03:05:00.000Z', deviceLabel: 'MacBook Pro Microphone' } }, results: [
  { id: 'd1', passageId: 'plain-01', mode: 'auto', target: 'The machine is on the desk.', recognised: 'the machine is on the desk', wer: 0.045, refWords: 6, hypWords: 6, subs: 0, dels: 0, ins: 0, deviceLabel: 'MacBook Pro Microphone', at: '2026-12-18T03:05:00.000Z' },
] };

const voice = {
  ratings: { Samantha: { greeting: 5, status: 4 }, Daniel: { greeting: 3 } }, notes: {},
  failed: { BadVoice: { at: '2026-12-18T03:06:00.000Z', reason: 'No audio started within 1.8 s' } },
  favourite: 'Samantha', rate: 1, pitch: 1,
};

/* ---------------- measurements ---------------- */

test('measurements carry the required _about', () => {
  const r = buildMeasurements(measure, { deviceLabel: measure.deviceLabel, trackInfo }, caps);
  assert.equal(r.ok, true);
  assert.equal(r.filename, 'jarvis-voice-lab-measurements.json');
  assert.match(r.payload._about, /Builds 52 \/ 61 \/ 65/);
});

test('measurements label levels as dBFS and not dB SPL', () => {
  const p = buildMeasurements(measure, { deviceLabel: measure.deviceLabel, trackInfo }, caps).payload;
  assert.equal(p.units.level, 'dBFS');
  assert.match(p.units.levelNote, /NOT dB SPL/);
});

test('measurements compute headroom from speech minus floor', () => {
  const p = buildMeasurements(measure, { deviceLabel: measure.deviceLabel, trackInfo }, caps).payload;
  assert.equal(p.headroomDb, 42.7);
  assert.equal(p.noiseFloor.averageDbfs, -64.2);
  assert.equal(p.speechLevel.averageDbfs, -21.5);
});

test('latency is marked as an estimate with its method', () => {
  const p = buildMeasurements(measure, { deviceLabel: measure.deviceLabel, trackInfo }, caps).payload;
  assert.equal(p.latencyEstimate.isEstimate, true);
  assert.match(p.latencyEstimate.method, /[Ee]stimate/);
  assert.equal(p.latencyEstimate.milliseconds, 142.5);
});

test('measurements refuse to export with no data', () => {
  const r = buildMeasurements({}, {}, {});
  assert.equal(r.ok, false);
  assert.match(r.reason, /nothing|no measurements/i);
});

test('measurements fall back to the mic label when the measurement has none', () => {
  const r = buildMeasurements({ ...measure, deviceLabel: null }, { deviceLabel: 'USB Mic', trackInfo: null }, caps);
  assert.equal(r.ok, true);
  assert.equal(r.payload.device.label, 'USB Mic');
});

test('measurements say unlabelled when neither source has a label', () => {
  const r = buildMeasurements({ ...measure, deviceLabel: null }, { deviceLabel: null, trackInfo: null }, caps);
  assert.equal(r.ok, true);
  assert.equal(r.payload.device.label, 'Unlabelled input device');
});

/* ---------------- fixtures ---------------- */

test('fixtures carry both benches and the counts', () => {
  const r = buildFixtures(wake, dict, PASSAGES, 'MacBook Pro Microphone');
  assert.equal(r.ok, true);
  assert.equal(r.filename, 'jarvis-voice-lab-fixtures.json');
  assert.equal(r.payload.counts.wake, 2);
  assert.equal(r.payload.counts.dictation, 1);
  assert.equal(r.payload.counts.total, 3);
});

test('a wake record carries bench, target, recognised, mode and device', () => {
  const w = buildFixtures(wake, dict, PASSAGES, 'MacBook Pro Microphone').payload.wake;
  assert.equal(w.length, 2);
  const rec = w[0];
  assert.equal(rec.bench, 'wake');
  assert.equal(rec.target, 'Hey Jarvis');
  assert.equal(rec.recognised, 'hey jarvis');
  assert.equal(rec.mode, 'auto');
  assert.equal(rec.result, 'match');
  assert.equal(rec.deviceLabel, 'MacBook Pro Microphone');
  assert.equal(rec.latencyMs, 131);
  assert.equal(rec.latencyKind, 'estimated');
});

test('a manual wake record has null latency and latencyKind manual', () => {
  const w = buildFixtures(wake, dict, PASSAGES, 'MacBook Pro Microphone').payload.wake;
  assert.equal(w[1].mode, 'manual');
  assert.equal(w[1].latencyMs, null);
  assert.equal(w[1].latencyKind, 'manual');
  assert.equal(w[1].result, 'miss');
});

test('a dictation record carries the pair, the score and the mode', () => {
  const d = buildFixtures(wake, dict, PASSAGES, 'MacBook Pro Microphone').payload.dictation;
  assert.equal(d.length, 1);
  assert.equal(d[0].bench, 'dictation');
  assert.equal(d[0].mode, 'auto');
  assert.equal(d[0].wer, 0.045);
  assert.equal(d[0].werPercent, 4.5);
  assert.equal(d[0].target, 'The machine is on the desk.');
  assert.ok(d[0].passageTitle);
  assert.equal(d[0].deviceLabel, 'MacBook Pro Microphone');
});

test('fixtures refuse to export with nothing scored', () => {
  const r = buildFixtures({ attempts: [] }, { results: [] }, PASSAGES, null);
  assert.equal(r.ok, false);
});

/* ---------------- voice picks ---------------- */

test('voice picks carry ratings, average and favourite', () => {
  const r = buildVoicePicks(voice, TTS_LINES);
  assert.equal(r.ok, true);
  assert.equal(r.filename, 'jarvis-voice-lab-voice-picks.json');
  assert.equal(r.payload.favourite, 'Samantha');
  assert.equal(r.payload.voices.length, 2);
  const sam = r.payload.voices.find((v) => v.voice === 'Samantha');
  assert.equal(sam.favourite, true);
  assert.equal(sam.averageStars, 4.5);
  assert.equal(sam.ratings.length, 2);
});

test('voice picks record failed voices rather than dropping them', () => {
  const p = buildVoicePicks(voice, TTS_LINES).payload;
  assert.equal(p.failedVoices.length, 1);
  assert.equal(p.failedVoices[0].voice, 'BadVoice');
});

test('voice picks refuse with no ratings and no favourite', () => {
  const r = buildVoicePicks({ ratings: {}, failed: {}, favourite: null }, TTS_LINES);
  assert.equal(r.ok, false);
});

test('every payload survives a JSON round trip', () => {
  const m = buildMeasurements(measure, { deviceLabel: measure.deviceLabel, trackInfo }, caps).payload;
  const f = buildFixtures(wake, dict, PASSAGES, 'MacBook Pro Microphone').payload;
  const v = buildVoicePicks(voice, TTS_LINES).payload;
  for (const p of [m, f, v]) {
    const round = JSON.parse(JSON.stringify(p));
    assert.deepEqual(round, p);
  }
});

if (failures.length) {
  console.error(`\n${failures.length} FAILED, ${passed} passed\n`);
  for (const { name, err } of failures) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
  process.exit(1);
}
console.log(`\nAll ${passed} export tests passed.\n`);
