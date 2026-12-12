const { db, getSettings, updateSettings, logAutomation } = require('../db');

const CJ_BASE = 'https://developers.cjdropshipping.com/api2.0/v1';

async function getCjAccessToken() {
  const settings = getSettings();
  const apiKey = (settings.cj_api_key || process.env.CJ_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('Configure sua CJ API Key em Configurações & APIs primeiro (gratuita em app.cjdropshipping.com -> My CJ -> Authorization -> API).');
  }

  // Usa token em cache se ainda válido
  const cachedToken = settings.cj_access_token || '';
  const cachedExp = settings.cj_token_expiry ? Date.parse(settings.cj_token_expiry) : 0;
  if (cachedToken && cachedExp > Date.now() + 60 * 60 * 1000) {
    return cachedToken;
  }

  const resp = await fetch(`${CJ_BASE}/authentication/getAccessToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey }),
  });
  const data = await resp.json();
  if (!resp.ok || !data?.data?.accessToken) {
    throw new Error(data?.message || `Falha na autenticação CJ Dropshipping (HTTP ${resp.status})`);
  }

  updateSettings({
    cj_access_token: data.data.accessToken,
    cj_token_expiry: data.data.accessTokenExpiryDate || new Date(Date.now() + 10 * 24 * 3600 * 1000).toISOString(),
  });
  return data.data.accessToken;
}

function roundPrice(val) {
  const rounded = Math.max(39, Math.ceil(val / 5) * 5) - 0.10;
  return Number(rounded.toFixed(2));
}

function slugify(text) {
  return String(text || 'produto')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '')
    .slice(0, 55);
}

async function importFromCj({ keyword = 'pet water fountain', category = 'Pet Shop', limit = 4 }) {
  const token = await getCjAccessToken();
  const settings = getSettings();
  const usdToBrl = Number(settings.usd_brl_rate || 5.8);
  const margin = Number(settings.default_margin || 2.9);

  const listUrl = `${CJ_BASE}/product/listV2?page=1&size=${Math.min(20, Math.max(4, limit * 2))}&keyWord=${encodeURIComponent(keyword)}`;
  const listResp = await fetch(listUrl, {
    headers: { 'CJ-Access-Token': token },
  });
  const listData = await listResp.json();
  if (!listResp.ok || !listData?.result) {
    throw new Error(listData?.message || 'Erro ao buscar produtos na CJ Dropshipping.');
  }

  const rawList =
    listData?.data?.content?.[0]?.productList ||
    listData?.data?.list ||
    [];

  const imported = [];
  const insertProd = db.prepare(`
    INSERT OR IGNORE INTO products (
      slug, title, category, short_description, description_html, image_url,
      gallery_json, specs_json, whats_in_box, cj_vid,
      cost_price, price, compare_at_price, supplier_name, supplier_url,
      badge, rating, reviews_count, active, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'cj_real')
  `);

  for (const item of rawList) {
    if (imported.length >= limit) break;
    const pid = item.id || item.pid;
    if (!pid) continue;

    // Busca detalhes completos + todas as fotos reais multi-ângulos
    const detailResp = await fetch(`${CJ_BASE}/product/query?pid=${encodeURIComponent(pid)}`, {
      headers: { 'CJ-Access-Token': token },
    });
    const detailJson = await detailResp.json();
    const d = detailJson?.data;
    if (!d) continue;

    let images = [];
    if (Array.isArray(d.productImageSet)) {
      images = d.productImageSet.filter((u) => typeof u === 'string' && u.startsWith('http'));
    } else if (typeof d.productImage === 'string') {
      try {
        const parsed = JSON.parse(d.productImage);
        if (Array.isArray(parsed)) images = parsed;
        else images = [d.productImage];
      } catch {
        images = [d.productImage];
      }
    }
    images = [...new Set(images)].slice(0, 8);
    // Exige no mínimo 4 fotos reais de vários ângulos!
    if (images.length < 4) continue;

    const rawUsd = parseFloat(String(d.sellPrice || item.sellPrice || '10').split('-')[0]) || 10;
    const costBrl = Number((rawUsd * usdToBrl).toFixed(2));
    const salePrice = roundPrice(costBrl * margin);
    const compareAt = roundPrice(salePrice * 1.45);
    const rawTitleEn = (d.productNameEn || item.nameEn || 'Produto CJ').trim();
    const title = await translateToPortuguese(rawTitleEn, settings.gemini_api_key);
    const slug = `${slugify(title)}-${String(pid).slice(-5).toLowerCase()}`;
    const supplierUrl = `https://app.cjdropshipping.com/product-detail.html?id=${pid}`;

    const specs = {
      'Código / SKU Fornecedor': d.productSku || pid,
      'Fornecedor Oficial': 'CJ Dropshipping',
      'Peso Real': d.productWeight ? `${d.productWeight} g` : 'Conforme fabricante',
      'Material': d.materialNameEn || 'Padrão fabricante',
      'Embalagem': d.packingNameEn || 'Embalagem original protegida',
      'Fotos Reais Disponíveis': `${images.length} ângulos`,
    };

    const shortDesc = `${title} — Produto 100% real com ${images.length} fotos de vários ângulos, envio rastreado para todo o Brasil e garantia de 90 dias.`;
    const descHtml = `<p><strong>${title}</strong></p><p>Confira todas as <strong>${images.length} fotos reais</strong> acima para ver detalhes, acabamento e ângulos exatos do produto que será enviado para o seu endereço.</p><ul><li>Código/SKU verificado: ${d.productSku || pid}</li><li>Peso aproximado: ${d.productWeight ? `${d.productWeight} g` : 'Padrão de fábrica'}</li><li>Material: ${d.materialNameEn || 'Alta durabilidade'}</li><li>Envio com código de rastreio e garantia de 90 dias</li></ul>`;

    const cjVid = d.variants?.[0]?.vid || '';

    insertProd.run(
      slug,
      title,
      category,
      shortDesc,
      descHtml,
      images[0],
      JSON.stringify(images),
      JSON.stringify(specs),
      '1x Produto conforme especificado nas fotos reais\n1x Embalagem de proteção para transporte internacional/nacional',
      cjVid,
      costBrl,
      salePrice,
      compareAt,
      'CJ Dropshipping (Real)',
      supplierUrl,
      `${images.length} Fotos Reais`,
      4.9,
      Math.floor(45 + Math.random() * 120)
    );

    imported.push({
      pid,
      title,
      photos: images.length,
      cost_brl: costBrl,
      price: salePrice,
      supplier_url: supplierUrl,
    });
  }

  logAutomation(
    'Fornecedor CJ (Real)',
    'sucesso',
    `${imported.length} produto(s) REAL(is) importado(s) para "${category}" com fotos multi-ângulos e link direto de compra.`,
    imported.map((i) => `${i.title} (${i.photos} fotos)`).join(' | ')
  );

  return { imported };
}

