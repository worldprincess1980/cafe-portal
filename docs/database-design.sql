-- ============================================================
-- قاعدة بيانات بورتال الكافيه (Cafe Portal)
-- متوافقة مع SQLite، وبتتنقل بسهولة لـ PostgreSQL/MySQL
-- (غيّر INTEGER PRIMARY KEY AUTOINCREMENT إلى SERIAL/AUTO_INCREMENT)
-- الفلوس بتتخزن كأرقام صحيحة بالجنيه (أو بالقرش لو عايز دقة أكتر).
-- ============================================================
PRAGMA foreign_keys = ON;

-- ---------- المستخدمون والصلاحيات ----------
CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL,
  username      TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,              -- bcrypt/argon2، مش باسورد صريح
  is_owner      INTEGER NOT NULL DEFAULT 0,    -- المالك: كل الصلاحيات دايمًا
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- كتالوج الصلاحيات: صلاحية لكل إمكانية في البورتال (الـ checkbox)
CREATE TABLE permissions (
  code        TEXT PRIMARY KEY,
  label_ar    TEXT NOT NULL,
  page        TEXT NOT NULL                    -- bookings | invoices | reports | settings | users
);

CREATE TABLE user_permissions (
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_code TEXT    NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (user_id, permission_code)
);

-- ---------- بيانات المكان ----------
CREATE TABLE cafe_settings (                   -- صف واحد بس
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  name         TEXT NOT NULL,
  logo_path    TEXT,
  about        TEXT,
  news         TEXT,
  about_image  TEXT,
  hours        TEXT,
  address      TEXT,
  map_url      TEXT,
  phone        TEXT,
  whatsapp     TEXT,
  facebook     TEXT,
  instagram    TEXT,
  tiktok       TEXT,
  service_charge_enabled INTEGER NOT NULL DEFAULT 0,   -- ضريبة الخدمة (checkbox في الإعدادات)
  service_charge_rate    NUMERIC NOT NULL DEFAULT 12   -- النسبة %
);

