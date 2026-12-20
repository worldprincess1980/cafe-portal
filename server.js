'use strict';
// سيرفر بورتال الكافيه: Node 22.13+ بدون أي مكتبات خارجية (http + node:sqlite).
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const PORT = +process.env.PORT || 3000;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(path.join(DATA, 'uploads'), { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'cafe.db'));
db.exec(fs.readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf8'));

const q = (sql, ...p) => db.prepare(sql).all(...p);
const q1 = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);
const S = x => (x == null ? '' : String(x));
const N = x => (Number.isFinite(+x) ? +x : 0);
const PERMS = ['bk_view','bk_confirm','bk_cancel','bk_checkin','bk_wa','inv_view','inv_table','inv_accept','inv_delitem','inv_walkin','inv_close','inv_pdf','inv_settle','rep_view','set_place','set_menu','set_gallery','set_events','cust_view','cust_export','users_manage'];

// ---------- كلمات السر ----------
const hash = pw => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + crypto.scryptSync(pw, s, 32).toString('hex'); };
const verify = (pw, h) => { const [s, k] = S(h).split(':'); if (!s || !k) return false; try { return crypto.timingSafeEqual(crypto.scryptSync(pw, Buffer.from(s, 'hex'), 32), Buffer.from(k, 'hex')); } catch { return false; } };

// ---------- بيانات أولية ----------
const getVer = () => +(q1("SELECT value v FROM meta WHERE key='ver'") || { v: 1 }).v;
const bump = () => run("INSERT INTO meta(key,value) VALUES('ver','2') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1");
function seed() {
  if (!q1("SELECT 1 x FROM meta WHERE key='ver'")) run("INSERT INTO meta(key,value) VALUES('ver','1')");
  if (!q1('SELECT 1 x FROM users')) {
    const pw = process.env.ADMIN_PASSWORD || '1234';
    run('INSERT INTO users(id,name,username,password_hash,is_owner,is_active) VALUES(1,?,?,?,1,1)', 'المالك', 'admin', hash(pw));
    if (!process.env.ADMIN_PASSWORD) console.warn('⚠️  الباسورد الافتراضي للمالك admin/1234 — غيّره (ADMIN_PASSWORD) قبل أي استخدام حقيقي');
  }
  if (!q1('SELECT 1 x FROM cafe_settings')) run("INSERT INTO cafe_settings(id,name,about) VALUES(1,'اسم الكافيه','مكان هادي للقهوة والأكل الحلو، وبنعمل حفلات وليالي مميزة.')");
  if (!q1('SELECT 1 x FROM menu_items')) setMenu(JSON.parse(fs.readFileSync(path.join(__dirname, 'db', 'seed-menu.json'), 'utf8')));
  if (!q1('SELECT 1 x FROM events')) run("INSERT INTO events(id,title,event_date_text,note,min_charge_per_guest,created_at) VALUES(1,'ليلة طرب وسهر','الخميس القادم، 9 مساءً','',700,?)", Date.now());
}

