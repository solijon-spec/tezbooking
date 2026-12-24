/*
 * Ovozli agent sinovi (voice.html): mikrofon -> Gemini Live -> karnay. Telefon kerak emas.
 * Protokol — js/voice-live.js, bir martalik kalit va paket qidiruvi — server/voice (/api/admin/voice/*, owner panel sessiyasi bilan).
 */
(function () {
  'use strict';
  const { VoiceLive, resample, unknownPrices } = window.TB_VOICE;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const money = (n) => '$' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

  const ERRORS = {
    no_key: "Serverda Gemini kaliti yo'q. /etc/tezbooking.env fayliga GEMINI_API_KEY qo'shib, TezBooking'ni qayta ishga tushiring.",
    bad_key: "Google Gemini kalitini qabul qilmadi. Kalit to'g'ri nusxalanganini va AI Studio'da yoqilganini tekshiring.",
    gemini_quota: "Gemini kalitining limiti tugagan. Birozdan keyin qayta urining yoki AI Studio'da pullik tarifga o'ting.",
    gemini_unreachable: "Server Google'ga ulana olmadi. Birozdan keyin qayta urining.",
    gemini_error: "Google so'rovni rad etdi. Boshqa modelni tanlab ko'ring.",
    no_agency: "Faol tur firma topilmadi. Owner panelda firma qo'shing.",
    daily_limit: "Bugungi sinovlar limiti tugadi (VOICE_DAILY_CALLS).",
    mic: "Mikrofonga ruxsat berilmadi. Manzil satri yonidagi belgidan mikrofonni yoqing va qayta boshlang.",
    no_mic: "Mikrofon topilmadi. Uni ulang yoki pastdagi maydonga yozib gaplashing.",
    dropped: "Google bilan aloqa uzildi. Qayta boshlab ko'ring, takrorlansa boshqa modelni tanlang.",
    server: "Server javob bermadi. Birozdan keyin qayta urining."
  };
  const STEPS = { new: 'yangi', manager_call: "menejer qo'ng'iroq qiladi", send_offer: 'taklif yuborish', call_later: "keyinroq qo'ng'iroq", not_interested: 'qiziqmadi', do_not_call: "qo'ng'iroq qilinmasin" };

  async function api(path, body) {
    const res = await fetch('/api/admin/voice/' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'server'), { status: res.status, detail: data.detail });
    return data;
  }

  let call = null;                       // joriy suhbat: { live, ctx, stream, ... }

  // ---------- Holat ----------
  function state(title, sub) { $('state').textContent = title; $('state-sub').textContent = sub || ''; }
  function showError(e) {
    const code = e && (e.name === 'NotAllowedError' ? 'mic' : e.name === 'NotFoundError' ? 'no_mic' : e.message);
    $('error').textContent = (ERRORS[code] || ERRORS.server) + (e && e.detail ? ' (' + e.detail + ')' : '');
    $('error').hidden = false;
  }
  function gate(title, text, link) {
    $('gate-title').textContent = title; $('gate-text').textContent = text;
    $('gate-link').hidden = !link;
    $('gate').hidden = false; $('app').hidden = true;
  }

  // ---------- Suhbat matni ----------
  let bubble = null;
  function say(who, text) {
    if (bubble && bubble.who !== who) closeBubble();
    if (!bubble) {
      bubble = { who, text: '', node: el('li', who) };
      $('talk').append(bubble.node);
    }
    bubble.text += text;
    bubble.node.textContent = bubble.text.trim();
    bubble.node.scrollIntoView({ block: 'nearest' });
  }
  function closeBubble() {
    if (bubble && bubble.who === 'agent' && call) {
      const odd = unknownPrices(bubble.text, call.known);
      if (odd.length) bubble.node.append(el('span', 'vo-flag', "Qidiruvda yo'q narx: " + odd.map(money).join(', ')));
    }
    bubble = null;
  }
  const note = (text) => { closeBubble(); $('talk').append(el('li', 'note', text)); };

  // ---------- Ovoz chiqarish ----------
  function player(ctx, phone) {
    let out = ctx.destination, next = 0;
    const playing = new Set();
    if (phone) {                          // telefon eshittiradigan oraliq: 300–3400 Hz
      const hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 300 }), lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 3400 });
      hp.connect(lp).connect(ctx.destination);
      out = hp;
    }
    return {
      play(int16) {
        const buf = ctx.createBuffer(1, int16.length, 24000), ch = buf.getChannelData(0);
        for (let i = 0; i < int16.length; i++) ch[i] = int16[i] / 32768;
        const src = new AudioBufferSourceNode(ctx, { buffer: buf });
        src.connect(out);
        next = Math.max(next, ctx.currentTime + 0.04);
        src.start(next);
        next += buf.duration;
        playing.add(src);
        src.onended = () => playing.delete(src);
      },
      stop() { playing.forEach(s => s.stop()); playing.clear(); next = 0; },
      left: () => Math.max(0, next - ctx.currentTime)
    };
  }

  // ---------- Qo'ng'iroq ----------
  async function start() {
    $('error').hidden = true; $('talk').textContent = ''; bubble = null;
    $('found').replaceChildren(el('p', 'muted small', "Agent hali qidirmadi."));
    $('start').disabled = true;
    state('Ulanmoqda', 'Mikrofonga ruxsat so\'ralsa, ruxsat bering.');
    const phone = $('phone').checked;
    const c = call = { known: [], live: null, ctx: null, stream: null, timer: null, lateClose: null };
    try {
      c.ctx = new AudioContext();
      try {
        c.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (e) { if (e.name !== 'NotFoundError') throw e; showError(e); }      // mikrofonsiz — yozib gaplashsa bo'ladi
      const s = await api('session', { agencyId: $('agency').value, voice: $('voice').value, model: $('model').value,
        leadText: $('lead').value.trim(), leadSource: $('lead-source').value });
      if (call !== c) return;
      c.id = s.callId;
      const speaker = player(c.ctx, phone);
      c.live = new VoiceLive({
        url: s.url, setup: s.setup,
        onReady: () => { state('Gaplashing', phone ? 'Ovoz telefondagidek toraytirilgan.' : 'Agent gapirayotganda ham gapini bo\'lsangiz bo\'ladi.'); $('type').hidden = false; },
        onAudio: (pcm) => speaker.play(pcm),
        onInterrupted: () => speaker.stop(),
        onText: ({ who, text }) => say(who, text),
        onTurnEnd: closeBubble,
        onTool: (name, args) => tool(c, name, args),
        // Xayrlashuv oxirigacha eshitilsin, keyin aloqa uziladi
        onEndCall: () => { c.lateClose = setTimeout(() => stop('Agent suhbatni tugatdi'), speaker.left() * 1000 + 1500); },
        onClose: ({ code, reason }) => {
          if (call !== c) return;
          if (code !== 1000) showError(Object.assign(new Error('dropped'), { detail: [code, reason].filter(Boolean).join(' ').slice(0, 160) }));
          stop('Aloqa uzildi');
        }
      });
      c.live.connect();
      if (c.stream) {
        await c.ctx.audioWorklet.addModule('js/voice-mic.js');
        if (call !== c) return;
        const mic = new AudioWorkletNode(c.ctx, 'mic-tap', { numberOfOutputs: 0 });
        const rate = phone ? 8000 : 16000;
        mic.port.onmessage = ({ data }) => {
          if (call !== c) return;
          let peak = 0;
          for (const v of data) peak = Math.max(peak, Math.abs(v));
          $('level').value = peak;
          c.live.sendAudio(resample(data, c.ctx.sampleRate, rate), rate);
        };
        new MediaStreamAudioSourceNode(c.ctx, { mediaStream: c.stream }).connect(mic);
      }
      const t0 = Date.now();
      c.timer = setInterval(() => {
        const sec = Math.floor((Date.now() - t0) / 1000);
        $('start').textContent = 'Tugatish · ' + Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
        if (sec * 1000 > s.maxMs) stop('Suhbat vaqti tugadi');
      }, 500);
      $('start').textContent = 'Tugatish · 0:00';
      $('start').classList.add('is-on');
      $('settings').inert = true;
    } catch (e) {
      stop('Boshlanmadi');
      showError(e);
    } finally { $('start').disabled = false; }
  }

  function stop(title) {
    const c = call;
    if (!c) return;
    closeBubble();
    call = null;
    clearInterval(c.timer); clearTimeout(c.lateClose);
    if (c.live) c.live.close();
    if (c.stream) c.stream.getTracks().forEach(t => t.stop());
    if (c.ctx) c.ctx.close();
    $('start').textContent = 'Gaplashishni boshlash';
    $('start').classList.remove('is-on');
    $('settings').inert = false; $('type').hidden = true; $('level').value = 0;
    state(title || 'Suhbat tugadi', 'Yana boshlash uchun tugmani bosing.');
    refresh().catch(() => {});
  }

  async function tool(c, name, args) {
    if (name === 'search_packages') {
      note('Paket qidirilmoqda');
      if (Number(args.budget_usd)) c.known.push(Number(args.budget_usd));
      const r = await api('search', { callId: c.id, args });
      c.known.push(...r.prices);
      showFound(args, r);
      return r.result;
    }
    if (name === 'save_lead') {
      const r = await api('lead', { callId: c.id, args });
      if (r.result.saved) note('Lead yozildi');
      loadLeads().catch(() => {});
      return r.result;
    }
    return { error: 'unknown_function' };
  }

  // ---------- Natijalar ----------
  function showFound(args, r) {
    const box = $('found'), list = el('ul', 'vo-list');
    box.replaceChildren(el('p', 'small', [args.city || args.country, args.date + (args.date_to ? ' – ' + args.date_to : ''), args.nights + ' kecha', args.adults + ' katta',
      args.budget_usd ? money(args.budget_usd) + ' gacha' : ''].filter(Boolean).join(', ')));
    (r.result.packages || []).forEach(p => {
      const li = el('li');
      li.append(el('b', '', money(p.price_total_usd)), ' ', el('span', '', p.hotel + (p.stars ? ' ' + p.stars + '★' : '')),
        el('div', 'hint', [p.place, p.departure || p.check_in, p.nights, p.meal, p.seats].filter(Boolean).join(' · ')));
      list.append(li);
    });
    if (list.children.length) box.append(list);
    else box.append(el('p', 'muted small', { still_searching: 'Operatorlar hali javob bermadi.', unavailable: 'Operatorlar javob bermadi.' }[r.result.status] || 'Bu shartlar bilan paket topilmadi.'));
    const silent = r.operators.filter(o => o.status !== 'ok' && o.status !== 'empty').map(o => o.id + (o.error === 'needs_extension' ? ' (kengaytma kerak)' : ''));
    box.append(el('p', 'hint', 'Javob bergan operatorlar: ' + (r.operators.length - silent.length) + ' / ' + r.operators.length + (silent.length ? '. Javobsiz: ' + silent.join(', ') : '')));
  }

  async function loadLeads() {
    const { leads } = await api('leads');
    if (!leads.length) return $('leads').replaceChildren(el('p', 'muted small', "Hali lead yo'q. Suhbat oxirida agent o'zi yozadi."));
    const ul = el('ul', 'vo-list');
    leads.slice(0, 5).forEach(l => {
      const li = el('li');
      li.append(el('b', '', STEPS[l.status] || l.status), ' ', el('span', 'hint', new Date(l.createdAt).toLocaleString('ru-RU', { timeZone: 'Asia/Tashkent', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })),
        el('div', 'small', l.summary || l.text));
      const liked = l.offers.filter(o => o.liked);
      if (liked.length) li.append(el('div', 'hint', 'Yoqqani: ' + liked.map(o => o.hotel + ' ' + money(o.client) + ' (' + o.opId + ', netto ' + money(o.net) + ')').join('; ')));
      ul.append(li);
    });
    $('leads').replaceChildren(ul);
  }

  const options = (select, list, label, value) => { select.replaceChildren(...list.map(x => { const o = el('option', '', label(x)); o.value = value ? value(x) : x; return o; })); };
  let filled = false;
  async function refresh() {
    let c;
    try { c = await api('config'); }
    catch (e) {
      if (e.status === 401) return gate('Avval owner panelga kiring', "Bu sahifa Gemini limitingizni ishlatadi, shuning uchun faqat owner panel paroli bilan ochiladi. Kirgach, shu sahifaga qayting.", true);
      return gate('Server javob bermadi', "Birozdan keyin qayta tekshiring.", false);
    }
    if (!c.ready) return gate("Gemini kaliti qo'yilmagan", ERRORS.no_key, false);
    $('gate').hidden = true; $('app').hidden = false;
    if (!filled) {
      filled = true;
      options($('agency'), c.agencies, a => a.name + ' (+' + a.markup + '%)', a => a.id);
      if (c.defaultAgency) $('agency').value = c.defaultAgency;
      options($('voice'), c.voices, v => v);
      options($('model'), c.models, m => m + (m === 'gemini-3.8-live' ? " (o'zbek tili rasmiy)" : ''));
    }
    $('quota').textContent = 'Bugun yana ' + c.callsLeft + ' ta suhbat qilish mumkin.';
    await loadLeads();
  }

  $('start').addEventListener('click', () => (call ? stop('Suhbat tugadi') : start()));
  $('gate-retry').addEventListener('click', () => refresh());
  $('type').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('say').value.trim();
    if (!text || !call || !call.live) return;
    closeBubble(); say('client', text); closeBubble();
    call.live.sendText(text);
    $('say').value = '';
  });
  window.addEventListener('pagehide', () => stop());
  refresh();
})();
