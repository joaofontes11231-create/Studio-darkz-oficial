const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const defaultDir = path.join(__dirname, 'data');
let dir = process.env.DATA_DIR || defaultDir;

try {
  fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
} catch (err) {
  if (err.code === 'EACCES' && dir !== defaultDir) {
    dir = defaultDir;
    fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
  } else {
    throw err;
  }
}

const db = new Database(path.join(dir, 'loja2.db'));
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
module.exports = db;