// ---------- قراءة الحالة ----------
const cfgGet = () => { const r = q1('SELECT * FROM cafe_settings WHERE id=1'); return { name: r.name, about: S(r.about), news: S(r.news), aboutImg: S(r.about_image), logo: S(r.logo_path), hours: S(r.hours), address: S(r.address), mapUrl: S(r.map_url), phone: S(r.phone), whatsapp: S(r.whatsapp), facebook: S(r.facebook), instagram: S(r.instagram), tiktok: S(r.tiktok), svc: !!r.service_charge_enabled }; };
const menuGet = () => q('SELECT c.name cat,i.name,i.price FROM menu_items i JOIN menu_categories c ON c.id=i.category_id ORDER BY c.sort_order,i.sort_order,i.id').map(r => [r.cat, r.name, r.price]);
const galGet = () => q('SELECT file_path,media_type FROM gallery_items ORDER BY sort_order,id').map(r => ({ url: r.file_path, type: r.media_type }));
const evGet = () => q('SELECT * FROM events ORDER BY created_at,id').map(r => ({ id: r.id, title: r.title, date: S(r.event_date_text), note: S(r.note), minc: r.min_charge_per_guest, img: r.poster_path || null }));
function bookingsGet(where = '1', ...p) {
  const rows = q(`SELECT * FROM bookings WHERE ${where} ORDER BY id`, ...p); if (!rows.length) return [];
  const ids = rows.map(r => +r.id).join(','), it = {}, rq = {};
  q(`SELECT * FROM booking_items WHERE booking_id IN (${ids}) ORDER BY booking_id,line_no`).forEach(r => (it[r.booking_id] = it[r.booking_id] || []).push({ n: r.item_name, p: r.unit_price, q: r.qty }));
  q(`SELECT * FROM order_requests WHERE booking_id IN (${ids}) ORDER BY booking_id,line_no`).forEach(r => (rq[r.booking_id] = rq[r.booking_id] || []).push({ n: r.item_name, p: r.unit_price, q: r.qty }));
  return rows.map(r => { const o = { id: r.id, code: r.code, name: r.guest_name, phone: r.guest_phone, guests: r.guests_count, evId: r.event_id, evTitle: S(r.ev_title), evDate: S(r.ev_date), evMinc: r.min_charge_per_guest, proof: r.transfer_proof_path || null, status: r.status, paid: r.deposit_paid, table: S(r.table_no), items: it[r.id] || [], req: rq[r.id] || [], svcR: r.service_rate };
    if (r.is_walkin) o.walkin = true; if (r.closed_at) o.closedAt = r.closed_at; if (r.arrived_at) o.arrivedAt = r.arrived_at; if (r.settlement_id) o.settled = r.settlement_id; return o; });
}
const userObjs = () => q('SELECT * FROM users ORDER BY id').map(u => ({ id: u.id, name: u.name, username: u.username, pass: '', owner: !!u.is_owner, active: !!u.is_active, perms: Object.fromEntries(q('SELECT permission_code c FROM user_permissions WHERE user_id=?', u.id).map(r => [r.c, true])) }));
const custGet = () => q('SELECT * FROM customers ORDER BY last_seen DESC').map(r => ({ phone: r.phone, name: r.name, first: r.first_seen, last: r.last_seen, visits: r.visits_count, src: S(r.source) }));
const setlGet = () => q('SELECT * FROM settlements ORDER BY id').map(r => ({ id: r.id, at: r.created_at, rows: JSON.parse(r.rows_json) }));

// ---------- المستخدم والصلاحيات ----------
const tokens = new Map();
function authUser(req) {
  const t = req.headers['x-token']; const s = t && tokens.get(t); if (!s || s.exp < Date.now()) return null;
  const u = q1('SELECT * FROM users WHERE id=? AND is_active=1', s.id); if (!u) return null;
  return { id: u.id, owner: !!u.is_owner, perms: new Set(q('SELECT permission_code c FROM user_permissions WHERE user_id=?', u.id).map(r => r.c)) };
}
const can = (u, p) => !!u && (u.owner || u.perms.has(p));
const canAny = (u, list) => list.some(p => can(u, p));
const BK_W = ['bk_view','bk_confirm','bk_cancel','bk_checkin','bk_wa','inv_view','inv_table','inv_accept','inv_delitem','inv_walkin','inv_close','inv_pdf','inv_settle'];
const BK_R = BK_W.concat(['rep_view', 'cust_view']);

function buildState(u, my) {
  const st = { cfg: cfgGet(), menu: menuGet(), gallery: galGet(), events: evGet() };
  st.bookings = canAny(u, BK_R) ? bookingsGet() : (+my ? bookingsGet('id=?', +my) : []);
  if (canAny(u, ['cust_view', 'cust_export'])) st.customers = custGet();
  if (canAny(u, ['inv_settle', 'rep_view', 'inv_view'])) st.settlements = setlGet();
  if (can(u, 'users_manage')) st.users = userObjs();
  return st;
}

