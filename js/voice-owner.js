/*
 * Mikrofon tugmasi: agentlik egasi ovoz bilan so'raydi, yordamchi TezBooking'dan eng arzon paketlarni topib aytadi.
 *
 * Faqat kirgan firmaga ko'rinadi. Ovoz brauzerdan Google'ga to'g'ridan-to'g'ri boradi (bir martalik kalit bilan), qidiruv va kalit —
 * server/voice (/api/agency/voice/*). Matnlar — js/i18n.js (vo_*), protokol — js/voice-live.js, mikrofon va karnay — js/voice-audio.js.
 */
(function () {
  'use strict';
  const root = document.getElementById('voice-root');
  if (!root || !window.TezApp || !window.TezAccount || !window.TB_VOICE) return;
  const { VoiceLive, Silence, openSpeaker, openMic } = window.TB_VOICE;
  const TA = window.TezApp;
  const t = (k, p) => TA.t(k, p);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const money = (n) => '$' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const svg = (size, body) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const MIC = '<rect x="9" y="3" width="6" height="11" rx="3"></rect><path d="M5 11a7 7 0 0 0 14 0"></path><path d="M12 18v3"></path>';

  const IDLE_MS = 45000;            // shuncha jimlikdan keyin mikrofon o'chadi (limit behuda ketmasin)
  const MORE_TRIES = 18;            // sekin operatorlar yana shuncha marta (5 soniyadan) kutiladi
  const NUDGE = {
    open: '[SYSTEM] The person has pressed the microphone button. Greet them in at most five words and let them speak.',
    searching: '[SYSTEM] The search is still running. Say so in a few words. Name no hotel or price.'
  };
  const ERRORS = { no_key: 'vo_e_key', bad_key: 'vo_e_key', gemini_quota: 'vo_e_quota', daily_limit: 'vo_e_daily', mic: 'vo_e_mic', no_mic: 'vo_e_nomic', dropped: 'vo_e_dropped' };

  // ---------- Tuzilma ----------
  root.innerHTML = `
    <button type="button" class="vq-launcher" aria-expanded="false" aria-controls="vq-panel" hidden>${svg(22, MIC)}<span></span></button>
    <section id="vq-panel" class="vq" role="dialog" aria-labelledby="vq-title" hidden>
      <div class="vq-head">
        <h2 id="vq-title"></h2>
        <button type="button" class="vq-who"></button>
        <button type="button" class="vq-close">${svg(20, '<path d="M6 6l12 12M18 6 6 18"></path>')}</button>
      </div>
      <form class="vq-name" hidden>
        <label for="vq-name"></label>
        <input class="input" id="vq-name" maxlength="40" autocomplete="off">
        <button type="submit" class="btn btn-accent"></button>
      </form>
      <div class="vq-body">
        <div class="vq-line">
          <button type="button" class="vq-mic">${svg(26, MIC)}</button>
          <div><strong role="status"></strong><span class="hint"></span></div>
        </div>
        <p class="vq-error" role="alert" hidden></p>
        <ol class="vq-talk"></ol>
        <div class="vq-found" hidden></div>
      </div>
      <form class="vq-type" hidden>
        <label class="sr-only" for="vq-say"></label>
        <input class="input" id="vq-say" maxlength="300" autocomplete="off">
        <button type="submit" class="btn"></button>
      </form>
      <p class="vq-foot hint"></p>
    </section>`;
  const $ = (s) => root.querySelector(s);
  const ui = { launcher: $('.vq-launcher'), panel: $('.vq'), title: $('#vq-title'), who: $('.vq-who'), close: $('.vq-close'), nameForm: $('.vq-name'), name: $('#vq-name'),
    body: $('.vq-body'), mic: $('.vq-mic'), state: $('.vq-line strong'), sub: $('.vq-line .hint'), error: $('.vq-error'), talk: $('.vq-talk'), found: $('.vq-found'),
    type: $('.vq-type'), say: $('#vq-say'), foot: $('.vq-foot') };

  let call = null;                  // joriy suhbat
  let ready = false;                // serverda Gemini kaliti bor
  let view = ['vo_ready', 'vo_ready_sub'];
  let last = null;                  // oxirgi natija (til almashganda qayta chiziladi)

  // ---------- Murojaat: "Bahrom aka" — shu brauzerda, firma logini ostida ----------
  const agency = () => { const a = window.TezAccount.info(); return a && a.loggedIn && a.agency ? a.agency : null; };
  const nameKey = () => 'tezbooking.voice.name:' + (agency() ? agency().login : '');
  const savedName = () => { try { return window.localStorage.getItem(nameKey()); } catch (e) { return ''; } };      // null — hali so'ralmagan
  const saveName = (v) => { try { window.localStorage.setItem(nameKey(), v); } catch (e) { /* xotira yopiq: keyingi safar yana so'raladi */ } };

  async function api(path, body) {
    const res = await fetch('/api/agency/voice/' + path, Object.assign({ credentials: 'same-origin', cache: 'no-store' },
      body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: path === 'end' }));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'server'), { status: res.status });
    return data;
  }

  // ---------- Chizish ----------
  function labels() {
    ui.launcher.querySelector('span').textContent = t('vo_open');
    ui.launcher.setAttribute('aria-label', t('vo_open'));
    ui.title.textContent = t('vo_title');
    ui.close.setAttribute('aria-label', t('chat_close'));
    ui.nameForm.querySelector('label').textContent = t('vo_name');
    ui.name.placeholder = t('vo_name_ph');
    ui.nameForm.querySelector('button').textContent = t('vo_start');
    ui.who.textContent = savedName() || t('vo_name_set');
    ui.who.title = t('vo_name');
    ui.say.placeholder = t('vo_type');
    ui.type.querySelector('label').textContent = t('vo_type');
    ui.type.querySelector('button').textContent = t('chat_send');
    ui.foot.textContent = t('vo_foot');
    show(...view);
    found();
  }
  function show(title, sub) {
    view = [title, sub];
    ui.state.textContent = t(title);
    ui.sub.textContent = sub ? t(sub) : '';
    ui.mic.setAttribute('aria-label', t(call ? 'vo_stop' : 'vo_start'));
    ui.mic.title = t(call ? 'vo_stop' : 'vo_start');
    ui.mic.classList.toggle('is-on', !!call);
    ui.panel.classList.toggle('is-searching', title === 'vo_searching');
  }
  function fail(e) {
    const code = e && (e.name === 'NotAllowedError' ? 'mic' : e.name === 'NotFoundError' ? 'no_mic' : e.message);
    ui.error.textContent = t(ERRORS[code] || 'vo_e_server');
    ui.error.hidden = false;
  }
  let bubble = null;
  function say(who, text) {
    if (!bubble || bubble.who !== who) { bubble = { who, text: '', node: el('li', who) }; ui.talk.append(bubble.node); }
    bubble.text += text;
    bubble.node.textContent = bubble.text.trim();
    ui.talk.scrollTop = ui.talk.scrollHeight;
  }

  const country = (id) => { const c = window.I18N.NAMES.countries[id]; return c ? [].concat(c[TA.lang()] || c.uz)[0] : id; };
  const meal = (code) => { const m = window.I18N.NAMES.meals[code]; return m ? m[TA.lang()][0] : code; };
  const date = (iso) => (iso ? iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4) : '');
  function found() {
    ui.found.hidden = !last;
    if (!last) return;
    const { list, criteria: c, pending, operators, result } = last, client = TA.mode() === 'client';
    const nodes = [el('p', 'vq-asked', [country(c.country), date(c.date) + (c.dateTo ? ' – ' + date(c.dateTo) : ''), t('nights_n', { n: c.nights }), t('adults_n', { n: c.adults }),
      c.childAges.length ? t('children_n', { n: c.childAges.length }) : ''].filter(Boolean).join(' · '))];
    const ol = el('ol', 'vq-list');
    list.forEach(p => {
      const li = el('li'), top = el('div', 'vq-row');
      top.append(el('b', '', p.hotel + (p.stars ? ' ' + p.stars + '★' : '')), el('b', 'vq-price', money(client ? p.client : p.net)));
      li.append(top, el('div', 'hint', [p.place, date(p.date) + (p.time ? ' ' + p.time : ''), t('nights_n', { n: p.nights }), meal(p.meal)].filter(Boolean).join(' · ')),
        el('div', 'hint', [client ? '' : p.operator + ', ' + t('vo_client', { p: money(p.client) }), p.seats ? '' : t('vo_request')].filter(Boolean).join(' · ')));
      ol.append(li);
    });
    if (list.length) nodes.push(ol);
    else if (!pending) nodes.push(el('p', 'hint', t(result.status === 'unavailable' ? 'vo_silent' : 'vo_none')));
    const answered = operators.filter(o => o.status === 'ok' || o.status === 'empty').length;
    nodes.push(el('p', 'hint', t(pending ? 'vo_waiting' : 'vo_answered', { a: answered, b: operators.length })));
    const ext = operators.filter(o => o.error === 'needs_extension').map(o => o.name);
    if (ext.length) nodes.push(el('p', 'hint', t('vo_ext', { x: ext.join(', ') })));
    const go = el('button', 'btn vq-go', t('vo_show'));
    go.type = 'button';
    go.addEventListener('click', () => { TA.show(c); if (window.matchMedia('(max-width: 760px)').matches) close(); });
    nodes.push(go);
    ui.found.replaceChildren(...nodes);
  }

  // ---------- Suhbat ----------
  async function start() {
    if (call) return;
    const c = call = { live: null, speaker: null, mic: null, quiet: null, searching: 0, asked: 0, timer: null, id: null };
    ui.error.hidden = true; ui.talk.textContent = ''; bubble = null; last = null; found();
    show('vo_connecting', 'vo_connecting_sub');
    const alive = () => call === c;
    try {
      c.speaker = await openSpeaker();
      try { c.mic = await openMic(); }
      catch (e) { if (e.name !== 'NotFoundError') throw e; fail(e); }             // mikrofonsiz — yozib so'rasa bo'ladi
      if (!alive()) return release(c);
      const s = await api('session', { name: savedName() || '', lang: TA.lang(), price: TA.mode() });
      c.id = s.callId;
      if (!alive()) return release(c);
      c.live = new VoiceLive({
        url: s.url, setup: s.setup,
        onReady: () => { listening(c); ui.type.hidden = false; },
        onAudio: (pcm) => { c.speaker.play(pcm); if (alive() && !c.searching) show('vo_speaking', 'vo_speaking_sub'); },
        onAudioEnd: () => c.speaker.end(),
        onInterrupted: () => c.speaker.stop(),
        onText: ({ who, text }) => { if (!alive()) return; if (who === 'client') c.quiet.heard(); say(who, text); },
        onTurnEnd: () => { bubble = null; },
        onTool: (name, args) => search(c, name, args),
        onClose: ({ code }) => { if (!alive()) return; if (code !== 1000) fail(new Error('dropped')); stop('vo_ready'); }
      });
      c.quiet = new Silence((text) => c.live.sendText(text), { nudge: NUDGE, open: 1500, searching: 9000, silent: IDLE_MS, tries: 0 });
      c.live.connect();
      if (c.mic) await c.mic.listen(16000, (pcm, rate, peak) => {
        if (!alive()) return;
        ui.mic.style.setProperty('--level', Math.min(1, peak * 2).toFixed(2));
        if (peak > 0.1) { c.quiet.quiet = 0; c.quiet.open = true; }                // gapiryapti, matni hali kelmagan
        c.live.sendAudio(pcm, rate);
      });
      if (!alive()) return release(c);
      const until = Date.now() + s.maxMs;
      c.timer = setInterval(() => {
        if (Date.now() > until) return stop('vo_ended');
        if (!c.live.ready) return;
        const speaking = c.speaker.speaking();
        if (!speaking && !c.searching && view[0] === 'vo_speaking') listening(c);
        if (c.quiet.tick(250, { speaking, searching: c.searching > 0 })) stop('vo_idle');
      }, 250);
    } catch (e) {
      if (!alive()) return release(c);
      stop('vo_ready');
      if (e.status === 401 || e.status === 402) { close(); window.TezAccount.open(); } else fail(e);
    }
  }
  const listening = (c) => { if (call === c) show('vo_listening', c.mic ? 'vo_listening_sub' : 'vo_type'); };
  function release(c) {
    clearInterval(c.timer);
    if (c.id) api('end', { callId: c.id }).catch(() => {});
    if (c.live) c.live.close();
    if (c.mic) c.mic.close();
    if (c.speaker) c.speaker.close();
  }
  function stop(title) {
    const c = call;
    if (!c) return;
    call = null; bubble = null;
    release(c);
    ui.type.hidden = true;
    ui.mic.style.removeProperty('--level');
    show(title || 'vo_ready', 'vo_ready_sub');
  }

  // Qidiruv 5 soniyalik bo'laklarda: birinchi paketlar kelishi bilan aytiladi, sekin operatorlar esa orqada kutiladi
  async function search(c, name, args) {
    if (name !== 'search_packages') return { error: 'unknown_function' };
    const turn = ++c.asked, current = () => call === c && c.asked === turn;
    const ask = async () => {
      const r = await api('search', { callId: c.id, args });
      if (current() && r.criteria) { last = r; found(); }
      return r;
    };
    let r;
    c.searching++;
    show('vo_searching', 'vo_searching_sub');
    try { for (let i = 0; i < MORE_TRIES; i++) { r = await ask(); if (r.result.status !== 'still_searching' || !current()) break; } }
    catch (e) { return { status: 'unavailable', note: 'The search did not work just now. Name no hotel or price; suggest trying again in a minute.' }; }
    finally { c.searching--; if (!c.searching) listening(c); }
    if (r.pending) more(r).catch(() => {});
    return r.result;

    async function more(first) {
      let now = first;
      for (let i = 0; i < MORE_TRIES && now.pending && current(); i++) now = await ask();
      const best = first.list[0], cheaper = now.list.filter(p => !best || p.net < best.net);
      if (!current() || !cheaper.length) return;
      const ids = new Set(cheaper.slice(0, 2).map(p => p.id));
      c.live.sendText('[SYSTEM] Slower operators have answered with something cheaper. Tell the person in one or two sentences; the list on the screen is already updated. '
        + JSON.stringify(now.result.packages.filter(p => ids.has(p.id))));
    }
  }

  // ---------- Ochish / yopish ----------
  function askName() { ui.nameForm.hidden = false; ui.body.hidden = true; ui.name.value = savedName() || ''; ui.name.focus(); }
  function open() {
    const a = agency();
    if (!a) return;
    if (!a.active) { window.TezAccount.open(); return; }
    ui.panel.hidden = false;
    ui.launcher.setAttribute('aria-expanded', 'true');
    document.body.classList.add('vq-open');
    if (savedName() === null) askName(); else { ui.mic.focus(); start(); }
  }
  function close() {
    stop();
    ui.panel.hidden = true; ui.nameForm.hidden = true; ui.body.hidden = false;
    ui.launcher.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('vq-open');
    ui.launcher.focus();
  }
  ui.launcher.addEventListener('click', open);
  ui.close.addEventListener('click', close);
  ui.who.addEventListener('click', () => { stop(); askName(); });
  ui.mic.addEventListener('click', () => (call ? stop() : start()));
  ui.nameForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveName(ui.name.value.trim());
    ui.nameForm.hidden = true; ui.body.hidden = false;
    labels();
    start();
  });
  ui.type.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = ui.say.value.trim();
    if (!text || !call || !call.live) return;
    bubble = null; say('client', text); bubble = null;
    call.quiet.heard();
    call.speaker.stop();
    call.live.sendText(text);
    ui.say.value = '';
  });
  ui.panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  window.addEventListener('pagehide', () => stop());

  // ---------- Kim kirgan ----------
  let who = '';
  async function account() {
    const a = agency(), login = a ? a.login : '';
    if (login !== who) {                       // chiqdi yoki boshqa firma kirdi: oldingisining natijasi qolmasin
      who = login; ready = false; last = null;
      if (!ui.panel.hidden) close();
      ui.talk.textContent = '';
      if (a && a.active) { try { ready = (await api('config')).ready; } catch (e) { ready = false; } }
      else ready = !!a;                        // tarifi tugagan firma tugmani ko'radi, bossa — tariflar oynasi
      if (who !== login) return;
      labels();
    }
    ui.launcher.hidden = !ready;
  }
  window.TezAccount.onChange(account);
  let lang = TA.lang(), mode = TA.mode();
  document.addEventListener('tez:render', () => {
    if (TA.lang() === lang && TA.mode() === mode) return;
    lang = TA.lang(); mode = TA.mode();
    labels();
  });
  labels();
  account();
})();
