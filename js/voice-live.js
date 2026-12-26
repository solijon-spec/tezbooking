/*
 * Gemini Live bilan gaplashish protokoli (WebSocket) — brauzerda ham, Node'da ham ishlaydi.
 * Mikrofon/karnay yoki telefon haqida hech narsa bilmaydi: ovoz PCM16 bo'lib kiradi va chiqadi. Shuning uchun telefon ko'prigi ham
 * aynan shu klassdan foydalanadi (server/voice/README.md).
 *
 *   const live = new VoiceLive({ url, setup, onReady, onAudio(Int16Array 24 kHz), onAudioEnd(), onInterrupted(), onText({ who, text }), onTurnEnd(),
 *                                onTool(name, args) -> Promise<natija>, onEndCall(), onClose({ code, reason }) });
 *   live.connect();  live.sendAudio(int16, 16000);  live.sendText('...');  live.close();
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TB_VOICE = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  function toBase64(int16) {
    const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(s);
  }
  function fromBase64(b64) {
    const s = atob(b64), bytes = new Uint8Array(s.length & ~1);
    for (let i = 0; i < bytes.length; i++) bytes[i] = s.charCodeAt(i);
    return new Int16Array(bytes.buffer);
  }
  // Float32 [-1..1] (from Hz) -> Int16 (to Hz). Pastga tushirishda oraliqdagi namunalar o'rtachasi olinadi (shovqin bukilib qolmasin)
  function resample(input, from, to) {
    const step = from / to, out = new Int16Array(Math.floor(input.length / step));
    for (let i = 0; i < out.length; i++) {
      const a = Math.floor(i * step), b = Math.max(a + 1, Math.min(input.length, Math.floor((i + 1) * step)));
      let sum = 0;
      for (let j = a; j < b; j++) sum += input[j];
      out[i] = Math.max(-1, Math.min(1, sum / (b - a))) * 32767;
    }
    return out;
  }

  // Matnda aytilgan dollar narxlaridan qidiruv natijasida YO'QLARI. Raqam bilan yozilganini tutadi, so'z bilan aytilganini ("ming besh yuz
  // dollar") tutmaydi — bu nazorat belgisi, kafolat emas. known: qidiruv qaytargan narxlar va mijoz aytgan byudjet.
  function unknownPrices(text, known) {
    const out = [];
    const re = /\$\s*(\d[\d\s.,]*)|(\d[\d\s.,]*)\s*(?:\$|usd|dollar|доллар)/gi;
    let m;
    while ((m = re.exec(String(text || '')))) {
      const n = Number((m[1] || m[2]).replace(/[.,]\d{1,2}(?=\s*$)/, '').replace(/\D/g, ''));
      if (n >= 50 && !known.some(k => Math.abs(k - n) <= k * 0.005)) out.push(n);
    }
    return out;
  }

  // Jimlik nazorati: Gemini o'zi gap boshlamaydi, faqat eshitganiga javob beradi. Qidiruv cho'zilsa yoki mijoz jim qolsa, unga shu
  // yerdan ishora boradi (ko'rsatmada: [SYSTEM] — mijozning gapi emas). Javob bo'lmasa, uchinchi ishorada xayrlashadi.
  const NUDGE = {
    open: '[SYSTEM] The line is open and the client is waiting. Greet them first.',
    searching: '[SYSTEM] The search is still running. Break the silence in a few words, or ask one relevant question. Name no hotel or price.',
    silent: '[SYSTEM] The client has said nothing for a while. Ask briefly and kindly whether they can hear you or need a moment.',
    bye: '[SYSTEM] The client is still silent. Save the lead if anything is known about their trip, say a short goodbye and call end_call.'
  };
  // limits: { open, searching, silent (ms), tries } va nudge — saytdagi yordamchi (js/voice-owner.js) o'zinikini beradi
  class Silence {
    constructor(send, { nudge = NUDGE, open = 4000, searching = 6000, silent = 9000, tries = 3 } = {}) {
      this.send = send; this.o = { nudge, open, searching, silent, tries };
      this.quiet = 0; this.asked = 0; this.open = false;
    }
    heard() { this.quiet = 0; this.asked = 0; this.open = true; }        // mijoz gapirdi
    // Har ms millisekundda chaqiriladi. true — hech kim yo'q, go'shakni qo'yish kerak
    tick(ms, { speaking, searching }) {
      const { nudge, tries } = this.o;
      if (speaking) { this.quiet = 0; this.open = true; return false; }
      this.quiet += ms;
      if (this.quiet < (!this.open ? this.o.open : searching ? this.o.searching : this.o.silent)) return false;
      this.quiet = 0;
      if (!this.open) { this.open = true; this.send(nudge.open); return false; }
      if (searching) { this.send(nudge.searching); return false; }
      if (++this.asked > tries) return true;
      this.send(this.asked < tries ? nudge.silent : nudge.bye);
      return false;
    }
  }

  class VoiceLive {
    constructor(opts) {
      this.o = opts;
      this.WS = opts.WebSocketImpl || WebSocket;
      this.ready = false;
      this.cancelled = new Set();
      this.spoke = false;             // model shu navbatda gapirdimi (pastda: SILENT / WHEN_IDLE)
    }
    connect() {
      const ws = this.ws = new this.WS(this.o.url);
      ws.binaryType = 'arraybuffer';                     // Gemini JSON'ni ikkilik kadrda yuboradi
      ws.onopen = () => this.send({ setup: this.o.setup });
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); } catch (e) { return; }
        this.handle(msg);
      };
      ws.onclose = (ev) => { this.ready = false; this.fire('onClose', { code: ev.code, reason: ev.reason || '' }); };
    }
    fire(name, ...args) { if (typeof this.o[name] === 'function') return this.o[name](...args); }
    send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }
    sendAudio(int16, rate) {
      if (this.ready && int16.length) this.send({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=' + rate, data: toBase64(int16) } } });
    }
    sendText(text) { if (this.ready) this.send({ realtimeInput: { text } }); }
    endAudio() { if (this.ready) this.send({ realtimeInput: { audioStreamEnd: true } }); }
    close() { if (this.ws) this.ws.close(1000); }

    handle(msg) {
      if (msg.setupComplete) { this.ready = true; this.fire('onReady'); }
      const c = msg.serverContent;
      if (c) {
        if (c.interrupted) this.fire('onInterrupted');
        ((c.modelTurn && c.modelTurn.parts) || []).forEach(p => {
          if (p.inlineData && p.inlineData.data) { this.spoke = true; this.fire('onAudio', fromBase64(p.inlineData.data)); }
        });
        if (c.inputTranscription && c.inputTranscription.text) this.fire('onText', { who: 'client', text: c.inputTranscription.text });
        if (c.outputTranscription && c.outputTranscription.text) this.fire('onText', { who: 'agent', text: c.outputTranscription.text });
        if (c.generationComplete || c.turnComplete) this.fire('onAudioEnd');       // gapning ovozi to'liq keldi
        if (c.turnComplete || c.interrupted) { this.spoke = false; this.fire('onTurnEnd'); }
      }
      if (msg.toolCall) (msg.toolCall.functionCalls || []).forEach(f => this.runTool(f));
      if (msg.toolCallCancellation) (msg.toolCallCancellation.ids || []).forEach(id => this.cancelled.add(id));
    }

    async runTool(f) {
      let response;
      if (f.name === 'end_call') { response = { ok: true }; }
      else {
        try { response = await this.o.onTool(f.name, f.args || {}); }
        catch (e) { response = { status: 'unavailable', note: "Tizim javob bermadi. Paket yoki narx aytma, menejer bog'lanishini ayt." }; }
      }
      if (this.cancelled.delete(f.id)) return;
      // Qidiruv natijasi — model gapini tugatgach aytiladi. Lead yozish va go'shakni qo'yish: model shu navbatda gapirib bo'lgan bo'lsa jim
      // (aks holda Gemini bir gapni ikki marta aytadi), gapirmagan bo'lsa — javobidan keyin davom etadi.
      const scheduling = f.name !== 'search_packages' && this.spoke ? 'SILENT' : 'WHEN_IDLE';
      this.send({ toolResponse: { functionResponses: [{ id: f.id, name: f.name, response, scheduling }] } });
      if (f.name === 'end_call') this.fire('onEndCall');
    }
  }

  return { VoiceLive, Silence, resample, toBase64, fromBase64, unknownPrices };
});