// ---------- كتابة ----------
function setMenu(menu) {
  run('DELETE FROM menu_items'); run('DELETE FROM menu_categories');
  const cats = new Map();
  (Array.isArray(menu) ? menu : []).slice(0, 1000).forEach((m, i) => {
    const c = S(m[0]).slice(0, 60) || 'عام', n = S(m[1]).slice(0, 100); if (!n) return;
    if (!cats.has(c)) { cats.set(c, +run('INSERT INTO menu_categories(name,sort_order) VALUES(?,?)', c, cats.size).lastInsertRowid); }
    run('INSERT INTO menu_items(category_id,name,price,sort_order) VALUES(?,?,?,?)', cats.get(c), n, Math.max(0, N(m[2])), i);
  });
}
const okUrl = u => { u = S(u); return u === '' ? null : (u.startsWith('/uploads/') || (u.startsWith('data:image/') && u.length < 4e6)) ? u : null; };
function upsertCustomer(name, phone, src, ts, visitInc = 1) {
  const c = q1('SELECT * FROM customers WHERE phone=?', phone);
  if (c) run('UPDATE customers SET name=?,last_seen=MAX(last_seen,?),first_seen=MIN(first_seen,?),visits_count=visits_count+?,source=? WHERE id=?', name, ts, ts, visitInc, src, c.id);
  else run('INSERT INTO customers(name,phone,first_seen,last_seen,visits_count,source) VALUES(?,?,?,?,?,?)', name, phone, ts, ts, 1, src);
  return q1('SELECT id FROM customers WHERE phone=?', phone).id;
}
function setItems(table, id, arr, reprice) {
  run(`DELETE FROM ${table} WHERE booking_id=?`, id);
  (Array.isArray(arr) ? arr : []).slice(0, 100).forEach((r, i) => {
    let p = N(r.p), n = S(r.n).slice(0, 100), qty = Math.floor(N(r.q));
    if (reprice) { const m = q1('SELECT i.price FROM menu_items i WHERE i.name=? LIMIT 1', n); if (!m) return; p = m.price; qty = Math.min(qty, 99); }
    if (!n || qty < 1 || p < 0) return;
    run(`INSERT INTO ${table}(booking_id,line_no,item_name,unit_price,qty) VALUES(?,?,?,?,?)`, id, i, n, p, qty);
  });
}
const STATUSES = ['walkreq', 'pending', 'confirmed', 'arrived', 'closed', 'cancelled'];
function staffBooking(b) {
  const id = Math.floor(N(b.id)); if (!id || !STATUSES.includes(b.status)) return false;
  const cid = (q1('SELECT id FROM customers WHERE phone=?', S(b.phone)) || {}).id || null;
  run(`INSERT INTO bookings(id,code,event_id,customer_id,is_walkin,guest_name,guest_phone,guests_count,ev_title,ev_date,min_charge_per_guest,deposit_paid,service_rate,transfer_proof_path,status,table_no,arrived_at,closed_at,settlement_id)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET code=excluded.code,event_id=excluded.event_id,customer_id=excluded.customer_id,is_walkin=excluded.is_walkin,guest_name=excluded.guest_name,guest_phone=excluded.guest_phone,guests_count=excluded.guests_count,ev_title=excluded.ev_title,ev_date=excluded.ev_date,min_charge_per_guest=excluded.min_charge_per_guest,deposit_paid=excluded.deposit_paid,service_rate=excluded.service_rate,transfer_proof_path=excluded.transfer_proof_path,status=excluded.status,table_no=excluded.table_no,arrived_at=excluded.arrived_at,closed_at=excluded.closed_at,settlement_id=excluded.settlement_id`,
    id, S(b.code).slice(0, 20), b.evId == null ? null : Math.floor(N(b.evId)), cid, b.walkin ? 1 : 0, S(b.name).slice(0, 80), S(b.phone).slice(0, 20), Math.max(1, Math.floor(N(b.guests))), S(b.evTitle).slice(0, 100), S(b.evDate).slice(0, 100), Math.max(0, N(b.evMinc)), Math.max(0, N(b.paid)), Math.max(0, N(b.svcR)), okUrl(b.proof), b.status, S(b.table).slice(0, 20), b.arrivedAt ? N(b.arrivedAt) : null, b.closedAt ? N(b.closedAt) : null, b.settled ? N(b.settled) : null);
  setItems('booking_items', id, b.items, false); setItems('order_requests', id, b.req, false);
  return true;
}
function publicBooking(b) {
  const id = Math.floor(N(b.id)); if (!id) return false;
  const ex = q1('SELECT id,status FROM bookings WHERE id=?', id);
  if (ex) { if (ex.status === 'arrived') { setItems('order_requests', id, b.req, true); return true; } return false; } // العميل بيعدّل طلباته بس
  const name = S(b.name).trim().replace(/\s+/g, ' ').slice(0, 80), phone = S(b.phone).replace(/\s/g, ''), guests = Math.floor(N(b.guests));
  if (name.split(' ').length < 2 || !/^01\d{9}$/.test(phone) || guests < 1 || guests > 500) return false;
  const walk = b.status === 'walkreq' || !!b.walkin; let evId = null, title = 'بدون حجز', date = '', minc = 0, status = 'walkreq';
  if (!walk) { const ev = q1('SELECT * FROM events WHERE id=?', Math.floor(N(b.evId))); if (!ev) return false; evId = ev.id; title = ev.title; date = S(ev.event_date_text); minc = ev.min_charge_per_guest; status = 'pending'; }
  let code = S(b.code).replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 12); if (code.length < 4 || q1('SELECT 1 x FROM bookings WHERE code=?', code)) code = crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
  const cid = upsertCustomer(name, phone, walk ? 'بدون حجز' : 'حجز', id);
  run('INSERT INTO bookings(id,code,event_id,customer_id,is_walkin,guest_name,guest_phone,guests_count,ev_title,ev_date,min_charge_per_guest,deposit_paid,service_rate,transfer_proof_path,status,table_no) VALUES(?,?,?,?,?,?,?,?,?,?,?,0,0,?,?,?)',
    id, code, evId, cid, walk ? 1 : 0, name, phone, guests, title, date, minc, walk ? null : okUrl(b.proof), status, '');
  return true;
}
function applySync(user, ch) {
  let n = 0, rej = 0; const done = ok => { if (ok) n++; else rej++; };
  db.exec('BEGIN');
  try {
    if (ch.cfg) { if (can(user, 'set_place')) { const c = ch.cfg; run('UPDATE cafe_settings SET name=?,logo_path=?,about=?,news=?,about_image=?,hours=?,address=?,map_url=?,phone=?,whatsapp=?,facebook=?,instagram=?,tiktok=?,service_charge_enabled=? WHERE id=1', S(c.name).slice(0, 80) || 'الكافيه', okUrl(c.logo), S(c.about).slice(0, 2000), S(c.news).slice(0, 2000), okUrl(c.aboutImg), S(c.hours), S(c.address), S(c.mapUrl), S(c.phone), S(c.whatsapp), S(c.facebook), S(c.instagram), S(c.tiktok), c.svc ? 1 : 0); done(1); } else done(0); }
    if (ch.menu) { if (can(user, 'set_menu')) { setMenu(ch.menu); done(1); } else done(0); }
    if (ch.gallery) { if (can(user, 'set_gallery')) { run('DELETE FROM gallery_items'); ch.gallery.slice(0, 200).forEach((g, i) => { const u = okUrl(g.url); if (u) run('INSERT INTO gallery_items(file_path,media_type,sort_order) VALUES(?,?,?)', u, g.type === 'video' ? 'video' : 'image', i); }); done(1); } else done(0); }
    if (ch.events) { if (can(user, 'set_events')) { (ch.events.up || []).forEach(e => { const id = Math.floor(N(e.id)); if (id && S(e.title).trim()) run('INSERT INTO events(id,title,event_date_text,note,poster_path,min_charge_per_guest,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,event_date_text=excluded.event_date_text,note=excluded.note,poster_path=excluded.poster_path,min_charge_per_guest=excluded.min_charge_per_guest', id, S(e.title).slice(0, 100), S(e.date).slice(0, 100), S(e.note).slice(0, 500), okUrl(e.img), Math.max(0, N(e.minc)), id); }); (ch.events.del || []).forEach(id => run('DELETE FROM events WHERE id=?', Math.floor(N(id)))); done(1); } else done(0); }
    if (ch.users) { if (can(user, 'users_manage')) { (ch.users.up || []).forEach(u => upUser(u)); (ch.users.del || []).forEach(id => run('DELETE FROM users WHERE id=? AND is_owner=0', Math.floor(N(id)))); done(1); } else done(0); }
    if (ch.settlements) { if (can(user, 'inv_settle')) { (ch.settlements.up || []).forEach(s => run('INSERT INTO settlements(id,created_at,rows_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET rows_json=excluded.rows_json', Math.floor(N(s.id)), N(s.at), JSON.stringify(s.rows || []))); done(1); } else done(0); }
    if (ch.customers && user) { (ch.customers.up || []).forEach(c => { const ph = S(c.phone); if (/^01\d{9}$/.test(ph)) run('INSERT INTO customers(name,phone,first_seen,last_seen,visits_count,source) VALUES(?,?,?,?,?,?) ON CONFLICT(phone) DO UPDATE SET name=excluded.name,first_seen=MIN(first_seen,excluded.first_seen),last_seen=MAX(last_seen,excluded.last_seen),visits_count=MAX(visits_count,excluded.visits_count),source=excluded.source', S(c.name).slice(0, 80), ph, N(c.first), N(c.last), Math.max(1, N(c.visits)), S(c.src)); }); n++; }
    if (ch.bookings) { const staff = canAny(user, BK_W); (ch.bookings.up || []).forEach(b => done(staff ? staffBooking(b) : publicBooking(b))); }
    if (n) bump();
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { n, rej };
}
function upUser(u) {
  const id = Math.floor(N(u.id)), un = S(u.username).trim(), name = S(u.name).trim().slice(0, 60) || '—'; if (!id || !/^[A-Za-z0-9_.-]{1,40}$/.test(un)) return;
  const ex = q1('SELECT * FROM users WHERE id=?', id), dup = q1('SELECT id FROM users WHERE username=? AND id<>?', un, id); if (dup) return;
  const pw = S(u.pass);
  if (ex) { run('UPDATE users SET name=?,username=?,is_active=? WHERE id=?', name, un, ex.is_owner ? 1 : (u.active === false ? 0 : 1), id); if (pw.length >= 4) run('UPDATE users SET password_hash=? WHERE id=?', hash(pw), id); }
  else { if (pw.length < 4) return; run('INSERT INTO users(id,name,username,password_hash,is_owner,is_active) VALUES(?,?,?,?,0,?)', id, name, un, hash(pw), u.active === false ? 0 : 1); }
  if (!(ex && ex.is_owner)) { run('DELETE FROM user_permissions WHERE user_id=?', id); Object.keys(u.perms || {}).forEach(k => { if (u.perms[k] && PERMS.includes(k)) run('INSERT INTO user_permissions(user_id,permission_code) VALUES(?,?)', id, k); }); }
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.svg': 'image/svg+xml' };
const UP_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/webm': '.webm' };
const send = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(b); };
const readBody = (req, max) => new Promise((ok, no) => { const ch = []; let n = 0; req.on('data', c => { n += c.length; if (n > max) { no(new Error('too large')); req.destroy(); } else ch.push(c); }); req.on('end', () => ok(Buffer.concat(ch))); req.on('error', no); });
const fails = new Map();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    if (p === '/api/ver') return send(res, 200, { ver: getVer() });
    if (p === '/api/state') { const u = authUser(req); return send(res, 200, { ver: getVer(), auth: !!u, state: buildState(u, url.searchParams.get('my')) }); }
    if (p === '/api/login' && req.method === 'POST') {
      const ip = req.socket.remoteAddress, f = fails.get(ip) || { n: 0, t: Date.now() }; if (Date.now() - f.t > 6e5) { f.n = 0; f.t = Date.now(); }
      if (f.n >= 10) return send(res, 429, { ok: false, error: 'محاولات كتير، جرّب بعد شوية' });
      const b = JSON.parse((await readBody(req, 1e4)).toString() || '{}'), u = q1('SELECT * FROM users WHERE username=? AND is_active=1', S(b.username).trim());
      if (!u || !verify(S(b.password), u.password_hash)) { f.n++; fails.set(ip, f); return send(res, 401, { ok: false }); }
      const token = crypto.randomBytes(24).toString('hex'); tokens.set(token, { id: u.id, exp: Date.now() + 12 * 36e5 });
      const perms = Object.fromEntries(q('SELECT permission_code c FROM user_permissions WHERE user_id=?', u.id).map(r => [r.c, true]));
      return send(res, 200, { ok: true, token, user: { id: u.id, name: u.name, username: u.username, owner: !!u.is_owner, active: true, perms } });
    }
    if (p === '/api/logout' && req.method === 'POST') { tokens.delete(req.headers['x-token']); return send(res, 200, { ok: true }); }
    if (p === '/api/sync' && req.method === 'POST') {
      const prev = getVer(), r = applySync(authUser(req), JSON.parse((await readBody(req, 8e6)).toString() || '{}'));
      return send(res, 200, { ok: true, prev, ver: getVer(), rej: r.rej });
    }
    if (p === '/api/upload' && req.method === 'POST') {
      const type = S(req.headers['content-type']).split(';')[0], ext = UP_EXT[type], u = authUser(req);
      if (!ext || (type.startsWith('video/') && !can(u, 'set_gallery'))) return send(res, 400, { error: 'نوع الملف غير مسموح' });
      const buf = await readBody(req, type.startsWith('video/') ? 80e6 : 8e6), name = crypto.randomUUID() + ext;
      fs.writeFileSync(path.join(DATA, 'uploads', name), buf); return send(res, 200, { url: '/uploads/' + name });
    }
    if (p.startsWith('/uploads/')) {
      const f = path.join(DATA, 'uploads', path.basename(p)); if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=86400' }); return fs.createReadStream(f).pipe(res);
    }
    if (p === '/' || p === '/index.html') { res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' }); return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html'))); }
    res.writeHead(404); res.end('not found');
  } catch (e) { console.error(e); if (!res.headersSent) send(res, 500, { error: 'server error' }); }
});
seed();
server.listen(PORT, () => console.log('☕ بورتال الكافيه شغال على http://localhost:' + PORT + '  (البيانات: ' + DATA + ')'));
