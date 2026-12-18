/**
 * JARVIS VOICE LAB — scoring core.
 *
 * Deliberately dependency-free and DOM-free so it can be unit-tested with Node
 * (see tests/scoring.test.mjs). Every number this app reports as a "score"
 * comes out of this file, so nothing here may guess.
 */

/* ------------------------------------------------------------------ *
 * Text normalisation
 * ------------------------------------------------------------------ */

const PUNCT_MAP = {
  '\u2018': "'", '\u2019': "'", '\u201B': "'",
  '\u201C': '"', '\u201D': '"',
  '\u2013': '-', '\u2014': '-', '\u2212': '-',
  '\u00A0': ' ',
};

const ONES = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19,
};
const TENS = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90,
};
const HUNDRED = 'hundred';
const THOUSAND = 'thousand';
const NUMBER_WORDS = new Set([
  ...Object.keys(ONES), ...Object.keys(TENS), HUNDRED, THOUSAND, 'oh',
]);

/**
 * Lowercase, straighten typographic quotes, drop punctuation, collapse space.
 * Hyphens become spaces so "twenty-five" and "twenty five" agree.
 */
export function normaliseText(input) {
  if (input == null) return '';
  let s = String(input);
  for (const [from, to] of Object.entries(PUNCT_MAP)) {
    s = s.split(from).join(to);
  }
  s = s.toLowerCase();
  s = s.replace(/[\u2019']/g, "'");
  // Keep letters, digits, apostrophes; everything else is a separator.
  s = s.replace(/[^a-z0-9']+/g, ' ');
  s = s.replace(/'+/g, "'");
  s = s.replace(/(^|\s)'|'(\s|$)/g, '$1$2');
  return s.trim().replace(/\s+/g, ' ');
}

/** Tokenise already-normalised text (or normalise first if `raw` is true). */
export function tokenise(input, { raw = true } = {}) {
  const s = raw ? normaliseText(input) : String(input || '').trim();
  if (!s) return [];
  return s.split(/\s+/).filter(Boolean);
}

/**
 * Turn a run of English number words into digits, so that "twenty minutes" and
 * "20 minutes" are not scored against each other. Applied to BOTH sides of a
 * comparison, so it can only ever make scoring more forgiving — never wrong.
 * "nine oh five" is deliberately NOT converted (ambiguous without time context).
 */
export function numeralsToDigits(tokens) {
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    if (!NUMBER_WORDS.has(tokens[i])) {
      out.push(tokens[i]);
      i += 1;
      continue;
    }
    // Consume the longest run of number words we can.
    const start = i;
    while (i < tokens.length && NUMBER_WORDS.has(tokens[i])) i += 1;
    const run = tokens.slice(start, i);
    const parsed = parseNumberRun(run);
    if (parsed == null) {
      out.push(...run);
    } else {
      out.push(String(parsed));
    }
  }
  return out;
}

function parseNumberRun(run) {
  if (run.length === 0) return null;
  if (run.includes('oh') && run.length > 1) return null; // "nineteen oh five"
  let total = 0;
  let current = 0;
  let sawValue = false;
  for (const word of run) {
    if (word in ONES) {
      current += ONES[word];
      sawValue = true;
    } else if (word in TENS) {
      current += TENS[word];
      sawValue = true;
    } else if (word === HUNDRED) {
      current = (current || 1) * 100;
      sawValue = true;
    } else if (word === THOUSAND) {
      total += (current || 1) * 1000;
      current = 0;
      sawValue = true;
    } else {
      return null;
    }
  }
  if (!sawValue) return null;
  return total + current;
}

/**
 * Build the comparable token list for one side of a comparison.
 * opts.digits — fold number words to digits (default on).
 */
export function prepareTokens(input, opts = {}) {
  const { digits = true } = opts;
  let tokens = tokenise(input);
  if (digits) tokens = numeralsToDigits(tokens);
  return tokens;
}

/* ------------------------------------------------------------------ *
 * Alignment / word error rate
 * ------------------------------------------------------------------ */

const OP_MATCH = 'match';
const OP_SUB = 'sub';
const OP_DEL = 'del'; // word in the target that the recogniser missed
const OP_INS = 'ins'; // word the recogniser invented

/**
 * Levenshtein alignment of target -> hypothesis at word level.
 * Returns the op list plus substitution / deletion / insertion counts.
 *
 * @param {string[]} target
 * @param {string[]} hyp
 * @returns {{ops: Array, s: number, d: number, i: number, n: number, distance: number}}
 */
export function alignWords(target, hyp) {
  const a = target;
  const b = hyp;
  const n = a.length;
  const m = b.length;
  const rows = n + 1;
  const cols = m + 1;
  const dp = new Array(rows);
  for (let i = 0; i < rows; i += 1) {
    dp[i] = new Uint16Array(cols);
    dp[i][0] = i;
  }
  for (let j = 0; j < cols; j += 1) dp[0][j] = j;

  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const sub = dp[i - 1][j - 1] + cost;
      const del = dp[i - 1][j] + 1;
      const ins = dp[i][j - 1] + 1;
      let best = sub;
      if (del < best) best = del;
      if (ins < best) best = ins;
      dp[i][j] = best;
    }
  }

  // Backtrack.
  const ops = [];
  let i = n;
  let j = m;
  let s = 0;
  let d = 0;
  let ins = 0;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1] && dp[i][j] === dp[i - 1][j - 1]) {
      ops.push({ type: OP_MATCH, target: a[i - 1], hyp: b[j - 1], ti: i - 1, hi: j - 1 });
      i -= 1; j -= 1;
    } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
      ops.push({ type: OP_SUB, target: a[i - 1], hyp: b[j - 1], ti: i - 1, hi: j - 1 });
      s += 1; i -= 1; j -= 1;
    } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
      ops.push({ type: OP_DEL, target: a[i - 1], hyp: null, ti: i - 1, hi: null });
      d += 1; i -= 1;
    } else {
      ops.push({ type: OP_INS, target: null, hyp: b[j - 1], ti: null, hi: j - 1 });
      ins += 1; j -= 1;
    }
  }
  ops.reverse();

  return { ops, s, d, i: ins, n, distance: s + d + ins };
}

