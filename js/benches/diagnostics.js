/**
 * CAPABILITY DIAGNOSTIC.
 *
 * The whole premise of this app is that it never pretends to have measured
 * something it could not measure. This panel is that promise made inspectable:
 * a plain table of what this browser, on this machine, can actually do, with
 * the reason where it cannot.
 *
 * It is deliberately not a marketing "supported browsers" list. It reads the
 * live environment and reports it.
 */

import { detectCapabilities, queryMicPermission } from '../platform.js';
import { describeRecognitionEngine } from '../mic.js';
import { el, h, esc, toast, ICONS } from '../ui.js';

export function createDiagnostics(ctx) {
  let engine = null;

  const nodes = {
    root: el('diagnostics-root'),
    open: el('diagnostics-open'),
  };

  const ROWS = [
    {
      key: 'mic',
      label: 'Microphone capture',
      why: 'Benches 1 and 2 record and measure the input.',
      test: (caps) => ({
        ok: caps.mic.available,
        value: caps.mic.available ? 'available' : 'not available',
        note: caps.mic.reason,
      }),
    },
    {
      key: 'webaudio',
      label: 'Web Audio analysis',
      why: 'Level metering, noise floor, headroom and the clap test all need it.',
      test: (caps) => ({
        ok: caps.hasAudioContext,
        value: caps.hasAudioContext ? 'available' : 'not available',
        note: caps.hasAudioContext ? null : 'This browser has no AudioContext.',
      }),
    },
    {
      key: 'mediarecorder',
      label: 'Clip recording (playback)',
      why: 'Lets you play an attempt back before scoring it. Without it, attempts are still scored but not replayable.',
      test: (caps) => ({
        ok: caps.canRecordClips,
        value: caps.canRecordClips ? 'available' : 'not available',
        note: caps.canRecordClips ? null : 'MediaRecorder is missing or the page is not secure.',
      }),
    },
    {
      key: 'asr',
      label: 'Speech recognition',
      why: 'Automatic scoring on Bench 1 and Bench 3. Without it both benches run in manual mode.',
      test: (caps) => ({
        ok: caps.asr.available,
        value: caps.asr.available ? 'available' : 'not available',
        note: caps.asr.reason,
      }),
    },
    {
      key: 'tts',
      label: 'Speech synthesis',
      why: 'Bench 4, the voice wall.',
      test: (caps) => ({
        ok: caps.tts.available,
        value: caps.tts.available ? 'available' : 'not available',
        note: caps.tts.reason,
      }),
    },
    {
      key: 'permissions',
      label: 'Permission reporting',
      why: 'The header indicator reads the real state. Without this API it stays at NOT REQUESTED until you act.',
      test: (caps) => ({
        ok: caps.hasPermissionsApi,
        value: caps.hasPermissionsApi ? 'available' : 'not reported',
        note: caps.hasPermissionsApi ? null : 'Firefox and Safari do not expose microphone permission state; the indicator stays honest rather than guessing.',
      }),
    },
    {
      key: 'secure',
      label: 'Secure context',
      why: 'Microphone access requires https or localhost. A file:// page cannot open the mic in most browsers.',
      test: (caps) => ({
        ok: caps.secure,
        value: caps.secure ? 'yes' : 'no',
        note: caps.secure ? null : 'Open this page over https or localhost to use the microphone.',
      }),
    },
    {
      key: 'storage',
      label: 'Local persistence',
      why: 'Sessions survive a reload. Without it, everything works but nothing is kept.',
      test: () => {
        let ok = false;
        try {
          window.localStorage.setItem('jvl.probe.diag', '1');
          window.localStorage.removeItem('jvl.probe.diag');
          ok = true;
        } catch { ok = false; }
        return {
          ok,
          value: ok ? 'available' : 'blocked',
          note: ok ? null : 'Private browsing or a storage policy is blocking localStorage.',
        };
      },
    },
  ];

  async function render() {
    if (!nodes.root) return;
    const caps = detectCapabilities();
    const permission = await queryMicPermission();

    nodes.root.innerHTML = '';

    const table = h('div', { class: 'table-wrap' });
    const body = ROWS.map((row) => {
      const result = row.test(caps);
      const tone = result.ok ? 'ok' : 'bad';
      return `<tr>
        <td><strong style="color: var(--text)">${esc(row.label)}</strong><br><span class="tiny mute">${esc(row.why)}</span></td>
        <td style="white-space: nowrap"><span class="chip" data-tone="${tone}">${esc(result.value.toUpperCase())}</span></td>
        <td class="tiny dim">${esc(result.note || '—')}</td>
      </tr>`;
    }).join('');

    table.innerHTML = `
      <table>
        <thead><tr><th>Capability</th><th>This browser</th><th>Note</th></tr></thead>
        <tbody>${body}</tbody>
      </table>`;
    nodes.root.append(table);

    // Recognition engine detail — the part that decides whether audio stays local.
    const engineBox = h('div', { class: 'notice', dataset: { tone: 'neutral' }, style: 'margin-top: 14px' });
    if (!engine) {
      engineBox.innerHTML = `<span class="notice-icon">${ICONS.info}</span><div><strong>Recognition engine</strong>Checking…</div>`;
    } else if (!engine.supported) {
      engineBox.dataset.tone = 'warn';
      engineBox.innerHTML = `<span class="notice-icon">${ICONS.alert}</span><div><strong>No recognition engine</strong>${esc(engine.reason)}</div>`;
    } else if (engine.onDevice) {
      engineBox.dataset.tone = 'ok';
      engineBox.innerHTML = `<span class="notice-icon">${ICONS.info}</span><div><strong>On-device recognition</strong>Automatic scoring runs locally. Audio does not leave this machine for recognition.</div>`;
    } else {
      engineBox.dataset.tone = 'warn';
      engineBox.innerHTML = `<span class="notice-icon">${ICONS.alert}</span><div><strong>Recognition may leave the device</strong>${esc(engine.reason || 'The recogniser is a browser service.')} If that matters, use manual scoring — it is a first-class path, not a fallback.</div>`;
    }
    nodes.root.append(engineBox);

    // Permission line, from the real API.
    const permBox = h('div', { class: 'notice', dataset: { tone: permission === 'denied' ? 'bad' : 'neutral' }, style: 'margin-top: 10px' });
    const permText = {
      granted: 'Granted — the microphone is open for this page.',
      denied: 'Denied — no bench can capture audio. Manual scoring still works everywhere.',
      unrequested: 'Not requested. Nothing is captured until you tap a record or measure control.',
      unsupported: 'This browser does not report microphone permission. The header shows NOT REQUESTED until you act.',
    }[permission] || 'Unknown.';
    permBox.innerHTML = `<span class="notice-icon">${ICONS.device}</span><div><strong>Microphone permission</strong>${esc(permText)}</div>`;
    nodes.root.append(permBox);

    // Environment, for the record.
    const env = h('p', { class: 'tiny mute', style: 'margin-top: 12px; line-height: 1.6' });
    env.textContent = `Reported user agent: ${navigator.userAgent}`;
    nodes.root.append(env);
  }

  async function init() {
    await render();
    try {
      engine = await describeRecognitionEngine();
    } catch {
      engine = { supported: false, reason: 'The engine could not be queried.' };
    }
    await render();
  }

  return {
    init,
    refresh: render,
    onShow() { render(); },
  };
}