CREATE TABLE gallery_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  file_path  TEXT NOT NULL,
  media_type TEXT NOT NULL CHECK (media_type IN ('image','video')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- المينيو ----------
CREATE TABLE menu_categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE menu_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES menu_categories(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL,
  price       NUMERIC NOT NULL CHECK (price >= 0),
  is_active   INTEGER NOT NULL DEFAULT 1,
  UNIQUE (category_id, name)
);

-- ---------- العملاء (بيتسجلوا تلقائيًا من الحجوزات وطلبات فتح الترابيزات) ----------
CREATE TABLE customers (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  phone        TEXT NOT NULL UNIQUE,            -- التكرار بنفس الموبايل بيتجمع في سجل واحد
  first_seen   TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen    TEXT NOT NULL DEFAULT (datetime('now')),
  visits_count INTEGER NOT NULL DEFAULT 1,
  source       TEXT,                            -- حجز | بدون حجز
  notes        TEXT
);

-- ---------- الحفلات ----------
CREATE TABLE events (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  title                TEXT    NOT NULL,
  event_date_text      TEXT,
  starts_at            TEXT,
  note                 TEXT,
  poster_path          TEXT,                    -- صورة الإعلان
  min_charge_per_guest NUMERIC NOT NULL DEFAULT 0 CHECK (min_charge_per_guest >= 0),
  is_active            INTEGER NOT NULL DEFAULT 1,
  created_by           INTEGER REFERENCES users(id),
  created_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- الحجوزات ----------
CREATE TABLE bookings (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  code                 TEXT    NOT NULL UNIQUE,  -- كود الحجز (وهو محتوى الـ QR)
  event_id             INTEGER REFERENCES events(id),        -- NULL لو فتح ترابيزة بدون حجز
  customer_id          INTEGER REFERENCES customers(id),
  is_walkin            INTEGER NOT NULL DEFAULT 0,           -- 1 = فتح ترابيزة بدون حجز (المقدم صفر)
  guest_name           TEXT    NOT NULL,
  guest_phone          TEXT    NOT NULL,         -- 01xxxxxxxxx
  guests_count         INTEGER NOT NULL CHECK (guests_count >= 1),
  min_charge_per_guest NUMERIC NOT NULL DEFAULT 0,   -- نسخة وقت الحجز
  deposit_paid         NUMERIC NOT NULL DEFAULT 0 CHECK (deposit_paid >= 0),
  service_rate         NUMERIC NOT NULL DEFAULT 0,   -- نسبة ضريبة الخدمة وقت إقفال الفاتورة (0 = بدون)
  transfer_proof_path  TEXT,                     -- صورة تحويل الحجز (اختيارية)
  status               TEXT    NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('walkreq','pending','confirmed','arrived','closed','cancelled')),  -- walkreq = طلب فتح ترابيزة مستني قبول الموظف
  table_no             TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  confirmed_at         TEXT, confirmed_by INTEGER REFERENCES users(id),
  arrived_at           TEXT, arrived_by   INTEGER REFERENCES users(id),
  cancelled_at         TEXT, cancelled_by INTEGER REFERENCES users(id),
  closed_at            TEXT, closed_by    INTEGER REFERENCES users(id),
  settlement_id        INTEGER REFERENCES settlements(id)   -- بيتملا لما الفاتورة تتصفّى
);
CREATE INDEX idx_bookings_event  ON bookings(event_id);
CREATE INDEX idx_bookings_status ON bookings(status);
CREATE INDEX idx_bookings_phone  ON bookings(guest_phone);
CREATE INDEX idx_bookings_customer ON bookings(customer_id);

-- أصناف الحساب (بعد قبول الموظف)
CREATE TABLE booking_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id  INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  item_name   TEXT    NOT NULL,                  -- نسخة من الاسم والسعر وقت الطلب
  unit_price  NUMERIC NOT NULL CHECK (unit_price >= 0),
  qty         INTEGER NOT NULL CHECK (qty > 0),
  added_by    INTEGER REFERENCES users(id),      -- NULL = اتضاف بعد قبول طلب عميل
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- طلبات العميل اللي مستنية قبول الموظف (بتطلّع الإشعار والصوت)
CREATE TABLE order_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id  INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  item_name   TEXT    NOT NULL,
  unit_price  NUMERIC NOT NULL CHECK (unit_price >= 0),
  qty         INTEGER NOT NULL CHECK (qty > 0),
  status      TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','cancelled')),  -- cancelled = العميل حذفه قبل قبول الموظف
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  accepted_by INTEGER REFERENCES users(id),
  accepted_at TEXT
);
CREATE INDEX idx_requests_pending ON order_requests(status, booking_id);

-- ---------- الفواتير والتصفية ----------
CREATE TABLE settlements (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_by INTEGER REFERENCES users(id),
  note       TEXT
);

-- لقطة الفاتورة وقت الإقفال: الحساب = الأكبر بين الطلبات والحد الأدنى
CREATE TABLE invoices (
  booking_id        INTEGER PRIMARY KEY REFERENCES bookings(id),
  orders_total      NUMERIC NOT NULL,
  min_charge_total  NUMERIC NOT NULL,            -- الحد الأدنى للفرد × عدد الأفراد
  bill_total        NUMERIC NOT NULL,            -- MAX(orders_total + service_total, min_charge_total)
  service_total     NUMERIC NOT NULL DEFAULT 0,  -- orders_total × service_rate / 100 (على الطلبات)
  deposit           NUMERIC NOT NULL,
  cash_due          NUMERIC NOT NULL,            -- bill_total - deposit (سالب = رصيد للعميل)
  closed_at         TEXT NOT NULL DEFAULT (datetime('now')),
  closed_by         INTEGER REFERENCES users(id)
);

-- ---------- سجل العمليات ----------
CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id),
  action     TEXT NOT NULL,                      -- booking.confirm, invoice.close, settlement.close ...
  entity     TEXT NOT NULL,
  entity_id  INTEGER,
  details    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- Views للتقارير ----------
CREATE VIEW v_booking_totals AS
SELECT booking_id, code, event_id, status, guests_count, deposit_paid,
       orders_total, service_total, min_charge_total,
       MAX(orders_total + service_total, min_charge_total) AS bill_total   -- الحد الأدنى شامل الضريبة
