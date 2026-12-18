/**
 * Tests for the scoring core. Run with:  node tests/scoring.test.mjs
 */
import assert from 'node:assert/strict';
import {
  normaliseText, tokenise, numeralsToDigits, alignWords, wordErrorRate,
  classifyWakeAttempt, summariseFloor, summariseSpeech, detectOnset,
  dbfsFromRms, mean, percentile, headroomVerdict, formatWer,
  wilsonInterval, evidenceLevel, latencyStats, nextActions,
} from '../js/scoring.js';

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    failures.push({ name, err });
  }
}

/* ---------------- normalisation ---------------- */

test('normaliseText lowercases and strips punctuation', () => {
  assert.equal(normaliseText('Jarvis, set a timer!'), 'jarvis set a timer');
});

test('normaliseText straightens curly apostrophes and quotes', () => {
  assert.equal(normaliseText('It\u2019s \u201Cdone\u201D'), "it's done");
});

test('normaliseText keeps contractions but drops stray apostrophes', () => {
  assert.equal(normaliseText("' Jarvis '"), 'jarvis');
});

test('normaliseText collapses whitespace', () => {
  assert.equal(normaliseText('  a \n\n b  '), 'a b');
});

test('numeralsToDigits folds twenty to 20', () => {
  assert.deepEqual(numeralsToDigits(['twenty', 'minutes']), ['20', 'minutes']);
});

test('numeralsToDigits folds eighty-two', () => {
  assert.deepEqual(numeralsToDigits(['eighty', 'two']), ['82']);
});

test('numeralsToDigits folds three hundred fifty', () => {
  assert.deepEqual(numeralsToDigits(['three', 'hundred', 'fifty']), ['350']);
});

test('numeralsToDigits leaves "oh" sequences alone', () => {
  assert.deepEqual(numeralsToDigits(['oh', 'five']), ['oh', 'five']);
});

/* ---------------- alignment ---------------- */

test('identical strings give zero errors', () => {
  const r = wordErrorRate('Jarvis set a timer', 'jarvis set a timer');
  assert.equal(r.distance, 0);
  assert.equal(r.wer, 0);
});

test('one substitution out of four words is 25%', () => {
  const r = wordErrorRate('set a timer please', 'set a timer now');
  assert.equal(r.s, 1);
  assert.equal(r.wer, 0.25);
});

test('one deletion out of four words is 25%', () => {
  const r = wordErrorRate('jarvis set a timer', 'jarvis set timer');
  assert.equal(r.d, 1);
  assert.equal(r.wer, 0.25);
});

test('one insertion counts toward WER but speech can exceed 100%', () => {
  const r = wordErrorRate('jarvis', 'jarvis jarvis jarvis');
  assert.equal(r.i, 2);
  assert.ok(r.wer > 1);
});

test('alignment ops reconstruct the target', () => {
  const a = tokenise('jarvis set a timer for twenty minutes');
  const b = tokenise('jarvis set timer for 20 minutes');
  const { ops } = alignWords(a, b);
  const rebuilt = ops.map((o) => (o.target === null ? '' : o.target)).filter(Boolean);
  assert.deepEqual(rebuilt, a);
});

test('empty hypothesis scores everything as deletions', () => {
  const r = wordErrorRate('jarvis wake up', '');
  assert.equal(r.d, 3);
  assert.equal(r.wer, 1);
});

test('empty target does not divide by zero', () => {
  const r = wordErrorRate('', 'jarvis');
  assert.ok(Number.isFinite(r.wer));
});

test('number words match digits', () => {
  const r = wordErrorRate('set a timer for twenty minutes', 'set a timer for 20 minutes');
  assert.equal(r.wer, 0);
});

/* ---------------- wake verdicts ---------------- */

test('exact wake phrase is a match', () => {
  assert.equal(classifyWakeAttempt('Hey Jarvis', 'hey jarvis').verdict, 'match');
});

test('wake phrase inside a longer transcript is a match', () => {
  assert.equal(classifyWakeAttempt('Hey Jarvis', 'um hey jarvis').verdict, 'match');
});

test('bare "jarvis" for "hey jarvis" is near', () => {
  assert.equal(classifyWakeAttempt('Hey Jarvis', 'jarvis').verdict, 'near');
});

test('partial phrase "jarvis" for "jarvis wake up" is near', () => {
  assert.equal(classifyWakeAttempt('Jarvis, wake up', 'jarvis').verdict, 'near');
});

test('unrelated speech is a miss', () => {
  assert.equal(classifyWakeAttempt('Okay Jarvis', 'the weather is nice today').verdict, 'miss');
});

test('empty transcript is a miss', () => {
  assert.equal(classifyWakeAttempt('Jarvis', '').verdict, 'miss');
});

test('best transcript wins across multiple results', () => {
  const r = classifyWakeAttempt('Jarvis', ['uh', 'jarvis']);
  assert.equal(r.verdict, 'match');
  assert.equal(r.transcript, 'jarvis');
});

/* ---------------- levels ---------------- */

test('dbfs of full scale sine-ish rms is 0', () => {
  assert.equal(dbfsFromRms(1), 0);
});

