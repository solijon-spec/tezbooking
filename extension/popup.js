'use strict';

const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise(res => chrome.runtime.sendMessage(msg, res));

function hostOf(origin) { return String(origin).replace(/^https?:\/\//, ''); }

async function render() {
  const st = await send({ type: 'status' });
  const connected = st && st.connected;
  $('statusBox').textContent = connected
    ? (st.running ? 'Ulangan — qidiruvlarni kutmoqda' : 'Ulangan')
    : 'Ulanmagan';
  $('statusBox').className = 'status ' + (connected ? 'on' : 'off');
  $('connectForm').classList.toggle('hidden', !!connected);
  $('connected').classList.toggle('hidden', !connected);

  if (connected) {
    const ops = (st.origins || []).map(hostOf);
    $('ops').textContent = ops.length ? ops.join(', ') : 'Hali ulanmagan — panelda operator qo\'shing';
    const relogin = st.relogin || {};
    const keys = Object.keys(relogin);
    const box = $('reloginList');
    box.innerHTML = '';
    keys.forEach(origin => {
      const host = (relogin[origin] && relogin[origin].host) || hostOf(origin);
      const div = document.createElement('div');
      div.className = 'relogin';
      const b = document.createElement('b'); b.textContent = host + ' — qayta kiring';
      const p = document.createElement('div'); p.style.fontSize = '11px'; p.style.marginTop = '2px';
      p.textContent = 'Login yoki CAPTCHA kerak. Operatorni oching va o\'zingiz kiring.';
      const a = document.createElement('a'); a.href = '#'; a.textContent = 'Operatorni ochish';
      a.addEventListener('click', (e) => { e.preventDefault(); chrome.tabs.create({ url: origin }); });
      div.appendChild(b); div.appendChild(p); div.appendChild(a);
      box.appendChild(div);
    });
  } else {
    if (st && st.base) $('base').value = st.base;
  }
}

$('pairBtn').addEventListener('click', async () => {
  $('err').textContent = '';
  const base = $('base').value.trim();
  const code = $('code').value.replace(/\D/g, '').slice(0, 6);
  if (!/^https?:\/\//.test(base)) { $('err').textContent = 'To\'g\'ri manzil kiriting (https://…)'; return; }
  if (code.length !== 6) { $('err').textContent = '6 xonali kodni kiriting'; return; }
  $('pairBtn').disabled = true; $('pairBtn').textContent = 'Ulanmoqda…';
  const r = await send({ type: 'pair', base, code });
  $('pairBtn').disabled = false; $('pairBtn').textContent = 'Ulash';
  if (r && r.ok) { $('code').value = ''; render(); }
  else $('err').textContent = r && r.error === 'bad_code' ? 'Kod noto\'g\'ri yoki muddati o\'tgan' : 'Serverga ulanib bo\'lmadi';
});

$('refreshBtn').addEventListener('click', async () => { await send({ type: 'refresh' }); render(); });
$('unpairBtn').addEventListener('click', async () => { await send({ type: 'unpair' }); render(); });

render();
