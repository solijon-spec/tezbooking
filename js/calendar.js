/*
 * TezBooking — kalendar ko'rinishidagi sana tanlagich (operator saytlaridagidek: oylik jadval).
 *
 *   CalendarPicker.open({
 *     value: '2026-12-12', min: '2026-12-05', max: '2028-12-05',
 *     booked: { '2026-12-14': ['Rixos Premium'] },      // shu firmaning bronlari — qizil, tanlab bo'lmaydi
 *     rangeStart: '2026-12-12',                          // qaytish sanasi uchun: uchish kuni va oraliq bo'yalgan
 *     prices: { '2026-12-12': '$984' }, cheapest: '2026-12-12',   // ma'lum narxlar (ixtiyoriy)
 *     monthsFull: [...12], wd: [...7],                   // to'liq oy nomlari; hafta kunlari (yakshanbadan)
 *     labels: { title, close, prev, next, today, booked, bookedN(n), nights(n), dep },
 *     fmt: (iso) => 'Sh, 12 dek 2026',
 *     anchor: element,                                   // kompyuterda kalendar shu maydon ostida ochiladi
 *     returnFocus: element,
 *     onPick: (iso) => {}
 *   });
 *
 * Kompyuterda — maydon ostida ikki oy yonma-yon; telefonda — pastdan chiqadigan oyna, bitta oy.
 * Kun bosilishi bilan tanlanadi va kalendar yopiladi. Klaviatura: strelkalar, PageUp/PageDown, Home/End, Enter, Esc.
 */
