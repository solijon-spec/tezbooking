-- Operator CAPTCHA / inson tekshiruvini so'raganda ish xodimga topshiriladi (vaqtinchalik rejim, rasmiy API'gacha).
-- Ijro (worker_executions) 'blocked' holatida qoladi (error_code: verification_required | manual_check | manual_cancelled);
-- har bir topshiriq — shu jadvalda. Bitta ijro uchun bir vaqtda faqat bitta ochiq (pending) topshiriq.
CREATE TABLE manual_checks (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES search_tasks(id) ON DELETE CASCADE,
  execution_id TEXT NOT NULL REFERENCES worker_executions(id) ON DELETE CASCADE,
  website_id TEXT NOT NULL REFERENCES websites(id),
  attempt INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'resuming', 'manual_check', 'cancelled', 'superseded')),
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  opened_at INTEGER,
  opened_by TEXT,
  resolved_at INTEGER,
  resolved_by TEXT
);
CREATE UNIQUE INDEX manual_checks_one_pending ON manual_checks(execution_id) WHERE status = 'pending';
CREATE INDEX manual_checks_status ON manual_checks(status, created_at DESC);
CREATE INDEX manual_checks_task ON manual_checks(task_id);

-- Nazorat va qo'lda tasdiqlash amallarining audit jurnali: faqat id'lar, amal, holat, xodim va vaqt.
-- Parol, token, cookie, CAPTCHA javobi yoki mijoz ma'lumotlari yozilmaydi.
CREATE TABLE owner_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT,
  website_id TEXT,
  check_id TEXT,
  offer_id TEXT,
  action TEXT NOT NULL,
  status TEXT,
  actor TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX owner_audit_task ON owner_audit(task_id, created_at DESC);
CREATE INDEX owner_audit_created ON owner_audit(created_at DESC);

-- "Narx tasdiqlandi": operator jami summasi aynan paket bilan solishtirilgani (paket topilgani emas)
ALTER TABLE hotel_offers ADD COLUMN price_check_json TEXT;
