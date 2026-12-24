/* Mikrofon ovozini 40 ms lik bo'laklarda sahifaga uzatadi (AudioWorklet). 40 ms 44.1 va 48 kHz da ham 16 kHz ga qoldiqsiz bo'linadi:
 * bo'laklar orasida namuna yo'qolmaydi. */
class MicTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(Math.round(sampleRate / 25)); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice()); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('mic-tap', MicTap);
