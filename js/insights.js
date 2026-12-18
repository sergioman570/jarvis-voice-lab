/**
 * INSIGHTS — what the numbers mean for the build.
 *
 * Every bench produces measurements. This module is the part that turns them
 * into decisions Price can act on: which wake phrase to train on, how much
 * tolerance a detector needs, where the microphone is failing, and what the
 * evidence is actually strong enough to claim.
 *
 * Rules:
 *  - Never invent a threshold from nothing. If the data cannot support a
 *    recommendation, the function returns `{ available: false, reason }`.
 *  - Every recommendation carries the evidence behind it and how confident it
 *    is, using the same Wilson interval the summary tables use.
 */

import { wilsonInterval, evidenceLevel, latencyStats } from './scoring.js';

/* ------------------------------------------------------------------ *
 * 1. Wake phrase ranking
 * ------------------------------------------------------------------ */

/**
 * Rank every phrase that has been tried by reliable hit rate, not raw rate.
 *
 * Uses the Wilson lower bound so a phrase tried 3 times cannot outrank one
 * tried 40 times just because it got lucky. This is the difference between a
 * recommendation and a coin flip.
 *
 * @param {Array} attempts  wake attempts (already validated)
 */
export function rankWakePhrases(attempts) {
  if (!attempts || !attempts.length) {
    return { available: false, reason: 'No wake attempts recorded yet.', phrases: [] };
  }

  const byPhrase = new Map();
  for (const attempt of attempts) {
    const key = attempt.phrase;
    if (!byPhrase.has(key)) {
      byPhrase.set(key, { phrase: key, custom: Boolean(attempt.customPhrase), attempts: [], byCondition: new Map() });
    }
    const entry = byPhrase.get(key);
    entry.attempts.push(attempt);
    if (!entry.byCondition.has(attempt.condition)) entry.byCondition.set(attempt.condition, []);
    entry.byCondition.get(attempt.condition).push(attempt);
  }

  const phrases = [...byPhrase.values()].map((entry) => {
    const n = entry.attempts.length;
    const heard = entry.attempts.filter((a) => a.verdict === 'match' || a.verdict === 'near').length;
    const exact = entry.attempts.filter((a) => a.verdict === 'match').length;
    const ci = wilsonInterval(heard, n);
    const latencies = latencyStats(entry.attempts.map((a) => a.latencyMs));

    const conditions = [...entry.byCondition.entries()].map(([condition, list]) => {
      const cHeard = list.filter((a) => a.verdict === 'match' || a.verdict === 'near').length;
      return { condition, n: list.length, heard: cHeard, rate: list.length ? cHeard / list.length : 0 };
    }).sort((a, b) => b.n - a.n);

    return {
      phrase: entry.phrase,
      custom: entry.custom,
      attempts: n,
      heard,
      exact,
      rate: ci.rate,
      lowerBound: ci.low,
      upperBound: ci.high,
      evidence: evidenceLevel(n),
      latency: latencies,
      conditions,
      manualCount: entry.attempts.filter((a) => a.mode === 'manual').length,
    };
  }).sort((a, b) => {
    // Rank by what we can defend, then by evidence volume.
    if (Math.abs(b.lowerBound - a.lowerBound) > 0.02) return b.lowerBound - a.lowerBound;
    return b.attempts - a.attempts;
  });

  const total = attempts.length;
  const best = phrases[0] || null;
  const recommendation = buildWakeRecommendation(phrases, total);

  return { available: true, phrases, best, total, recommendation };
}