(function (global) {
  'use strict';

  const pad = (n) => (n < 10 ? '0' : '') + n;
  const isoOf = (y, m, d) => y + '-' + pad(m + 1) + '-' + pad(d);
  const parse = (iso) => { const p = iso.split('-'); return { y: +p[0], m: +p[1] - 1, d: +p[2] }; };
  const dim = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const dow = (y, m, d) => new Date(Date.UTC(y, m, d)).getUTCDay();
  function addDays(iso, n) {
    const p = parse(iso), x = new Date(Date.UTC(p.y, p.m, p.d + n));
    return isoOf(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate());
  }
  const daysBetween = (a, b) => { const x = parse(a), y = parse(b); return Math.round((Date.UTC(y.y, y.m, y.d) - Date.UTC(x.y, x.m, x.d)) / 86400000); };
  const addMonths = (ym, n) => { const t = ym.y * 12 + ym.m + n; return { y: Math.floor(t / 12), m: ((t % 12) + 12) % 12 }; };
  const ymKey = (ym) => ym.y * 12 + ym.m;
  const esc = (v) => String(v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const isMobile = () => global.matchMedia ? global.matchMedia('(max-width: 760px)').matches : global.innerWidth <= 760;
  const reduceMotion = () => global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ICON = (d) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"></path></svg>`;

  let current = null;              // ochiq kalendar (bir vaqtda bittasi)

  function open(o) {
    if (current) current.close(false);
    const booked = o.booked || {};
    const prices = o.prices || {};
    const min = o.min, max = o.max;
    const L = o.labels;
    const minYm = parse(min), maxYm = parse(max);
    const value = o.value < min ? min : o.value > max ? max : o.value;
    let focusIso = value;                                  // klaviatura bilan yurilayotgan kun
    let hoverIso = null;                                   // sichqoncha ustidagi kun (qaytish oralig'i uchun)
    let view = parse(value);                               // ko'rsatilayotgan birinchi oy
    const mobile = isMobile();
    const span = mobile ? 1 : 2;                           // nechta oy yonma-yon

    const clampView = (ym) => {
      const last = addMonths({ y: maxYm.y, m: maxYm.m }, -(span - 1));
      if (ymKey(ym) > ymKey(last)) ym = last;
      if (ymKey(ym) < ymKey(minYm)) ym = { y: minYm.y, m: minYm.m };
      return { y: ym.y, m: ym.m };
    };
    view = clampView({ y: view.y, m: view.m });
    const selectable = (iso) => iso >= min && iso <= max && !booked[iso];

    // ---------- DOM ----------
    const root = document.createElement('div');
    root.className = 'cal-backdrop' + (mobile ? ' cal-sheet-mode' : '');
    root.innerHTML = `
<div class="cal" role="dialog" aria-modal="true" aria-labelledby="cal-title">
  <div class="cal-head">
    <h2 id="cal-title" class="cal-title">${esc(L.title)}</h2>
    <button type="button" class="cal-x" aria-label="${esc(L.close)}">${ICON('M6 6l12 12M18 6 6 18')}</button>
  </div>
  <div class="cal-nav">
    <button type="button" class="cal-arrow cal-prev" aria-label="${esc(L.prev)}">${ICON('M15 18l-6-6 6-6')}</button>
    <div class="cal-months"></div>
    <button type="button" class="cal-arrow cal-next" aria-label="${esc(L.next)}">${ICON('M9 18l6-6-6-6')}</button>
  </div>
  <div class="cal-foot">
    <span class="cal-legend"></span>
    <span class="cal-hover" aria-live="polite"></span>
    <button type="button" class="cal-today">${esc(L.today)}</button>
  </div>
</div>`;
    document.body.appendChild(root);
    if (mobile) document.documentElement.classList.add('wp-lock');
    const box = root.querySelector('.cal');
    const monthsEl = root.querySelector('.cal-months');
    const prevBtn = root.querySelector('.cal-prev');
    const nextBtn = root.querySelector('.cal-next');
    const hoverEl = root.querySelector('.cal-hover');

    const bookedFuture = Object.keys(booked).filter(k => k >= min && k <= max);
    root.querySelector('.cal-legend').innerHTML = bookedFuture.length
      ? `<i class="cal-dot" aria-hidden="true"></i>${esc(L.booked)} · ${esc(L.bookedN(bookedFuture.length))}` : '';

    // Hafta dushanbadan boshlanadi (o'zbek, rus va Yevropa odatidagidek)
    const wdOrder = [1, 2, 3, 4, 5, 6, 0];

    function monthHtml(ym, idx) {
      const n = dim(ym.y, ym.m);
      const lead = (dow(ym.y, ym.m, 1) + 6) % 7;           // 1-sanagacha bo'sh kataklar
      const rangeEnd = hoverIso && o.rangeStart && hoverIso > o.rangeStart ? hoverIso : value;
      let cells = '';
      for (let i = 0; i < lead; i++) cells += '<span class="cal-cell cal-pad" aria-hidden="true"></span>';
      for (let d = 1; d <= n; d++) {
        const iso = isoOf(ym.y, ym.m, d);
        const off = iso < min || iso > max;
        const b = booked[iso];
        const w = dow(ym.y, ym.m, d);
        const cls = ['cal-day'];
        if (off) cls.push('cal-off');
        if (b) cls.push('cal-booked');
        if (w === 0 || w === 6) cls.push('cal-we');
        if (iso === value) cls.push('cal-sel');
        if (o.rangeStart) {
          if (iso === o.rangeStart) cls.push('cal-start');
          else if (iso > o.rangeStart && iso < rangeEnd && iso !== value) cls.push('cal-in');
          if (iso === rangeEnd && iso !== value) cls.push('cal-end');
        }
        if (iso === o.today) cls.push('cal-now');
        const price = prices[iso];
        if (price && iso === o.cheapest) cls.push('cal-cheap');
        const title = b ? L.booked + ': ' + b.join(', ') : o.fmt(iso);
        cells += `<button type="button" class="${cls.join(' ')}" data-iso="${iso}" tabindex="${iso === focusIso ? 0 : -1}"` +
          `${off || b ? ' aria-disabled="true"' : ''} aria-pressed="${iso === value}" aria-label="${esc(title + (price ? ' · ' + price : ''))}">` +
          `<span class="cal-num">${d}</span>${price ? `<span class="cal-price">${esc(price)}</span>` : ''}</button>`;
      }
      return `
      <div class="cal-month">
        <div class="cal-mtitle" id="cal-m${idx}">${esc(o.monthsFull[ym.m])} ${ym.y}</div>
        <div class="cal-grid" role="grid" aria-labelledby="cal-m${idx}">
          ${wdOrder.map(i => `<span class="cal-wd${i === 0 || i === 6 ? ' cal-we' : ''}" aria-hidden="true">${esc(o.wd[i])}</span>`).join('')}
          ${cells}
        </div>
      </div>`;
    }

    function paint(keepFocus) {
      let html = '';
      for (let i = 0; i < span; i++) html += monthHtml(addMonths(view, i), i);
      monthsEl.innerHTML = html;
      prevBtn.disabled = ymKey(view) <= ymKey(minYm);
      nextBtn.disabled = ymKey(addMonths(view, span - 1)) >= ymKey(maxYm);
      if (keepFocus) {
        const el = monthsEl.querySelector(`[data-iso="${focusIso}"]`);
        if (el) el.focus({ preventScroll: true });
      }
    }

    function showHover(iso) {
      if (!o.rangeStart || !L.nights) { hoverEl.textContent = ''; return; }
      const n = iso ? daysBetween(o.rangeStart, iso) : 0;
      hoverEl.textContent = n > 0 ? L.dep + ': ' + o.fmt(o.rangeStart) + ' · ' + L.nights(n) : '';
    }

    function moveFocus(iso) {
      if (iso < min) iso = min;
      if (iso > max) iso = max;
      focusIso = iso;
      const p = parse(iso), ym = { y: p.y, m: p.m };
      if (ymKey(ym) < ymKey(view)) view = clampView(ym);
      else if (ymKey(ym) > ymKey(addMonths(view, span - 1))) view = clampView(addMonths(ym, -(span - 1)));
      if (o.rangeStart) { hoverIso = iso; showHover(iso); }
      paint(true);
    }

    function place(initial) {
      if (mobile) return;
      const w = box.offsetWidth, h = box.offsetHeight;
      const vw = document.documentElement.clientWidth, vh = global.innerHeight;
      if (!o.anchor || !document.contains(o.anchor)) {             // maydon topilmasa — ekran o'rtasida
        box.style.left = Math.round(Math.max(8, (vw - w) / 2)) + 'px';
        box.style.top = Math.round(Math.max(8, (vh - h) / 2)) + 'px';
        return;
      }
      let r = o.anchor.getBoundingClientRect();
      // Ochilganda: pastda joy yetmasa, sahifa biroz suriladi — kalendar maydon ostida ochilsin (operator saytlaridagidek)
      if (initial && r.bottom + 8 + h > vh - 8) {
        const need = r.bottom + 8 + h - (vh - 8), room = r.top - 80;
        if (room > 0) { global.scrollBy(0, Math.min(need, room)); r = o.anchor.getBoundingClientRect(); }
      }
      let left = Math.min(Math.max(8, r.left), vw - w - 8);
      let top = r.bottom + 8;
      if (top + h > vh - 8 && r.top - h - 8 > 8) top = r.top - h - 8;    // pastda joy bo'lmasa — tepada
      box.style.left = Math.round(left) + 'px';
      box.style.top = Math.round(Math.max(8, top)) + 'px';
    }

    // ---------- Hodisalar ----------
    monthsEl.addEventListener('click', (e) => {
      const el = e.target.closest('.cal-day');
      if (!el) return;
      const iso = el.dataset.iso;
      if (!selectable(iso)) return;
      close(true, iso);
    });
    monthsEl.addEventListener('mouseover', (e) => {
      if (!o.rangeStart) return;
      const el = e.target.closest('.cal-day');
      const iso = el && selectable(el.dataset.iso) ? el.dataset.iso : null;
      if (iso === hoverIso) return;
      hoverIso = iso;
      showHover(iso);
      // Faqat oraliq bo'yog'i yangilanadi (fokus o'zgarmaydi)
      monthsEl.querySelectorAll('.cal-day').forEach(b => {
        const d = b.dataset.iso, end = hoverIso && hoverIso > o.rangeStart ? hoverIso : value;
        b.classList.toggle('cal-in', d > o.rangeStart && d < end && d !== value);
        b.classList.toggle('cal-end', d === end && d !== value);
      });
    });
    monthsEl.addEventListener('mouseleave', () => {
      if (!o.rangeStart || hoverIso === null) return;
      hoverIso = null; showHover(null); paint(false);
    });
    prevBtn.addEventListener('click', () => { view = clampView(addMonths(view, -1)); paint(false); });
    nextBtn.addEventListener('click', () => { view = clampView(addMonths(view, 1)); paint(false); });
    root.querySelector('.cal-x').addEventListener('click', () => close(false));
    root.querySelector('.cal-today').addEventListener('click', () => {
      // Bugun (yoki ruxsat etilgan eng yaqin kun) ko'rsatiladi va fokuslanadi
      let iso = o.today && o.today >= min ? o.today : min;
      for (let i = 0; i < 400 && !selectable(iso) && iso < max; i++) iso = addDays(iso, 1);
      moveFocus(iso);
    });
    root.addEventListener('mousedown', (e) => { if (e.target === root) close(false); });

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); return; }
      if (e.key === 'Tab') {                                 // fokus kalendar ichida qoladi
        const f = Array.from(box.querySelectorAll('button:not(:disabled)')).filter(b => !b.classList.contains('cal-day') || b.tabIndex === 0);
        const i = f.indexOf(document.activeElement);
        if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
        return;
      }
      const day = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('cal-day');
      if (!day) return;
      const p = parse(focusIso);
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (step) { e.preventDefault(); moveFocus(addDays(focusIso, step)); return; }
      if (e.key === 'PageUp' || e.key === 'PageDown') {
        e.preventDefault();
        const ym = addMonths({ y: p.y, m: p.m }, e.key === 'PageUp' ? -1 : 1);
        moveFocus(isoOf(ym.y, ym.m, Math.min(p.d, dim(ym.y, ym.m))));
        return;
      }
      if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        const w = (dow(p.y, p.m, p.d) + 6) % 7;
        moveFocus(addDays(focusIso, e.key === 'Home' ? -w : 6 - w));
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (selectable(focusIso)) close(true, focusIso);
      }
    }
    document.addEventListener('keydown', onKey, true);
    const onResize = () => place();
    const onScroll = (e) => { if (!box.contains(e.target)) place(); };
    global.addEventListener('resize', onResize);
    global.addEventListener('scroll', onScroll, true);

    // ---------- Yopish ----------
    function close(pick, iso) {
      if (current !== api) return;
      current = null;
      document.removeEventListener('keydown', onKey, true);
      global.removeEventListener('resize', onResize);
      global.removeEventListener('scroll', onScroll, true);
      document.documentElement.classList.remove('wp-lock');
      root.classList.remove('open');
      const done = () => root.remove();
      if (reduceMotion()) done(); else setTimeout(done, 180);
      if (o.returnFocus && document.contains(o.returnFocus)) o.returnFocus.focus({ preventScroll: true });
      if (pick && iso) o.onPick(iso);
    }

    const api = { close: (pick) => close(pick, pick ? value : null) };
    current = api;
    paint(false);
    place(true);
    requestAnimationFrame(() => {
      root.classList.add('open');
      place(false);
      const el = monthsEl.querySelector(`[data-iso="${focusIso}"]`);
      if (el) el.focus({ preventScroll: true });
    });
    return api;
  }

  global.CalendarPicker = { open };
})(window);
