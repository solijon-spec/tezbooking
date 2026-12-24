'use strict';

// AVA (Asterisk telefon dasturi) bilan ulanish: deploy/ava/ai-agent.local.yaml dagi so'rovlar bizning API'ga tushadimi.
// AVA'ning o'zi bu yerda ishlamaydi: render() — uning v8.0.3 shablon qoidalarining nusxasi (src/tools/http/template.py).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAccounts } = require('../server/accounts');
const { createVoiceApi } = require('../server/voice');
const { TOOLS } = require('../server/voice/agent');

const NOW = Date.parse('2026-12-24T10:00:00Z');
const TOKEN = 'test-worker-token-0123456789abcdef-0123456789';
const FILE = fs.readFileSync(path.join(__dirname, '../deploy/ava/ai-agent.local.yaml'), 'utf8');
const AVA = JSON.parse(FILE.replace(/^#.*$/gm, ''));
const ENV = { TEZBOOKING_URL: 'https://tezbooking.example', TEZBOOKING_VOICE_TOKEN: TOKEN };
const offer = (o) => Object.assign({ opId: 'kompas', hotel: 'Citymax Sharjah', stars: 3, city: 'Sharjah', price: 1000, nights: 7, depDate: '2027-01-10', checkIn: '2027-01-10', dep: 245,
  meal: 'BB', room: 'STD', avail: 'ok', seats: 'ok' }, o);

// Noma'lum maydon matnda o'z holicha qoladi: "{city}"
const fill = (t, values) => t.replace(/\$\{([A-Z_][A-Z0-9_]*)\}|(?<!\$)\{([A-Za-z0-9_.-]+)\}/g, (m, env, key) => env ? ENV[env] || '' : key in values ? String(values[key]) : m);
function render(tool, values) {
  const headers = Object.fromEntries(Object.entries(tool.headers).map(([k, v]) => [k.toLowerCase(), fill(v, values)]));
  const body = new URLSearchParams([...new URLSearchParams(tool.body_template)].map(([k, v]) => [k, fill(v, values)])).toString();
  return { method: tool.method, headers, body, url: new URL(fill(tool.url, values)) };
}

function setup(t, { data, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-ava-'));
  const db = require('../server/db').open(path.join(dir, 'v.db'));
  t.after(() => { db.raw.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const sendJson = (res, status, body) => { res.status = status; res.body = body; };
  const readBody = (req) => Promise.resolve(req.body || '');
  const accounts = createAccounts({ db, sendJson, readBody });
  accounts.createAgency({ name: 'Sayyoh Travel', login: 'sayyoh', password: 'Sayyoh-123', markup: 10 }, 'admin');
  const searches = [];
  const state = { data: data || { offers: [offer()], operators: [{ id: 'kompas', status: 'ok', count: 1 }] } };
  const live = { checkQuery: () => {}, searchWithin: async (kind, params, opts) => { searches.push({ kind, params, opts }); return state.data; } };
  const api = createVoiceApi({ db, live, accounts, sendJson, readBody, rate: () => 12000, now: () => NOW, adminAuthed: (req) => req.headers.cookie === 'admin', agencyContext: (id) => ({ id }),
    env: Object.assign({ VOICE_AGENT_TOKEN: TOKEN }, env), log: { error() {} }, fetchImpl: () => { throw new Error('Google\'ga so\'rov ketmasligi kerak'); } });
  const send = async (req) => { const res = {}; await api.handle(req, res, req.url.pathname, req.url); return res; };
  const phone = '+998901234567';
  return {
    db, searches, state, api,
    open: (o = {}) => send(render(AVA.tools.tezbooking_call, Object.assign({ call_id: '1766570400.12', caller_number: phone, campaign_id: '' }, o))),
    tool: (name, args, o = {}) => send(render(AVA.in_call_tools[name], Object.assign({ call_id: '1766570400.12', caller_number: phone }, args, o))),
    intake: (body) => send({ method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + TOKEN }, body: JSON.stringify(body), url: new URL('http://x/api/voice/lead') }),
    leads: async () => (await send({ method: 'GET', headers: { cookie: 'admin' }, url: new URL('http://x/api/admin/voice/leads') })).body.leads,
    csv: async (headers) => { const res = { writeHead(status, h) { this.status = status; this.headers = h; }, end(b) { this.text = b; } }; const url = new URL('http://x/api/admin/voice/leads?format=csv'); await api.handle({ method: 'GET', headers }, res, url.pathname, url); return res; }
  };
}

test('ava config: the phone agent has the same functions as the browser agent, and no secret in the file', () => {
  for (const f of TOOLS[0].functionDeclarations.filter(f => f.name !== 'end_call')) {
    const tool = AVA.in_call_tools[f.name];
    assert.ok(tool, f.name);
    assert.deepEqual(tool.parameters.map(p => p.name), Object.keys(f.parameters.properties));
    assert.deepEqual(tool.parameters.filter(p => p.required).map(p => p.name), f.parameters.required);
    tool.parameters.forEach(p => {
      assert.ok(['string', 'integer'].includes(p.type), 'AVA massiv turini Gemini\'ga to\'liq yozmaydi: ' + p.name);
      assert.deepEqual(p.enum, f.parameters.properties[p.name].enum);
      assert.ok(tool.body_template.includes(p.name + '={' + p.name + '}'));
    });
  }
  const agent = AVA.contexts.tezbooking;
  assert.deepEqual(agent.in_call_http_tools, Object.keys(AVA.in_call_tools));
  assert.deepEqual(agent.pre_call_tools, ['tezbooking_call']);
  assert.ok(agent.tools.includes('hangup_call'));
  assert.deepEqual(agent.post_call_tools, ['tezbooking_end']);
  // AVA'da bular ko'rsatilmasa, jim qolgan mijozga inglizcha gapiradi
  assert.ok(agent.no_input.check_in_message && agent.no_input.final_message);
  Object.keys(AVA.tools.tezbooking_call.output_variables).forEach(v => assert.ok((agent.prompt + agent.greeting).includes('{' + v + '}')));
  for (const tool of [AVA.tools.tezbooking_call, AVA.tools.tezbooking_end, ...Object.values(AVA.in_call_tools)]) assert.equal(tool.headers.Authorization, 'Bearer ${TEZBOOKING_VOICE_TOKEN}');
});

test('ava: an inbound call gets its instructions without a Gemini key; a wrong token gets nothing', async t => {
  const s = setup(t);
  const r = await s.open();
  assert.equal(r.status, 200);
  assert.match(r.body.greeting, /^Assalomu alaykum! Men Sayyoh Travel firmasining virtual yordamchisiman/);
  assert.match(r.body.instructions, /Sayyoh Travel/);
  assert.match(r.body.instructions, /hangup_call/);
  assert.doesNotMatch(r.body.instructions, /end_call|WHY YOU ARE CALLING/);
  assert.match(r.body.instructions, /you are an AI assistant/);
  const req = render(AVA.tools.tezbooking_call, { call_id: '1' });
  req.headers.authorization = 'Bearer ' + 'x'.repeat(40);
  const bad = {};
  await s.api.handle(req, bad, req.url.pathname, req.url);
  assert.equal(bad.status, 401);
  assert.equal((await s.open({ call_id: '' })).status, 400);
});

test('ava: an outbound call knows the lead by phone number; an inbound call from the same number is not told about it', async t => {
  const s = setup(t);
  const { body } = await s.intake({ source: 'instagram', name: 'Aziza', phone: '90 123 45 67', text: 'Salom, 10 yanvarga Dubayga 2 kishi, 7 kecha' });
  const inbound = await s.open({ call_id: 'in' });
  assert.doesNotMatch(inbound.body.instructions, /Dubayga/);
  const out = await s.open({ call_id: 'out', campaign_id: 'c1' });
  assert.match(out.body.greeting, /Instagram'da bizga yozgan/);
  assert.match(out.body.instructions, /Dubayga 2 kishi/);
  assert.equal((await s.tool('save_lead', { summary: 'Dubay yoqdi', next_step: 'manager_call' }, { call_id: 'out' })).body.result.saved, true);
  const leads = await s.leads();
  assert.equal(leads.length, 1);
  assert.equal(leads[0].id, body.id);
  assert.equal(leads[0].status, 'manager_call');
  const stranger = await s.open({ call_id: 'out2', campaign_id: 'c1', caller_number: '+998935550011' });
  assert.match(stranger.body.instructions, /its text is not available/);
});

test('ava search: details the client did not give are left out; the model never sees operators, net price or markup', async t => {
  const s = setup(t, { data: { offers: [0, 1, 2, 3].map(i => offer({ hotel: 'Juda uzun nomli mehmonxona Ғалаба '.repeat(4) + i, price: 1000 + i, room: 'Standard room with garden view '.repeat(4) })), operators: [{ id: 'kompas', status: 'ok', count: 4 }] } });
  await s.open();
  const r = await s.tool('search_packages', { country: 'ae', date: '2027-01-10', nights: 7, adults: 2, children_ages: '5, 9' });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body), ['result']);
  assert.equal(r.body.result.status, 'found');
  assert.equal(r.body.result.packages.length, 4);
  assert.ok(!/kompas|"net"|markup|operators"/.test(JSON.stringify(r.body)), JSON.stringify(r.body));
  assert.equal(s.searches[0].params.children, '5,9');
  assert.equal(s.searches[0].params.city, undefined);
  assert.equal(s.searches[0].params.hotel, undefined);
  assert.equal(s.searches[0].opts.waitMs, 5000);
  assert.ok(AVA.in_call_tools.search_packages.timeout_ms >= 5000 + 5000, 'AVA bizdan uzoqroq kutishi kerak');
  assert.ok(Buffer.byteLength(JSON.stringify({ status: 'success', message: 'Retrieved data successfully.', data: r.body })) < 8000, 'AVA 8000 baytdan katta javobni modelga bermay tashlab yuboradi');
  assert.equal((await s.tool('search_packages', { country: 'ae', date: '2027-01-10', nights: 7, adults: 2, children_ages: 'ikkita bola' })).body.result.error, 'bad_children');
});

test('ava search: while operators are slow the agent is told to ask again, and asking again is not a new search', async t => {
  const s = setup(t, { data: { offers: [], operators: [{ id: 'kompas', status: 'pending', count: 0 }] } });
  await s.open();
  const ask = { country: 'ae', date: '2027-01-10', nights: 7, adults: 2 };
  let r;
  for (let i = 0; i < 40; i++) r = await s.tool('search_packages', ask);
  assert.equal(r.body.result.status, 'still_searching');
  assert.deepEqual(r.body.result.packages, []);
  assert.match(r.body.result.note, /qayta chaqir/);
  s.state.data = { offers: [offer()], operators: [{ id: 'kompas', status: 'ok', count: 1 }] };
  assert.equal((await s.tool('search_packages', ask)).body.result.packages[0].price_total_usd, 1100);
  for (let i = 1; i < 30; i++) r = await s.tool('search_packages', Object.assign({}, ask, { nights: i }));
  assert.equal(r.body.result.status, 'limit');
});

test('ava lead: an inbound caller is saved with the caller number and the packages they liked', async t => {
  const s = setup(t);
  await s.open();
  const found = await s.tool('search_packages', { country: 'ae', date: '2027-01-10', nights: 7, adults: 2 });
  const id = found.body.result.packages[0].id;
  const r = await s.tool('save_lead', { summary: 'Dubay, 2 kishi & 7 kecha = yoqdi', next_step: 'send_offer', package_ids: id + ', p99' });
  assert.deepEqual(r.body, { result: { saved: true } });
  const [lead] = await s.leads();
  assert.equal(lead.phone, '+998901234567');
  assert.equal(lead.summary, 'Dubay, 2 kishi & 7 kecha = yoqdi');
  assert.deepEqual(lead.offers.map(o => [o.id, o.liked]), [[id, true]]);
});

test('ava: hanging up without a summary keeps the request; hanging up on an unknown call saves nothing', async t => {
  const s = setup(t);
  await s.open();
  await s.tool('search_packages', { country: 'ae', date: '2027-01-10', nights: 7, adults: 2 });
  const end = (id) => { const { payload_template, ...tool } = AVA.tools.tezbooking_end; const req = render(Object.assign({ body_template: payload_template }, tool), { call_id: id }); const res = {}; return s.api.handle(req, res, req.url.pathname, req.url).then(() => res); };
  assert.deepEqual((await end('nope')).body, { saved: false });
  assert.deepEqual((await end('1766570400.12')).body, { saved: true });
  const [lead] = await s.leads();
  assert.deepEqual([lead.status, lead.phone], ['manager_call', '+998901234567']);
});

test('ava: a call goes on after our server restarts in the middle of it', async t => {
  const s = setup(t);
  assert.equal((await s.tool('search_packages', { country: 'ae', date: '2027-01-10', nights: 7, adults: 2 }, { call_id: 'unknown' })).body.result.status, 'found');
  assert.equal((await s.tool('save_lead', { summary: 'x', next_step: 'manager_call' }, { call_id: 'unknown' })).body.result.saved, true);
});

test('ava: the daily limit also covers phone calls', async t => {
  const s = setup(t, { env: { VOICE_DAILY_CALLS: '1' } });
  assert.equal((await s.open({ call_id: 'a' })).status, 200);
  assert.equal((await s.open({ call_id: 'b' })).status, 429);
});

test('call list: only leads not called yet, one row per number, never someone who asked not to be called', async t => {
  const s = setup(t);
  await s.intake({ source: 'telegram', name: '=HYPERLINK("x"), Ali', phone: '901112233', text: 'Turkiya' });
  await s.intake({ source: 'instagram', name: 'Ali', phone: '+998 90 111-22-33', text: 'yana' });
  await s.intake({ source: 'telegram', name: 'Raqamsiz', contact: '@x', text: 'Misr' });
  await s.intake({ source: 'telegram', name: 'Bezor', phone: '+998935550011', text: 'Misr' });
  await s.open({ call_id: 'o', campaign_id: 'c', caller_number: '+998935550011' });
  await s.tool('save_lead', { summary: 'Boshqa bezovta qilmang dedi', next_step: 'do_not_call' }, { call_id: 'o', caller_number: '+998935550011' });
  await s.intake({ source: 'telegram', name: 'Bezor yana', phone: '935550011', text: 'Misr' });
  assert.equal((await s.csv({})).status, 401);
  const r = await s.csv({ cookie: 'admin' });
  const lines = r.text.trim().split('\r\n');
  assert.equal(lines[0], 'name,phone_number,agent,timezone,caller_id,custom_vars');
  assert.equal(lines.length, 2, r.text);
  assert.match(lines[1], /,\+998901112233,tezbooking,Asia\/Tashkent,,$/);
  assert.ok(!lines[1].includes('"='));
  const blocked = await s.open({ call_id: 'o2', campaign_id: 'c', caller_number: '+998935550011' });
  assert.match(blocked.body.instructions, /asked not to be called/);
});