function buildWakeRecommendation(phrases, total) {
  if (!phrases.length) return null;
  const strong = phrases.filter((p) => p.evidence.level === 'good' || p.evidence.level === 'strong');
  const weak = phrases.filter((p) => p.attempts < 5);
  const best = phrases[0];

  // The strongest and weakest conditions matter regardless of how much evidence
  // the phrase has overall: a gap between them is a finding in its own right.
  const worstCondition = best.conditions
    .filter((c) => c.n >= 3)
    .sort((a, b) => a.rate - b.rate)[0];
  const bestCondition = best.conditions
    .filter((c) => c.n >= 3)
    .sort((a, b) => b.rate - a.rate)[0];
  const advice = buildDetectorAdvice(best, worstCondition, bestCondition);

  if (strong.length === 0) {
    return {
      level: 'insufficient',
      headline: 'Not enough evidence to recommend a phrase yet',
      detail: `The best-evidenced phrase has ${best.attempts} attempt${best.attempts === 1 ? '' : 's'}. Five per phrase is the minimum for a first read, fifteen before the rate means anything.`,
      best,
      runnerUp: null,
      margin: null,
      worstCondition,
      bestCondition,
      weak,
      advice,
    };
  }

  const runnerUp = strong[1] || null;
  const margin = runnerUp ? best.lowerBound - runnerUp.lowerBound : null;
  const separated = margin != null && margin > 0.08;

  return {
    level: separated ? 'confident' : 'provisional',
    headline: separated
      ? `Train on “${best.phrase}”`
      : `“${best.phrase}” leads, but not convincingly`,
    detail: separated
      ? `“${best.phrase}” holds a ${pct(best.lowerBound)} confidence floor from ${best.attempts} attempts, clear of the next phrase by ${pct(margin)}.`
      : `“${best.phrase}” and the alternatives are within ${margin == null ? 'the noise' : pct(margin)} of each other on the lower bound. More attempts will separate them; the current order is not a finding.`,
    best,
    runnerUp,
    margin,
    worstCondition,
    bestCondition,
    weak,
    advice,
  };
}

function buildDetectorAdvice(best, worstCondition, bestCondition) {
  const lines = [];
  if (worstCondition && bestCondition && worstCondition.condition !== bestCondition.condition
      && bestCondition.rate - worstCondition.rate > 0.15) {
    lines.push(`Performance drops from ${pct(bestCondition.rate)} in ${labelFor(bestCondition.condition)} to ${pct(worstCondition.rate)} in ${labelFor(worstCondition.condition)}. That gap is the condition the detector has to tolerate, and it is wider than the phrase choice matters.`);
  }
  if (best.latency && best.latency.n >= 3) {
    const p75 = best.latency.p75;
    lines.push(`First-result latency has a median of ${Math.round(best.latency.median)} ms and a 75th percentile of ${Math.round(p75)} ms. A response window much under ${Math.round(Math.max(500, p75 * 1.2))} ms will clip real responses.`);
  }
  if (best.manualCount > 0 && best.manualCount === best.attempts) {
    lines.push('Every attempt on this phrase was scored manually, so the hit rate is your own judgement, not a machine transcript. That is still useful — it is not the same measurement, and the export labels it.');
  }
  return lines;
}

function labelFor(condition) {
  return { normal: 'normal conditions', tv: 'TV in the background', 'across-room': 'across the room' }[condition] || condition;
}

function pct(v) {
  return Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—';
}

/* ------------------------------------------------------------------ *
 * 2. Microphone adequacy
 * ------------------------------------------------------------------ */

/**
 * Turn the Bench 2 numbers into a verdict about whether this microphone and
 * this room can carry a wake-word system at all — and if not, what the cheapest
 * fix is.
 */
