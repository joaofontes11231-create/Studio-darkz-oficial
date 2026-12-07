const Database = require('better-sqlite3');
const fs = require('fs');
let dir = process.env.DATA_DIR || './data';
try { fs.mkdirSync(dir + '/uploads', { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); }
catch (e) { console.warn('⚠️ Sem acesso a ' + dir + ' (' + e.code + '): usando ./data (dados somem a cada deploy; o backup no Discord cobre isso).'); dir = './data'; fs.mkdirSync(dir + '/uploads', { recursive: true }); }
const db = new Database(dir + '/loja2.db');
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, emoji TEXT DEFAULT '📦', active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY AUTOINCREMENT, category_id INTEGER, name TEXT NOT NULL, description TEXT DEFAULT '',
  price REAL NOT NULL, image TEXT DEFAULT '', content TEXT DEFAULT '', demo TEXT DEFAULT '',
  stock INTEGER DEFAULT -1, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS product_keys(id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER, chave TEXT NOT NULL, order_id INTEGER);
CREATE TABLE IF NOT EXISTS coupons(code TEXT PRIMARY KEY, percent REAL NOT NULL, uses_left INTEGER DEFAULT -1, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS cart(user_id TEXT, product_id INTEGER, qty INTEGER DEFAULT 1, PRIMARY KEY(user_id, product_id));
CREATE TABLE IF NOT EXISTS cart_coupon(user_id TEXT PRIMARY KEY, code TEXT);
CREATE TABLE IF NOT EXISTS panels(message_id TEXT PRIMARY KEY, channel_id TEXT, product_id INTEGER);
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, username TEXT, coupon TEXT, subtotal REAL, amount REAL,
  status TEXT DEFAULT 'pending', mp_id TEXT, delivered INTEGER DEFAULT 0, created_at INTEGER, paid_at INTEGER);
CREATE TABLE IF NOT EXISTS order_items(id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, product_id INTEGER, name TEXT, price REAL, qty INTEGER);
`);
const addCol = (t, c, def) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
db.exec(`
CREATE TABLE IF NOT EXISTS stores(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,guild_id TEXT DEFAULT '',color TEXT DEFAULT '#D4AF37',logo TEXT DEFAULT '',footer TEXT DEFAULT '',mp_token TEXT DEFAULT '',status TEXT DEFAULT 'active',license_until INTEGER,fee_percent REAL DEFAULT 0.99,staff_ids TEXT DEFAULT '',support_channel TEXT DEFAULT '',dm_json TEXT DEFAULT '',created_at INTEGER);
CREATE TABLE IF NOT EXISTS cupons(id INTEGER PRIMARY KEY AUTOINCREMENT,store_id INTEGER NOT NULL,code TEXT NOT NULL,percent REAL NOT NULL,uses_left INTEGER DEFAULT -1,once_per_user INTEGER DEFAULT 1,active INTEGER DEFAULT 1,UNIQUE(store_id,code));
CREATE TABLE IF NOT EXISTS coupon_products(coupon_id INTEGER,product_id INTEGER,PRIMARY KEY(coupon_id,product_id));
CREATE TABLE IF NOT EXISTS coupon_uses(coupon_id INTEGER,user_id TEXT,order_id INTEGER);
CREATE TABLE IF NOT EXISTS showcases(id INTEGER PRIMARY KEY AUTOINCREMENT,store_id INTEGER NOT NULL,title TEXT DEFAULT '',description TEXT DEFAULT '',color TEXT DEFAULT '',image TEXT DEFAULT '',thumb TEXT DEFAULT '',footer TEXT DEFAULT '',product_ids TEXT DEFAULT '[]');
`);
[['categories', 'store_id', 'INTEGER DEFAULT 1'], ['products', 'store_id', 'INTEGER DEFAULT 1'], ['products', 'cost', 'REAL DEFAULT 0'], ['products', 'dm_json', "TEXT DEFAULT ''"],
 ['orders', 'store_id', 'INTEGER DEFAULT 1'], ['orders', 'coupon_id', 'INTEGER'], ['orders', 'pix_code', "TEXT DEFAULT ''"], ['order_items', 'cost', 'REAL DEFAULT 0'],
 ['showcases', 'channel_id', "TEXT DEFAULT ''"], ['showcases', 'message_id', "TEXT DEFAULT ''"],
 ['stores', 'panel_password', "TEXT DEFAULT ''"], ['stores', 'expires_at', 'INTEGER'], ['stores', 'category_id', "TEXT DEFAULT ''"], ['stores', 'feedback_channel', "TEXT DEFAULT ''"]].forEach(a => addCol(...a));
db.exec('CREATE TABLE IF NOT EXISTS cart_channels(user_id TEXT NOT NULL,store_id INTEGER NOT NULL,channel_id TEXT NOT NULL,message_id TEXT DEFAULT \'\',username TEXT DEFAULT \'\',sel INTEGER,created_at INTEGER,PRIMARY KEY(user_id,store_id))');
db.exec('UPDATE stores SET expires_at=license_until WHERE expires_at IS NULL AND license_until IS NOT NULL');
if (!db.prepare('SELECT 1 FROM stores').get()) db.prepare("INSERT INTO stores(name,created_at) VALUES('Vértice Store',?)").run(Date.now());
db.exec("INSERT OR IGNORE INTO cupons(store_id,code,percent,uses_left,active) SELECT 1,UPPER(code),percent,uses_left,active FROM coupons");
db.exec('CREATE TABLE IF NOT EXISTS feedbacks(id INTEGER PRIMARY KEY AUTOINCREMENT, store_id INTEGER, order_id INTEGER UNIQUE, user_id TEXT, username TEXT, stars INTEGER, comment TEXT DEFAULT \'\', created_at INTEGER)');
db.dir = dir;
module.exports = db;