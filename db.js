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

  CREATE TABLE IF NOT EXISTS suppliers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    niche TEXT NOT NULL,
    origin TEXT DEFAULT 'Nacional (Brasil)',
    delivery_days TEXT DEFAULT '2 a 5 dias úteis',
    website_url TEXT DEFAULT '',
    whatsapp TEXT DEFAULT '',
    requires_cnpj TEXT DEFAULT 'MEI/CNPJ recomendado',
    status TEXT DEFAULT 'disponivel',
    notes TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS vip_leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT DEFAULT '',
    whatsapp TEXT NOT NULL,
    source TEXT DEFAULT 'loja',
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS affiliate_clicks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ref_code TEXT NOT NULL,
    landing_path TEXT DEFAULT '/',
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
  );
`);

try {
  db.exec("ALTER TABLE orders ADD COLUMN affiliate_ref TEXT DEFAULT ''");
} catch {}

// Pré-popula diretório inicial de fornecedores/hubs nacionais verificados
const supCount = db.prepare('SELECT COUNT(*) as c FROM suppliers').get().c;
if (supCount === 0) {
  const defaultSuppliers = [
    ['Dropi (Hub Nacional BR)', 'Generalista / Multinicho', 'Nacional (Brasil)', '2 a 5 dias úteis', 'https://dropi.com.br', '', 'CPF ou MEI/CNPJ', 'disponivel', 'Principal hub de dropshipping nacional do Brasil com catálogo integrado.'],
    ['Atacadão dos Cosméticos / Drop Make', 'Beleza & Cuidados', 'Nacional (Brasil)', '2 a 5 dias úteis', 'https://www.google.com/search?q=drop+make+fornecedor+dropshipping+nacional', '', 'MEI/CNPJ', 'disponivel', 'Maquiagem, skincare e cosméticos a pronta entrega no Brasil.'],
    ['Kaisan (Fábrica Moda)', 'Moda Fitness & Praia', 'Nacional (Brasil)', '3 a 6 dias úteis', 'https://www.kaisan.com.br', '', 'CPF ou MEI/CNPJ', 'disponivel', 'Preço de fábrica direto do polo têxtil nacional.'],
    ['Mix Barato', 'Calçados & Esportivos', 'Nacional (Brasil)', '2 a 5 dias úteis', 'https://www.google.com/search?q=mix+barato+dropshipping+nacional', '', 'MEI/CNPJ', 'disponivel', 'Envio nacional direto para o cliente final.'],
    ['Cem Tecnologia / Distribuidores BR', 'Tech & Eletrônicos', 'Nacional (Brasil)', '2 a 5 dias úteis', 'https://www.google.com/search?q=fornecedor+dropshipping+nacional+eletronicos+sp', '', 'MEI/CNPJ', 'disponivel', 'Acessórios de celular, gadgets e eletrônicos com estoque em SP.'],
    ['CJ Dropshipping (Global)', 'Generalista / Tendências', 'Internacional', '8 a 15 dias úteis', 'https://app.cjdropshipping.com', '', 'CPF', 'conectado', 'Conectado via API oficial com importação automática de 4-8 fotos reais.'],
  ];
  const insSup = db.prepare('INSERT INTO suppliers (name, niche, origin, delivery_days, website_url, whatsapp, requires_cnpj, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const s of defaultSuppliers) insSup.run(...s);
}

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
if (!prodCols.includes('variants_json')) {
  db.exec("ALTER TABLE products ADD COLUMN variants_json TEXT DEFAULT '[]'");
}

const oiCols = db.prepare("PRAGMA table_info(order_items)").all().map((c) => c.name);
if (!oiCols.includes('variant_name')) {
  db.exec("ALTER TABLE order_items ADD COLUMN variant_name TEXT DEFAULT ''");
}
if (!oiCols.includes('cj_vid')) {
  db.exec("ALTER TABLE order_items ADD COLUMN cj_vid TEXT DEFAULT ''");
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
  cj_auto_pay: process.env.CJ_API_KEY ? 'true' : 'false',
  usd_brl_rate: '5.80',
};

const insertSetting = db.prepare(
  'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
);
for (const [k, v] of Object.entries(defaultSettings)) {
  insertSetting.run(k, String(v));
}

// Sempre sincroniza variáveis de ambiente do Render (CJ_API_KEY, GEMINI_API_KEY, MERCADOPAGO_ACCESS_TOKEN) se definidas
const syncEnv = db.prepare("UPDATE settings SET value = ? WHERE key = ? AND (value IS NULL OR value = '')");
if (process.env.CJ_API_KEY) syncEnv.run(process.env.CJ_API_KEY.trim(), 'cj_api_key');
if (process.env.GEMINI_API_KEY) syncEnv.run(process.env.GEMINI_API_KEY.trim(), 'gemini_api_key');
if (process.env.MERCADOPAGO_ACCESS_TOKEN) syncEnv.run(process.env.MERCADOPAGO_ACCESS_TOKEN.trim(), 'mp_access_token');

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

// Auto-restauração instantânea do catálogo real (se existir snapshot versionado no repositório)
// Garante que mesmo quando o Render Free hibernar e reiniciar o disco, todos os produtos reais em PT-BR voltam em <1s!
const snapshotPath = path.join(dataDir, 'catalog_snapshot.json');
const currentProdCount = db.prepare('SELECT COUNT(*) as c FROM products').get().c;
if (currentProdCount === 0 && fs.existsSync(snapshotPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.products) ? raw.products : [];
    if (list.length > 0) {
      const ins = db.prepare(`
        INSERT OR IGNORE INTO products (
          slug, title, category, short_description, description_html, image_url,
          gallery_json, specs_json, whats_in_box, cj_vid, variants_json,
          cost_price, price, compare_at_price, supplier_name, supplier_url,
          badge, rating, reviews_count, stock_status, active, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      db.exec('BEGIN');
      for (const p of list) {
        if (!p || !p.slug || !p.title) continue;
        ins.run(
          p.slug,
          p.title,
          p.category || 'Utilidades',
          p.short_description || p.title,
          p.description_html || `<p>${p.title}</p>`,
          p.image_url || '',
          typeof p.gallery_json === 'string' ? p.gallery_json : JSON.stringify(p.gallery_json || []),
          typeof p.specs_json === 'string' ? p.specs_json : JSON.stringify(p.specs_json || {}),
          p.whats_in_box || '',
          p.cj_vid || '',
          typeof p.variants_json === 'string' ? p.variants_json : JSON.stringify(p.variants_json || []),
          Number(p.cost_price) || 20,
          Number(p.price) || 49.9,
          Number(p.compare_at_price) || 69.9,
          p.supplier_name || 'CJ Dropshipping (Real)',
          p.supplier_url || '',
          p.badge || '',
          Number(p.rating) || 4.9,
          Number(p.reviews_count) || 78,
          p.stock_status || 'em_estoque',
          p.active !== undefined ? Number(p.active) : 1,
          p.source || 'cj_real'
        );
      }
      db.exec('COMMIT');
      console.log(`✅ Catálogo restaurado automaticamente do snapshot (${list.length} produtos reais).`);
    }
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    console.error('Aviso ao restaurar catalog_snapshot.json:', err.message);
  }
}

module.exports = {
  db,
  getSettings,
  updateSettings,
  logAutomation,
};
