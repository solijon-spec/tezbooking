/*
 * Ovozli agent sinovi (voice.html): mikrofon -> Gemini Live -> karnay. Telefon kerak emas.
 * Protokol — js/voice-live.js, bir martalik kalit va paket qidiruvi — server/voice (/api/admin/voice/*, owner panel sessiyasi bilan).
 */
(function () {
  'use strict';
  const { VoiceLive, Silence, resample, unknownPrices } = window.TB_VOICE;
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
    const res = await fetch('/api/admin/voice/' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: path === 'end' });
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
  // Alohida 24 kHz kontekst: Gemini ovozi shu tezlikda keladi, karnay tezligiga brauzerning o'zi sifatli o'tkazadi.
  async function player(phone, onQuality) {
    const ctx = new AudioContext({ sampleRate: 24000, latencyHint: 'balanced' });
    await ctx.audioWorklet.addModule('js/voice-out.js?v=20261224b');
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
      ctx, quality,
      speaking: () => speaking,
      play(int16) { speaking = true; node.port.postMessage(int16, [int16.buffer]); },
      end() { node.port.postMessage('end'); },
      stop() {
        if (speaking) { quality.cuts++; onQuality(quality); }
        node.port.postMessage('clear');
      },
      // Boshlangan gap oxirigacha eshitilgach (yoki 30 soniyadan keyin) chaqiradi
      whenDone(cb) { if (speaking) { done = cb; setTimeout(cb, 30000); } else cb(); }
    };
  }
  // Uzilish sababi ko'rinib tursin: internet kechikdimi yoki mikrofon agentning o'zini eshitib, gapini bo'ldimi
  function showQuality(q) {
    $('quality').textContent = [
      q.breaks ? 'Internetdan ovoz kechikdi: ' + q.breaks + ' marta, jami ' + q.gap.toFixed(1) + ' soniya.' : "Internet sababli uzilish yo'q.",
      q.cuts ? 'Agentning gapi bo\'lindi: ' + q.cuts + " marta. Siz gapirmagan paytda bo'linsa, naushnik taqing: mikrofon agentning ovozini eshityapti." : ''
    ].filter(Boolean).join(' ');
  }

  // ---------- Qo'ng'iroq ----------
  async function start() {
    $('error').hidden = $('copy').hidden = true; $('talk').textContent = ''; bubble = null;
    $('found').replaceChildren(el('p', 'muted small', "Agent hali qidirmadi."));
    $('start').disabled = true;
    state('Ulanmoqda', 'Mikrofonga ruxsat so\'ralsa, ruxsat bering.');
    const phone = $('phone').checked;
    const c = call = { known: [], searching: 0, quiet: null, live: null, ctx: null, speaker: null, stream: null, timer: null };
    showQuality({ breaks: 0, gap: 0, cuts: 0 });
    try {
      c.ctx = new AudioContext();
      const speaker = c.speaker = await player(phone, showQuality);
      try {
        c.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (e) { if (e.name !== 'NotFoundError') throw e; showError(e); }      // mikrofonsiz — yozib gaplashsa bo'ladi
      const s = await api('session', { agencyId: $('agency').value, voice: $('voice').value, model: $('model').value,
        leadText: $('lead').value.trim(), leadSource: $('lead-source').value });
      if (call !== c) return;
      c.id = s.callId;
      c.live = new VoiceLive({
        url: s.url, setup: s.setup,
        onReady: () => { state('Gaplashing', phone ? 'Ovoz telefondagidek toraytirilgan.' : 'Agent gapirayotganda ham gapini bo\'lsangiz bo\'ladi.'); $('type').hidden = false; },
        onAudio: (pcm) => speaker.play(pcm),
        onAudioEnd: () => speaker.end(),
        onInterrupted: () => speaker.stop(),
        onText: ({ who, text }) => { if (who === 'client') c.quiet.heard(); say(who, text); },
        onTurnEnd: closeBubble,
        onTool: (name, args) => tool(c, name, args),
        // Xayrlashuv oxirigacha eshitilsin, keyin aloqa uziladi
        onEndCall: () => setTimeout(() => speaker.whenDone(() => setTimeout(() => { if (call === c) stop('Agent suhbatni tugatdi'); }, 300)), 1200),
        onClose: ({ code, reason }) => {
          if (call !== c) return;
          if (code !== 1000) showError(Object.assign(new Error('dropped'), { detail: [code, reason].filter(Boolean).join(' ').slice(0, 160) }));
          stop('Aloqa uzildi');
        }
      });
      c.quiet = new Silence((text) => c.live.sendText(text));
      c.live.connect();
      if (c.stream) {
        await c.ctx.audioWorklet.addModule('js/voice-mic.js?v=20261224b');
        if (call !== c) return;
        const mic = new AudioWorkletNode(c.ctx, 'mic-tap', { numberOfOutputs: 0 });
        const rate = phone ? 8000 : 16000;
        mic.port.onmessage = ({ data }) => {
          if (call !== c) return;
          let peak = 0;
          for (const v of data) peak = Math.max(peak, Math.abs(v));
          $('level').value = peak;
          if (peak > 0.1) c.quiet.quiet = 0;           // gapiryapti, matni hali kelmagan
          c.live.sendAudio(resample(data, c.ctx.sampleRate, rate), rate);
        };
        new MediaStreamAudioSourceNode(c.ctx, { mediaStream: c.stream }).connect(mic);
      }
      const t0 = Date.now();
      c.timer = setInterval(() => {
        const sec = Math.floor((Date.now() - t0) / 1000);
        $('start').textContent = 'Tugatish · ' + Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
        if (sec * 1000 > s.maxMs) return stop('Suhbat vaqti tugadi');
        if (c.live.ready && c.quiet.tick(500, { speaking: speaker.speaking(), searching: c.searching > 0 })) stop('Javob bo\'lmadi, agent suhbatni tugatdi');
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
    clearInterval(c.timer);
    if (c.id) api('end', { callId: c.id }).then(r => { if (r.saved) loadLeads(); }).catch(() => {});   // uzilib qolgan suhbat ham yozilsin
    $('copy').hidden = !$('talk').children.length;
    if (c.live) c.live.close();
    if (c.stream) c.stream.getTracks().forEach(t => t.stop());
    if (c.ctx) c.ctx.close();
    if (c.speaker) c.speaker.ctx.close();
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
      // Qisqa bo'laklarda so'raladi: birinchi paketlar kelishi bilan agentga boradi, sekin operatorlar kutib turilmaydi
      let r;
      c.searching++;
      try { for (let i = 0; i < 9 && call === c; i++) { r = await api('search', { callId: c.id, args, quick: true }); if (r.result.status !== 'still_searching') break; } }
      finally { c.searching--; }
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
      options($('voice'), c.voices, v => v + (c.voiceNotes[v] ? ' (' + c.voiceNotes[v] + ')' : ''), v => v);
      options($('model'), c.models, m => m + (m === 'gemini-3.8-live' ? " (o'zbek tili rasmiy)" : ''));
    }
    $('quota').textContent = 'Bugun yana ' + c.callsLeft + ' ta suhbat qilish mumkin.';
    await loadLeads();
  }

  $('start').addEventListener('click', () => (call ? stop('Suhbat tugadi') : start()));
  $('copy').addEventListener('click', async () => {
    const who = { client: 'Mijoz: ', agent: 'Agent: ', note: '— ' };
    const lines = [...$('talk').children].map(li => (who[li.className] || '') + li.textContent);
    await navigator.clipboard.writeText([...lines, '', $('quality').textContent, $('voice').value + ', ' + $('model').value].join('\n'));
    $('copy').textContent = 'Nusxalandi';
    setTimeout(() => { $('copy').textContent = 'Suhbat matnini nusxalash'; }, 2000);
  });
  $('gate-retry').addEventListener('click', () => refresh());
  $('type').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('say').value.trim();
    if (!text || !call || !call.live) return;
    closeBubble(); say('client', text); closeBubble();
    call.quiet.heard();
    call.live.sendText(text);
    $('say').value = '';
  });
  window.addEventListener('pagehide', () => stop());
  refresh();
})();
