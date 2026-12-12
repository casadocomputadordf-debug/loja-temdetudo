require('dotenv').config();
const path = require('node:path');
const express = require('express');
const cron = require('node-cron');
const { db, getSettings, updateSettings, logAutomation } = require('./db');
const {
  runTrendHunterRobot,
  runCampaignCreatorRobot,
  runAutoFulfillment,
  runWhatsappAssistant,
  runPricingOfferAgent,
  runSalesRecoveryAgent,
  runDailyAutomationCycle,
} = require('./services/robots');
const { createPayment } = require('./services/payments');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Auth middleware for /api/admin/*
function requireAdmin(req, res, next) {
  const pwd = req.headers['x-admin-password'] || req.query.password;
  if (pwd !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Senha de administrador incorreta.' });
  }
  next();
}

// ---------- CRON SCHEDULER (AUTOMAÇÃO DIÁRIA) ----------
let activeCronTask = null;

function setupCron() {
  if (activeCronTask) {
    activeCronTask.stop();
    activeCronTask = null;
  }
  const settings = getSettings();
  if (settings.cron_enabled === 'true' && cron.validate(settings.cron_schedule || '0 8 * * *')) {
    activeCronTask = cron.schedule(settings.cron_schedule || '0 8 * * *', async () => {
      try {
        await runDailyAutomationCycle();
      } catch (err) {
        logAutomation('Agendador Diário', 'erro', `Falha no ciclo diário: ${err.message}`);
      }
    });
  }
}

setupCron();

// ---------- PUBLIC STOREFRONT API ----------
app.get('/api/store', (req, res) => {
  const s = getSettings();
  const products = db
    .prepare('SELECT * FROM products WHERE active = 1 ORDER BY id DESC')
    .all();

  const categories = [...new Set(products.map((p) => p.category))];

  res.json({
    store: {
      name: s.store_name,
      tagline: s.store_tagline,
      whatsapp: s.store_whatsapp,
      free_shipping_min: Number(s.free_shipping_min || 149.9),
      pix_discount_percent: Number(s.pix_discount_percent || 5),
      meta_pixel_id: s.meta_pixel_id || '',
      tiktok_pixel_id: s.tiktok_pixel_id || '',
    },
    categories,
    products,
  });
});

app.get('/api/products/:slug', (req, res) => {
  const product = db
    .prepare('SELECT * FROM products WHERE slug = ? AND active = 1')
    .get(req.params.slug);
  if (!product) return res.status(404).json({ error: 'Produto não encontrado.' });
  res.json(product);
});

app.post('/api/orders', async (req, res) => {
  try {
    const {
      customer_name,
      customer_email,
      customer_phone,
      customer_cpf,
      address_cep,
      address_street,
      address_number,
      address_city,
      address_state,
      payment_method,
      coupon_code,
      items,
    } = req.body;

    if (!customer_name || !customer_email || !customer_phone || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Preencha seus dados e adicione ao menos 1 produto.' });
    }

    const settings = getSettings();
    const freeShippingMin = Number(settings.free_shipping_min || 149.9);
    const pixPercent = Number(settings.pix_discount_percent || 5);

    let subtotal = 0;
    let estimatedCost = 0;
    const resolvedItems = [];

    const findProd = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1');
    for (const it of items) {
      const prod = findProd.get(Number(it.product_id));
      if (!prod) continue;
      const qty = Math.max(1, Number(it.quantity) || 1);
      subtotal += prod.price * qty;
      estimatedCost += prod.cost_price * qty;
      resolvedItems.push({ prod, qty });
    }

    if (resolvedItems.length === 0) {
      return res.status(400).json({ error: 'Produtos inválidos no carrinho.' });
    }

    let discount = 0;
    const normalizedCoupon = String(coupon_code || '').trim().toUpperCase();
    if (normalizedCoupon === 'BEMVINDO10') {
      discount += subtotal * 0.10;
    } else if (normalizedCoupon === 'VIP15') {
      discount += subtotal * 0.15;
    }

    const method = payment_method === 'cartao' ? 'cartao' : 'pix';
    if (method === 'pix') {
      discount += (subtotal - discount) * (pixPercent / 100);
    }

    const shipping = subtotal >= freeShippingMin ? 0 : 19.90;
    const total = Math.max(1, Number((subtotal - discount + shipping).toFixed(2)));
    const estimatedProfit = Number((total - estimatedCost - shipping).toFixed(2));
    const orderCode = `TDT-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;

    const payment = await createPayment({
      orderCode,
      total,
      customerName: customer_name,
      customerEmail: customer_email,
      customerCpf: customer_cpf || '00000000000',
      paymentMethod: method,
    });

    const isPaidNow = payment.status === 'approved';

    const insertOrder = db.prepare(`
      INSERT INTO orders (
        order_code, customer_name, customer_email, customer_phone, customer_cpf,
        address_cep, address_street, address_number, address_city, address_state,
        payment_method, payment_status, fulfillment_status,
        subtotal, discount, shipping, total, estimated_cost, estimated_profit,
        coupon_code, pix_code, mp_payment_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const orderRes = insertOrder.run(
      orderCode,
      customer_name,
      customer_email,
      customer_phone,
      customer_cpf || '',
      address_cep || '',
      address_street || '',
      address_number || '',
      address_city || '',
      address_state || '',
      method,
      isPaidNow ? 'pago' : 'aguardando_pagamento',
      isPaidNow ? 'pago' : 'aguardando_pagamento',
      Number(subtotal.toFixed(2)),
      Number(discount.toFixed(2)),
      shipping,
      total,
      Number(estimatedCost.toFixed(2)),
      estimatedProfit,
      normalizedCoupon,
      payment.pix_code || '',
      payment.mp_payment_id || ''
    );

    const orderId = Number(orderRes.lastInsertRowid);
    const insertItem = db.prepare(`
      INSERT INTO order_items (order_id, product_id, product_title, quantity, unit_price, unit_cost)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const r of resolvedItems) {
      insertItem.run(orderId, r.prod.id, r.prod.title, r.qty, r.prod.price, r.prod.cost_price);
    }

    let fulfillment = null;
    if (isPaidNow && settings.auto_fulfill === 'true') {
      fulfillment = await runAutoFulfillment(orderId);
    }

    res.json({
      order_id: orderId,
      order_code: orderCode,
      total,
      discount: Number(discount.toFixed(2)),
      shipping,
      payment_method: method,
      payment_mode: payment.mode,
      payment_status: isPaidNow ? 'pago' : 'aguardando_pagamento',
      pix_code: payment.pix_code,
      qr_code_base64: payment.qr_code_base64,
      pix_recipient: payment.pix_recipient || settings.pix_merchant_name || settings.store_name,
      pix_key_display: payment.pix_key_display || settings.pix_key || '',
      store_whatsapp: settings.store_whatsapp || '',
      tracking_code: fulfillment?.tracking_code || '',
    });
  } catch (err) {
    res.status(500).json({ error: `Erro ao criar pedido: ${err.message}` });
  }
});

// Confirmação instantânea de Pix (modo simulação ou testes) -> dispara Robô 3 automaticamente!
app.post('/api/orders/:orderCode/confirm-pix', async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE order_code = ?').get(req.params.orderCode);
  if (!order) return res.status(404).json({ error: 'Pedido não encontrado.' });

  const settings = getSettings();
  if (settings.auto_fulfill === 'true') {
    const result = await runAutoFulfillment(order.id);
    return res.json({ ok: true, status: 'enviado_fornecedor', ...result });
  }

  db.prepare("UPDATE orders SET payment_status = 'pago', fulfillment_status = 'pago' WHERE id = ?").run(order.id);
  res.json({ ok: true, status: 'pago', order_code: order.order_code });
});

app.get('/api/orders/track/:query', (req, res) => {
  const q = String(req.params.query || '').trim();
  const orders = db
    .prepare(
      'SELECT order_code, customer_name, payment_method, payment_status, fulfillment_status, total, tracking_code, created_at FROM orders WHERE UPPER(order_code) = UPPER(?) OR LOWER(customer_email) = LOWER(?) ORDER BY id DESC'
    )
    .all(q, q);
  res.json({ orders });
});

// Chat / Assistente IA 24/7 na loja
app.post('/api/chat', async (req, res) => {
  try {
    const { message } = req.body || {};
    const result = await runWhatsappAssistant(message);
    res.json(result);
  } catch (err) {
    res.status(500).json({ reply: 'Desculpe, tive uma instabilidade. Tente novamente em segundos!' });
  }
});

// Webhook real Mercado Pago
app.post('/api/webhooks/mercadopago', async (req, res) => {
  try {
    const paymentId = req.body?.data?.id || req.query['data.id'];
    if (paymentId) {
      const order = db.prepare('SELECT * FROM orders WHERE mp_payment_id = ?').get(String(paymentId));
      if (order && order.payment_status !== 'pago') {
        await runAutoFulfillment(order.id);
      }
    }
    res.sendStatus(200);
  } catch {
    res.sendStatus(200);
  }
});

// Webhook real WhatsApp (Evolution API)
app.post('/api/webhooks/whatsapp', async (req, res) => {
  try {
    const text =
      req.body?.data?.message?.conversation ||
      req.body?.data?.message?.extendedTextMessage?.text ||
      req.body?.message ||
      '';
    const result = await runWhatsappAssistant(text);
    res.json({ ok: true, reply: result.reply });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- ADMIN API ----------
app.post('/api/admin/login', (req, res) => {
  const { password } = req.body || {};
  if (password === ADMIN_PASSWORD) {
    return res.json({ ok: true });
  }
  res.status(401).json({ error: 'Senha inválida.' });
});

app.get('/api/admin/overview', requireAdmin, (req, res) => {
  const products = db.prepare('SELECT * FROM products ORDER BY id DESC').all();
  const orders = db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 50').all();
  const campaigns = db.prepare('SELECT * FROM campaigns ORDER BY id DESC LIMIT 30').all();
  const logs = db.prepare('SELECT * FROM automation_logs ORDER BY id DESC LIMIT 40').all();
  const settings = getSettings();

  const stats = db
    .prepare(`
      SELECT
        COUNT(*) as total_orders,
        COALESCE(SUM(CASE WHEN payment_status = 'pago' THEN total ELSE 0 END), 0) as paid_revenue,
        COALESCE(SUM(CASE WHEN payment_status = 'pago' THEN estimated_profit ELSE 0 END), 0) as paid_profit,
        COALESCE(SUM(total), 0) as gross_revenue
      FROM orders
    `)
    .get();

  res.json({
    stats: {
      ...stats,
      active_products: products.filter((p) => p.active === 1).length,
      total_products: products.length,
      total_campaigns: campaigns.length,
    },
    products,
    orders,
    campaigns,
    logs,
    settings,
  });
});

app.post('/api/admin/robots/trend-hunter', requireAdmin, async (req, res) => {
  try {
    const count = Math.min(5, Math.max(1, Number(req.body?.count || 2)));
    const result = await runTrendHunterRobot(count);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/robots/campaigns', requireAdmin, async (req, res) => {
  try {
    const productId = req.body?.product_id ? Number(req.body.product_id) : null;
    const result = await runCampaignCreatorRobot(productId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/robots/daily-cycle', requireAdmin, async (req, res) => {
  try {
    const result = await runDailyAutomationCycle();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/robots/pricing', requireAdmin, async (req, res) => {
  try {
    const result = await runPricingOfferAgent();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/robots/recovery', requireAdmin, async (req, res) => {
  try {
    const result = await runSalesRecoveryAgent();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/admin/products/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const { active, price, title, image_url, short_description, description_html } = req.body || {};
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Produto não encontrado.' });

  const newActive = active !== undefined ? (active ? 1 : 0) : existing.active;
  const newPrice = price !== undefined ? Number(price) : existing.price;
  const newTitle = title !== undefined ? String(title) : existing.title;
  const newImg = image_url !== undefined ? String(image_url) : existing.image_url;
  const newShort = short_description !== undefined ? String(short_description) : existing.short_description;
  const newHtml = description_html !== undefined ? String(description_html) : existing.description_html;

  db.prepare(
    'UPDATE products SET active = ?, price = ?, title = ?, image_url = ?, short_description = ?, description_html = ? WHERE id = ?'
  ).run(newActive, newPrice, newTitle, newImg, newShort, newHtml, id);
  res.json({ ok: true });
});

app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM products WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

app.patch('/api/admin/orders/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { action, fulfillment_status } = req.body || {};

  if (action === 'auto_fulfill') {
    const result = await runAutoFulfillment(id);
    return res.json({ ok: true, result });
  }

  if (fulfillment_status) {
    db.prepare('UPDATE orders SET fulfillment_status = ? WHERE id = ?').run(fulfillment_status, id);
  }
  res.json({ ok: true });
});

app.post('/api/admin/settings', requireAdmin, (req, res) => {
  updateSettings(req.body || {});
  setupCron();
  logAutomation('Sistema', 'sucesso', 'Configurações da loja e dos robôs atualizadas.');
  res.json({ ok: true, settings: getSettings() });
});

// Route /admin to admin.html
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.listen(PORT, () => {
  console.log(`\n🚀 Loja TemDeTudo rodando em http://localhost:${PORT}`);
  console.log(`⚙️  Painel Admin & Robôs em http://localhost:${PORT}/admin (senha: ${ADMIN_PASSWORD})\n`);
});
