/**
 * Tests for the insights engine. Run with:  node tests/insights.test.mjs
 */
import assert from 'node:assert/strict';
import {
  rankWakePhrases, assessMicrophone, rankPassages, shortlistVoices, readiness,
} from '../js/insights.js';

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push({ name, err }); }
}

function attempt(phrase, verdict, { condition = 'normal', latencyMs = 100, mode = 'auto' } = {}) {
  return {
    id: `${phrase}-${Math.random()}`,
    phrase,
    verdict,
    condition,
    mode,
    latencyMs,
    customPhrase: false,
    attemptNumber: 1,
  };
}

/* ---------------- wake ranking ---------------- */

test('no attempts means no recommendation', () => {
  const r = rankWakePhrases([]);
  assert.equal(r.available, false);
});

test('a phrase with one lucky hit cannot outrank a well-tested phrase', () => {
  const attempts = [
    // "Jarvis": 1 attempt, 1 hit — raw 100%.
    attempt('Jarvis', 'match'),
    // "Hey Jarvis": 40 attempts, 30 hits — raw 75%, but defensible.
    ...Array.from({ length: 30 }, () => attempt('Hey Jarvis', 'match')),
    ...Array.from({ length: 10 }, () => attempt('Hey Jarvis', 'miss')),
  ];
  const r = rankWakePhrases(attempts);
  assert.equal(r.best.phrase, 'Hey Jarvis', 'the well-evidenced phrase must win');
});

test('ranking reports a confidence floor below the raw rate', () => {
  const attempts = [
    ...Array.from({ length: 4 }, () => attempt('Jarvis', 'match')),
    attempt('Jarvis', 'miss'),
  ];
  const r = rankWakePhrases(attempts);
  const p = r.phrases[0];
  assert.equal(p.rate, 0.8);
  assert.ok(p.lowerBound < 0.8, `expected a floor under 0.8, got ${p.lowerBound}`);
});

test('thin evidence yields an insufficient recommendation', () => {
  const attempts = [attempt('Jarvis', 'match'), attempt('Jarvis', 'miss')];
  const r = rankWakePhrases(attempts);
  assert.equal(r.recommendation.level, 'insufficient');
});

test('enough evidence yields a confident recommendation', () => {
  const attempts = [
    ...Array.from({ length: 18 }, () => attempt('Hey Jarvis', 'match')),
    ...Array.from({ length: 4 }, () => attempt('Hey Jarvis', 'miss')),
    ...Array.from({ length: 8 }, () => attempt('Jarvis', 'match')),
    ...Array.from({ length: 12 }, () => attempt('Jarvis', 'miss')),
  ];
  const r = rankWakePhrases(attempts);
  assert.equal(r.recommendation.level, 'confident');
  assert.equal(r.best.phrase, 'Hey Jarvis');
});

test('condition breakdown separates TV from quiet', () => {
  const attempts = [
    ...Array.from({ length: 6 }, () => attempt('Jarvis', 'match', { condition: 'normal' })),
    ...Array.from({ length: 6 }, () => attempt('Jarvis', 'miss', { condition: 'tv' })),
  ];
  const r = rankWakePhrases(attempts);
  const p = r.phrases[0];
  const normal = p.conditions.find((c) => c.condition === 'normal');
  const tv = p.conditions.find((c) => c.condition === 'tv');
  assert.equal(normal.rate, 1);
  assert.equal(tv.rate, 0);
  assert.ok(r.recommendation.advice.some((a) => /TV in the background/.test(a)));
});

test('latency advice appears only with enough samples', () => {
  const attempts = Array.from({ length: 6 }, (_, i) => attempt('Jarvis', 'match', { latencyMs: 100 + i * 10 }));
  const r = rankWakePhrases(attempts);
  assert.ok(r.recommendation.advice.some((a) => /median/.test(a)));
});

test('all-manual attempts are called out as judgement, not measurement', () => {
  const attempts = Array.from({ length: 6 }, () => attempt('Jarvis', 'match', { mode: 'manual' }));
  const r = rankWakePhrases(attempts);
  assert.ok(r.recommendation.advice.some((a) => /scored manually/.test(a)));
});

/* ---------------- mic assessment ---------------- */

test('assessMicrophone refuses without both numbers', () => {
  assert.equal(assessMicrophone({ floor: -70 }).available, false);
  assert.equal(assessMicrophone({ speech: -20 }).available, false);
});