FROM (
  SELECT b.id AS booking_id, b.code, b.event_id, b.status, b.guests_count, b.deposit_paid,
         COALESCE((SELECT SUM(unit_price*qty) FROM booking_items i WHERE i.booking_id=b.id),0) AS orders_total,
         COALESCE((SELECT SUM(unit_price*qty) FROM booking_items i WHERE i.booking_id=b.id),0) * b.service_rate / 100.0 AS service_total,
         b.min_charge_per_guest*b.guests_count AS min_charge_total
  FROM bookings b
);

-- تقرير كل حفلة: الحجوزات، اللي حضر، اللي ماحضرش، المقدمات، الإيراد
CREATE VIEW v_event_report AS
SELECT e.id AS event_id, e.title,
       SUM(b.status<>'cancelled')                          AS bookings,
       SUM(CASE WHEN b.status<>'cancelled' THEN b.guests_count ELSE 0 END) AS guests,
       SUM(b.status IN ('arrived','closed'))               AS attended,
       SUM(b.status='confirmed')                           AS no_show,
       SUM(b.status='pending')                             AS pending,
       SUM(b.status='cancelled')                           AS cancelled,
       SUM(CASE WHEN b.status<>'cancelled' THEN b.deposit_paid ELSE 0 END) AS deposits,
       COALESCE(SUM(CASE WHEN b.status='closed' THEN t.bill_total END),0)  AS revenue
FROM events e
LEFT JOIN bookings b ON b.event_id=e.id
LEFT JOIN v_booking_totals t ON t.booking_id=b.id
GROUP BY e.id;

-- ملخص العملاء للتسويق والتصدير: الزيارات وإجمالي الإنفاق (الفواتير المقفولة)
CREATE VIEW v_customers AS
SELECT c.id, c.name, c.phone, c.first_seen, c.last_seen, c.visits_count, c.source,
       COALESCE((SELECT SUM(t.bill_total) FROM bookings b JOIN v_booking_totals t ON t.booking_id=b.id
                 WHERE b.customer_id=c.id AND b.status='closed'),0) AS total_spent
FROM customers c;

-- ---------- بيانات أولية ----------
INSERT INTO permissions(code,label_ar,page) VALUES
 ('bk_view','عرض الحجوزات','bookings'),
 ('bk_confirm','تأكيد الحجز وتسجيل المقدم','bookings'),
 ('bk_cancel','إلغاء الحجز','bookings'),
 ('bk_checkin','تسجيل دخول العميل (الحضور) ورقم الترابيزة','bookings'),
 ('bk_wa','نسخ صورة الحجز والواتساب','bookings'),
 ('inv_view','عرض الفواتير','invoices'),
 ('inv_table','ربط الترابيزة وإضافة أصناف','invoices'),
 ('inv_accept','قبول طلبات العملاء','invoices'),
 ('inv_delitem','حذف صنف من الحساب','invoices'),
 ('inv_walkin','قبول طلبات فتح ترابيزة بدون حجز','invoices'),
 ('inv_close','إنهاء الفاتورة','invoices'),
 ('inv_pdf','إرسال الفاتورة PDF','invoices'),
 ('inv_settle','تصفية الفواتير والإقفال','invoices'),
 ('rep_view','التقارير','reports'),
 ('set_place','بيانات المكان واللوجو','settings'),
 ('set_menu','المينيو','settings'),
 ('set_gallery','المعرض','settings'),
 ('set_events','الحفلات والإعلانات','settings'),
 ('cust_view','عرض بيانات العملاء','customers'),
 ('cust_export','تصدير بيانات العملاء','customers'),
 ('users_manage','إدارة المستخدمين والصلاحيات','users');

-- المالك الافتراضي: غيّر الباسورد فورًا (الـ hash ده placeholder)
INSERT INTO users(name,username,password_hash,is_owner) VALUES ('المالك','admin','CHANGE_ME_HASH',1);
INSERT INTO cafe_settings(id,name) VALUES (1,'اسم الكافيه');
