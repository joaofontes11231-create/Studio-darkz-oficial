const Database = require('better-sqlite3');
const fs = require('fs');
const dir = process.env.DATA_DIR || './data';
fs.mkdirSync(dir + '/uploads', { recursive: true });
const db = new Database(dir + '/loja.db');
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, emoji TEXT DEFAULT '', image TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT DEFAULT '', price REAL NOT NULL,
  content TEXT DEFAULT '', stock INTEGER DEFAULT -1, active INTEGER DEFAULT 1, category_id INTEGER,
  image TEXT DEFAULT '', demo_text TEXT DEFAULT '', demo_image TEXT DEFAULT '', mode TEXT DEFAULT 'fixed');
CREATE TABLE IF NOT EXISTS stock_keys(id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER, value TEXT, sold_order INTEGER);
CREATE TABLE IF NOT EXISTS coupons(code TEXT PRIMARY KEY, percent REAL NOT NULL, uses_left INTEGER DEFAULT -1, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, username TEXT, product_id INTEGER, product_name TEXT, coupon TEXT,
  amount REAL, status TEXT DEFAULT 'pending', mp_id TEXT, delivered INTEGER DEFAULT 0, created_at INTEGER, paid_at INTEGER,
  items TEXT DEFAULT '[]', delivery TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS cart(user_id TEXT, product_id INTEGER, qty INTEGER DEFAULT 1, PRIMARY KEY(user_id, product_id));
CREATE TABLE IF NOT EXISTS cart_coupon(user_id TEXT PRIMARY KEY, code TEXT);
CREATE TABLE IF NOT EXISTS panels(message_id TEXT, channel_id TEXT, product_id INTEGER);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
`);
// migração de bancos antigos
for (const q of [
  'ALTER TABLE products ADD COLUMN category_id INTEGER', "ALTER TABLE products ADD COLUMN image TEXT DEFAULT ''",
  "ALTER TABLE products ADD COLUMN demo_text TEXT DEFAULT ''", "ALTER TABLE products ADD COLUMN demo_image TEXT DEFAULT ''",
  "ALTER TABLE products ADD COLUMN mode TEXT DEFAULT 'fixed'", "ALTER TABLE orders ADD COLUMN items TEXT DEFAULT '[]'",
  "ALTER TABLE orders ADD COLUMN delivery TEXT DEFAULT ''",
]) { try { db.exec(q); } catch {} }

db.exec(`
CREATE TABLE IF NOT EXISTS stores(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, guild_id TEXT UNIQUE, owner_id TEXT DEFAULT '', staff_ids TEXT DEFAULT '',
  mp_token TEXT DEFAULT '', license_status TEXT DEFAULT 'active', license_until INTEGER, log_channel TEXT DEFAULT '', customer_role TEXT DEFAULT '',
  fallback TEXT DEFAULT 'channel', fallback_channel TEXT DEFAULT '', ticket_category TEXT DEFAULT '', dm_json TEXT DEFAULT '{}', created_at INTEGER);
CREATE TABLE IF NOT EXISTS store_coupons(store_id INTEGER, code TEXT, percent REAL, uses_left INTEGER DEFAULT -1, active INTEGER DEFAULT 1, PRIMARY KEY(store_id, code));
CREATE TABLE IF NOT EXISTS cart_cpn(user_id TEXT, store_id INTEGER, code TEXT, PRIMARY KEY(user_id, store_id));
`);
for (const q of ['ALTER TABLE categories ADD COLUMN store_id INTEGER DEFAULT 1', 'ALTER TABLE products ADD COLUMN store_id INTEGER DEFAULT 1',
  'ALTER TABLE orders ADD COLUMN store_id INTEGER DEFAULT 1', "ALTER TABLE products ADD COLUMN dm_json TEXT DEFAULT '{}'",
  'ALTER TABLE products ADD COLUMN cost REAL DEFAULT 0', 'ALTER TABLE stores ADD COLUMN fee_percent REAL DEFAULT 0.99', 'ALTER TABLE orders ADD COLUMN cost REAL DEFAULT 0']) { try { db.exec(q); } catch {} }
// taxa do PIX (retroativa, só na 1ª vez)
try { db.exec('ALTER TABLE orders ADD COLUMN fee REAL DEFAULT 0'); db.exec("UPDATE orders SET fee=ROUND(amount*0.0099,2) WHERE status='paid'"); } catch {}
// loja padrão (migra dados antigos)
if (!db.prepare('SELECT 1 FROM stores LIMIT 1').get()) {
  const E = process.env;
  db.prepare('INSERT INTO stores(name,guild_id,owner_id,mp_token,log_channel,customer_role,created_at) VALUES(?,?,?,?,?,?,?)').run('Vértice Store', E.GUILD_ID || null, E.OWNER_ID || '',
    db.prepare("SELECT v FROM settings WHERE k='mp_token'").get()?.v || E.MP_ACCESS_TOKEN || '', E.LOG_CHANNEL_ID || '', E.CUSTOMER_ROLE_ID || '', Date.now());
  try { db.exec('INSERT OR IGNORE INTO store_coupons(store_id,code,percent,uses_left,active) SELECT 1,code,percent,uses_left,active FROM coupons'); } catch {}
}
db.dir = dir;
db.getSetting = (k, env) => db.prepare('SELECT v FROM settings WHERE k=?').get(k)?.v || env || '';
db.setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings(k,v) VALUES(?,?)').run(k, v);
module.exports = db;
