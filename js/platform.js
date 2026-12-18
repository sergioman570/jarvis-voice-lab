/**
 * What this browser can actually do.
 *
 * Every bench asks here before it promises anything. The rule for this file:
 * never report a capability as present unless it is genuinely there, and carry
 * a plain-language reason so the UI can say *why* a path is manual.
 */

export function detectCapabilities() {
  const secure = isSecureContext();

  const hasGetUserMedia = typeof navigator !== 'undefined'
    && navigator.mediaDevices
    && typeof navigator.mediaDevices.getUserMedia === 'function';

  const hasAudioContext = typeof window !== 'undefined'
    && (typeof window.AudioContext === 'function' || typeof window.webkitAudioContext === 'function');

  const hasMediaRecorder = typeof window !== 'undefined'
    && typeof window.MediaRecorder === 'function';

  const SR = typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition)
    : null;
  const hasSpeechRecognition = typeof SR === 'function';

  const hasSpeechSynthesis = typeof window !== 'undefined'
    && 'speechSynthesis' in window
    && typeof window.SpeechSynthesisUtterance === 'function';

  const hasPermissionsApi = typeof navigator !== 'undefined'
    && navigator.permissions
    && typeof navigator.permissions.query === 'function';

  const mic = {
    available: hasGetUserMedia && secure,
    reason: hasGetUserMedia && secure
      ? null
      : (!secure ? 'Mic access needs a secure page (https or localhost).' : 'This browser has no microphone API.'),
  };

  const asr = {
    available: hasSpeechRecognition,
    reason: hasSpeechRecognition
      ? null
      : 'This browser has no built-in speech recognition, so scoring cannot be automatic here.',
  };

  const tts = {
    available: hasSpeechSynthesis,
    reason: hasSpeechSynthesis ? null : 'This browser has no speech synthesis, so the voice wall cannot speak.',
  };

  return {
    secure,
    mic,
    asr,
    tts,
    hasAudioContext,
    hasMediaRecorder,
    hasPermissionsApi,
    // Recorded audio can only be captured where MediaRecorder exists.
    canRecordClips: hasMediaRecorder && hasGetUserMedia && secure,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
  };
}

function isSecureContext() {
  if (typeof window === 'undefined') return false;
  // localhost counts as secure; isSecureContext covers https and localhost.
  if (typeof window.isSecureContext === 'boolean') return window.isSecureContext;
  const host = window.location && window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1';
}

/**
 * Real microphone permission state, from the Permissions API where it exists.
 * Returns 'unrequested' | 'granted' | 'denied' | 'unsupported'.
 * Note: 'prompt' from the API means we have never asked, which is exactly the
 * app's NOT REQUESTED state — the app must not ask on load.
 */
export async function queryMicPermission() {
  if (typeof navigator === 'undefined' || !navigator.permissions || !navigator.permissions.query) {
    return 'unsupported';
  }
  try {
    const status = await navigator.permissions.query({ name: 'microphone' });
    if (status.state === 'granted') return 'granted';
    if (status.state === 'denied') return 'denied';
    return 'unrequested';
  } catch {
    // Firefox and Safari throw on the microphone permission name.
    return 'unsupported';
  }
}

/** Human label for the header indicator. */
export function permissionLabel(state) {
  switch (state) {
    case 'granted': return 'LIVE';
    case 'denied': return 'DENIED';
    case 'unrequested': return 'NOT REQUESTED';
    case 'unsupported': return 'NOT REQUESTED';
    default: return 'NOT REQUESTED';
  }
}
