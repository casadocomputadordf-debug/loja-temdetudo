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
      gallery_json, specs_json, whats_in_box,
      cost_price, price, compare_at_price, supplier_name, supplier_url,
      badge, rating, reviews_count, active, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'cj_real')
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
    // Exige fotos reais (prioriza anúncios com 4+ fotos reais!)
    if (images.length < 2) continue;

    const rawUsd = parseFloat(String(d.sellPrice || item.sellPrice || '10').split('-')[0]) || 10;
    const costBrl = Number((rawUsd * usdToBrl).toFixed(2));
    const salePrice = roundPrice(costBrl * margin);
    const compareAt = roundPrice(salePrice * 1.45);
    const title = (d.productNameEn || item.nameEn || 'Produto CJ').trim().slice(0, 95);
    const slug = `${slugify(title)}-${String(pid).slice(-5).toLowerCase()}`;
    const supplierUrl = `https://app.cjdropshipping.com/product-detail.html?id=${pid}`;

    const specs = {
      'Código / SKU Fornecedor': d.productSku || pid,
      'Fornecedor Oficial': 'CJ Dropshipping',
      'Peso Aproximado': d.productWeight ? `${d.productWeight} g` : 'Conforme fabricante',
      'Material': d.materialNameEn || 'Padrão fabricante',
      'Embalagem': d.packingNameEn || 'Embalagem original protegida',
      'Custo Base (USD)': `$ ${rawUsd.toFixed(2)}`,
    };

    const shortDesc = `Produto real importado direto da CJ Dropshipping (${images.length} fotos reais disponíveis) com envio rastreado para todo o Brasil.`;
    const descHtml = d.description
      ? String(d.description).replace(/<script[\s\S]*?<\/script>/gi, '').slice(0, 4000)
      : `<p>${shortDesc}</p>`;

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

module.exports = {
  getCjAccessToken,
  importFromCj,
};