/**
 * Word error rate as a 0..1 fraction. `n` is the target word count.
 * WER = (S + D + I) / N. A perfect read is 0. Score can exceed 1 when the
 * recogniser invents a lot of words — that is real and reported as-is.
 */
export function wordErrorRate(target, hyp, opts = {}) {
  const a = prepareTokens(target, opts);
  const b = prepareTokens(hyp, opts);
  const alignment = alignWords(a, b);
  const denom = Math.max(1, a.length);
  return {
    ...alignment,
    wer: alignment.distance / denom,
    targetTokens: a,
    hypTokens: b,
    refWords: a.length,
    hypWords: b.length,
  };
}

/* ------------------------------------------------------------------ *
 * Wake-phrase verdicts
 * ------------------------------------------------------------------ */

const NEAR_THRESHOLD = 0.6;

function isContiguousSubsequence(needle, haystack) {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    let ok = true;
    for (let k = 0; k < needle.length; k += 1) {
      if (needle[k] !== haystack[start + k]) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

/**
 * Classify a wake-phrase attempt.
 *
 *  match — the phrase was heard (exact tokens, or the phrase inside a longer
 *          transcript such as "um jarvis").
 *  near  — part of the phrase was heard ("jarvis" for "hey jarvis"), or the
 *          transcript is close enough to be recognisably the same phrase.
 *  miss  — anything else, including an empty transcript.
 *
 * `similarity` is 1 - distance / max(len(target), len(hyp)); it is reported to
 * the user so a "near" verdict can be judged rather than trusted.
 */
export function classifyWakeAttempt(targetPhrase, transcripts, opts = {}) {
  const a = prepareTokens(targetPhrase, opts);
  const list = Array.isArray(transcripts) ? transcripts : [transcripts];
  // A recognition session can return several results; score the best one.
  let best = {
    verdict: 'miss',
    similarity: 0,
    targetTokens: a,
    hypTokens: [],
    transcript: '',
    alignment: alignWords(a, []),
  };

  for (const raw of list) {
    const b = prepareTokens(raw, opts);
    const alignment = alignWords(a, b);
    const denom = Math.max(1, Math.max(a.length, b.length));
    const similarity = 1 - alignment.distance / denom;

    let verdict = 'miss';
    if (a.length > 0 && b.length > 0) {
      if (a.length === b.length && a.every((t, k) => t === b[k])) {
        verdict = 'match';
      } else if (isContiguousSubsequence(a, b)) {
        verdict = 'match';
      } else if (isContiguousSubsequence(b, a) || similarity >= NEAR_THRESHOLD) {
        verdict = 'near';
      }
    }

    const candidate = {
      verdict,
      similarity,
      targetTokens: a,
      hypTokens: b,
      transcript: String(raw ?? ''),
      alignment,
    };
    if (verdictRank(candidate.verdict) > verdictRank(best.verdict)
      || (verdictRank(candidate.verdict) === verdictRank(best.verdict)
        && candidate.similarity > best.similarity)) {
      best = candidate;
    }
  }
  return best;
}

export function verdictRank(verdict) {
  if (verdict === 'match') return 2;
  if (verdict === 'near') return 1;
  return 0;
}

/** Human-readable WER, always to one decimal so it never looks rounded away. */
export function formatWer(fraction) {
  if (!Number.isFinite(fraction)) return '—';
  return `${(fraction * 100).toFixed(1)}%`;
}

/* ------------------------------------------------------------------ *
 * Level maths (dBFS)
 * ------------------------------------------------------------------ */

/** Root-mean-square of a time-domain buffer. */
export function rmsFromTimeDomain(buffer) {
  if (!buffer || buffer.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < buffer.length; i += 1) sum += buffer[i] * buffer[i];
  return Math.sqrt(sum / buffer.length);
}

/** dBFS from RMS. 0 dBFS is digital full scale; silence is reported as -120. */
export function dbfsFromRms(rms) {
  if (!(rms > 0)) return -120;
  const db = 20 * Math.log10(rms);
  return db < -120 ? -120 : db;
}

export function dbfsFromBuffer(buffer) {
  return dbfsFromRms(rmsFromTimeDomain(buffer));
}

/** Linear 0..1 position of a dBFS value on a meter spanning floorDb..0. */
export function dbToMeterPosition(db, floorDb = -80) {
  if (!Number.isFinite(db)) return 0;
  const clamped = Math.max(floorDb, Math.min(0, db));
  return (clamped - floorDb) / -floorDb;
}

export function mean(values) {
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Nearest-rank percentile, p in 0..1. */
export function percentile(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((x, y) => x - y);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1));
  return s[idx];
}

/**
 * Noise-floor summary over a set of dBFS frames captured during silence.
 * `average` is the plain mean, `robust` the 10th percentile (a steadier floor
 * when a chair creaks), `peak` the loudest frame.
 */
export function summariseFloor(framesDb) {
  if (!framesDb.length) return null;
  return {
    average: mean(framesDb),
    robust: percentile(framesDb, 0.1),
    peak: Math.max(...framesDb),
    frames: framesDb.length,
  };
}

/**
 * Speech level: the mean of "active" frames — frames within 20 dB of the
 * loudest frame in the window. Mean, not peak, so one lip smack does not read
 * as Sam's dictation volume. Also returns the active-frame ratio.
 */
export function summariseSpeech(framesDb, { activeWindowDb = 20 } = {}) {
  if (!framesDb.length) return null;
  const loudest = Math.max(...framesDb);
  const threshold = loudest - activeWindowDb;
  const active = framesDb.filter((db) => db >= threshold);
  if (!active.length) return null;
  return {
    level: mean(active),
    peak: loudest,
    activeRatio: active.length / framesDb.length,
    threshold,
    frames: framesDb.length,
  };
}

/**
 * Onset detector for the clap test.
 *
 * A clap is a *rising edge*, not a sustained level: the envelope jumps and then
 * decays, so we look for the first hop that clears the floor by `overFloorDb`
 * AND rises at least `minRiseDb` above the loudest of the few hops before it.
 * Waiting for the level to stay up would miss every real transient.
 *
 * Returns the hop index and its time offset, or null when nothing qualified.
 */
export function detectOnset(framesDb, {
  floorDb = -70,
  overFloorDb = 12,
  minRiseDb = 8,
  lookback = 3,
  hopMs = 1,
} = {}) {
  const threshold = floorDb + overFloorDb;
  for (let i = 0; i < framesDb.length; i += 1) {
    if (framesDb[i] < threshold) continue;
    const prevStart = Math.max(0, i - lookback);
    const prev = framesDb.slice(prevStart, i);
    if (prev.length) {
      const prevMax = Math.max(...prev);
      if (framesDb[i] - prevMax < minRiseDb) continue; // a slow swell, not a clap
      return {
        index: i,
        offsetMs: i * hopMs,
        peakDb: framesDb[i],
        thresholdDb: threshold,
        riseDb: framesDb[i] - prevMax,
      };
    }
    return {
      index: i, offsetMs: i * hopMs, peakDb: framesDb[i], thresholdDb: threshold, riseDb: null,
    };
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Verdicts (plain language, no invented precision)
 * ------------------------------------------------------------------ */

export function headroomVerdict(headroomDb) {
  if (!Number.isFinite(headroomDb)) return { label: 'UNKNOWN', tone: 'neutral', text: 'No headroom figure yet.' };
  if (headroomDb >= 35) {
    return { label: 'EXCELLENT', tone: 'ok', text: 'Your voice sits well clear of the room. This is the range a wake-word model wants.' };
  }
  if (headroomDb >= 25) {
    return { label: 'GOOD', tone: 'ok', text: 'Comfortable separation. Dictation and wake detection should be reliable here.' };
  }
  if (headroomDb >= 15) {
    return { label: 'MARGINAL', tone: 'warn', text: 'Workable, but a noisy moment can swallow the phrase. Quiet the room or speak up slightly.' };
  }
  if (headroomDb >= 8) {
    return { label: 'POOR', tone: 'bad', text: 'The room is close to your voice. Expect misses — move the mic closer or kill the noise source.' };
  }
  return { label: 'UNUSABLE', tone: 'bad', text: 'Your voice barely rises above the floor. Nothing downstream can work at this ratio.' };
}

export function floorVerdict(floorDb) {
  if (!Number.isFinite(floorDb)) return { label: 'UNKNOWN', tone: 'neutral', text: 'No floor captured yet.' };
  if (floorDb <= -65) return { label: 'VERY QUIET', tone: 'ok', text: 'Near-silent room. This is the floor you want on a Monday test.' };
  if (floorDb <= -52) return { label: 'QUIET', tone: 'ok', text: 'Normal quiet room. Fine for measurement.' };
  if (floorDb <= -42) return { label: 'LIVABLE', tone: 'warn', text: 'Audible background — fans, traffic or a fridge. Note the conditions in your report.' };
  return { label: 'NOISY', tone: 'bad', text: 'Something is running near the mic. Identify it before trusting any result.' };
}

/* ------------------------------------------------------------------ *
 * Confidence — how much a single number deserves to be trusted
 * ------------------------------------------------------------------ */

/**
 * Wilson score interval for a binomial proportion.
 *
 * This is the honest way to report a hit rate from a handful of attempts: 4/5
 * is not "80% reliable", and saying so would be exactly the kind of false
 * precision this app exists to avoid. The lower bound is the number worth
 * quoting.
 */
export function wilsonInterval(successes, total, z = 1.96) {
  if (!total || total <= 0) return { rate: null, low: null, high: null, n: 0 };
  const p = successes / total;
  const denom = 1 + (z * z) / total;
  const centre = p + (z * z) / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total));
  return {
    rate: p,
    low: Math.max(0, (centre - spread) / denom),
    high: Math.min(1, (centre + spread) / denom),
    n: total,
  };
}

/**
 * How much evidence a wake-phrase result carries.
 * Deliberately blunt: under 5 attempts there is no rate to speak of.
 */
export function evidenceLevel(n) {
  if (n === 0) return { level: 'none', label: 'NO EVIDENCE', text: 'Nothing recorded.' };
  if (n < 5) return { level: 'thin', label: 'THIN', text: `${n} attempt${n === 1 ? '' : 's'} — not enough to characterise anything.` };
  if (n < 15) return { level: 'fair', label: 'FAIR', text: `${n} attempts — a direction, not a reliability figure.` };
  if (n < 40) return { level: 'good', label: 'GOOD', text: `${n} attempts — the rate is starting to mean something.` };
  return { level: 'strong', label: 'STRONG', text: `${n} attempts — enough to quote a rate with a sane interval.` };
}

/**
 * Latency statistics: median and interquartile range, because a single slow
 * response from a cold recogniser should not drag an average around.
 */
export function latencyStats(samples) {
  const clean = (samples || []).filter((v) => Number.isFinite(v) && v >= 0);
  if (!clean.length) return null;
  const sorted = [...clean].sort((a, b) => a - b);
  return {
    n: clean.length,
    median: median(sorted),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    p25: percentile(sorted, 0.25),
    p75: percentile(sorted, 0.75),
    mean: mean(sorted),
  };
}

/* ------------------------------------------------------------------ *
 * Sample-size advice — what to do next, grounded in the numbers held
 * ------------------------------------------------------------------ */

/**
 * Produce a short, specific list of what would most improve confidence in the
 * current session. Each item says what is missing and why it matters — never
 * a generic "do more tests".
 */
export function nextActions({ wakeAttempts = 0, phrasesTried = 0, passagesTried = 0, hasFloor = false, hasSpeech = false, hasLatency = false, voicesRated = 0 }) {
  const actions = [];
  if (!hasFloor) actions.push({ priority: 1, text: 'Capture the noise floor (Bench 2, step 1). Without it every other level is meaningless.' });
  if (hasFloor && !hasSpeech) actions.push({ priority: 1, text: 'Capture your speech level (Bench 2, step 2). Headroom needs both numbers.' });
  if (hasFloor && hasSpeech && !hasLatency) actions.push({ priority: 2, text: 'Run the clap test three times and take the median — one clap is an anecdote.' });
  if (wakeAttempts < 5) actions.push({ priority: 2, text: `Record at least 5 wake attempts per phrase. You have ${wakeAttempts}.` });
  if (phrasesTried < 2) actions.push({ priority: 3, text: 'Try a second wake phrase — the short and two-word forms behave very differently.' });
  if (passagesTried < 3) actions.push({ priority: 3, text: `Score at least 3 dictation passages. You have ${passagesTried} of 10.` });
  if (voicesRated < 2) actions.push({ priority: 4, text: 'Rate two or more voices on the wall before choosing a favourite.' });
  return actions.sort((a, b) => a.priority - b.priority);
}
