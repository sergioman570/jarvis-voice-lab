/**
 * Tests for the persistence layer against a fake localStorage.
 * Run with:  node tests/store.test.mjs
 */
import assert from 'node:assert/strict';

/* Minimal localStorage stand-in, including a quota mode. */
class FakeStorage {
  constructor() { this.map = new Map(); this.full = false; }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) {
    if (this.full) {
      const err = new Error('quota');
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(k, String(v));
  }
  removeItem(k) { this.map.delete(k); }
  clear() { this.map.clear(); }
}

const storage = new FakeStorage();
globalThis.window = {
  localStorage: storage,
  isSecureContext: true,
  location: { hostname: 'localhost' },
};

const store = await import('../js/store.js');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push({ name, err }); }
}

test('storage is reported available', () => {
  assert.equal(store.storageAvailable, true);
});

test('read returns the fallback for a missing key', () => {
  assert.deepEqual(store.read('nothing', []), []);
});

test('read survives corrupt JSON', () => {
  storage.setItem('jvl.v1.broken', '{not json');
  assert.equal(store.read('broken', 'fallback'), 'fallback');
});

test('write and read round trip', () => {
  store.write('probe', { a: 1 });
  assert.deepEqual(store.read('probe', null), { a: 1 });
});

test('write reports quota failure instead of throwing', () => {
  storage.full = true;
  const r = store.write('probe2', { a: 1 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'quota-exceeded');
  storage.full = false;
});

test('wakeState drops junk attempts but keeps valid ones', () => {
  storage.setItem('jvl.v1.wake', JSON.stringify({
    attempts: [
      { id: 'a', phrase: 'Jarvis', verdict: 'match', mode: 'auto' },
      { id: 'b', phrase: 'Jarvis', verdict: 'nonsense', mode: 'auto' },
      { id: 'c', phrase: 'Jarvis', verdict: 'miss', mode: 'voice' },
      null,
      { id: 'd', phrase: 'Hey Jarvis', verdict: 'near', mode: 'manual' },
    ],
    condition: 'tv',
    mode: 'auto',
    onDevice: true,
    phrase: { id: 'jarvis', text: 'Jarvis', custom: false },
  }));
  const s = store.wakeState.load();
  assert.equal(s.attempts.length, 2);
  assert.equal(s.attempts[0].id, 'a');
  assert.equal(s.attempts[1].id, 'd');
  assert.equal(s.condition, 'tv');
  assert.equal(s.onDevice, true);
  assert.deepEqual(s.phrase, { id: 'jarvis', text: 'Jarvis', custom: false });
});

test('wakeState falls back on an unknown condition and mode', () => {
  storage.setItem('jvl.v1.wake', JSON.stringify({ attempts: [], condition: 'loud', mode: 'magic' }));
  const s = store.wakeState.load();
  assert.equal(s.condition, 'normal');
  assert.equal(s.mode, null);
  assert.equal(s.onDevice, false);
});

test('measureState nulls junk numbers instead of storing NaN', () => {
  storage.setItem('jvl.v1.measure', JSON.stringify({
    floor: 'sixty', speech: -20, latencyMs: 140, latencySamples: [120, 'x', 140],
  }));
  const s = store.measureState.load();
  assert.equal(s.floor, null);
  assert.equal(s.speech, -20);
  assert.equal(s.latencyMs, 140);
  assert.deepEqual(s.latencySamples, [120, 140]);
});

test('dictationState keeps only numeric WERs', () => {
  storage.setItem('jvl.v1.dictation', JSON.stringify({
    best: {
      'a': { wer: 0.1, mode: 'auto', at: '2026-01-01T00:00:00.000Z' },
      'b': { wer: 'low', mode: 'auto' },
      'c': { wer: -1, mode: 'manual' },
    },
    results: [
      { passageId: 'a', wer: 0.1 },
      { passageId: 'b', wer: 'x' },
    ],
  }));
  const s = store.dictationState.load();
  assert.deepEqual(Object.keys(s.best).sort(), ['a']);
  assert.equal(s.best.a.wer, 0.1);
  assert.equal(s.results.length, 1);
});

test('voiceState clamps rate and pitch and drops out-of-range stars', () => {
  storage.setItem('jvl.v1.voice', JSON.stringify({
    rate: 99, pitch: -3,
    ratings: { A: { l1: 5, l2: 9, l3: 'x', l4: 0 } },
    favourite: 'A',
    failed: { B: { at: '2026-01-01T00:00:00.000Z', reason: 'silent' } },
  }));
  const s = store.voiceState.load();
  assert.equal(s.rate, 2);
  assert.equal(s.pitch, 0);
  assert.deepEqual(s.ratings.A, { l1: 5 });
  assert.equal(s.favourite, 'A');
  assert.equal(s.failed.B.reason, 'silent');
});

test('clearAll wipes this app only', () => {
  storage.setItem('someone.else', 'keep me');
  store.write('probe', { a: 1 });
  store.clearAll();
  assert.equal(storage.getItem('someone.else'), 'keep me');
  assert.equal(storage.getItem('jvl.v1.probe'), null);
  assert.equal(storage.getItem('jvl.v1.wake'), null);
});

if (failures.length) {
  console.error(`\n${failures.length} FAILED, ${passed} passed\n`);
  for (const { name, err } of failures) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
  process.exit(1);
}
console.log(`\nAll ${passed} store tests passed.\n`);