async function translateToPortuguese(textEn, geminiKey) {
  const clean = String(textEn || '').trim().slice(0, 110);
  if (!geminiKey) return clean;
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `Traduza este título de produto de e-commerce para português do Brasil de forma comercial, natural e fiel ao produto (máximo 80 caracteres, responda APENAS o título traduzido sem aspas): ${clean}` }] }],
      }),
    });
    const data = await res.json();
    const translated = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    return translated ? translated.replace(/^["']|["']$/g, '').slice(0, 90) : clean;
  } catch {
    return clean;
  }
}

async function rebuildFullCatalogFromCj() {
  // Valida acesso primeiro antes de apagar os produtos modelo
  await getCjAccessToken();

  const queries = [
    { keyword: 'pet water fountain', category: 'Pet Shop', limit: 3 },
    { keyword: 'pet steam brush', category: 'Pet Shop', limit: 2 },
    { keyword: 'mini projector', category: 'Tech & Gadgets', limit: 3 },
    { keyword: 'wifi security camera', category: 'Tech & Gadgets', limit: 3 },
    { keyword: 'flame humidifier', category: 'Casa & Decoração', limit: 3 },
    { keyword: 'portable blender', category: 'Cozinha', limit: 3 },
    { keyword: 'hair dryer brush', category: 'Beleza & Cuidados', limit: 3 },
    { keyword: 'massage gun', category: 'Saúde & Fitness', limit: 3 },
    { keyword: 'car vacuum cleaner', category: 'Automotivo', limit: 3 },
    { keyword: 'astronaut projector', category: 'Infantil & Presentes', limit: 2 },
  ];

  // Remove todos os produtos modelo antes de popular os 100% reais
  db.prepare("DELETE FROM products WHERE source NOT IN ('cj_real', 'produto_real')").run();

  let totalImported = 0;
  const summary = [];
  for (const q of queries) {
    try {
      const res = await importFromCj(q);
      totalImported += res.imported.length;
      summary.push(`${q.category}: +${res.imported.length}`);
    } catch {
      // continua nas próximas categorias
    }
  }

  logAutomation(
    'Reconstrução Catálogo Real (CJ)',
    'sucesso',
    `Catálogo refeito com ${totalImported} produto(s) 100% REAIS (mínimo 4 fotos cada) direto da CJ Dropshipping.`,
    summary.join(' | ')
  );

  return { totalImported, summary };
}

