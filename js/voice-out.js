/*
 * Agent ovozini uzluksiz chiqarish (AudioWorklet, 24 kHz). Google ovozni notekis bo'laklarda yuboradi va u internetda kechikishi mumkin.
 * Bo'laklar bitta navbatga ulanadi: oralig'ida "chiq" etgan tovush yo'q. Gap boshida ozgina zaxira yig'iladi; zaxira tugasa, so'z
 * o'rtasida mayda-mayda uzilish o'rniga bitta silliq to'xtash bo'ladi va zaxira kattalashadi.
 *
 * Kiradi: Int16Array (ovoz), 'end' (gap to'liq keldi), 'clear' (mijoz gapni bo'ldi).   Chiqadi: { breaks, gap (soniya) }, 'idle' (aytib bo'ldi).
 */
const START = 0.25, MAX = 1, PATIENCE = 0.5;     // soniya: boshlang'ich zaxira, eng katta zaxira, "gap tugadi" belgisi kelmasa qancha kutiladi

class VoiceOut extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = []; this.at = 0; this.have = 0;
    this.reserve = START * sampleRate;
    this.busy = this.playing = this.starved = this.cut = false; this.ended = true;
    this.waited = 0; this.silent = 0; this.breaks = 0; this.gap = 0;
    this.port.onmessage = ({ data }) => (data === 'end' ? this.ended = true : data === 'clear' ? this.cut = true : this.push(data));
  }
  push(chunk) {
    if (this.cut) this.drop();
    this.queue.push(chunk); this.have += chunk.length;
    this.busy = true; this.ended = false; this.waited = 0;
    if (!this.starved) return;
    this.starved = false;                         // gap o'rtasida tugagan edi, davomi kechikib keldi
    this.breaks++; this.gap += this.silent;
    this.port.postMessage({ breaks: this.breaks, gap: this.gap / sampleRate });
  }
  drop() { this.queue = []; this.at = 0; this.have = 0; this.playing = this.starved = this.cut = false; this.ended = true; }
  // out ni navbatdan to'ldiradi; from -> to — balandlik (boshlanish va to'xtash silliq bo'lsin)
  fill(out, from, to) {
    let i = 0;
    for (; i < out.length && this.queue.length; i++) {
      out[i] = this.queue[0][this.at++] / 32768 * (from + (to - from) * i / out.length);
      if (this.at === this.queue[0].length) { this.queue.shift(); this.at = 0; }
    }
    this.have -= i;
  }
  process(inputs, outputs) {
    const out = outputs[0][0], n = out.length;
    if (this.cut) {
      if (this.playing) this.fill(out, 1, 0);
      this.drop();
    } else if (!this.playing) {
      this.waited += n; this.silent += n;
      const enough = this.ended || this.have >= this.reserve || (!this.starved && this.waited > PATIENCE * sampleRate);
      if (this.have && enough) { this.playing = true; this.starved = false; this.fill(out, 0, 1); }
    } else if (!this.ended && this.have < 3 * n) {   // zaxira tugayapti, davomi hali yo'q
      this.fill(out, 1, 0);
      this.playing = false; this.starved = true; this.silent = this.waited = 0;
      this.reserve = Math.min(MAX * sampleRate, this.reserve * 2);
    } else this.fill(out, 1, 1);
    if (this.busy && this.ended && !this.have) { this.busy = this.playing = this.starved = false; this.port.postMessage('idle'); }
    return true;
  }
}
registerProcessor('voice-out', VoiceOut);
