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

// Seed initial trending dropshipping products if table is empty
const productCount = db.prepare('SELECT COUNT(*) as c FROM products').get().c;
if (productCount === 0) {
  const seedProducts = [
    {
      slug: 'mini-projetor-portatil-smart-4k-wifi',
      title: 'Mini Projetor Smart 4K Portátil com Wi-Fi e Android',
      category: 'Tech & Gadgets',
      short_description: 'Transforme qualquer parede ou teto em um cinema de até 130 polegadas com rotação 180°.',
      description_html: `<p><strong>Cinema em qualquer lugar da sua casa!</strong> O Mini Projetor Smart 4K possui sistema Android integrado (YouTube, Netflix, Prime Video), correção automática de imagem e rotação de 180° para assistir até deitado olhando para o teto.</p><ul><li>Projeção nítida de 40" a 130"</li><li>Wi-Fi Dual Band + Bluetooth 5.0</li><li>Super silencioso e portátil (pesa menos de 700g)</li><li>Garantia de 90 dias + Rastreio completo</li></ul>`,
      image_url: 'https://images.unsplash.com/photo-1626379953822-baec19c3accd?auto=format&fit=crop&w=800&q=80',
      cost_price: 139.00,
      price: 349.90,
      compare_at_price: 529.90,
      supplier_name: 'CJ Dropshipping',
      supplier_url: 'https://cjdropshipping.com',
      badge: 'Mais Vendido',
      rating: 4.9,
      reviews_count: 184,
      source: 'seed',
    },
    {
      slug: 'luminaria-led-lua-flutuante-carregador-inducao',
      title: 'Luminária Inteligente RGB com Carregador por Indução e Caixa de Som',
      category: 'Casa & Decoração',
      short_description: '3 em 1 viral: abajur RGB controlável por app, carregador sem fio rápido 15W e caixa Bluetooth.',
      description_html: `<p>Deixe seu quarto ou setup com visual futurista e funcional. Carregue seu celular sem fios enquanto curte suas músicas favoritas e escolhe entre 16 milhões de cores.</p><ul><li>Carregamento rápido por indução 15W</li><li>Caixa de som Bluetooth integrada com graves limpos</li><li>Relógio digital e despertador com simulação de nascer do sol</li></ul>`,
      image_url: 'https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=800&q=80',
      cost_price: 68.00,
      price: 179.90,
      compare_at_price: 269.90,
      supplier_name: 'AliExpress Choice',
      supplier_url: 'https://aliexpress.com',
      badge: 'Viral TikTok',
      rating: 4.8,
      reviews_count: 96,
      source: 'seed',
    },
    {
      slug: 'mini-processador-eletrico-usb-sem-fio',
      title: 'Mini Processador e Triturador Elétrico Sem Fio USB 250ml',
      category: 'Cozinha',
      short_description: 'Triture alho, cebola, temperos e frutas em 5 segundos com apenas um toque. Recarregável via USB.',
      description_html: `<p>Chega de chorar cortando cebola ou ficar com cheiro de alho nas mãos! Com lâminas de aço inox reforçado, tritura qualquer tempero em segundos.</p><ul><li>Bateria de longa duração (até 30 usos por carga)</li><li>Fácil de desmontar e lavar</li><li>Compacto e resistente à água</li></ul>`,
      image_url: 'https://images.unsplash.com/photo-1556910103-1c02745aae4d?auto=format&fit=crop&w=800&q=80',
      cost_price: 22.00,
      price: 69.90,
      compare_at_price: 109.90,
      supplier_name: 'AliExpress Choice',
      supplier_url: 'https://aliexpress.com',
      badge: 'Oferta Relâmpago',
      rating: 4.9,
      reviews_count: 231,
      source: 'seed',
    },
    {
      slug: 'pistola-massageadora-muscular-profissional-lcd',
      title: 'Pistola Massageadora Muscular Profissional com Tela LCD e 4 Ponteiras',
      category: 'Saúde & Fitness',
      short_description: 'Alívio imediato para dores nas costas, pescoço e pós-treino com 6 níveis de intensidade silenciosos.',
      description_html: `<p>Recuperação muscular profissional no conforto de casa. Ideal para quem treina ou passa horas sentado trabalhando.</p><ul><li>Motor brushless ultrassilencioso</li><li>4 ponteiras anatômicas inclusas</li><li>Bateria recarregável de até 4 horas de uso contínuo</li></ul>`,
      image_url: 'https://images.unsplash.com/photo-1544367567-0f2fcb009e0b?auto=format&fit=crop&w=800&q=80',
      cost_price: 54.00,
      price: 159.90,
      compare_at_price: 249.90,
      supplier_name: 'CJ Dropshipping',
      supplier_url: 'https://cjdropshipping.com',
      badge: '-36% OFF',
      rating: 4.8,
      reviews_count: 112,
      source: 'seed',
    },
    {
      slug: 'fone-bluetooth-anc-cancelamento-ruido-pro',
      title: 'Fone de Ouvido Bluetooth Pro com Cancelamento de Ruído Ativo (ANC)',
      category: 'Tech & Gadgets',
      short_description: 'Áudio imersivo com graves potentes, cancelamento de ruído e até 30h de bateria com estojo.',
      description_html: `<p>Foque no que importa no trabalho, academia ou transporte público com cancelamento de ruído ativo e encaixe ergonômico super confortável.</p><ul><li>Bluetooth 5.3 sem atraso (modo game)</li><li>Resistente a suor e respingos (IPX5)</li><li>Carregamento rápido USB-C</li></ul>`,
      image_url: 'https://images.unsplash.com/photo-1590658268037-6bf12165a8df?auto=format&fit=crop&w=800&q=80',
      cost_price: 49.00,
      price: 139.90,
      compare_at_price: 219.90,
      supplier_name: 'AliExpress Choice',
      supplier_url: 'https://aliexpress.com',
      badge: 'Frete Grátis*',
      rating: 4.9,
      reviews_count: 158,
      source: 'seed',
    },
    {
      slug: 'escova-removedora-pelos-pet-autolimpante',
      title: 'Escova Removedora de Pelos Pet Autolimpante com Vapor Suave',
      category: 'Pet Shop',
      short_description: 'Remove pelos soltos sem machucar, massageia seu pet e limpa com 1 clique no botão traseiro.',
      description_html: `<p>Seu cão ou gato vai amar a hora da escovação! O vapor suave solta os pelos mortos, evita que voem pela casa e deixa a pelagem brilhante.</p><ul><li>Cerdas de silicone macio que não arranham</li><li>Recarregável via USB</li><li>Ideal para cães e gatos de pelo curto ou longo</li></ul>`,
      image_url: 'https://images.unsplash.com/photo-1583511655857-d19b40a7a54e?auto=format&fit=crop&w=800&q=80',
      cost_price: 19.50,
      price: 64.90,
      compare_at_price: 99.90,
      supplier_name: 'CJ Dropshipping',
      supplier_url: 'https://cjdropshipping.com',
      badge: 'Tendência',
      rating: 4.9,
      reviews_count: 89,
      source: 'seed',
    },
  ];

  const insertProd = db.prepare(`
    INSERT INTO products (
      slug, title, category, short_description, description_html, image_url,
      cost_price, price, compare_at_price, supplier_name, supplier_url,
      badge, rating, reviews_count, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const p of seedProducts) {
    insertProd.run(
      p.slug, p.title, p.category, p.short_description, p.description_html, p.image_url,
      p.cost_price, p.price, p.compare_at_price, p.supplier_name, p.supplier_url,
      p.badge, p.rating, p.reviews_count, p.source
    );
  }

  logAutomation('Sistema', 'sucesso', 'Loja inicializada com 6 produtos virais prontos para venda.');
}

module.exports = {
  db,
  getSettings,
  updateSettings,
  logAutomation,
};