test('assessMicrophone names the band honestly', () => {
  const r = assessMicrophone({ floor: -70, speech: -20, speechPeak: -12 });
  assert.equal(r.available, true);
  assert.equal(r.headroom, 50);
  assert.equal(r.band, 'excellent');
});

test('a noisy room produces fix suggestions', () => {
  const r = assessMicrophone({ floor: -40, speech: -22, speechPeak: -15 });
  assert.equal(r.headroom, 18);
  assert.equal(r.band, 'marginal');
  assert.ok(r.fixes.length >= 2);
  assert.ok(r.fixes.some((f) => /noise source/i.test(f.action)));
});

test('near-clipping speech is flagged', () => {
  const r = assessMicrophone({ floor: -70, speech: -3, speechPeak: -1 });
  assert.ok(r.fixes.some((f) => /gain|clipping/i.test(f.action + f.why)));
});

test('a slow clap estimate blames buffering, not the model', () => {
  const r = assessMicrophone({ floor: -70, speech: -20, latencyMs: 400 });
  assert.ok(r.fixes.some((f) => /buffering/i.test(f.action)));
});

/* ---------------- passage ranking ---------------- */

test('no results means no ranking', () => {
  assert.equal(rankPassages([], []).available, false);
});

test('the hardest passage is the one with the highest mean WER', () => {
  const passages = [{ id: 'a', title: 'Easy', kind: 'Plain' }, { id: 'b', title: 'Hard', kind: 'Vocab' }];
  const results = [
    { passageId: 'a', wer: 0.05, mode: 'auto' },
    { passageId: 'b', wer: 0.64, mode: 'auto' },
  ];
  const r = rankPassages(results, passages);
  assert.equal(r.hardest.id, 'b');
  assert.equal(r.easiest.id, 'a');
});

test('an all-manual ranking says so plainly', () => {
  const results = [{ passageId: 'a', wer: 0.2, mode: 'manual' }];
  const r = rankPassages(results, [{ id: 'a', title: 'A', kind: 'Plain' }]);
  assert.equal(r.manualOnly, true);
  assert.match(r.summary, /scored manually/);
});

/* ---------------- voice shortlist ---------------- */

test('no ratings means no shortlist', () => {
  assert.equal(shortlistVoices({ ratings: {} }, 5).available, false);
});

test('a voice rated once does not make the shortlist', () => {
  const r = shortlistVoices({ ratings: { A: { l1: 5 } }, favourite: null }, 5);
  assert.equal(r.shortlist.length, 0, 'one rating is not a preference');
});

test('a consistently well-rated voice is shortlisted', () => {
  const r = shortlistVoices({
    ratings: { A: { l1: 5, l2: 4, l3: 5 }, B: { l1: 2, l2: 1, l3: 2 } },
    favourite: 'A',
  }, 3);
  assert.equal(r.shortlist.length, 1);
  assert.equal(r.shortlist[0].voice, 'A');
  assert.equal(r.leader.voice, 'A');
});

test('coverage breaks ties at equal average', () => {
  const r = shortlistVoices({
    ratings: { A: { l1: 4 }, B: { l1: 4, l2: 4, l3: 4 } },
    favourite: null,
  }, 3);
  assert.equal(r.leader.voice, 'B');
});

/* ---------------- readiness ---------------- */

test('readiness starts near zero', () => {
  const r = readiness({ wakeCount: 0, phrasesWithEvidence: 0, measure: {}, passagesScored: 0, voicesRated: 0, hasLatency: false });
  assert.equal(r.score, 0);
  assert.equal(r.label, 'EARLY');
  assert.ok(r.missing.length > 0);
});

test('readiness reaches complete when everything is present', () => {
  const r = readiness({
    wakeCount: 40,
    phrasesWithEvidence: 3,
    measure: { floor: -70, speech: -20 },
    passagesScored: 4,
    voicesRated: 3,
    hasLatency: true,
  });
  assert.equal(r.score, 100);
  assert.equal(r.label, 'COMPLETE');
});

test('readiness names the heaviest missing item', () => {
  const r = readiness({ wakeCount: 0, phrasesWithEvidence: 0, measure: {}, passagesScored: 0, voicesRated: 0, hasLatency: false });
  assert.match(r.summary, /heaviest is: noise floor/i);
});

/* ---------------- report ---------------- */

if (failures.length) {
  console.error(`\n${failures.length} FAILED, ${passed} passed\n`);
  for (const { name, err } of failures) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
  process.exit(1);
}
console.log(`\nAll ${passed} insight tests passed.\n`);
