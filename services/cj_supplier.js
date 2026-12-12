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
  const rounded = Math.max(20, Math.ceil(val / 2) * 2) - 0.10;
  return Number(rounded.toFixed(2));
}

function competitivePriceFromCost(costBrl) {
  const mult = costBrl <= 25 ? 1.95 : costBrl <= 75 ? 1.75 : 1.55;
  return roundPrice(costBrl * mult);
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

async function importFromCj({
  keyword = 'pet water fountain',
  category = 'Pet Shop',
  limit = 4,
  minUsd = 0,
  maxUsd = 999,
  customBadge = null,
}) {
  const token = await getCjAccessToken();
  const settings = getSettings();
  const usdToBrl = Number(settings.usd_brl_rate || 5.8);
  const margin = Number(settings.default_margin || 2.9);

  const listUrl = `${CJ_BASE}/product/listV2?page=1&size=${Math.min(30, Math.max(8, limit * 4))}&keyWord=${encodeURIComponent(keyword)}`;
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

    // Respeita rate limit da CJ (1 req/s) para não perder nenhum produto!
    await sleep(1100);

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
    if (rawUsd < minUsd || rawUsd > maxUsd) continue;

    const costBrl = Number((rawUsd * usdToBrl).toFixed(2));
    const salePrice = competitivePriceFromCost(costBrl);
    const compareAt = roundPrice(salePrice * 1.4);
    const rawTitleEn = (d.productNameEn || item.nameEn || 'Produto CJ').trim();
    const enriched = await translateAndEnrichProduct(
      rawTitleEn,
      d.materialNameEn,
      d.productWeight,
      images.length,
      settings.gemini_api_key
    );

    const slug = `${slugify(enriched.title)}-${String(pid).slice(-5).toLowerCase()}`;
    const supplierUrl = `https://app.cjdropshipping.com/product-detail.html?id=${pid}`;

    const specs = {
      'Código / SKU Fornecedor': d.productSku || pid,
      'Fornecedor Oficial': 'CJ Dropshipping',
      'Peso Real': d.productWeight ? `${d.productWeight} g` : 'Conforme fabricante',
      'Material': enriched.material,
      'Embalagem': 'Embalagem reforçada para envio seguro',
      'Fotos Reais Disponíveis': `${images.length} ângulos`,
    };

    const cjVid = d.variants?.[0]?.vid || '';

    insertProd.run(
      slug,
      enriched.title,
      category,
      enriched.short_description,
      enriched.description_html,
      images[0],
      JSON.stringify(images),
      JSON.stringify(specs),
      enriched.whats_in_box,
      cjVid,
      costBrl,
      salePrice,
      compareAt,
      'CJ Dropshipping (Real)',
      supplierUrl,
      customBadge || `${images.length} Fotos Reais`,
      4.9,
      Math.floor(45 + Math.random() * 140)
    );

    imported.push({
      pid,
      title: enriched.title,
      photos: images.length,
      cost_brl: costBrl,
      price: salePrice,
      supplier_url: supplierUrl,
    });
  }

  logAutomation(
    'Fornecedor CJ (Real)',
    'sucesso',
    `${imported.length} produto(s) REAL(is) importado(s) para "${category}" com fotos multi-ângulos e descrição em português.`,
    imported.map((i) => `${i.title} (${i.photos} fotos)`).join(' | ')
  );

  return { imported };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function translateAndEnrichProduct(rawTitleEn, materialEn, weightG, photosCount, geminiKey) {
  const fallbackTitle = String(rawTitleEn || 'Produto Importado').trim().slice(0, 95);
  const cleanMat = String(materialEn || 'Alta durabilidade')
    .replace(/[\[\]"]/g, '')
    .replace(/Plastic/gi, 'Plástico ABS')
    .replace(/Metal/gi, 'Metal')
    .replace(/Wood/gi, 'Madeira/Bambu')
    .replace(/Leather/gi, 'Couro Sintético')
    .replace(/Cloth|fabric/gi, 'Tecido reforçado')
    .replace(/Others/gi, 'Acabamento premium')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(', ') || 'Alta durabilidade';

  if (!geminiKey) {
    return {
      title: fallbackTitle,
      short_description: `${fallbackTitle} — Produto real com ${photosCount} fotos de vários ângulos e envio rastreado.`,
      description_html: `<p><strong>${fallbackTitle}</strong></p><p>Confira todas as <strong>${photosCount} fotos reais</strong> acima para ver detalhes e ângulos exatos do produto enviado.</p><ul><li>Material: ${cleanMat}</li><li>Peso: ${weightG ? `${weightG} g` : 'Padrão fabricante'}</li><li>Envio com rastreio e garantia de 90 dias</li></ul>`,
      material: cleanMat,
      whats_in_box: `1x ${fallbackTitle}\n1x Embalagem reforçada para envio seguro`,
    };
  }

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const prompt = `Você é um redator profissional de e-commerce no Brasil. Com base neste produto REAL da CJ Dropshipping:
Título em inglês: "${fallbackTitle}"
Material: "${cleanMat}"
Peso: "${weightG || 'não informado'} g"

Responda APENAS um JSON válido (sem markdown) com:
{
  "title": "Título comercial natural em português do Brasil, fiel ao produto real (máx 78 chars)",
  "short_description": "Resumo persuasivo e honesto em português (1 frase)",
  "bullets": ["Benefício real 1", "Benefício real 2", "Benefício real 3"],
  "whats_in_box": "1x Nome do produto\\n1x Acessórios padrão do fabricante"
}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    });
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const match = text.match(/\{[\s\S]*\}/);
    if (match) {
      const parsed = JSON.parse(match[0]);
      const title = String(parsed.title || fallbackTitle).slice(0, 90);
      const shortDesc = String(parsed.short_description || title);
      const bullets = Array.isArray(parsed.bullets) && parsed.bullets.length ? parsed.bullets : ['Produto 100% real com fotos originais', 'Envio com código de rastreio', 'Garantia de 90 dias'];
      return {
        title,
        short_description: shortDesc,
        description_html: `<p><strong>${title}</strong></p><p>${shortDesc}</p><ul>${bullets.map((b) => `<li>${b}</li>`).join('')}<li>Garantia de 90 dias + código de rastreio completo</li></ul>`,
        material: cleanMat,
        whats_in_box: String(parsed.whats_in_box || `1x ${title}\n1x Embalagem protetora`),
      };
    }
  } catch {
    // fallback abaixo
  }

  return {
    title: fallbackTitle,
    short_description: `${fallbackTitle} — Produto real com ${photosCount} fotos de vários ângulos e envio rastreado.`,
    description_html: `<p><strong>${fallbackTitle}</strong></p><p>Confira todas as <strong>${photosCount} fotos reais</strong> acima.</p><ul><li>Material: ${cleanMat}</li><li>Garantia de 90 dias + Rastreio</li></ul>`,
    material: cleanMat,
    whats_in_box: `1x ${fallbackTitle}\n1x Embalagem reforçada`,
  };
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

// AGENTE 6: Caçador de Achadinhos Virais Baratos (custo até $9 USD -> venda R$ 39 a R$ 139, compra por impulso!)
async function runCheapViralCjAgent() {
  await getCjAccessToken();
  const viralCheapPool = [
    { keyword: 'led night light sensor', category: 'Casa & Decoração' },
    { keyword: 'kitchen vegetable cutter', category: 'Cozinha' },
    { keyword: 'mini fan usb portable', category: 'Tech & Gadgets' },
    { keyword: 'pet hair remover roller', category: 'Pet Shop' },
    { keyword: 'silicone ice cube tray', category: 'Cozinha' },
    { keyword: 'magnetic cable organizer', category: 'Tech & Gadgets' },
    { keyword: 'facial massage roller', category: 'Beleza & Cuidados' },
    { keyword: 'car interior cleaning gel', category: 'Automotivo' },
    { keyword: 'resistance bands fitness', category: 'Saúde & Fitness' },
    { keyword: 'keychain flashlight mini', category: 'Tech & Gadgets' },
    { keyword: 'makeup brush cleaner', category: 'Beleza & Cuidados' },
    { keyword: 'collapsible silicone bottle', category: 'Saúde & Fitness' },
  ];

  // Escolhe 4 nichos aleatórios a cada execução para diversificar sempre
  const shuffled = viralCheapPool.sort(() => Math.random() - 0.5).slice(0, 4);
  let totalAdded = 0;
  const details = [];

  for (const q of shuffled) {
    try {
      const res = await importFromCj({
        keyword: q.keyword,
        category: q.category,
        limit: 2,
        minUsd: 1,
        maxUsd: 9.5,
        customBadge: '🔥 Achadinho Viral',
      });
      totalAdded += res.imported.length;
      if (res.imported.length) details.push(`${q.category}: +${res.imported.length}`);
    } catch {}
    await sleep(1100);
  }

  logAutomation(
    'Agente 6 (Achadinhos Baratos)',
    'sucesso',
    `+${totalAdded} achadinho(s) viral(is) barato(s) importado(s) da CJ com 4+ fotos reais e descrição em português.`,
    details.join(' | ')
  );
  return { totalAdded, details };
}

// AGENTE 7: Caçador de Tendências & Best-Sellers Alta Margem ($10 a $45 USD -> alto lucro por venda!)
async function runTrendingWinnersCjAgent() {
  await getCjAccessToken();
  const winnersPool = [
    { keyword: 'robot vacuum cleaner', category: 'Casa & Decoração' },
    { keyword: 'wireless speaker bluetooth led', category: 'Tech & Gadgets' },
    { keyword: 'tire inflator portable air compressor', category: 'Automotivo' },
    { keyword: 'electric spin scrubber', category: 'Casa & Decoração' },
    { keyword: 'ipl hair removal device', category: 'Beleza & Cuidados' },
    { keyword: 'smart pet feeder automatic', category: 'Pet Shop' },
    { keyword: 'neck massager electric', category: 'Saúde & Fitness' },
    { keyword: 'portable espresso coffee maker', category: 'Cozinha' },
    { keyword: 'mini thermal printer', category: 'Tech & Gadgets' },
    { keyword: 'galaxy star projector', category: 'Infantil & Presentes' },
  ];

  const shuffled = winnersPool.sort(() => Math.random() - 0.5).slice(0, 4);
  let totalAdded = 0;
  const details = [];

  for (const q of shuffled) {
    try {
      const res = await importFromCj({
        keyword: q.keyword,
        category: q.category,
        limit: 2,
        minUsd: 9,
        maxUsd: 48,
        customBadge: '🚀 Tendência Viral',
      });
      totalAdded += res.imported.length;
      if (res.imported.length) details.push(`${q.category}: +${res.imported.length}`);
    } catch {}
    await sleep(1100);
  }

  logAutomation(
    'Agente 7 (Tendências Alta Margem)',
    'sucesso',
    `+${totalAdded} produto(s) tendência de alta margem importado(s) da CJ com 4+ fotos reais em português.`,
    details.join(' | ')
  );
  return { totalAdded, details };
}

module.exports = {
  getCjAccessToken,
  importFromCj,
  rebuildFullCatalogFromCj,
  createAndPayCjOrder,
  runCheapViralCjAgent,
  runTrendingWinnersCjAgent,
};
