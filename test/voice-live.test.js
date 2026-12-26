'use strict';

// Gemini Live protokoli (js/voice-live.js): soxta WebSocket bilan — Google'ga so'rov ketmaydi
const test = require('node:test');
const assert = require('node:assert/strict');
const { VoiceLive, Silence, resample, toBase64, fromBase64, unknownPrices } = require('../js/voice-live.js');

function connect(opts = {}) {
  const sent = [], events = [];
  class FakeWS {
    constructor(url) { this.url = url; this.readyState = 0; }
    send(s) { sent.push(JSON.parse(s)); }
    close(code) { this.readyState = 3; this.onclose({ code }); }
  }
  const on = (name) => (...a) => { events.push([name, ...a]); };
  const live = new VoiceLive(Object.assign({ url: 'wss://x', setup: { model: 'models/m' }, WebSocketImpl: FakeWS,
    onReady: on('ready'), onAudio: on('audio'), onInterrupted: on('interrupted'), onText: on('text'), onTurnEnd: on('turn'), onEndCall: on('end'), onClose: on('close') }, opts));
  live.connect();
  live.ws.readyState = 1; live.ws.onopen();
  // Gemini JSON'ni ikkilik kadrda yuboradi
  const recv = (obj) => live.ws.onmessage({ data: new TextEncoder().encode(JSON.stringify(obj)).buffer });
  return { live, sent, events, recv };
}
const tick = () => new Promise(r => setImmediate(r));

test('voice live: setup goes first, audio only after setupComplete, binary frames are decoded', () => {
  const { live, sent, events, recv } = connect();
  assert.deepEqual(sent, [{ setup: { model: 'models/m' } }]);
  live.sendAudio(new Int16Array([1, -2]), 16000);
  assert.equal(sent.length, 1, 'sozlama tasdiqlanguncha ovoz yuborilmaydi');
  recv({ setupComplete: {} });
  live.sendAudio(new Int16Array([1, -2, 300]), 8000);
  assert.equal(sent[1].realtimeInput.audio.mimeType, 'audio/pcm;rate=8000');
  assert.deepEqual([...fromBase64(sent[1].realtimeInput.audio.data)], [1, -2, 300]);
  recv({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: toBase64(new Int16Array([7, 8])) } }] }, outputTranscription: { text: 'Salom' } } });
  recv({ serverContent: { interrupted: true } });
  assert.deepEqual(events.map(e => e[0]), ['ready', 'audio', 'text', 'interrupted', 'turn']);
  assert.deepEqual([...events[1][1]], [7, 8]);
});

test('voice live: the player is told when the whole reply has arrived, so a short reply is not held back', () => {
  let ends = 0;
  const { recv } = connect({ onAudioEnd: () => ends++ });
  recv({ setupComplete: {} });
  recv({ serverContent: { generationComplete: true } });
  assert.equal(ends, 1);
  recv({ serverContent: { interrupted: true } });
  assert.equal(ends, 1);
  recv({ serverContent: { turnComplete: true } });
  assert.equal(ends, 2);
});

test('voice live: tool result returns with the call id; a cancelled call is not answered; a failed search never yields packages', async () => {
  let release;
  const { sent, recv } = connect({ onTool: (name, args) => {
    if (args.fail) return Promise.reject(new Error('500'));
    return new Promise(r => { release = () => r({ status: 'found' }); });
  } });
  recv({ setupComplete: {} });
  recv({ toolCall: { functionCalls: [{ id: 'a', name: 'search_packages', args: {} }] } });
  release(); await tick();
  assert.deepEqual(sent.at(-1).toolResponse.functionResponses, [{ id: 'a', name: 'search_packages', response: { status: 'found' }, scheduling: 'WHEN_IDLE' }]);
  const n = sent.length;
  recv({ toolCall: { functionCalls: [{ id: 'b', name: 'search_packages', args: {} }] } });
  recv({ toolCallCancellation: { ids: ['b'] } });
  release(); await tick();
  assert.equal(sent.length, n, 'bekor qilingan chaqiruvga javob ketmaydi');
  recv({ toolCall: { functionCalls: [{ id: 'c', name: 'search_packages', args: { fail: true } }] } });
  await tick();
  assert.equal(sent.at(-1).toolResponse.functionResponses[0].response.status, 'unavailable');
});

