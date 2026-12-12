const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'loja.db');
const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    short_description TEXT NOT NULL,
    description_html TEXT NOT NULL,
    image_url TEXT NOT NULL,
    cost_price REAL NOT NULL,
    price REAL NOT NULL,
    compare_at_price REAL NOT NULL,
    supplier_name TEXT DEFAULT 'AliExpress / CJ Dropshipping',
    supplier_url TEXT DEFAULT '',
    badge TEXT DEFAULT '',
    rating REAL DEFAULT 4.8,
    reviews_count INTEGER DEFAULT 42,
    stock_status TEXT DEFAULT 'em_estoque',
    active INTEGER DEFAULT 1,
    source TEXT DEFAULT 'manual',
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_code TEXT UNIQUE NOT NULL,
    customer_name TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_cpf TEXT NOT NULL,
    address_cep TEXT NOT NULL,
    address_street TEXT NOT NULL,
    address_number TEXT NOT NULL,
    address_city TEXT NOT NULL,
    address_state TEXT NOT NULL,
    payment_method TEXT NOT NULL,
    payment_status TEXT DEFAULT 'aguardando_pagamento',
    fulfillment_status TEXT DEFAULT 'aguardando_pagamento',
    subtotal REAL NOT NULL,
    discount REAL DEFAULT 0,
    shipping REAL DEFAULT 0,
    total REAL NOT NULL,
    estimated_cost REAL DEFAULT 0,
    estimated_profit REAL DEFAULT 0,
    coupon_code TEXT DEFAULT '',
    pix_code TEXT DEFAULT '',
    tracking_code TEXT DEFAULT '',
    mp_payment_id TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    product_title TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    unit_price REAL NOT NULL,
    unit_cost REAL NOT NULL,
    FOREIGN KEY (order_id) REFERENCES orders(id)
  );

  CREATE TABLE IF NOT EXISTS campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER,
    product_title TEXT NOT NULL,
    channel TEXT NOT NULL,
    headline TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS automation_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    robot TEXT NOT NULL,
    status TEXT NOT NULL,
    summary TEXT NOT NULL,
    details TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
  );
`);

// Garante colunas extras para galeria multi-ângulos e especificações técnicas reais
const prodCols = db.prepare("PRAGMA table_info(products)").all().map((c) => c.name);
if (!prodCols.includes('gallery_json')) {
  db.exec("ALTER TABLE products ADD COLUMN gallery_json TEXT DEFAULT '[]'");
}
if (!prodCols.includes('specs_json')) {
  db.exec("ALTER TABLE products ADD COLUMN specs_json TEXT DEFAULT '{}'");
}
if (!prodCols.includes('whats_in_box')) {
  db.exec("ALTER TABLE products ADD COLUMN whats_in_box TEXT DEFAULT ''");
}
if (!prodCols.includes('cj_vid')) {
  db.exec("ALTER TABLE products ADD COLUMN cj_vid TEXT DEFAULT ''");
}

// Default settings
const defaultSettings = {
  store_name: 'TemDeTudo',
  store_tagline: 'Achadinhos virais, tech e casa com entrega em todo o Brasil',
  store_whatsapp: '5583993415791',
  pix_key: '+5583993415791',
  pix_merchant_name: 'Caroline Marques Rangel',
  pix_merchant_city: 'BRASIL',
  free_shipping_min: '149.90',
  default_margin: '2.6',
  pix_discount_percent: '5',
  auto_publish: 'true',
  auto_fulfill: 'true',
  cron_enabled: 'true',
  cron_schedule: '0 8 * * *',
  gemini_api_key: process.env.GEMINI_API_KEY || '',
  mp_access_token: process.env.MERCADOPAGO_ACCESS_TOKEN || '',
  evolution_api_url: process.env.EVOLUTION_API_URL || '',
  evolution_api_key: process.env.EVOLUTION_API_KEY || '',
  evolution_instance: process.env.EVOLUTION_INSTANCE || '',
  meta_pixel_id: '',
  tiktok_pixel_id: '',
  cj_api_key: process.env.CJ_API_KEY || '',
  cj_access_token: '',
  cj_token_expiry: '',
  cj_auto_pay: 'false',
  usd_brl_rate: '5.80',
};

const insertSetting = db.prepare(
  'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
);
for (const [k, v] of Object.entries(defaultSettings)) {
  insertSetting.run(k, String(v));
}

function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return map;
}

function updateSettings(updates) {
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined && v !== null) {
      upsert.run(k, String(v));
    }
  }
}

function logAutomation(robot, status, summary, details = '') {
  db.prepare(
    'INSERT INTO automation_logs (robot, status, summary, details) VALUES (?, ?, ?, ?)'
  ).run(robot, status, summary, typeof details === 'string' ? details : JSON.stringify(details));
}

// Não insere mais produtos demonstrativos automaticamente.
// A loja exibe apenas produtos 100% reais importados da CJ Dropshipping ou cadastrados no Admin.

module.exports = {
  db,
  getSettings,
  updateSettings,
  logAutomation,
};
