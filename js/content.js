/**
 * JARVIS VOICE LAB — built-in content.
 *
 * Everything here is real text written for this bench. No lorem ipsum, no
 * placeholder strings: every passage and line is something Sam would actually
 * dictate or hear, because a drill against fake text measures nothing.
 */

/* ------------------------------------------------------------------ *
 * BENCH 1 — wake phrases
 * ------------------------------------------------------------------ */

export const WAKE_PHRASES = [
  { id: 'jarvis', text: 'Jarvis', note: 'Shortest form. Hardest to detect, highest false-positive risk.' },
  { id: 'hey-jarvis', text: 'Hey Jarvis', note: 'The two-word form most wake models are trained on.' },
  { id: 'jarvis-wake-up', text: 'Jarvis, wake up', note: 'Carries an imperative. Good for across-the-room.' },
  { id: 'okay-jarvis', text: 'Okay Jarvis', note: 'Casual entry. Tests a filled pause before the name.' },
];

export const CONDITIONS = [
  { id: 'normal', label: 'Normal', hint: 'Quiet room, normal distance, normal voice.' },
  { id: 'tv', label: 'TV in background', hint: 'Something playing. The bench only labels — you position yourself.' },
  { id: 'across-room', label: 'Across the room', hint: 'Stand where you actually call from. Not at the laptop.' },
];

/* ------------------------------------------------------------------ *
 * BENCH 2 — supplied speech sentence
 * ------------------------------------------------------------------ */

export const SPEECH_SENTENCE = {
  id: 'speech-level',
  text: 'Jarvis, give me the status of the Systems Page, then set a timer for twenty minutes and remind me when the pasta is done.',
  note: 'Read this at your normal dictation volume. Do not lean in, do not perform.',
};

/* ------------------------------------------------------------------ *
 * BENCH 3 — dictation passages
 * ------------------------------------------------------------------ */

export const PASSAGES = [
  {
    id: 'plain-01',
    title: 'Plain sentences',
    kind: 'Plain',
    text: 'The machine is on the desk in the back room. I left the window open because the fan is loud. There is a cable behind the monitor that keeps working loose, and I keep forgetting to fix it.',
    why: 'Baseline. No jargon, no numbers — if this scores badly, the problem is the microphone, not the vocabulary.',
  },
  {
    id: 'cmd-01',
    title: 'A JARVIS command',
    kind: 'Command',
    text: 'Jarvis, set a timer for twenty minutes and remind me when the pasta is done.',
    why: 'The canonical command shape: wake phrase, verb, object, condition.',
  },
  {
    id: 'cmd-02',
    title: 'Chained commands',
    kind: 'Command',
    text: 'Jarvis, open the Systems Page, check whether Build fifty-two is still staged, and if it is, tell me what is blocking the deployment.',
    why: 'Multi-clause. Tests whether the recogniser holds a sentence together across commas.',
  },
  {
    id: 'vocab-01',
    title: 'JARVIS vocabulary',
    kind: 'Vocabulary',
    text: 'FORGE is the build system, Habitat is where the builds live, and the Systems Page is the only place that shows a burn class without me asking for it.',
    why: 'Proper nouns the recogniser has never seen. Expect damage here — that is the finding.',
  },
  {
    id: 'courses-01',
    title: 'Course names',
    kind: 'Proper nouns',
    text: 'This term I am carrying CST8182 Networking, CST8207 Linux, CST8202 Windows, ENL1004 Communications, and DSN2003 AI Creativity, Impact and Ethics.',
    why: 'Alphanumeric course codes are the worst case for ASR. A low score here is normal and still useful.',
  },
  {
    id: 'numbers-01',
    title: 'Numbers and times',
    kind: 'Numbers',
    text: 'Set the review for Tuesday the fourteenth at four forty-five in the afternoon, then again on Thursday the twenty-third at nine oh five in the morning, and give me thirty minutes of warning before each one.',
    why: 'Times and dates. Scored case-insensitively with number words folded to digits.',
  },
  {
    id: 'messy-01',
    title: 'The way I actually talk',
    kind: 'Messy',
    text: "Okay so what I need is, uh, put the scaffold thing on the calendar for Tuesday, no, wait, Wednesday, and then check whether the approval actually went through because I don't think it did, and if it didn't, can you just, I don't know, nudge whoever is supposed to be doing that, and don't let me forget about the pasta.",
    why: 'Filled pauses, self-corrections, a trailing request. This is the honest fixture.',
  },
  {
    id: 'tech-01',
    title: 'Technical dictation',
    kind: 'Technical',
    text: 'The container is listening on port eight thousand eighty, the health check is failing on the read replica, and the certificate expires on the eleventh of March.',
    why: 'Ports, plurals and dates in one breath. Common in a real build report.',
  },
  {
    id: 'long-01',
    title: 'One long breath',
    kind: 'Long sentence',
    text: 'When the timer finishes, stop whatever is playing, tell me the pasta is done, and if I do not answer within two minutes, say it again louder and then send it to my phone.',
    why: 'A single sentence with three conditionals. Tests whether the wake chain survives length.',
  },
  {
    id: 'names-01',
    title: 'Names and casing',
    kind: 'Mixed case',
    text: 'Send it to Sam, copy in Price, and put the note on the JARVIS board under MILK two output.',
    why: 'Names and project words the model will guess at. Casing is normalised away by the scorer.',
  },
];

/* ------------------------------------------------------------------ *
 * BENCH 4 — text-to-speech test lines
 * ------------------------------------------------------------------ */

export const TTS_LINES = [
  {
    id: 'greeting',
    label: 'Greeting',
    text: 'Good evening, Sam. Systems are nominal. Five builds are green and the last deployment cleared at six forty-two.',
    why: 'First impression. Does it sound like an assistant or like a train announcement?',
  },
  {
    id: 'status',
    label: 'Status report',
    text: 'Status report. Build fifty-two is staged and waiting on your review. Build sixty-one is blocked on a microphone measurement. Build sixty-five is queued behind it.',
    why: 'The line you will hear most often. Listen for how it handles numbers.',
  },
  {
    id: 'alert',
    label: 'Alert',
    text: 'Alert. The backup drive has been offline for four hours. This is not a drill.',
    why: 'Urgency without panic. A voice that cannot sound an alarm cannot run your house.',
  },
  {
    id: 'long',
    label: 'Long sentence',
    text: 'I have finished the overnight compile, the three failing tests are now passing, and the only thing still open is the microphone report, which needs you in the room to complete.',
    why: 'Breath control and clause handling over a full sentence.',
  },
];

export const DEFAULT_CUSTOM_LINE = 'Listen carefully, because I am only going to say this once.';

/* ------------------------------------------------------------------ *
 * Export metadata
 * ------------------------------------------------------------------ */

export const APP = {
  name: 'JARVIS VOICE LAB',
  id: 'jarvis-voice-lab',
  version: '1.0.0',
  aboutMeasurements: 'A JARVIS VOICE LAB export for import into JARVIS (Builds 52 / 61 / 65 gates).',
  aboutFixtures: 'A JARVIS VOICE LAB export for import into JARVIS (Builds 52 / 61 / 65 gates). Scored dictation pairs and wake-attempt records, one record per row.',
  aboutVoicePicks: 'A JARVIS VOICE LAB export for import into JARVIS (Builds 52 / 61 / 65 gates). Voice ratings and the chosen favourite.',
};