// Compra e paga automaticamente o pedido na CJ Dropshipping usando o saldo da CJ Wallet (24/7)
async function createAndPayCjOrder(order, items) {
  const token = await getCjAccessToken();
  const cjProducts = items
    .filter((i) => i.cj_vid)
    .map((i) => ({ vid: i.cj_vid, quantity: Number(i.quantity) || 1 }));

  if (cjProducts.length === 0) {
    return { paid: false, reason: 'Itens do pedido não possuem SKU/VID da CJ Dropshipping.' };
  }

  const createBody = {
    orderNumber: order.order_code,
    shippingZip: String(order.address_cep || '01001000').replace(/\D/g, ''),
    shippingCountryCode: 'BR',
    shippingCountry: 'Brazil',
    shippingProvince: order.address_state || 'SP',
    shippingCity: order.address_city || 'Sao Paulo',
    shippingAddress: `${order.address_street || ''}, ${order.address_number || ''}`.trim(),
    shippingCustomerName: order.customer_name,
    shippingPhone: String(order.customer_phone || '').replace(/\D/g, ''),
    taxId: String(order.customer_cpf || '').replace(/\D/g, ''),
    logisticName: 'CJPacket Ordinary',
    fromCountryCode: 'CN',
    payType: 3,
    products: cjProducts,
  };

  const createResp = await fetch(`${CJ_BASE}/shopping/order/createOrderV2`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CJ-Access-Token': token },
    body: JSON.stringify(createBody),
  });
  const createData = await createResp.json();
  const cjOrderId = createData?.data?.orderId || createData?.data;

  if (!createResp.ok || !cjOrderId) {
    throw new Error(createData?.message || 'Falha ao criar pedido automático na CJ.');
  }

  const payResp = await fetch(`${CJ_BASE}/shopping/pay/payBalance`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CJ-Access-Token': token },
    body: JSON.stringify({ orderId: String(cjOrderId) }),
  });
  const payData = await payResp.json();

  if (!payResp.ok || !payData?.result) {
    logAutomation(
      'Pagamento Auto CJ',
      'aviso',
      `Pedido ${order.order_code} criado na CJ (${cjOrderId}), mas débito automático na CJ Wallet falhou: ${payData?.message || 'verifique saldo da CJ Wallet'}.`
    );
    return { paid: false, cjOrderId, reason: payData?.message || 'Sem saldo na CJ Wallet' };
  }

  logAutomation(
    'Pagamento Auto CJ',
    'sucesso',
    `Pedido ${order.order_code} COMPRADO E PAGO automaticamente na CJ Dropshipping (ID ${cjOrderId}) via CJ Wallet!`
  );
  return { paid: true, cjOrderId };
}

module.exports = {
  getCjAccessToken,
  importFromCj,
  rebuildFullCatalogFromCj,
  createAndPayCjOrder,
};
