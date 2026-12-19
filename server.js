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
  runTitleCleanerAgent,
  runDailyAutomationCycle,
} = require('./services/robots');
const { createPayment } = require('./services/payments');
const { guardProductBeforeSave, AUDIT_LOG_PATH } = require('./services/market_guard');
const { runCatalogAudit } = require('./services/audit_catalog');
const {
  importFromCj,
  rebuildFullCatalogFromCj,
  runCheapViralCjAgent,
  runTrendingWinnersCjAgent,
  runCompetitivePricingSyncAgent,
  startMassCatalogExpansion,
  stopMassCatalogExpansion,
  getMassJobStatus,
  translateExistingEnglishProducts,
} = require('./services/cj_supplier');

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
  const rawProducts = db
    .prepare('SELECT * FROM products WHERE active = 1 ORDER BY id DESC')
    .all();

  // Remove informações internas de fornecedor/custo antes de enviar para a vitrine pública do cliente
  const products = rawProducts.map(({ cost_price, supplier_name, supplier_url, ...pub }) => pub);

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
      affiliate_ref,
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
      resolvedItems.push({
        prod,
        qty,
        variant_name: String(it.variant_name || ''),
        cj_vid: String(it.cj_vid || prod.cj_vid || ''),
      });
    }

    if (resolvedItems.length === 0) {
      return res.status(400).json({ error: 'Produtos inválidos no carrinho.' });
    }

    let discount = 0;
    const totalQty = resolvedItems.reduce((s, r) => s + r.qty, 0);
    // Desconto progressivo automático de Combo (Leve 2 = 10% OFF | Leve 3+ = 15% OFF)
    let comboDiscount = 0;
    if (totalQty >= 3) comboDiscount = subtotal * 0.15;
    else if (totalQty === 2) comboDiscount = subtotal * 0.10;
    discount += comboDiscount;

    const normalizedCoupon = String(coupon_code || '').trim().toUpperCase();
    if (normalizedCoupon === 'BEMVINDO10' || normalizedCoupon === 'VIP10') {
      discount += (subtotal - discount) * 0.10;
    } else if (normalizedCoupon === 'VIP15') {
      discount += (subtotal - discount) * 0.15;
    }

    const cleanRef = String(affiliate_ref || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '')
      .slice(0, 40);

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
        coupon_code, pix_code, mp_payment_id, affiliate_ref
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      payment.mp_payment_id || '',
      cleanRef
    );

    const orderId = Number(orderRes.lastInsertRowid);
    const insertItem = db.prepare(`
      INSERT INTO order_items (order_id, product_id, product_title, quantity, unit_price, unit_cost, variant_name, cj_vid)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of resolvedItems) {
      insertItem.run(orderId, r.prod.id, r.prod.title, r.qty, r.prod.price, r.prod.cost_price, r.variant_name, r.cj_vid);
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
      checkout_url: payment.checkout_url || '',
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
// Rastreamento de cliques de Micro-Influenciadores e Afiliados (?ref=criador)
app.post('/api/affiliate/click', (req, res) => {
  try {
    const ref = String(req.body?.ref || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '')
      .slice(0, 40);
    const landing = String(req.body?.path || '/').slice(0, 120);
    if (!ref) return res.json({ ok: false });
    db.prepare('INSERT INTO affiliate_clicks (ref_code, landing_path) VALUES (?, ?)').run(ref, landing);
    res.json({ ok: true, ref });
  } catch {
    res.json({ ok: false });
  }
});

// Captura de Leads para o Grupo VIP de Achadinhos (WhatsApp)
app.post('/api/vip-leads', (req, res) => {
  try {
    const name = String(req.body?.name || '').trim().slice(0, 80);
    const whatsapp = String(req.body?.whatsapp || '').replace(/\D/g, '').slice(0, 15);
    const source = String(req.body?.source || 'banner_vip').slice(0, 40);
    if (whatsapp.length < 10) {
      return res.status(400).json({ error: 'Informe um número de WhatsApp válido com DDD.' });
    }
    const existing = db.prepare('SELECT id FROM vip_leads WHERE whatsapp = ?').get(whatsapp);
    if (!existing) {
      db.prepare('INSERT INTO vip_leads (name, whatsapp, source) VALUES (?, ?, ?)').run(name, whatsapp, source);
    }
    res.json({
      ok: true,
      coupon: 'VIP10',
      message: 'Você entrou na lista VIP! Use o cupom VIP10 para ganhar 10% OFF agora.',
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const { message } = req.body || {};
    const result = await runWhatsappAssistant(message);
    res.json(result);
  } catch (err) {
    res.status(500).json({ reply: 'Desculpe, tive uma instabilidade. Tente novamente em segundos!' });
  }
});

// Webhook real Mercado Pago (aprova Pix e Cartão de Crédito 24h e dispara Robô 3 + CJ Wallet!)
app.post('/api/webhooks/mercadopago', async (req, res) => {
  try {
    const paymentId = req.body?.data?.id || req.query['data.id'];
    if (paymentId) {
      const settings = getSettings();
      const mpToken = (settings.mp_access_token || process.env.MERCADOPAGO_ACCESS_TOKEN || '').trim();
      let order = db.prepare('SELECT * FROM orders WHERE mp_payment_id = ?').get(String(paymentId));
      let isApproved = true;

      if (mpToken) {
        try {
          const pr = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
            headers: { Authorization: `Bearer ${mpToken}` },
          });
          if (pr.ok) {
            const pData = await pr.json();
            isApproved = pData.status === 'approved';
            if (!order && pData.external_reference) {
              order = db.prepare('SELECT * FROM orders WHERE order_code = ?').get(String(pData.external_reference));
            }
          }
        } catch {}
      }

      if (order && isApproved && order.payment_status !== 'pago') {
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
  const rawOrders = db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 50').all();
  const getItems = db.prepare('SELECT product_id, product_title, quantity, unit_price FROM order_items WHERE order_id = ?');
  const orders = rawOrders.map((o) => ({ ...o, items: getItems.all(o.id) }));
  const campaigns = db.prepare('SELECT * FROM campaigns ORDER BY id DESC LIMIT 30').all();
  const logs = db.prepare('SELECT * FROM automation_logs ORDER BY id DESC LIMIT 40').all();
  const suppliers = db.prepare('SELECT * FROM suppliers ORDER BY id ASC').all();
  const settings = getSettings();

  // Resumo de Afiliados / Influenciadores
  const clicksByRef = db.prepare('SELECT ref_code, COUNT(*) as clicks FROM affiliate_clicks GROUP BY ref_code').all();
  const ordersByRef = db
    .prepare(`
      SELECT
        affiliate_ref as ref_code,
        COUNT(*) as total_orders,
        SUM(CASE WHEN payment_status = 'pago' THEN 1 ELSE 0 END) as paid_orders,
        COALESCE(SUM(CASE WHEN payment_status = 'pago' THEN total ELSE 0 END), 0) as paid_revenue,
        COALESCE(SUM(total), 0) as gross_revenue
      FROM orders
      WHERE affiliate_ref IS NOT NULL AND affiliate_ref != ''
      GROUP BY affiliate_ref
    `)
    .all();

  const affMap = new Map();
  for (const c of clicksByRef) {
    affMap.set(c.ref_code, { ref_code: c.ref_code, clicks: c.clicks, total_orders: 0, paid_orders: 0, paid_revenue: 0, gross_revenue: 0, commission_15: 0 });
  }
  for (const o of ordersByRef) {
    const cur = affMap.get(o.ref_code) || { ref_code: o.ref_code, clicks: 0 };
    affMap.set(o.ref_code, {
      ...cur,
      total_orders: o.total_orders,
      paid_orders: o.paid_orders,
      paid_revenue: Number(o.paid_revenue || 0),
      gross_revenue: Number(o.gross_revenue || 0),
      commission_15: Number((Number(o.paid_revenue || 0) * 0.15).toFixed(2)),
    });
  }
  const affiliates = Array.from(affMap.values()).sort((a, b) => b.paid_revenue - a.paid_revenue || b.clicks - a.clicks);
  const vipLeads = db.prepare('SELECT * FROM vip_leads ORDER BY id DESC LIMIT 100').all();
  const vipLeadsTotal = db.prepare('SELECT COUNT(*) as c FROM vip_leads').get().c;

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
      vip_leads_total: vipLeadsTotal,
      affiliates_count: affiliates.length,
    },
    products,
    orders,
    campaigns,
    logs,
    suppliers,
    affiliates,
    vip_leads: vipLeads,
    mass_job: getMassJobStatus(),
    settings,
  });
});

app.post('/api/admin/robots/mass-import', requireAdmin, async (req, res) => {
  try {
    const target = Math.min(1200, Math.max(20, Number(req.body?.target || 900)));
    const result = await startMassCatalogExpansion(target);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/robots/mass-import/stop', requireAdmin, (req, res) => {
  stopMassCatalogExpansion();
  res.json({ ok: true, status: getMassJobStatus() });
});

// ---------- FORNECEDORES NACIONAIS & IMPORTADOR CSV ----------
app.post('/api/admin/suppliers', requireAdmin, (req, res) => {
  const { name, niche, origin, delivery_days, website_url, whatsapp, requires_cnpj, status, notes } = req.body || {};
  if (!name) return res.status(400).json({ error: 'Informe o nome do fornecedor.' });
  const r = db
    .prepare('INSERT INTO suppliers (name, niche, origin, delivery_days, website_url, whatsapp, requires_cnpj, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(name, niche || 'Generalista', origin || 'Nacional (Brasil)', delivery_days || '2 a 5 dias úteis', website_url || '', whatsapp || '', requires_cnpj || 'MEI/CNPJ', status || 'em_negociacao', notes || '');
  res.json({ ok: true, id: Number(r.lastInsertRowid) });
});

app.patch('/api/admin/suppliers/:id', requireAdmin, (req, res) => {
  const { status } = req.body || {};
  if (status) db.prepare('UPDATE suppliers SET status = ? WHERE id = ?').run(status, Number(req.params.id));
  res.json({ ok: true });
});

app.delete('/api/admin/suppliers/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM suppliers WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// Importador de catálogo CSV de fornecedores nacionais (suporta ; ou ,)
app.post('/api/admin/suppliers/import-csv', requireAdmin, (req, res) => {
  try {
    const { csv_text, supplier_name } = req.body || {};
    if (!csv_text || !String(csv_text).trim()) {
      return res.status(400).json({ error: 'Envie ou cole o conteúdo CSV do fornecedor.' });
    }
    const lines = String(csv_text)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) {
      return res.status(400).json({ error: 'A planilha precisa ter cabeçalho + pelo menos 1 linha de produto.' });
    }

    const sep = lines[0].includes(';') ? ';' : ',';
    const headers = lines[0].split(sep).map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ''));
    const idx = (names) => headers.findIndex((h) => names.some((n) => h.includes(n)));

    const iTitle = idx(['titulo', 'nome', 'title', 'produto']);
    const iCat = idx(['categoria', 'category', 'nicho']);
    const iCost = idx(['custo', 'cost', 'atacado']);
    const iPrice = idx(['venda', 'preco', 'price']);
    const iPhotos = idx(['foto', 'imagem', 'image', 'galeria']);
    const iDesc = idx(['desc', 'resumo']);
    const iSpecs = idx(['especif', 'ficha', 'specs']);
    const iLink = idx(['link', 'url', 'fornecedor_url']);

    if (iTitle === -1 || iPhotos === -1) {
      return res.status(400).json({ error: 'Colunas obrigatórias não encontradas: titulo e fotos.' });
    }

    const insertProd = db.prepare(`
      INSERT OR IGNORE INTO products (
        slug, title, category, short_description, description_html, image_url,
        gallery_json, specs_json, whats_in_box,
        cost_price, price, compare_at_price, supplier_name, supplier_url,
        badge, rating, reviews_count, active, source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 4.9, 58, 1, 'nacional_csv')
    `);

    let imported = 0;
    let rejected = 0;
    for (let r = 1; r < lines.length; r++) {
      const cols = lines[r].split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
      const title = cols[iTitle];
      if (!title) continue;
      const photosRaw = cols[iPhotos] || '';
      const gallery = photosRaw.split('|').map((u) => u.trim()).filter((u) => u.startsWith('http'));
      if (gallery.length === 0) { rejected++; continue; }

      const cost = parseFloat(String(cols[iCost] || '25').replace(',', '.')) || 25;
      const explicitPrice = iPrice !== -1 ? parseFloat(String(cols[iPrice] || '').replace(',', '.')) : NaN;

      const rawCategory = (iCat !== -1 && cols[iCat]) || 'Utilidades';

      // FILTRO OBRIGATÓRIO: nenhum produto de planilha CSV sobe se reprovar no Guardião de Mercado!
      const check = guardProductBeforeSave({
        title,
        category: rawCategory,
        cost_price: cost,
        price: !isNaN(explicitPrice) && explicitPrice > 0 ? explicitPrice : 0,
        photosCount: gallery.length,
        supplier_name: supplier_name || 'Fornecedor Nacional BR',
        supplier_url: (iLink !== -1 && cols[iLink]) || '',
      });
      if (!check.approved) { rejected++; continue; }

      const finalTitle = check.title || title;
      const salePrice = check.price;
      const compareAt = check.compare_at_price;
      const finalCost = check.cost_price;
      const finalSup = check.supplier_name;
      const finalUrl = check.supplier_url;

      const category = check.category || rawCategory;
      const desc = (iDesc !== -1 && cols[iDesc]) || `${finalTitle} — Estoque no Brasil com entrega rápida e garantia de 90 dias.`;
      const specsText = (iSpecs !== -1 && cols[iSpecs]) || '';
      const specs = { 'Origem / Estoque': '🇧🇷 Brasil (Entrega Rápida)', 'Fornecedor': supplier_name || 'Fornecedor Nacional BR', 'Fotos Reais': `${gallery.length} ângulos` };
      if (specsText) {
        specsText.split('|').forEach((pair) => {
          const ci = pair.indexOf(':');
          if (ci > 0) specs[pair.slice(0, ci).trim()] = pair.slice(ci + 1).trim();
        });
      }

      const slug =
        title
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)+/g, '')
          .slice(0, 55) +
        '-br' +
        r;

      insertProd.run(
        slug,
        title,
        category,
        desc,
        `<p><strong>${title}</strong></p><p>${desc}</p><ul><li>🇧🇷 Produto com estoque no Brasil (entrega rápida 2 a 5 dias úteis)</li><li>Fotos reais de vários ângulos acima</li><li>Garantia de 90 dias + código de rastreio</li></ul>`,
        gallery[0],
        JSON.stringify(gallery),
        JSON.stringify(specs),
        `1x ${title}\n1x Embalagem original`,
        finalCost,
        salePrice,
        compareAt,
        finalSup,
        finalUrl,
        check.badge || '🇧🇷 Envio BR'
      );
      imported++;
    }

    logAutomation('Importador Nacional CSV', 'sucesso', `${imported} produto(s) aprovado(s) e importado(s); ${rejected} bloqueado(s) pelo filtro de mercado.`);
    res.json({ ok: true, imported, rejected });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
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

app.post('/api/admin/robots/cheap-viral', requireAdmin, async (req, res) => {
  try {
    const result = await runCheapViralCjAgent();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/robots/trending-winners', requireAdmin, async (req, res) => {
  try {
    const result = await runTrendingWinnersCjAgent();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/admin/audit-catalog', requireAdmin, (req, res) => {
  try {
    const result = runCatalogAudit();
    res.json({ ok: true, ...result, prePublishLogPath: AUDIT_LOG_PATH });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/robots/arbitrage', requireAdmin, async (req, res) => {
  try {
    const result = await runCompetitivePricingSyncAgent();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/robots/clean-titles', requireAdmin, async (req, res) => {
  try {
    const fixedEn = await translateExistingEnglishProducts();
    const result = await runTitleCleanerAgent(Number(req.body?.limit || 80));
    res.json({ ...result, translated_from_en: fixedEn.fixed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Importador de produto real por URL (extrai fotos reais e dados públicos da página do fornecedor quando disponível)
app.post('/api/admin/products/import-url', requireAdmin, async (req, res) => {
  try {
    const { url } = req.body || {};
    if (!url || !/^https?:\/\//i.test(url)) {
      return res.status(400).json({ error: 'Informe uma URL válida (http:// ou https://).' });
    }
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'pt-BR,pt;q=0.9',
      },
    });
    const html = await resp.text();
    const titleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) || html.match(/<title>([^<]+)<\/title>/i);
    const descMatch = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i) || html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
    const ogImages = [...html.matchAll(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/gi)].map((m) => m[1]);
    const jsonLdImages = [...html.matchAll(/"image"\s*:\s*\[\s*([^\]]+)\]/gi)].flatMap((m) =>
      [...m[1].matchAll(/"(https?:\/\/[^"]+)"/g)].map((x) => x[1])
    );
    const allImages = [...new Set([...ogImages, ...jsonLdImages])].slice(0, 8);

    res.json({
      title: titleMatch ? titleMatch[1].trim() : '',
      short_description: descMatch ? descMatch[1].trim() : '',
      images: allImages,
      supplier_url: url,
    });
  } catch (err) {
    res.status(500).json({ error: `Não foi possível ler automaticamente esta URL (${err.message}). Você pode colar os links das fotos reais manualmente no editor.` });
  }
});

// Criar produto real manualmente com galeria multi-ângulos e especificações técnicas reais
app.post('/api/admin/products', requireAdmin, (req, res) => {
  try {
    const {
      title,
      category,
      short_description,
      description_html,
      image_url,
      gallery,
      specs,
      whats_in_box,
      cost_price,
      price,
      compare_at_price,
      supplier_name,
      supplier_url,
      badge,
      active,
    } = req.body || {};

    if (!title || !image_url || !price) {
      return res.status(400).json({ error: 'Título, foto principal real e preço de venda são obrigatórios.' });
    }

    const slug =
      String(title)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)+/g, '')
        .slice(0, 55) +
      '-' +
      Date.now().toString().slice(-4);

    const galleryArr = Array.isArray(gallery) ? gallery.filter(Boolean) : [];
    if (!galleryArr.includes(image_url)) galleryArr.unshift(image_url);

    const salePrice = Number(price);
    const cost = Number(cost_price) || Number((salePrice / 2.8).toFixed(2));

    // FILTRO OBRIGATÓRIO: bloqueia cadastro manual se estiver fora de mercado ou sem margem!
    const check = guardProductBeforeSave({
      title,
      category: category || 'Tech & Gadgets',
      cost_price: cost,
      price: salePrice,
      photosCount: galleryArr.length,
      supplier_name: supplier_name || 'Fornecedor Verificado',
      supplier_url: supplier_url || '',
    });
    if (!check.approved) {
      return res.status(400).json({ error: `Produto bloqueado pelo filtro de mercado: ${check.reason}` });
    }

    const finalTitle = check.title || title.trim();
    const finalCategory = check.category || category || 'Tech & Gadgets';
    const compare = Number(compare_at_price) || check.compare_at_price;

    const result = db
      .prepare(`
        INSERT INTO products (
          slug, title, category, short_description, description_html, image_url,
          gallery_json, specs_json, whats_in_box,
          cost_price, price, compare_at_price, supplier_name, supplier_url,
          badge, active, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'produto_real')
      `)
      .run(
        slug,
        finalTitle,
        finalCategory,
        short_description || finalTitle,
        description_html || `<p>${short_description || finalTitle}</p>`,
        image_url.trim(),
        JSON.stringify(galleryArr),
        JSON.stringify(specs || {}),
        whats_in_box || '',
        cost,
        salePrice,
        compare,
        supplier_name || 'Fornecedor Verificado',
        supplier_url || '',
        badge || 'Produto Real',
        active !== false ? 1 : 0
      );

    res.json({ ok: true, id: Number(result.lastInsertRowid) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Importação REAL direto da API Oficial da CJ Dropshipping (4-8 fotos reais + SKU + link exato do fornecedor)
app.post('/api/admin/suppliers/cj/import', requireAdmin, async (req, res) => {
  try {
    const { keyword, category, limit } = req.body || {};
    const result = await importFromCj({
      keyword: keyword || 'pet water fountain',
      category: category || 'Pet Shop',
      limit: Math.min(8, Math.max(1, Number(limit || 4))),
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/suppliers/cj/rebuild-catalog', requireAdmin, async (req, res) => {
  try {
    const result = await rebuildFullCatalogFromCj();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Limpar produtos modelo (deixa apenas produtos reais importados de fornecedor)
app.post('/api/admin/products/clear-demo', requireAdmin, (req, res) => {
  const r = db.prepare("DELETE FROM products WHERE source NOT IN ('cj_real', 'produto_real')").run();
  res.json({ ok: true, removed: r.changes });
});

// Pausar todos os produtos que ainda estão com fotos genéricas do Unsplash
app.post('/api/admin/products/pause-generic', requireAdmin, (req, res) => {
  const r = db.prepare("UPDATE products SET active = 0 WHERE image_url LIKE '%images.unsplash.com%'").run();
  res.json({ ok: true, paused: r.changes });
});

app.patch('/api/admin/products/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const { active, price, title, image_url, short_description, description_html, gallery, specs, whats_in_box, supplier_url, cost_price } = req.body || {};
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Produto não encontrado.' });

  const newActive = active !== undefined ? (active ? 1 : 0) : existing.active;
  const newPrice = price !== undefined ? Number(price) : existing.price;
  const newCost = cost_price !== undefined ? Number(cost_price) : existing.cost_price;
  const newTitle = title !== undefined ? String(title) : existing.title;
  const newImg = image_url !== undefined ? String(image_url) : existing.image_url;
  const newShort = short_description !== undefined ? String(short_description) : existing.short_description;
  const newHtml = description_html !== undefined ? String(description_html) : existing.description_html;
  const newGallery = gallery !== undefined ? JSON.stringify(gallery) : existing.gallery_json;
  const newSpecs = specs !== undefined ? JSON.stringify(specs) : existing.specs_json;
  const newBox = whats_in_box !== undefined ? String(whats_in_box) : existing.whats_in_box;
  const newSupUrl = supplier_url !== undefined ? String(supplier_url) : existing.supplier_url;

  db.prepare(
    'UPDATE products SET active = ?, price = ?, cost_price = ?, title = ?, image_url = ?, short_description = ?, description_html = ?, gallery_json = ?, specs_json = ?, whats_in_box = ?, supplier_url = ? WHERE id = ?'
  ).run(newActive, newPrice, newCost, newTitle, newImg, newShort, newHtml, newGallery, newSpecs, newBox, newSupUrl, id);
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

  // Garante tradução PT-BR e dispara o Agente 5 (Curador Visual & Copy PT-BR com Visão IA) automaticamente em segundo plano
  translateExistingEnglishProducts()
    .then(() => runTitleCleanerAgent(60))
    .catch(() => {});

  // Auto-preenchimento 100% autônomo na inicialização: se a loja subir com menos de 900 produtos e tiver CJ_API_KEY, o Agente Turbo completa automaticamente até 900 produtos reais competitivos no mercado BR!
  const s = getSettings();
  const count = db.prepare('SELECT COUNT(*) as c FROM products WHERE active = 1').get().c;
  if (count < 900 && (s.cj_api_key || process.env.CJ_API_KEY)) {
    logAutomation('Sistema Autônomo', 'sucesso', `Loja iniciada com ${count} produto(s) e CJ conectada — disparando Agente Turbo em segundo plano rumo a 900 produtos reais em PT-BR...`);
    startMassCatalogExpansion(900).catch((err) =>
      logAutomation('Sistema Autônomo', 'aviso', `Falha no auto-preenchimento inicial: ${err.message}`)
    );
  }
});
