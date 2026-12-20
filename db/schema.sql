-- قاعدة بيانات بورتال الكافيه (SQLite). بتتنفذ تلقائيًا عند تشغيل السيرفر.
-- الأوقات محفوظة كـ epoch milliseconds.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

-- المستخدمون والصلاحيات
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL DEFAULT '', is_owner INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS user_permissions (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_code TEXT NOT NULL, PRIMARY KEY (user_id, permission_code));

-- بيانات المكان (صف واحد)
CREATE TABLE IF NOT EXISTS cafe_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL, logo_path TEXT, about TEXT, news TEXT,
  about_image TEXT, hours TEXT, address TEXT, map_url TEXT, phone TEXT, whatsapp TEXT,
  facebook TEXT, instagram TEXT, tiktok TEXT, service_charge_enabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS gallery_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, file_path TEXT NOT NULL,
  media_type TEXT NOT NULL CHECK (media_type IN ('image','video')), sort_order INTEGER NOT NULL DEFAULT 0);

-- المينيو
CREATE TABLE IF NOT EXISTS menu_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, sort_order INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS menu_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, category_id INTEGER NOT NULL REFERENCES menu_categories(id) ON DELETE CASCADE,
  name TEXT NOT NULL, price NUMERIC NOT NULL CHECK (price >= 0), sort_order INTEGER NOT NULL DEFAULT 0);

-- الحفلات
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, event_date_text TEXT, note TEXT, poster_path TEXT,
  min_charge_per_guest NUMERIC NOT NULL DEFAULT 0, created_at INTEGER);

-- العملاء (بيتسجلوا تلقائيًا من الحجوزات وطلبات فتح الترابيزات)
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
  first_seen INTEGER, last_seen INTEGER, visits_count INTEGER NOT NULL DEFAULT 1, source TEXT);

CREATE TABLE IF NOT EXISTS settlements (id INTEGER PRIMARY KEY, created_at INTEGER, rows_json TEXT NOT NULL);

-- الحجوزات (وفتح الترابيزات بدون حجز is_walkin=1)
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, event_id INTEGER,
  customer_id INTEGER REFERENCES customers(id), is_walkin INTEGER NOT NULL DEFAULT 0,
  guest_name TEXT NOT NULL, guest_phone TEXT NOT NULL, guests_count INTEGER NOT NULL CHECK (guests_count >= 1),
  ev_title TEXT, ev_date TEXT, min_charge_per_guest NUMERIC NOT NULL DEFAULT 0,
  deposit_paid NUMERIC NOT NULL DEFAULT 0, service_rate NUMERIC NOT NULL DEFAULT 0,
  transfer_proof_path TEXT,
  status TEXT NOT NULL CHECK (status IN ('walkreq','pending','confirmed','arrived','closed','cancelled')),
  table_no TEXT, arrived_at INTEGER, closed_at INTEGER, settlement_id INTEGER);
CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status);
CREATE INDEX IF NOT EXISTS idx_bookings_phone ON bookings(guest_phone);
CREATE INDEX IF NOT EXISTS idx_bookings_event ON bookings(event_id);

CREATE TABLE IF NOT EXISTS booking_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL DEFAULT 0, item_name TEXT NOT NULL, unit_price NUMERIC NOT NULL, qty INTEGER NOT NULL CHECK (qty > 0));
-- طلبات العميل المستنية قبول الموظف
CREATE TABLE IF NOT EXISTS order_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL DEFAULT 0, item_name TEXT NOT NULL, unit_price NUMERIC NOT NULL, qty INTEGER NOT NULL CHECK (qty > 0));

-- Views للتقارير: الحساب = MAX(الطلبات + ضريبة الخدمة، الحد الأدنى الكلي)
CREATE VIEW IF NOT EXISTS v_booking_totals AS
SELECT booking_id, code, event_id, status, guests_count, deposit_paid, orders_total, service_total, min_charge_total,
       MAX(orders_total + service_total, min_charge_total) AS bill_total
FROM (SELECT b.id AS booking_id, b.code, b.event_id, b.status, b.guests_count, b.deposit_paid,
        COALESCE((SELECT SUM(unit_price*qty) FROM booking_items i WHERE i.booking_id=b.id),0) AS orders_total,
        COALESCE((SELECT SUM(unit_price*qty) FROM booking_items i WHERE i.booking_id=b.id),0)*b.service_rate/100.0 AS service_total,
        b.min_charge_per_guest*b.guests_count AS min_charge_total
      FROM bookings b);

CREATE VIEW IF NOT EXISTS v_event_report AS
SELECT e.id AS event_id, e.title,
  COALESCE(SUM(b.status<>'cancelled'),0) AS bookings,
  COALESCE(SUM(b.status IN ('arrived','closed')),0) AS attended,
  COALESCE(SUM(b.status='confirmed'),0) AS no_show,
  COALESCE(SUM(b.status='pending'),0) AS pending,
  COALESCE(SUM(b.status='cancelled'),0) AS cancelled,
  COALESCE(SUM(CASE WHEN b.status<>'cancelled' THEN b.deposit_paid END),0) AS deposits,
  COALESCE(SUM(CASE WHEN b.status='closed' THEN t.bill_total END),0) AS revenue
FROM events e LEFT JOIN bookings b ON b.event_id=e.id LEFT JOIN v_booking_totals t ON t.booking_id=b.id GROUP BY e.id;

CREATE VIEW IF NOT EXISTS v_customers AS
SELECT c.id, c.name, c.phone, c.first_seen, c.last_seen, c.visits_count, c.source,
  COALESCE((SELECT SUM(t.bill_total) FROM bookings b JOIN v_booking_totals t ON t.booking_id=b.id
            WHERE b.guest_phone=c.phone AND b.status='closed'),0) AS total_spent FROM customers c;
