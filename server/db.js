/*
 * TezBooking — ma'lumotlar bazasi (SQLite, Node.js ichidagi node:sqlite — qo'shimcha paket kerak emas).
 *
 * Fayl: data/tezbooking.db  (papka avtomatik yaratiladi; .gitignore'da)
 *
 * Jadvallar:
 *   bookings        — bronlar. Holat (status): confirmed | cancelled
 *                     (keyinchalik ta'minotchi kuzatuvi uchun: pending | changed | failed)
 *   booking_events  — har bir bron tarixi: created, cancelled, restored, ... (kim, qachon, nima o'zgardi)
 *   meta            — sxema versiyasi
 *
 * Sxema o'zgarsa: MIGRATIONS ro'yxati oxiriga yangi qadam qo'shiladi (eskilari o'zgartirilmaydi).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); }
catch (e) { DatabaseSync = null; }

const MIGRATIONS = [
  // 1: bronlar va ularning tarixi
  `CREATE TABLE bookings (
     id          TEXT PRIMARY KEY,
     key         TEXT NOT NULL UNIQUE,          -- taklif kaliti (operator|mehmonxona|sana|...) — bir taklif bir marta bron qilinadi
     product     TEXT NOT NULL,                 -- tour | hotel | flight
     title       TEXT NOT NULL,
     op          TEXT NOT NULL DEFAULT '',      -- tur operatori yoki aviakompaniya
     price       REAL,                          -- netto narx, USD
     date_from   TEXT,                          -- band kunlar: birinchi kun (YYYY-MM-DD)
     date_to     TEXT,                          -- band kunlar: oxirgi kun (YYYY-MM-DD)
     status      TEXT NOT NULL DEFAULT 'confirmed',
     supplier_ref TEXT,                         -- ta'minotchidagi raqam (PNR, voucher) — API ulanganda
     created_at  INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL
   );
   CREATE INDEX bookings_status ON bookings(status);
   CREATE INDEX bookings_dates  ON bookings(date_from, date_to);
   CREATE TABLE booking_events (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     booking_id  TEXT NOT NULL REFERENCES bookings(id),
     type        TEXT NOT NULL,
     payload     TEXT,
     at          INTEGER NOT NULL
   );
   CREATE INDEX booking_events_booking ON booking_events(booking_id);`,

  // 2: tur firmalar (akkauntlar), tariflar, to'lovlar; bron qaysi firmaga tegishli
  `CREATE TABLE agencies (
     id          TEXT PRIMARY KEY,
     name        TEXT NOT NULL,
     login       TEXT NOT NULL UNIQUE COLLATE NOCASE,
     pass_hash   TEXT NOT NULL,                 -- scrypt$tuz$xesh
     phone       TEXT NOT NULL DEFAULT '',
     contact     TEXT NOT NULL DEFAULT '',      -- mas'ul shaxs
     status      TEXT NOT NULL DEFAULT 'active',-- active | blocked
     paid_until  INTEGER NOT NULL DEFAULT 0,    -- tarif shu vaqtgacha amal qiladi (ms)
     created_at  INTEGER NOT NULL,
     last_login  INTEGER
   );
   CREATE TABLE tariffs (
     id          TEXT PRIMARY KEY,              -- m3 | m6 | m12
     months      INTEGER NOT NULL,
     price       INTEGER NOT NULL,              -- so'm
     active      INTEGER NOT NULL DEFAULT 1
   );
   INSERT INTO tariffs (id, months, price) VALUES ('m3', 3, 450000), ('m6', 6, 800000), ('m12', 12, 1400000);
   CREATE TABLE payments (
     id          TEXT PRIMARY KEY,
     agency_id   TEXT NOT NULL REFERENCES agencies(id),
     tariff_id   TEXT NOT NULL,
     months      INTEGER NOT NULL,
     amount      INTEGER NOT NULL,              -- so'm
     status      TEXT NOT NULL DEFAULT 'pending', -- pending | paid | cancelled
     provider    TEXT NOT NULL,                 -- demo | manual | payme | click
     created_at  INTEGER NOT NULL,
     paid_at     INTEGER,
     period_from INTEGER,
     period_to   INTEGER,
     note        TEXT
   );
   CREATE INDEX payments_agency ON payments(agency_id);
   CREATE INDEX payments_status ON payments(status);
   ALTER TABLE bookings ADD COLUMN agency_id TEXT REFERENCES agencies(id);`,

  // 3: firma ustamasi (foiz), o'zi ro'yxatdan o'tganmi; Telegram bot; xavfsizlik (IP bloklash va hodisalar)
  `ALTER TABLE agencies ADD COLUMN markup REAL NOT NULL DEFAULT 10;        -- firma oladigan foiz (mijoz narxi = netto + foiz)
   ALTER TABLE agencies ADD COLUMN source TEXT NOT NULL DEFAULT 'admin';  -- admin | self (o'zi ro'yxatdan o'tgan)
   CREATE TABLE tg_chats (
     chat_id     TEXT PRIMARY KEY,
     agency_id   TEXT REFERENCES agencies(id),
     lang        TEXT NOT NULL DEFAULT 'uz',         -- uz | ru
     post_lang   TEXT NOT NULL DEFAULT 'uz',         -- uz | ru | both
     from_city   TEXT NOT NULL DEFAULT 'tas',
     channel     TEXT,                               -- kanal chat id (-100...) yoki @username
     channel_title TEXT,
     phone       TEXT NOT NULL DEFAULT '',
     state       TEXT,                               -- suhbat holati (JSON)
     created_at  INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL
   );
   CREATE TABLE tg_posts (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     chat_id     TEXT NOT NULL,
     target      TEXT NOT NULL,                      -- chat | channel
     summary     TEXT,
     at          INTEGER NOT NULL
   );
   CREATE INDEX tg_posts_chat ON tg_posts(chat_id, at);
   CREATE TABLE ip_bans (
     ip          TEXT PRIMARY KEY,
     until       INTEGER NOT NULL,                   -- shu vaqtgacha bloklangan (ms)
     strikes     INTEGER NOT NULL DEFAULT 1,         -- necha marta bloklangan (muddat oshib boradi)
     reason      TEXT,
     manual      INTEGER NOT NULL DEFAULT 0,
     created_at  INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL
   );
   CREATE TABLE security_events (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     at          INTEGER NOT NULL,
     ip          TEXT NOT NULL,
     kind        TEXT NOT NULL,
     detail      TEXT
   );
   CREATE INDEX security_events_at ON security_events(at);`,
  // 4: operatorlar katalogi (admin qo'shgan operatorlar) va har bir tur firmaning o'z operator kabinetlari.
  //    Kodga kiritilgan operatorlar (server/live/index.js → OPERATORS) bu jadvalga yozilmaydi.
  //    Parol faqat shifrlangan holda (server/secret-box.js, AES-256-GCM); ochiq matn bazaga tushmaydi.
  `CREATE TABLE operators (
     id          TEXT PRIMARY KEY,                -- a-z, 0-9, "-" (masalan: c-sunmar)
     name        TEXT NOT NULL,
     platform    TEXT NOT NULL,                   -- samo | other
     site_url    TEXT NOT NULL,                   -- agent ochadigan sayt (kabinet)
     search_url  TEXT,                            -- samo: .../search_tour
     login_only  INTEGER NOT NULL DEFAULT 1,      -- 1: faqat agentlik logini bilan qidiriladi; 0: ochiq qidiruv hamma uchun
     enabled     INTEGER NOT NULL DEFAULT 1,
     color       TEXT,
     created_at  INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL
   );
   CREATE TABLE agency_operators (
     agency_id   TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
     operator_id TEXT NOT NULL,
     login       TEXT NOT NULL,
     secret      TEXT NOT NULL,                   -- shifrlangan parol
     status      TEXT NOT NULL DEFAULT 'pending', -- pending | ok | failed | manual
     error       TEXT,                            -- auth_failed | unreachable | no_form | verification_required | key_lost
     checked_at  INTEGER,
     created_at  INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL,
     PRIMARY KEY (agency_id, operator_id)
   );
   CREATE INDEX agency_operators_op ON agency_operators(operator_id);`,
  // 5: tur firma sessiyalari bazada — server qayta ishga tushganda (deploy) firma saytdan chiqib ketmaydi.
  //    Token ochiq holda saqlanmaydi: faqat SHA-256 xeshi (baza o'g'irlansa ham sessiyani o'g'irlab bo'lmaydi).
  `CREATE TABLE agency_sessions (
     token_hash  TEXT PRIMARY KEY,
     agency_id   TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
     created_at  INTEGER NOT NULL,
     last_seen   INTEGER NOT NULL,
     exp         INTEGER NOT NULL
   );
   CREATE INDEX agency_sessions_agency ON agency_sessions(agency_id);`,
  // 6: tariflar dollarda (owner talabi, 2026-12-02). Eski so'mdagi narxlar 1 $ ≈ 12 000 so'm bilan butun dollarga o'giriladi —
  //    owner keyin panelda o'zi to'g'rilaydi. To'lovlarga valyuta: eskilari 'UZS' bo'lib qoladi (tarix buzilmaydi), yangilari 'USD'.
  `UPDATE tariffs SET price = MAX(1, CAST(ROUND(price / 12000.0) AS INTEGER)) WHERE price >= 10000;
   ALTER TABLE payments ADD COLUMN currency TEXT NOT NULL DEFAULT 'UZS';`,
  // 7: to'lov cheki: firma chek rasmini yuboradi, owner ko'rib tasdiqlaydi yoki sababi bilan rad etadi.
  //    amount_uzs — so'rov yaratilgan paytdagi kurs bo'yicha so'm (kurs o'zgarsa ham firma ko'rgan summa saqlanadi).
  `ALTER TABLE payments ADD COLUMN receipt TEXT;
   ALTER TABLE payments ADD COLUMN receipt_at INTEGER;
   ALTER TABLE payments ADD COLUMN amount_uzs INTEGER;
   ALTER TABLE payments ADD COLUMN reject_reason TEXT;
   ALTER TABLE payments ADD COLUMN decided_by TEXT;`,
  // 8: bron — har firmaniki alohida (2026-12-06 audit). Oldin taklif kaliti butun sayt bo'yicha yagona edi: bir firma bron
  //    qilsa, boshqa firmalarda tur yashirilardi (TezBooking'dagi yozuv operatordagi joyni band qilmaydi), takroriy bron
  //    javobida esa boshqa firma yozuvi qaytardi; bekor qilingan bron qayta bron qilinganda eski yozuv (tarixi bilan) qayta
  //    ishlatilardi. Endi: bitta firmada bitta taklifning bitta faol yozuvi; bekor qilingandan keyingi bron — yangi yozuv.
  //    Yangi yozuvlar holati 'requested' (bron so'rovi) — operator tasdiqlaganda owner 'confirmed' qiladi.
  //    price_checked: narx serverning o'z qidiruv natijasidan olingan (1) yoki brauzer yuborgan (0, eski yozuvlar).
  //    Jadval qayta quriladi (UNIQUE(key) olib tashlanadi) — tashqi kalitlar o'chiq holda (runner: fk: false).
  { fk: false, sql: `CREATE TABLE bookings_new (
     id          TEXT PRIMARY KEY,
     key         TEXT NOT NULL,
     product     TEXT NOT NULL,
     title       TEXT NOT NULL,
     op          TEXT NOT NULL DEFAULT '',
     price       REAL,
     date_from   TEXT,
     date_to     TEXT,
     status      TEXT NOT NULL DEFAULT 'requested',
     supplier_ref TEXT,
     created_at  INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL,
     agency_id   TEXT REFERENCES agencies(id),
     price_checked INTEGER NOT NULL DEFAULT 0
   );
   INSERT INTO bookings_new (id, key, product, title, op, price, date_from, date_to, status, supplier_ref, created_at, updated_at, agency_id)
     SELECT id, key, product, title, op, price, date_from, date_to, status, supplier_ref, created_at, updated_at, agency_id FROM bookings;
   DROP TABLE bookings;
   ALTER TABLE bookings_new RENAME TO bookings;
   CREATE INDEX bookings_status ON bookings(status);
   CREATE INDEX bookings_dates  ON bookings(date_from, date_to);
   CREATE INDEX bookings_key    ON bookings(key);
   CREATE UNIQUE INDEX bookings_active_agency_key ON bookings(agency_id, key) WHERE status != 'cancelled';` },
  // 9: owner panel amallari jurnali (2026-12-06 audit): kim (IP), qachon, qaysi amal, qaysi yozuvga — kirish/chiqish,
  // noto'g'ri parol, to'lov tasdig'i, firma bloki, bron holati va hokazo. Parol va maxfiy qiymatlar yozilmaydi.
  `CREATE TABLE IF NOT EXISTS admin_log (
     id     INTEGER PRIMARY KEY AUTOINCREMENT,
     at     INTEGER NOT NULL,
     ip     TEXT NOT NULL DEFAULT '',
     action TEXT NOT NULL,
     target TEXT NOT NULL DEFAULT '',
     ok     INTEGER NOT NULL DEFAULT 1
   );
   CREATE INDEX IF NOT EXISTS admin_log_at ON admin_log(at);`,
  // 10: owner panel admin akkauntlari (2026-12-11 audit): har admin — o'z logini, paroli (scrypt) va 2FA (TOTP). Birinchi
  // akkaunt yaratilgach umumiy ADMIN_PASSWORD bilan kirish yopiladi (server/admin.js).
  `CREATE TABLE IF NOT EXISTS admin_users (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     login       TEXT NOT NULL UNIQUE COLLATE NOCASE,
     pass_hash   TEXT NOT NULL,
     totp_secret TEXT NOT NULL DEFAULT '',
     totp_on     INTEGER NOT NULL DEFAULT 0,
     totp_last   INTEGER NOT NULL DEFAULT 0,
     disabled    INTEGER NOT NULL DEFAULT 0,
     created_at  INTEGER NOT NULL,
     last_login  INTEGER
   );`,
  // 11: bot — kunlik post sozlamasi (JSON: {country, nights, last}) va narxi kuzatiladigan turlar (2026-12-11)
  `CREATE TABLE IF NOT EXISTS tg_daily (
     chat_id     TEXT PRIMARY KEY,
     setting     TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS tg_watches (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     chat_id     TEXT NOT NULL,
     offer       TEXT NOT NULL,                      -- tur (JSON, server/telegram/bot.js compact)
     price       REAL NOT NULL,                      -- oxirgi ma'lum netto narx (USD)
     checked_at  INTEGER NOT NULL,
     created_at  INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS tg_watches_chat ON tg_watches(chat_id);`,

  // Agentlik kengaytmasi (brauzer) ulanish tokenlari — serverda doimiy saqlanadi, aks holda har restart/deploy'da
  // ulanish uzilib, firma qayta "Bu kompyuterni ulash" qilishga majbur bo'lardi (token xotirada edi).
  `CREATE TABLE IF NOT EXISTS agent_tokens (
     token       TEXT PRIMARY KEY,
     agency_id   TEXT NOT NULL,
     created_at  INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS agent_tokens_agency ON agent_tokens(agency_id);`,

  // 13: ovozli agent leadlari (server/voice, 2026-12-24): kelgan xabar (Telegram, Instagram, ...), suhbat xulosasi va tanlangan
  //     paketlar (offers — netto va operator bilan, faqat menejer uchun). Bitta qo'ng'iroq — bitta qator.
  `CREATE TABLE IF NOT EXISTS voice_leads (
     id          TEXT PRIMARY KEY,
     agency_id   TEXT REFERENCES agencies(id),
     source      TEXT NOT NULL,                      -- phone | telegram | instagram | site | test
     status      TEXT NOT NULL DEFAULT 'new',        -- new | manager_call | send_offer | call_later | not_interested | do_not_call
     name        TEXT NOT NULL DEFAULT '',
     phone       TEXT NOT NULL DEFAULT '',
     contact     TEXT NOT NULL DEFAULT '',           -- Telegram/Instagram nomi
     text        TEXT NOT NULL DEFAULT '',           -- mijozning o'z xabari
     summary     TEXT NOT NULL DEFAULT '',
     callback    TEXT NOT NULL DEFAULT '',
     request     TEXT,                               -- oxirgi qidiruv mezoni (JSON)
     offers      TEXT,                               -- mijozga yoqqan (yo'q bo'lsa — taklif qilingan) paketlar (JSON)
     created_at  INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS voice_leads_at ON voice_leads(created_at);`,

  // 14: arizalar (2026-12-26): qaysi suhbatdan kelgani, mijozning qo'ng'iroqqa roziligi va oxirgi AI qo'ng'iroq
  `ALTER TABLE voice_leads ADD COLUMN chat_ref   TEXT NOT NULL DEFAULT '';     -- 'tg:<chat id>': shu odamning keyingi xabari shu arizaga qo'shiladi
   ALTER TABLE voice_leads ADD COLUMN consent_at INTEGER;                      -- firma "mijoz rozi" deb tasdiqlagan vaqt
   ALTER TABLE voice_leads ADD COLUMN called_at  INTEGER;
   ALTER TABLE voice_leads ADD COLUMN call_state TEXT NOT NULL DEFAULT '';     -- done | no_answer | failed
   CREATE INDEX IF NOT EXISTS voice_leads_agency ON voice_leads(agency_id, created_at);`,

  // 15: firmaning Instagram akkaunti (2026-12-26), server/voice/instagram.js
  `CREATE TABLE IF NOT EXISTS ig_accounts (
     agency_id    TEXT PRIMARY KEY REFERENCES agencies(id) ON DELETE CASCADE,
     ig_id        TEXT NOT NULL,
     username     TEXT NOT NULL,
     token        TEXT NOT NULL,                     -- shifrlangan (secret-box)
     reply        INTEGER NOT NULL DEFAULT 0,        -- raqam yozmagan mijozdan bot raqam so'raydi
     since        INTEGER NOT NULL,                  -- shu vaqtdan keyingi xabarlar o'qiladi
     refreshed_at INTEGER NOT NULL,
     error        TEXT NOT NULL DEFAULT ''           -- token | permission | network
   );`
];

const PRODUCTS = ['tour', 'hotel', 'flight'];
const isIso = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));
function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Band kunlar taklif kalitidan olinadi (js/app.js dagi bookedDays bilan bir xil qoida):
//   aviachipta  F|aviakompaniya|i|qayerdan|qayerga|uchish|qaytish|...  -> uchish..qaytish
//   tur / mehmonxona  mehmonxona|operator|kirish|tunlar|...           -> kirish..(kirish + tunlar - 1)
function datesFromKey(key) {
  const p = key.split('|');
  if (p[0] === 'F') {
    if (!isIso(p[5])) return { from: null, to: null };
    return { from: p[5], to: isIso(p[6]) ? p[6] : p[5] };
  }
  if (!isIso(p[2])) return { from: null, to: null };
  const nights = Math.max(1, Math.min(60, parseInt(p[3], 10) || 1));
  return { from: p[2], to: addDays(p[2], nights - 1) };
}

function open(file) {
  if (!DatabaseSync) {
    throw new Error('node:sqlite topilmadi. Node.js 22.13 yoki undan yangi versiya kerak (hozirgi: ' + process.version + ').');
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)');

  // ---------- Migratsiyalar ----------
  const row = db.prepare("SELECT v FROM meta WHERE k = 'schema'").get();
  let version = row ? Number(row.v) : 0;
  while (version < MIGRATIONS.length) {
    const m = MIGRATIONS[version];
    const sql = typeof m === 'string' ? m : m.sql;
    // Jadvalni qayta qurish (SQLite'da cheklovni olib tashlashning yagona yo'li) tashqi kalitlar o'chiq holda bajariladi;
    // tugagach bog'lanishlar tekshiriladi (buzilgan bo'lsa — hammasi qaytariladi)
    const fkOff = typeof m === 'object' && m.fk === false;
    if (fkOff) db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      if (fkOff && db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('migration ' + (version + 1) + ': foreign key check failed');
      version++;
      db.prepare("INSERT INTO meta (k, v) VALUES ('schema', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(String(version));
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); if (fkOff) db.exec('PRAGMA foreign_keys = ON'); throw e; }
    if (fkOff) db.exec('PRAGMA foreign_keys = ON');
  }

  const q = {
    active: db.prepare("SELECT * FROM bookings WHERE status != 'cancelled' ORDER BY created_at"),
    activeOf: db.prepare("SELECT * FROM bookings WHERE status != 'cancelled' AND agency_id IS ? ORDER BY created_at"),
    activeByAgencyKey: db.prepare("SELECT * FROM bookings WHERE agency_id IS ? AND key = ? AND status != 'cancelled'"),
    byId: db.prepare('SELECT * FROM bookings WHERE id = ?'),
    insert: db.prepare(`INSERT INTO bookings (id, key, product, title, op, price, date_from, date_to, status, created_at, updated_at, agency_id, price_checked)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?, ?)`),
    setStatus: db.prepare('UPDATE bookings SET status = ?, updated_at = ? WHERE id = ?'),
    event: db.prepare('INSERT INTO booking_events (booking_id, type, payload, at) VALUES (?, ?, ?, ?)'),
    history: db.prepare('SELECT type, payload, at FROM booking_events WHERE booking_id = ? ORDER BY id')
  };

  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  const log = (id, type, payload, at) => q.event.run(id, type, payload ? JSON.stringify(payload) : null, at);

  // Saytga yuboriladigan ko'rinish
  const view = (b) => ({
    id: b.id, key: b.key, product: b.product, title: b.title, op: b.op, price: b.price,
    from: b.date_from, to: b.date_to, status: b.status, ref: b.supplier_ref, at: b.created_at, updated: b.updated_at,
    agencyId: b.agency_id || null, priceChecked: !!b.price_checked
  });

  return {
    file,
    raw: db,                 // boshqa modullar (server/accounts.js) uchun
    tx,
    // Faol bronlar: agencyId berilsa — faqat shu firmaniki (boshqa firma bronlari unga ko'rsatilmaydi)
    listActive: (agencyId) => (agencyId === undefined ? q.active.all() : q.activeOf.all(agencyId || null)).map(view),
    activeOf: (agencyId, key) => { const b = q.activeByAgencyKey.get(agencyId || null, key); return b ? view(b) : null; },
    bookingById: (id) => { const b = q.byId.get(String(id || '')); return b ? view(b) : null; },

    // Yangi bron so'rovi (firma bo'yicha). Natija: { booking, created: true } yoki { booking, created: false } —
    // shu firmada shu taklifning faol yozuvi bor (boshqa firmaning yozuvi hech qachon qaytarilmaydi).
    // Bekor qilingandan keyin qayta bron — yangi yozuv (oldingisining tarixi o'zida qoladi).
    createBooking(input) {
      return tx(() => {
        const now = Date.now();
        const agencyId = input.agencyId || null;
        const existing = q.activeByAgencyKey.get(agencyId, input.key);
        if (existing) return { booking: view(existing), created: false };
        const d = datesFromKey(input.key);
        const id = crypto.randomUUID();
        const at = input.at && input.at < now && input.at > now - 400 * 86400000 ? Math.floor(input.at) : now;
        q.insert.run(id, input.key, input.product, input.title, input.op, input.price, d.from, d.to, at, now, agencyId, input.priceChecked ? 1 : 0);
        log(id, 'created', { price: input.price, source: input.source || 'site', agency: input.agencyName || undefined,
          priceChecked: !!input.priceChecked, clientPrice: input.clientPrice != null && input.clientPrice !== input.price ? input.clientPrice : undefined }, now);
        return { booking: view(q.byId.get(id)), created: true };
      });
    },

    // Bekor qilish (o'chirilmaydi — tarix saqlanadi). by: 'site' | 'admin'
    // Sayt: firmaning shu kalitdagi faol yozuvi. Admin: yozuv id si bo'yicha (bitta kalit bir nechta firmada bo'lishi mumkin).
    cancelBooking(key, by, agencyId) {
      return tx(() => {
        const b = q.activeByAgencyKey.get(agencyId || null, key);
        if (!b) return null;
        const now = Date.now();
        q.setStatus.run('cancelled', now, b.id);
        log(b.id, 'cancelled', by ? { by } : null, now);
        return view(q.byId.get(b.id));
      });
    },
    // Admin: id bo'yicha holat. 'cancel' | 'restore' (bekor qilinganini qaytarish — 'requested') | 'confirm' (operator tasdiqladi)
    setBookingStatus(id, action, by) {
      return tx(() => {
        const b = q.byId.get(String(id || ''));
        if (!b) return null;
        const now = Date.now();
        if (action === 'cancel') {
          if (b.status === 'cancelled') return null;
          q.setStatus.run('cancelled', now, b.id);
        } else if (action === 'restore') {
          if (b.status !== 'cancelled') return null;
          if (q.activeByAgencyKey.get(b.agency_id, b.key)) return 'conflict';     // firmada shu taklifning yangi yozuvi bor
          q.setStatus.run('requested', now, b.id);
        } else if (action === 'confirm') {
          if (b.status !== 'requested') return null;
          q.setStatus.run('confirmed', now, b.id);
        } else return null;
        log(b.id, action === 'cancel' ? 'cancelled' : action === 'restore' ? 'restored' : 'confirmed', by ? { by } : null, now);
        return view(q.byId.get(b.id));
      });
    },

    // Admin: barcha bronlar (bekor qilinganlari ham), yangilari birinchi
    listAll(limit) {
      const rows = db.prepare(`SELECT b.*, a.name AS agency_name, (SELECT COUNT(*) FROM booking_events e WHERE e.booking_id = b.id) AS events
                               FROM bookings b LEFT JOIN agencies a ON a.id = b.agency_id
                               ORDER BY b.created_at DESC LIMIT ?`).all(Math.min(5000, limit || 2000));
      return rows.map(r => Object.assign(view(r), { events: r.events, agency: r.agency_name || '' }));
    },

    // Admin: umumiy ko'rsatkichlar
    stats(today) {
      const one = (sql, ...args) => db.prepare(sql).get(...args);
      const byStatus = db.prepare('SELECT status, COUNT(*) AS n FROM bookings GROUP BY status').all();
      const byProduct = db.prepare("SELECT product, COUNT(*) AS n, COALESCE(SUM(price), 0) AS sum FROM bookings WHERE status != 'cancelled' GROUP BY product").all();
      const monthStart = Date.parse(today.slice(0, 8) + '01T00:00:00Z');
      return {
        byStatus: Object.fromEntries(byStatus.map(r => [r.status, r.n])),
        byProduct: Object.fromEntries(byProduct.map(r => [r.product, { n: r.n, sum: r.sum }])),
        activeSum: one("SELECT COALESCE(SUM(price), 0) AS s FROM bookings WHERE status != 'cancelled'").s,
        thisMonth: one('SELECT COUNT(*) AS n FROM bookings WHERE created_at >= ?', monthStart).n,
        upcoming: one("SELECT COUNT(*) AS n FROM bookings WHERE status != 'cancelled' AND date_from >= ?", today).n,
        inTrip: one("SELECT COUNT(*) AS n FROM bookings WHERE status != 'cancelled' AND date_from <= ? AND date_to >= ?", today, today).n
      };
    },

    // Bitta yozuvning tarixi (yozuv id si bo'yicha — bir kalitdagi boshqa firma yoki oldingi bron tarixi aralashmaydi)
    history(id) {
      const b = q.byId.get(String(id || ''));
      return b ? q.history.all(b.id).map(e => ({ type: e.type, at: e.at, payload: e.payload ? JSON.parse(e.payload) : null })) : null;
    },

    // Owner panel jurnali: yozish (180 kundan eskisi tozalanadi) va oxirgi yozuvlar
    adminLog({ ip = '', action, target = '', ok = true }) {
      const now = Date.now();
      db.prepare('INSERT INTO admin_log (at, ip, action, target, ok) VALUES (?, ?, ?, ?, ?)')
        .run(now, String(ip).slice(0, 64), String(action).slice(0, 80), String(target || '').slice(0, 160), ok ? 1 : 0);
      if (Math.random() < 0.02) db.prepare('DELETE FROM admin_log WHERE at < ?').run(now - 180 * 86400000);
    },
    // Owner panel admin akkauntlari (parol xeshi va 2FA siri panelga qaytmaydi — faqat view)
    adminUsers: {
      count: () => db.prepare('SELECT COUNT(*) AS n FROM admin_users WHERE disabled = 0').get().n,
      byLogin: (login) => db.prepare('SELECT * FROM admin_users WHERE login = ?').get(String(login)) || null,
      byId: (id) => db.prepare('SELECT * FROM admin_users WHERE id = ?').get(Number(id)) || null,
      list: () => db.prepare('SELECT * FROM admin_users ORDER BY id').all().map(u => ({ id: u.id, login: u.login, totp: !!u.totp_on,
        disabled: !!u.disabled, createdAt: u.created_at, lastLogin: u.last_login || null })),
      create: (login, passHash) => Number(db.prepare('INSERT INTO admin_users (login, pass_hash, created_at) VALUES (?, ?, ?)').run(login, passHash, Date.now()).lastInsertRowid),
      setPassword: (id, passHash) => db.prepare('UPDATE admin_users SET pass_hash = ? WHERE id = ?').run(passHash, id).changes > 0,
      setTotp: (id, secret, on) => db.prepare('UPDATE admin_users SET totp_secret = ?, totp_on = ?, totp_last = 0 WHERE id = ?').run(secret, on ? 1 : 0, id).changes > 0,
      useCounter: (id, counter) => db.prepare('UPDATE admin_users SET totp_last = ? WHERE id = ? AND totp_last < ?').run(counter, id, counter).changes > 0,
      setDisabled: (id, disabled) => db.prepare('UPDATE admin_users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, id).changes > 0,
      touchLogin: (id) => db.prepare('UPDATE admin_users SET last_login = ? WHERE id = ?').run(Date.now(), id)
    },
    adminLogList: (limit = 200) => db.prepare('SELECT at, ip, action, target, ok FROM admin_log ORDER BY id DESC LIMIT ?')
      .all(Math.max(1, Math.min(1000, limit | 0))).map(r => ({ at: r.at, ip: r.ip, action: r.action, target: r.target, ok: !!r.ok })),

    close: () => db.close()
  };
}

module.exports = { open, datesFromKey, PRODUCTS };