test('voice live: save_lead and end_call stay silent when the model has already spoken in this turn', async () => {
  const { sent, events, recv } = connect({ onTool: async () => ({ saved: true }) });
  recv({ setupComplete: {} });
  recv({ toolCall: { functionCalls: [{ id: '1', name: 'save_lead', args: {} }] } });
  await tick();
  assert.equal(sent.at(-1).toolResponse.functionResponses[0].scheduling, 'WHEN_IDLE');
  recv({ serverContent: { modelTurn: { parts: [{ inlineData: { data: toBase64(new Int16Array([1])) } }] } } });
  recv({ toolCall: { functionCalls: [{ id: '2', name: 'end_call', args: {} }] } });
  await tick();
  assert.equal(sent.at(-1).toolResponse.functionResponses[0].scheduling, 'SILENT');
  assert.equal(events.at(-1)[0], 'end');
});

test('voice live: resample keeps the length ratio and the level', () => {
  const out = resample(new Float32Array(4800).fill(0.5), 48000, 16000);
  assert.equal(out.length, 1600);
  assert.ok(out.every(v => Math.abs(v - 16383) <= 1));
  assert.equal(resample(new Float32Array(4410), 44100, 8000).length, 800);
  assert.equal(resample(new Float32Array([2]), 1, 1)[0], 32767, 'cheklanadi, aylanib ketmaydi');
});

test('voice live: a dollar price the search did not return is flagged', () => {
  assert.deepEqual(unknownPrices('Rixos jami $1 980, yoki 1 750 dollar', [1980, 1750]), []);
  assert.deepEqual(unknownPrices('Hozir 1,500 dollarga bor, 7 kecha 2 kishi', [1980]), [1500]);
  assert.deepEqual(unknownPrices('$1980.00', [1980]), []);
  assert.deepEqual(unknownPrices('5 yulduz, 12 yanvar, 24 000 000 so\'m', [1980]), []);
});

test('voice silence: the agent opens the talk, breaks a long search, checks on a silent client and finally hangs up', () => {
  const said = [];
  const q = new Silence((t) => said.push(t));
  const wait = (sec, state = {}) => { let end = false; for (let i = 0; i < sec * 2; i++) end = q.tick(500, state) || end; return end; };
  wait(3); assert.equal(said.length, 0);
  wait(1); assert.match(said[0], /Greet/);
  wait(20, { speaking: true }); assert.equal(said.length, 1, 'agent gapirayotganda ishora yo\'q');
  wait(6, { searching: true }); assert.match(said[1], /still running/);
  q.heard();
  wait(8.5); assert.equal(said.length, 2);
  wait(1); assert.match(said[2], /hear you/);
  q.heard();
  assert.equal(wait(27), false);
  assert.deepEqual(said.slice(3).map(t => /hear you/.test(t) ? 'ask' : 'bye'), ['ask', 'ask', 'bye']);
  assert.equal(wait(9), true);
  assert.ok(said.every(t => t.startsWith('[SYSTEM] ')));
});

test('Silence: the panel on the site can use its own limits and lines', () => {
  const sent = [], q = new Silence((x) => sent.push(x), { nudge: { open: 'salom', searching: 'qidiryapman' }, open: 1000, searching: 3000, silent: 5000, tries: 0 });
  const wait = (ms, st) => { let over = false; for (let i = 0; i < ms; i += 250) over = q.tick(250, Object.assign({ speaking: false, searching: false }, st)) || over; return over; };
  wait(1000);
  wait(3000, { searching: true });
  assert.deepEqual(sent, ['salom', 'qidiryapman']);
  assert.equal(wait(4750), false);
  assert.equal(wait(250), true, 'savol bermasdan tugaydi');
  assert.equal(sent.length, 2);
});
