/*
 * Brauzerda mikrofon va karnay: /voice sinov sahifasi (js/voice.js) va saytdagi mikrofon tugmasi (js/voice-owner.js) uchun umumiy.
 * js/voice-live.js dan keyin ulanadi.
 *
 *   const speaker = await openSpeaker({ phone, onQuality });  speaker.play(int16 24 kHz), end(), stop(), speaking(), whenDone(cb), close()
 *   const mic = await openMic();  await mic.listen(16000, (int16, rate, peak) => {});  mic.close()
 */
(function () {
  'use strict';
  const { resample } = window.TB_VOICE;

  // Alohida 24 kHz kontekst: Gemini ovozi shu tezlikda keladi, karnay tezligiga brauzerning o'zi sifatli o'tkazadi.
  async function openSpeaker({ phone = false, onQuality = () => {} } = {}) {
    const ctx = new AudioContext({ sampleRate: 24000, latencyHint: 'balanced' });
    try { await ctx.audioWorklet.addModule('js/voice-out.js?v=20261224b'); } catch (e) { ctx.close(); throw e; }
    const node = new AudioWorkletNode(ctx, 'voice-out', { numberOfInputs: 0, outputChannelCount: [1] });
    if (phone) {                          // telefon eshittiradigan oraliq: 300–3400 Hz
      node.connect(new BiquadFilterNode(ctx, { type: 'highpass', frequency: 300 }))
        .connect(new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 3400 })).connect(ctx.destination);
    } else node.connect(ctx.destination);
    let speaking = false, done = null;
    const quality = { breaks: 0, gap: 0, cuts: 0 };
    node.port.onmessage = ({ data }) => {
      if (data !== 'idle') { Object.assign(quality, data); return onQuality(quality); }
      speaking = false;
      if (done) done();
    };
    return {
      speaking: () => speaking,
      play(int16) { speaking = true; node.port.postMessage(int16, [int16.buffer]); },
      end() { node.port.postMessage('end'); },
      stop() {
        if (speaking) { quality.cuts++; onQuality(quality); }
        node.port.postMessage('clear');
      },
      // Boshlangan gap oxirigacha eshitilgach (yoki 30 soniyadan keyin) chaqiradi
      whenDone(cb) { if (speaking) { done = cb; setTimeout(cb, 30000); } else cb(); },
      close() { ctx.close(); }
    };
  }

  // Ruxsat berilmasa yoki mikrofon bo'lmasa — getUserMedia xatosi (NotAllowedError, NotFoundError)
  async function openMic() {
    const ctx = new AudioContext();       // bosilgan zahoti ochiladi: ruxsat so'ralguncha kutilsa, ba'zi brauzerlar uni jim qoldiradi
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) { ctx.close(); throw e; }
    let closed = false;
    return {
      async listen(rate, onPcm) {
        await ctx.audioWorklet.addModule('js/voice-mic.js?v=20261224b');
        if (closed) return;
        const tap = new AudioWorkletNode(ctx, 'mic-tap', { numberOfOutputs: 0 });
        tap.port.onmessage = ({ data }) => {
          let peak = 0;
          for (const v of data) peak = Math.max(peak, Math.abs(v));
          onPcm(resample(data, ctx.sampleRate, rate), rate, peak);
        };
        new MediaStreamAudioSourceNode(ctx, { mediaStream: stream }).connect(tap);
      },
      close() { closed = true; stream.getTracks().forEach(t => t.stop()); ctx.close(); }
    };
  }

  Object.assign(window.TB_VOICE, { openSpeaker, openMic });
})();