export function assessMicrophone(measure) {
  const hasFloor = measure?.floor != null;
  const hasSpeech = measure?.speech != null;
  if (!hasFloor || !hasSpeech) {
    return {
      available: false,
      reason: !hasFloor && !hasSpeech
        ? 'Neither the noise floor nor the speech level has been captured.'
        : !hasFloor
          ? 'The noise floor has not been captured, so headroom cannot be computed.'
          : 'The speech level has not been captured, so headroom cannot be computed.',
    };
  }

  const headroom = measure.speech - measure.floor;
  const fixes = [];

  if (headroom < 25) {
    fixes.push({
      action: 'Move the microphone closer',
      why: 'Every halving of distance buys roughly 6 dB. Moving from an arm\'s length to a hand\'s width is often the entire fix.',
      effort: 'trivial',
    });
  }
  if (measure.floor > -52) {
    fixes.push({
      action: 'Find and silence the noise source',
      why: `A floor of ${measure.floor.toFixed(1)} dBFS means something is running near the mic. Fans, fridges and laptop blowers are the usual suspects.`,
      effort: 'easy',
    });
  }
  if (measure.speech > -6) {
    fixes.push({
      action: 'Speak slightly further back or reduce input gain',
      why: `Your speech peaks at ${measure.speechPeak?.toFixed?.(1) ?? '—'} dBFS. Anything close to 0 dBFS clips, and clipping destroys the very information a wake model needs.`,
      effort: 'trivial',
    });
  }
  if (measure.latencyMs != null && measure.latencyMs > 250) {
    fixes.push({
      action: 'Check for buffering before blaming the model',
      why: `The clap estimate came out at ${measure.latencyMs.toFixed(0)} ms. Above roughly 250 ms the bottleneck is usually the audio stack or a bluetooth headset, not the detector.`,
      effort: 'moderate',
    });
  }

  const band = headroom >= 35 ? 'excellent'
    : headroom >= 25 ? 'good'
      : headroom >= 15 ? 'marginal'
        : 'poor';

  return {
    available: true,
    headroom,
    band,
    headline: {
      excellent: 'This setup will carry a wake-word model comfortably',
      good: 'This setup is good enough to build against',
      marginal: 'This setup will work, but it will not be reliable',
      poor: 'This setup cannot support reliable wake detection',
    }[band],
    fixes,
    exportable: true,
  };
}

/* ------------------------------------------------------------------ *
 * 3. Dictation difficulty map
 * ------------------------------------------------------------------ */

/**
 * Which passages the recogniser actually struggles with — the ranking that
 * tells JARVIS which vocabulary to boost.
 */
export function rankPassages(results, passages) {
  if (!results || !results.length) {
    return { available: false, reason: 'No dictation drills scored yet.', passages: [] };
  }

  const byPassage = new Map();
  for (const result of results) {
    if (!byPassage.has(result.passageId)) byPassage.set(result.passageId, []);
    byPassage.get(result.passageId).push(result);
  }

  const ranked = [...byPassage.entries()].map(([id, list]) => {
    const passage = passages.find((p) => p.id === id);
    const wers = list.map((r) => r.wer);
    const mean = wers.reduce((a, b) => a + b, 0) / wers.length;
    const best = Math.min(...wers);
    const auto = list.filter((r) => r.mode === 'auto').length;
    return {
      id,
      title: passage ? passage.title : id,
      kind: passage ? passage.kind : null,
      attempts: list.length,
      meanWer: mean,
      bestWer: best,
      worstWer: Math.max(...wers),
      autoAttempts: auto,
      manualAttempts: list.length - auto,
      evidence: evidenceLevel(list.length),
    };
  }).sort((a, b) => b.meanWer - a.meanWer);

  const hardest = ranked[0];
  const easiest = ranked[ranked.length - 1];
  const manualOnly = ranked.every((r) => r.autoAttempts === 0);

  return {
    available: true,
    passages: ranked,
    hardest,
    easiest,
    manualOnly,
    summary: manualOnly
      ? 'Every drill so far was scored manually. This ranking reflects your own recollection, not a recogniser — treat it as a note about which passages you find hard to dictate, which is still useful, but label it as such.'
      : `${hardest.title} is the weakest passage at ${pct(hardest.meanWer)} mean error rate; ${easiest.title} is the strongest at ${pct(easiest.meanWer)}. The vocabulary in the weak passages is where a custom language model earns its keep.`,
  };
}

/* ------------------------------------------------------------------ *
 * 4. Voice shortlist
 * ------------------------------------------------------------------ */

