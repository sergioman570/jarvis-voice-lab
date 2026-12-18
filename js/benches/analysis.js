/**
 * ANALYSIS — the bench that reads the other three.
 *
 * Nothing here produces new measurements. It takes what the other benches
 * recorded and turns it into decisions: which phrase to train on, whether the
 * microphone can carry a wake model at all, which vocabulary is failing, which
 * voice to pick, and how close the session is to being importable on Monday.
 *
 * Where the evidence cannot support a claim, this bench says so and names what
 * is missing. That is the whole point of it existing.
 */

import { rankWakePhrases, assessMicrophone, rankPassages, shortlistVoices, readiness } from '../insights.js';
import { PASSAGES } from '../content.js';
import { el, h, esc, toast, fixed, percent, ICONS } from '../ui.js';

export function createAnalysisBench(ctx) {
  const nodes = {
    root: el('analysis-root'),
    readiness: el('analysis-readiness'),
  };

  /* ---------------- data gathering ---------------- */

  function snapshot() {
    const wake = ctx.benchData?.wake?.() || { attempts: [] };
    const measure = ctx.benchData?.measure?.() || {};
    const dict = ctx.benchData?.dictation?.() || { best: {}, results: [] };
    const voice = ctx.benchData?.voice?.() || { ratings: {}, favourite: null };

    const attempts = wake.attempts || [];
    const phrasesWithEvidence = countPhrasesWithEvidence(attempts);
    const passagesScored = Object.keys(dict.best || {}).length;

    return {
      wake, measure, dict, voice, attempts, phrasesWithEvidence, passagesScored,
      voiceLines: voice.lines?.length || 5,
    };
  }

  function countPhrasesWithEvidence(attempts) {
    const byPhrase = new Map();
    for (const a of attempts) byPhrase.set(a.phrase, (byPhrase.get(a.phrase) || 0) + 1);
    return [...byPhrase.values()].filter((n) => n >= 5).length;
  }

  /* ---------------- render ---------------- */

  function render() {
    if (!nodes.root) return;
    const data = snapshot();
    nodes.root.innerHTML = '';

    nodes.root.append(readinessCard(data));
    nodes.root.append(wakeCard(data));
    nodes.root.append(micCard(data));
    nodes.root.append(dictationCard(data));
    nodes.root.append(voiceCard(data));

    renderReadinessBadge(data);
  }

  function renderReadinessBadge(data) {
    if (!nodes.readiness) return;
    const r = readiness({
      wakeCount: data.attempts.length,
      phrasesWithEvidence: data.phrasesWithEvidence,
      measure: data.measure,
      passagesScored: data.passagesScored,
      voicesRated: Object.keys(data.voice.ratings || {}).filter((v) => Object.keys(data.voice.ratings[v]).length).length,
      hasLatency: data.measure.latencyMs != null,
    });
    const badge = el('badge-analysis');
    if (badge) {
      if (r.score > 0) {
        badge.hidden = false;
        badge.textContent = `${r.score}%`;
      } else {
        badge.hidden = true;
      }
    }
  }

  function section(title, subtitle, build) {
    const panel = h('div', { class: 'panel' });
    const head = h('h3');
    head.innerHTML = `${esc(title)}`;
    if (subtitle) {
      const note = h('span', { class: 'h3-note' });
      note.textContent = subtitle;
      head.append(note);
    }
    panel.append(head);
    try {
      const body = build();
      if (body) panel.append(body);
    } catch (err) {
      console.error('analysis section failed', title, err);
      panel.append(h('p', { class: 'small mute' }, 'This section could not be computed.'));
    }
    return panel;
  }

  /* ---------------- readiness ---------------- */

  function readinessCard(data) {
    const r = readiness({
      wakeCount: data.attempts.length,
      phrasesWithEvidence: data.phrasesWithEvidence,
      measure: data.measure,
      passagesScored: data.passagesScored,
      voicesRated: Object.keys(data.voice.ratings || {}).filter((v) => Object.keys(data.voice.ratings[v]).length).length,
      hasLatency: data.measure.latencyMs != null,
    });

    const panel = h('div', { class: 'panel' });
    panel.innerHTML = `
      <h3>Import readiness <span class="h3-note">what Price can use on Monday</span></h3>
      <div class="stack">
        <div class="row" style="align-items: baseline; gap: 14px">
          <span class="wer-number" data-band="${r.score === 100 ? 'good' : r.score >= 70 ? 'warn' : 'bad'}" style="font-size: clamp(2rem, 6vw, 3rem)">${r.score}%</span>
          <span class="verdict" data-tone="${r.score === 100 ? 'ok' : r.score >= 40 ? 'warn' : 'bad'}">${esc(r.label)}</span>
          <span class="small dim" style="flex: 1 1 240px">${esc(r.summary)}</span>
        </div>
        <div class="capture-progress" style="height: 8px"><div class="bar" style="width: ${r.score}%"></div></div>
        <div class="quickfacts">
          ${r.checks.map((c) => `
            <div class="readout">
              <span class="rl">${c.done ? '✓' : '○'} ${esc(c.label)}</span>
              <span class="rv" style="font-size: 0.8rem; color: ${c.done ? 'var(--ok)' : 'var(--text-mute)'}">${esc(c.hint)}</span>
            </div>`).join('')}
        </div>
        ${r.missing.length ? `
          <div class="notice" data-tone="warn">
            <span class="notice-icon">${ICONS.alert}</span>
            <div><strong>Next best action</strong>${esc(r.missing[0].label)} — ${esc(r.missing[0].hint)}</div>
          </div>` : `
          <div class="notice" data-tone="ok">
            <span class="notice-icon">${ICONS.info}</span>
            <div><strong>Ready to export</strong>Every weighted check passes. Run EXPORT ALL and hand over the three files.</div>
          </div>`}
      </div>`;
    return panel;
  }

  /* ---------------- wake ranking ---------------- */

  function wakeCard(data) {
    return section('Wake phrase ranking', 'ranked by confidence floor, not raw rate', () => {
      const result = rankWakePhrases(data.attempts);
      if (!result.available) {
        return emptyState(result.reason, 'Record a few wake attempts on Bench 1.');
      }
      const wrap = h('div', { class: 'stack' });
      const rec = result.recommendation;

      if (rec) {
        const callout = h('div', {
          class: 'notice',
          dataset: { tone: rec.level === 'confident' ? 'ok' : rec.level === 'provisional' ? 'warn' : 'neutral' },
        });
        callout.innerHTML = `<span class="notice-icon">${rec.level === 'insufficient' ? ICONS.info : ICONS.info}</span>
          <div><strong>${esc(rec.headline)}</strong>${esc(rec.detail)}</div>`;
        wrap.append(callout);

        if (rec.advice && rec.advice.length) {
          const advice = h('div', { class: 'stack-sm' });
          for (const line of rec.advice) {
            advice.append(h('div', { class: 'readout' }, h('span', {
              class: 'rv',
              style: 'font-family: var(--sans); font-size: 0.84rem; font-weight: 500; color: var(--text-dim); line-height: 1.5',
            }, line)));
          }
          wrap.append(advice);
        }
      }

      const table = h('div', { class: 'table-wrap' });
      table.innerHTML = `
        <table>
          <thead><tr>
            <th>#</th><th>Phrase</th><th class="num">Tries</th><th class="num">Rate</th>
            <th class="num">Floor</th><th>Evidence</th><th class="num">Median latency</th><th>Conditions</th>
          </tr></thead>
          <tbody>
            ${result.phrases.map((p, i) => `
              <tr>
                <td class="num mute">${i + 1}</td>
                <td>${esc(p.phrase)}${p.custom ? ' <span class="chip" data-tone="mute">custom</span>' : ''}</td>
                <td class="num">${p.attempts}${p.manualCount ? ` <span class="tiny mute">(${p.manualCount} manual)</span>` : ''}</td>
                <td class="num mono" style="color: var(--cyan)">${percent(p.rate)}</td>
                <td class="num mono mute">${percent(p.lowerBound)}</td>
                <td><span class="chip" data-tone="${p.evidence.level === 'strong' || p.evidence.level === 'good' ? 'ok' : p.evidence.level === 'thin' ? 'warn' : 'mute'}">${p.evidence.label}</span></td>
                <td class="num mono">${p.latency ? `${Math.round(p.latency.median)} ms` : '—'}</td>
                <td class="tiny dim">${p.conditions.map((c) => `${esc(shortCondition(c.condition))} ${percent(c.rate)}`).join(' · ')}</td>
              </tr>`).join('')}
          </tbody>
        </table>`;
      wrap.append(table);
      return wrap;
    });
  }

  function shortCondition(id) {
    return { normal: 'quiet', tv: 'TV', 'across-room': 'far' }[id] || id;
  }

  /* ---------------- microphone ---------------- */

  function micCard(data) {
    return section('Microphone adequacy', 'can this setup carry a wake model', () => {
      const result = assessMicrophone(data.measure);
      if (!result.available) {
        return emptyState(result.reason, 'Run Bench 2 steps 1 and 2.');
      }
      const wrap = h('div', { class: 'stack' });
      const tone = result.band === 'excellent' || result.band === 'good' ? 'ok'
        : result.band === 'marginal' ? 'warn' : 'bad';
      const callout = h('div', { class: 'notice', dataset: { tone } });
      callout.innerHTML = `<span class="notice-icon">${tone === 'ok' ? ICONS.info : ICONS.alert}</span>
        <div><strong>${esc(result.headline)}</strong>
        Headroom is ${fixed(result.headroom)} dB — that is the distance between your voice and the room.
        ${result.band === 'excellent' ? 'A detector here has room to spare.' : ''}</div>`;
      wrap.append(callout);

      if (result.fixes && result.fixes.length) {
        const fixes = h('div', { class: 'stack-sm' });
        for (const fix of result.fixes) {
          const row = h('div', { class: 'readout' });
          row.innerHTML = `<span class="rl">${esc(fix.action)} <span class="chip" data-tone="mute">${esc(fix.effort)}</span></span>
            <span class="rv" style="font-family: var(--sans); font-size: 0.82rem; font-weight: 500; color: var(--text-dim); line-height: 1.5">${esc(fix.why)}</span>`;
          fixes.append(row);
        }
        wrap.append(h('p', { class: 'tiny mute', style: 'margin-top: 4px' }, 'Fixes are ordered cheapest first. Each one is a physical change, not a software setting.'));
        wrap.append(fixes);
      } else {
        wrap.append(h('p', { class: 'small dim' }, 'No fixes suggested. The numbers are where they should be.'));
      }
      return wrap;
    });
  }

  /* ---------------- dictation ---------------- */

  function dictationCard(data) {
    return section('Dictation difficulty', 'where the recogniser breaks', () => {
      const result = rankPassages(data.dict.results || [], PASSAGES);
      if (!result.available) {
        return emptyState(result.reason, 'Score a passage on Bench 3.');
      }
      const wrap = h('div', { class: 'stack' });
      const tone = result.manualOnly ? 'warn' : 'neutral';
      const callout = h('div', { class: 'notice', dataset: { tone } });
      callout.innerHTML = `<span class="notice-icon">${result.manualOnly ? ICONS.alert : ICONS.info}</span>
        <div><strong>${result.manualOnly ? 'All manual' : 'Weakest vocabulary'}</strong>${esc(result.summary)}</div>`;
      wrap.append(callout);

      const table = h('div', { class: 'table-wrap' });
      table.innerHTML = `
        <table>
          <thead><tr><th>Passage</th><th>Kind</th><th class="num">Runs</th><th class="num">Mean WER</th><th class="num">Best</th><th>Mode</th></tr></thead>
          <tbody>
            ${result.passages.map((p) => `
              <tr>
                <td>${esc(p.title)}</td>
                <td class="tiny dim">${esc(p.kind || '—')}</td>
                <td class="num">${p.attempts}</td>
                <td class="num mono" style="color: ${p.meanWer > 0.3 ? 'var(--bad)' : p.meanWer > 0.1 ? 'var(--warn)' : 'var(--ok)'}">${percent(p.meanWer, 1)}</td>
                <td class="num mono mute">${percent(p.bestWer, 1)}</td>
                <td class="tiny dim">${p.autoAttempts} auto · ${p.manualAttempts} manual</td>
              </tr>`).join('')}
          </tbody>
        </table>`;
      wrap.append(table);
      if (!result.manualOnly && result.hardest) {
        wrap.append(h('p', { class: 'tiny mute', style: 'margin-top: 6px' },
          `Boosting the vocabulary in “${result.hardest.title}” and its neighbours is the highest-value model change available from this data.`));
      }
      return wrap;
    });
  }

  /* ---------------- voices ---------------- */

  function voiceCard(data) {
    return section('Voice shortlist', 'rated on enough lines to mean something', () => {
      const result = shortlistVoices(data.voice, data.voiceLines);
      if (!result.available) {
        return emptyState(result.reason, 'Rate a few voices on the wall.');
      }
      const wrap = h('div', { class: 'stack' });
      const callout = h('div', { class: 'notice', dataset: { tone: result.shortlist.length ? 'ok' : 'warn' } });
      callout.innerHTML = `<span class="notice-icon">${ICONS.info}</span><div><strong>${result.shortlist.length ? 'Shortlist' : 'Not enough ratings'}</strong>${esc(result.summary)}</div>`;
      wrap.append(callout);

      const table = h('div', { class: 'table-wrap' });
      table.innerHTML = `
        <table>
          <thead><tr><th>Voice</th><th class="num">Average</th><th class="num">Lines rated</th><th class="num">Low ratings</th><th>Status</th></tr></thead>
          <tbody>
            ${result.voices.map((v) => `
              <tr>
                <td>${esc(v.voice)}${v.favourite ? ' <span class="chip" data-tone="ok">FAVOURITE</span>' : ''}</td>
                <td class="num mono" style="color: var(--warn)">★ ${v.average.toFixed(2)}</td>
                <td class="num">${v.rated}</td>
                <td class="num ${v.lowRated ? 'mono' : 'mute'}">${v.lowRated || '—'}</td>
                <td>${v.rated >= 2 && v.average >= 3.5
                  ? '<span class="chip" data-tone="ok">SHORTLIST</span>'
                  : v.rated < 2
                    ? '<span class="chip" data-tone="mute">NEEDS MORE LINES</span>'
                    : '<span class="chip" data-tone="warn">BELOW BAR</span>'}</td>
              </tr>`).join('')}
          </tbody>
        </table>`;
      wrap.append(table);
      return wrap;
    });
  }

  function emptyState(reason, next) {
    const node = h('div', { class: 'empty-state' });
    node.innerHTML = `<div class="empty-title">Nothing to analyse yet</div>${esc(reason)}<br><span class="tiny">${esc(next)}</span>`;
    return node;
  }

  function init() {
    render();
  }

  return {
    init,
    onShow() { render(); },
    onContext() { render(); },
    refresh: render,
    count() { return 0; },
  };
}
