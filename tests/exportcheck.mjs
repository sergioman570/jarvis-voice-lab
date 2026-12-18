// Exercise the real export builders against a realistic session.
import { buildMeasurements, buildFixtures, buildVoicePicks } from '../js/exports.js';
import { PASSAGES, TTS_LINES } from '../js/content.js';

const measure = { deviceLabel:'MacBook Pro Microphone', floor:-64.2, floorPeak:-58.0, floorAt:'2026-12-18T03:00:00.000Z', speech:-21.5, speechPeak:-12.3, speechAt:'2026-12-18T03:01:00.000Z', latencyMs:142.5, latencySamples:[138,141,148], latencyAt:'2026-12-18T03:02:00.000Z' };
const wake = { attempts:[
  { id:'a1', phrase:'Hey Jarvis', customPhrase:false, attemptNumber:1, condition:'normal', mode:'auto', verdict:'match', recognised:'hey jarvis', similarity:1, latencyMs:131, transcripts:['hey jarvis'], durationMs:1600, onDevice:true, clipId:'c1', clipPersisted:true, deviceLabel:'MacBook Pro Microphone', at:'2026-12-18T03:03:00.000Z' },
  { id:'a2', phrase:'Jarvis', customPhrase:false, attemptNumber:1, condition:'tv', mode:'manual', verdict:'miss', recognised:null, similarity:null, latencyMs:null, transcripts:[], durationMs:1200, onDevice:null, clipId:null, clipPersisted:false, deviceLabel:'MacBook Pro Microphone', at:'2026-12-18T03:04:00.000Z' }
], condition:'normal', mode:'auto' };
const dict = { best:{'plain-01':{wer:0.045,mode:'auto',at:'2026-12-18T03:05:00.000Z',deviceLabel:'MacBook Pro Microphone'}}, results:[
  { id:'d1', passageId:'plain-01', mode:'auto', target:'The machine is on the desk.', recognised:'the machine is on the desk', wer:0.045, refWords:6, hypWords:6, subs:0, dels:0, ins:0, deviceLabel:'MacBook Pro Microphone', at:'2026-12-18T03:05:00.000Z' }
] };
const voice = { ratings:{ Samantha:{greeting:5,status:4}, Daniel:{greeting:3} }, notes:{}, failed:{ BadVoice:{at:'2026-12-18T03:06:00.000Z', reason:'No audio started within 1.8 s'} }, favourite:'Samantha', rate:1, pitch:1 };

const m = buildMeasurements(measure, { deviceLabel:'MacBook Pro Microphone', trackInfo:{ settings:{ sampleRate:48000, channelCount:1, echoCancellation:false } } }, { mic:{available:true}, hasAudioContext:true });
const f = buildFixtures(wake, dict, PASSAGES, 'MacBook Pro Microphone');
const v = buildVoicePicks(voice, TTS_LINES);

console.log('--- measurements ok:', m.ok, '| filename:', m.filename);
console.log('  _about:', m.payload._about);
console.log('  device:', m.payload.device.label, '| headroom:', m.payload.headroomDb, '| units:', m.payload.units.level);
console.log('  latency isEstimate:', m.payload.latencyEstimate.isEstimate);

console.log('--- fixtures ok:', f.ok, '| filename:', f.filename);
console.log('  counts:', JSON.stringify(f.payload.counts));
console.log('  wake[0] keys:', Object.keys(f.payload.wake[0]).join(', '));
console.log('  wake[0] mode/result:', f.payload.wake[0].mode, f.payload.wake[0].result);
console.log('  wake[1] latencyKind:', f.payload.wake[1].latencyKind);
console.log('  dict[0] werDisplay:', f.payload.dictation[0].werDisplay);

console.log('--- voicePicks ok:', v.ok, '| filename:', v.filename);
console.log('  voices:', v.payload.voices.length, '| favourite:', v.payload.favourite, '| failed:', v.payload.failedVoices.length);

// Empty guards
console.log('--- empty guards ---');
console.log('  empty measurements:', buildMeasurements({}, {}, {}).ok, buildMeasurements({}, {}, {}).reason);
console.log('  empty fixtures:', buildFixtures({attempts:[]},{results:[]},PASSAGES,null).ok);
console.log('  empty voicePicks:', buildVoicePicks({ratings:{},favourite:null},TTS_LINES).ok);

// Verify JSON round-trips
const txt = JSON.stringify(f.payload);
const back = JSON.parse(txt);
console.log('--- JSON round-trip records:', back.wake.length + back.dictation.length);