test('rms 0.5 is about -6 dBFS', () => {
  assert.ok(Math.abs(dbfsFromRms(0.5) - -6.0206) < 0.01);
});

test('silence clamps to -120 dBFS', () => {
  assert.equal(dbfsFromRms(0), -120);
  assert.equal(dbfsFromRms(-1), -120);
});

test('summariseFloor reports average and peak honestly', () => {
  const s = summariseFloor([-70, -68, -66, -64]);
  assert.equal(s.average, -67);
  assert.equal(s.peak, -64);
  assert.equal(s.frames, 4);
});

test('summariseSpeech measures the loud frames, not the loudest one', () => {
  const frames = [-75, -75, -75, -30, -32, -31];
  const s = summariseSpeech(frames);
  assert.ok(Math.abs(s.level - -31) < 0.001, `expected about -31, got ${s.level}`);
  assert.equal(s.peak, -30);
  assert.equal(s.activeRatio, 0.5);
});

test('summariseSpeech returns null when everything is quiet', () => {
  assert.equal(summariseSpeech([]), null);
});

test('detectOnset finds a decaying clap as a rising edge', () => {
  // Real claps decay: loud, then quieter. A sustained-level detector would miss this.
  const frames = [-80, -79, -78, -40, -55, -62];
  const onset = detectOnset(frames, { floorDb: -79, hopMs: 5 });
  assert.ok(onset);
  assert.equal(onset.index, 3);
  assert.equal(onset.offsetMs, 15);
  assert.ok(onset.riseDb >= 30);
});

test('detectOnset ignores a slow swell that never snaps', () => {
  // Traffic rumble rising 3 dB per hop clears the floor but is not a clap.
  const frames = [-80, -77, -74, -71, -68, -65, -62, -59];
  assert.equal(detectOnset(frames, { floorDb: -80, overFloorDb: 12, minRiseDb: 8 }), null);
});

test('detectOnset returns null when nothing clears the floor', () => {
  assert.equal(detectOnset([-80, -79, -78], { floorDb: -79 }), null);
});

test('mean and percentile behave', () => {
  assert.equal(mean([1, 2, 3]), 2);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.1), 1);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5), 5);
});

test('headroom verdicts map to plain language', () => {
  assert.equal(headroomVerdict(40).label, 'EXCELLENT');
  assert.equal(headroomVerdict(30).label, 'GOOD');
  assert.equal(headroomVerdict(20).label, 'MARGINAL');
  assert.equal(headroomVerdict(10).label, 'POOR');
  assert.equal(headroomVerdict(2).label, 'UNUSABLE');
  assert.equal(headroomVerdict(NaN).label, 'UNKNOWN');
});

test('formatWer is one decimal and never hides a bad score', () => {
  assert.equal(formatWer(0), '0.0%');
  assert.equal(formatWer(1.234), '123.4%');
  assert.equal(formatWer(NaN), '—');
});

/* ---------------- confidence ---------------- */

test('wilsonInterval brackets the raw rate', () => {
  const ci = wilsonInterval(9, 10);
  assert.ok(ci.low < 0.9 && ci.high > 0.9, `expected 0.9 inside [${ci.low}, ${ci.high}]`);
  assert.equal(ci.n, 10);
});

test('wilsonInterval on small samples admits real uncertainty', () => {
  const ci = wilsonInterval(4, 5);
  // 80% raw, but the lower bound must be far below it: this is the point.
  assert.ok(ci.low < 0.4, `expected a low bound well under 40%, got ${ci.low}`);
});

test('wilsonInterval handles zero totals without dividing by zero', () => {
  const ci = wilsonInterval(0, 0);
  assert.equal(ci.rate, null);
});

test('wilsonInterval on all-success is still not certain', () => {
  const ci = wilsonInterval(5, 5);
  assert.ok(ci.low > 0.5 && ci.low < 1, `expected a lower bound below 1, got ${ci.low}`);
});

test('evidenceLevel is blunt about thin data', () => {
  assert.equal(evidenceLevel(0).level, 'none');
  assert.equal(evidenceLevel(3).level, 'thin');
  assert.equal(evidenceLevel(10).level, 'fair');
  assert.equal(evidenceLevel(20).level, 'good');
  assert.equal(evidenceLevel(60).level, 'strong');
});

test('latencyStats uses the median and gives a spread', () => {
  const s = latencyStats([100, 120, 4000, 110, 130]);
  assert.equal(s.n, 5);
  assert.equal(s.median, 120);
  assert.equal(s.max, 4000);
});

test('latencyStats ignores junk samples', () => {
  assert.equal(latencyStats([NaN, -5, undefined]), null);
});

test('nextActions prioritises the missing floor', () => {
  const actions = nextActions({});
  assert.ok(actions.length > 0);
  assert.match(actions[0].text, /noise floor/i);
});

test('nextActions stops asking once the floor and speech exist', () => {
  const actions = nextActions({ hasFloor: true, hasSpeech: true, hasLatency: true, wakeAttempts: 50, phrasesTried: 4, passagesTried: 9, voicesRated: 5 });
  assert.equal(actions.length, 0);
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
console.log(`\nAll ${passed} scoring tests passed.\n`);