/**
 * Reduce the wall to a defensible shortlist. A voice rated once on one line is
 * not a preference; a voice rated across most lines with a high average is.
 */
export function shortlistVoices(voiceState, lineCount) {
  const ratings = voiceState?.ratings || {};
  const names = Object.keys(ratings);
  if (!names.length) {
    return { available: false, reason: 'No voices rated yet.', voices: [] };
  }

  const totalLines = Math.max(1, lineCount || 0);
  const rows = names.map((name) => {
    const perLine = ratings[name] || {};
    const values = Object.values(perLine).filter((v) => typeof v === 'number');
    const average = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
    return {
      voice: name,
      average,
      rated: values.length,
      coverage: values.length / totalLines,
      favourite: voiceState.favourite === name,
      lowRated: values.filter((v) => v <= 2).length,
    };
  }).sort((a, b) => {
    if (b.average !== a.average) return b.average - a.average;
    return b.coverage - a.coverage;
  });

  const shortlist = rows.filter((r) => r.rated >= 2 && r.average >= 3.5);
  const leader = rows[0];

  return {
    available: true,
    voices: rows,
    shortlist,
    leader,
    summary: shortlist.length
      ? `${shortlist.length} voice${shortlist.length === 1 ? '' : 's'} cleared the shortlist (rated on 2+ lines, averaging 3.5+). ${leader.voice} leads at ${leader.average.toFixed(1)} stars across ${leader.rated} line${leader.rated === 1 ? '' : 's'}.`
      : `No voice has been rated on enough lines to shortlist yet. ${leader.voice} is ahead so far, but on ${leader.rated} rating${leader.rated === 1 ? '' : 's'}.`,
  };
}

/* ------------------------------------------------------------------ *
 * 5. Overall readiness
 * ------------------------------------------------------------------ */

/**
 * One honest score for "is there enough here to import on Monday".
 * Weighted by what the downstream builds actually need.
 */
export function readiness({ wakeCount, phrasesWithEvidence, measure, passagesScored, voicesRated, hasLatency }) {
  const checks = [
    {
      id: 'floor',
      label: 'Noise floor captured',
      weight: 25,
      done: measure?.floor != null,
      hint: 'Bench 2, step 1.',
    },
    {
      id: 'speech',
      label: 'Speech level captured',
      weight: 25,
      done: measure?.speech != null,
      hint: 'Bench 2, step 2.',
    },
    {
      id: 'wake',
      label: 'At least 5 wake attempts per phrase',
      weight: 20,
      done: phrasesWithEvidence >= 2,
      hint: `${phrasesWithEvidence} phrase${phrasesWithEvidence === 1 ? '' : 's'} have five or more.`,
    },
    {
      id: 'dictation',
      label: 'At least 3 dictation passages scored',
      weight: 15,
      done: passagesScored >= 3,
      hint: `${passagesScored} scored.`,
    },
    {
      id: 'latency',
      label: 'Latency measured',
      weight: 10,
      done: Boolean(hasLatency),
      hint: 'Bench 2, step 3.',
    },
    {
      id: 'voice',
      label: 'Two or more voices rated',
      weight: 5,
      done: voicesRated >= 2,
      hint: `${voicesRated} rated.`,
    },
  ];

  const score = checks.reduce((sum, c) => sum + (c.done ? c.weight : 0), 0);
  const done = checks.filter((c) => c.done);
  const missing = checks.filter((c) => !c.done).sort((a, b) => b.weight - a.weight);

  return {
    score,
    checks,
    done,
    missing,
    label: score === 100 ? 'COMPLETE' : score >= 70 ? 'NEARLY THERE' : score >= 40 ? 'PARTIAL' : 'EARLY',
    summary: score === 100
      ? 'Everything the import needs is present.'
      : `${missing.length} thing${missing.length === 1 ? '' : 's'} still missing. The heaviest is: ${missing[0].label.toLowerCase()}.`,
  };
}
