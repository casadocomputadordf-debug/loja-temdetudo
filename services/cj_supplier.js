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
      gallery_json, specs_json, whats_in_box, cj_vid, variants_json,
      cost_price, price, compare_at_price, supplier_name, supplier_url,
      badge, rating, reviews_count, active, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'cj_real')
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

    const costCjBrl = Number((rawUsd * usdToBrl).toFixed(2));
    const rawTitleEn = (d.productNameEn || item.nameEn || 'Produto CJ').trim();
    const enriched = await translateAndEnrichProduct(
      rawTitleEn,
      d.materialNameEn,
      d.productWeight,
      images.length,
      settings.gemini_api_key
    );

    // REGRA OBRIGATÓRIA: valida preço competitivo e melhor fornecedor ANTES de cadastrar!
    const preCheck = await preValidateMarketAndSupplier(
      enriched.title,
      costCjBrl,
      d.productWeight,
      settings.gemini_api_key
    );
    if (!preCheck.approved) continue;

    const costBrl = preCheck.cost_brl;
    const salePrice = preCheck.sale_price;
    const compareAt = roundPrice(salePrice * 1.4);

    const slug = `${slugify(enriched.title)}-${String(pid).slice(-5).toLowerCase()}`;
    const qEnc = encodeURIComponent(enriched.title.split(' ').slice(0, 5).join(' '));
    const supUrls = {
      'CJ': `https://app.cjdropshipping.com/product-detail.html?id=${pid}`,
      'Shopee BR': `https://shopee.com.br/search?keyword=${qEnc}&sortBy=price`,
      'Amazon BR': `https://www.amazon.com.br/s?k=${qEnc}&s=price-asc-rank`,
      'AliExpress': `https://pt.aliexpress.com/wholesale?SearchText=${qEnc}&SortType=price_asc`,
    };
    const finalSupplierName =
      preCheck.best_supplier === 'CJ' ? 'CJ Dropshipping (Real)' : `🏆 Melhor Fonte: ${preCheck.best_supplier}`;
    const supplierUrl = supUrls[preCheck.best_supplier] || supUrls['CJ'];

    const specs = {
      'Código / SKU Fornecedor': d.productSku || pid,
      'Fornecedor Oficial': 'CJ Dropshipping',
      'Peso Real': d.productWeight ? `${d.productWeight} g` : 'Conforme fabricante',
      'Material': enriched.material,
      'Embalagem': 'Embalagem reforçada para envio seguro',
      'Fotos Reais Disponíveis': `${images.length} ângulos`,
    };

    // Extrai variantes reais (Cor/Modelo) com foto exata + VID exato para nunca enviar cor errada!
    const rawVariants = Array.isArray(d.variants) ? d.variants.slice(0, 10) : [];
    const variants = rawVariants
      .filter((v) => v && v.vid)
      .map((v, i) => ({
        vid: String(v.vid),
        name: String(v.variantKey || v.variantNameEn || `Opção ${i + 1}`).slice(0, 40),
        image: typeof v.variantImage === 'string' && v.variantImage.startsWith('http') ? v.variantImage : images[0],
      }));

    // Garante que a 1ª foto de capa corresponda EXATAMENTE à 1ª variante padrão (zero divergência de cor!)
    const primaryVariant = variants[0] || { vid: '', name: 'Padrão', image: images[0] };
    const coverImage = primaryVariant.image || images[0];
    if (coverImage && !images.includes(coverImage)) {
      images.unshift(coverImage);
    } else if (coverImage) {
      images = [coverImage, ...images.filter((u) => u !== coverImage)];
    }

    const cjVid = primaryVariant.vid;

    insertProd.run(
      slug,
      enriched.title,
      category,
      enriched.short_description,
      enriched.description_html,
      coverImage,
      JSON.stringify(images),
      JSON.stringify(specs),
      enriched.whats_in_box,
      cjVid,
      JSON.stringify(variants),
      costBrl,
      salePrice,
      compareAt,
      finalSupplierName,
      supplierUrl,
      preCheck.best_supplier === 'CJ' ? (customBadge || `${images.length} Fotos Reais`) : '💎 Melhor Preço BR',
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

async function googleTranslateEnToPt(text) {
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=${encodeURIComponent(String(text || '').slice(0, 300))}`;
    const r = await fetch(url);
    if (!r.ok) return text;
    const d = await r.json();
    const out = (d?.[0] || []).map((x) => x[0]).join('').trim();
    return out || text;
  } catch {
    return text;
  }
}

// REGRA OBRIGATÓRIA PRÉ-CADASTRO: verifica viabilidade, preço competitivo no Brasil e melhor fornecedor ANTES de cadastrar!
async function preValidateMarketAndSupplier(titlePt, costCjBrl, weightG, geminiKey) {
  // Trava de segurança matemática para itens volumosos/pesados vindos da China
  const weightNum = parseFloat(String(weightG || '0').split('-')[0]) || 0;
  if (weightNum > 1200 && costCjBrl > 80) {
    return { approved: false, reason: 'Item pesado/volumoso com custo alto para importação' };
  }

  if (geminiKey) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const prompt = `Antes de cadastrar este produto na loja online brasileira, faça análise rigorosa de mercado (Mercado Livre, Shopee BR, Amazon BR):
Produto: "${titlePt}"
Custo na CJ Dropshipping: R$ ${costCjBrl.toFixed(2)}
Peso: ${weightG || 'N/A'} g

Responda APENAS JSON válido:
{
  "approved": true | false,
  "best_supplier": "CJ" | "Shopee BR" | "Amazon BR" | "AliExpress",
  "best_cost_brl": 25.0,
  "competitive_price_brl": 54.9,
  "reason": "curta"
}
Regra: aprove APENAS se o produto tiver apelo de venda real no Brasil e competitive_price_brl for competitivo no mercado mantendo lucro >= 35% sobre best_cost_brl.`;
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      });
      if (r.ok) {
        const d = await r.json();
        const txt = d?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const m = txt.match(/\{[\s\S]*\}/);
        if (m) {
          const v = JSON.parse(m[0]);
          if (v.approved === false) return { approved: false, reason: v.reason || 'Fora de mercado' };
          const bestCost = Number(v.best_cost_brl) > 4 ? Number(v.best_cost_brl) : costCjBrl;
          const compPrice = roundPrice(Number(v.competitive_price_brl) || competitivePriceFromCost(bestCost));
          if (compPrice < bestCost * 1.35) return { approved: false, reason: 'Margem insuficiente no preço de mercado' };
          return {
            approved: true,
            best_supplier: v.best_supplier || 'CJ',
            cost_brl: Number(bestCost.toFixed(2)),
            sale_price: compPrice,
          };
        }
      }
    } catch {}
  }

  // Fallback seguro caso Gemini esteja em cooldown: só aprova itens leves e acessíveis (custo <= R$ 85)
  if (costCjBrl > 85) {
    return { approved: false, reason: 'Custo acima do teto automático sem validação de mercado' };
  }
  return {
    approved: true,
    best_supplier: 'CJ',
    cost_brl: costCjBrl,
    sale_price: competitivePriceFromCost(costCjBrl),
  };
}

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

  // Sempre traduz para português imediatamente via Google Tradutor (rápido e sem limite Gemini!)
  const ptTitleFast = (await googleTranslateEnToPt(fallbackTitle)).slice(0, 92);

  if (!geminiKey) {
    return {
      title: ptTitleFast,
      short_description: `${ptTitleFast} — Produto real com ${photosCount} fotos de vários ângulos e envio rastreado.`,
      description_html: `<p><strong>${ptTitleFast}</strong></p><p>Confira todas as <strong>${photosCount} fotos reais</strong> acima para ver detalhes e ângulos exatos do produto enviado.</p><ul><li>Material: ${cleanMat}</li><li>Peso: ${weightG ? `${weightG} g` : 'Padrão fabricante'}</li><li>Envio com rastreio e garantia de 90 dias</li></ul>`,
      material: cleanMat,
      whats_in_box: `1x ${ptTitleFast}\n1x Embalagem reforçada para envio seguro`,
    };
  }

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const prompt = `Você é um redator profissional de e-commerce no Brasil. Com base neste produto REAL da CJ Dropshipping:
Título: "${ptTitleFast}"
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
      const title = String(parsed.title || ptTitleFast).slice(0, 90);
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
    // fallback abaixo já usa o título traduzido pelo Google Tradutor!
  }

  return {
    title: ptTitleFast,
    short_description: `${ptTitleFast} — Produto real com ${photosCount} fotos de vários ângulos e envio rastreado.`,
    description_html: `<p><strong>${ptTitleFast}</strong></p><p>Confira todas as <strong>${photosCount} fotos reais</strong> acima.</p><ul><li>Material: ${cleanMat}</li><li>Garantia de 90 dias + Rastreio</li></ul>`,
    material: cleanMat,
    whats_in_box: `1x ${ptTitleFast}\n1x Embalagem reforçada`,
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

// Gera novas buscas de tendências virais automaticamente usando Gemini (nunca fica preso em lista fixa!)
async function discoverDynamicKeywords(mode, geminiKey) {
  const fallbackCheap = [
    { keyword: 'led night light sensor', category: 'Casa & Decoração' },
    { keyword: 'kitchen vegetable cutter', category: 'Cozinha' },
    { keyword: 'pet hair remover roller', category: 'Pet Shop' },
    { keyword: 'facial massage roller', category: 'Beleza & Cuidados' },
  ];
  const fallbackWinners = [
    { keyword: 'robot vacuum cleaner', category: 'Casa & Decoração' },
    { keyword: 'tire inflator portable air compressor', category: 'Automotivo' },
    { keyword: 'electric spin scrubber', category: 'Casa & Decoração' },
    { keyword: 'smart pet feeder automatic', category: 'Pet Shop' },
  ];

  if (!geminiKey) return mode === 'cheap' ? fallbackCheap : fallbackWinners;

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const prompt = mode === 'cheap'
      ? `Sugira 4 buscas curtas em INGLÊS (2-4 palavras) de produtos BARATOS e VIRAIS no TikTok/Shopee/Mercado Livre (custo baixo, compra por impulso) para buscar na CJ Dropshipping hoje. Responda APENAS JSON: [{"keyword":"...","category":"Tech & Gadgets | Casa & Decoração | Cozinha | Beleza & Cuidados | Saúde & Fitness | Automotivo | Pet Shop | Moda & Acessórios | Infantil & Presentes"}]`
      : `Sugira 4 buscas curtas em INGLÊS (2-4 palavras) de produtos TENDÊNCIA diferenciados de alto valor percebido no Brasil (menos saturados, boa margem) para buscar na CJ Dropshipping hoje. Responda APENAS JSON: [{"keyword":"...","category":"Tech & Gadgets | Casa & Decoração | Cozinha | Beleza & Cuidados | Saúde & Fitness | Automotivo | Pet Shop | Moda & Acessórios | Infantil & Presentes"}]`;
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    });
    const d = await r.json();
    const txt = d?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const m = txt.match(/\[[\s\S]*\]/);
    if (m) {
      const arr = JSON.parse(m[0]);
      if (Array.isArray(arr) && arr.length > 0) return arr.slice(0, 4);
    }
  } catch {}

  return mode === 'cheap' ? fallbackCheap : fallbackWinners;
}

// AGENTE 6: Caçador Autônomo de Achadinhos Virais Baratos (Gemini descobre tendências + CJ importa 4+ fotos reais)
async function runCheapViralCjAgent() {
  await getCjAccessToken();
  const settings = getSettings();
  const dynamicQueries = await discoverDynamicKeywords('cheap', settings.gemini_api_key);
  let totalAdded = 0;
  const details = [];

  for (const q of dynamicQueries) {
    try {
      const res = await importFromCj({
        keyword: q.keyword,
        category: q.category || 'Utilidades',
        limit: 2,
        minUsd: 1,
        maxUsd: 8.5,
        customBadge: '🔥 Achadinho Viral',
      });
      totalAdded += res.imported.length;
      if (res.imported.length) details.push(`${q.category}: +${res.imported.length}`);
    } catch {}
    await sleep(1100);
  }

  logAutomation(
    'Agente 6 (Achadinhos Autônomo)',
    'sucesso',
    `+${totalAdded} achadinho(s) barato(s) descoberto(s) pela IA e importado(s) da CJ com preço competitivo.`,
    details.join(' | ')
  );
  return { totalAdded, details };
}

// AGENTE 7: Caçador Autônomo de Tendências & Novidades (Gemini descobre tendências + CJ importa 4+ fotos reais)
async function runTrendingWinnersCjAgent() {
  await getCjAccessToken();
  const settings = getSettings();
  const dynamicQueries = await discoverDynamicKeywords('winners', settings.gemini_api_key);
  let totalAdded = 0;
  const details = [];

  for (const q of dynamicQueries) {
    try {
      const res = await importFromCj({
        keyword: q.keyword,
        category: q.category || 'Tech & Gadgets',
        limit: 2,
        minUsd: 8.5,
        maxUsd: 35,
        customBadge: '🚀 Tendência Viral',
      });
      totalAdded += res.imported.length;
      if (res.imported.length) details.push(`${q.category}: +${res.imported.length}`);
    } catch {}
    await sleep(1100);
  }

  logAutomation(
    'Agente 7 (Tendências Autônomo)',
    'sucesso',
    `+${totalAdded} novidade(s) tendência descoberta(s) pela IA e importada(s) da CJ com preço competitivo.`,
    details.join(' | ')
  );
  return { totalAdded, details };
}

// AGENTE 8 v2: Arbitrador Inteligente de Fornecedores & Preço de Mercado (CJ vs Amazon BR / Shopee / Mercado Livre)
// Em vez de cancelar produtos onde a CJ é cara, detecta quando comprar no Brasil (Amazon/Shopee) é mais barato,
// ajusta custo, preço competitivo e vincula o link direto da fonte mais barata!
async function runCompetitivePricingSyncAgent() {
  const settings = getSettings();
  const geminiKey = (settings.gemini_api_key || process.env.GEMINI_API_KEY || '').trim();
  const products = db.prepare('SELECT * FROM products WHERE active = 1 ORDER BY id DESC LIMIT 120').all();

  let switchedToBr = 0;
  let repriced = 0;

  if (geminiKey && products.length > 0) {
    // Processa em lotes de 20 produtos por chamada Gemini (rápido e econômico)
    const batchSize = 20;
    const updBr = db.prepare(
      'UPDATE products SET cost_price = ?, price = ?, compare_at_price = ?, supplier_name = ?, supplier_url = ?, badge = ? WHERE id = ?'
    );
    const updPrice = db.prepare('UPDATE products SET price = ?, compare_at_price = ? WHERE id = ?');

    for (let i = 0; i < products.length; i += batchSize) {
      const chunk = products.slice(i, i + batchSize);
      const listStr = chunk
        .map((p) => `ID:${p.id} | ${p.title} | Custo_CJ: R$${Number(p.cost_price).toFixed(2)} | Venda_Atual: R$${Number(p.price).toFixed(2)}`)
        .join('\n');

      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`;
        const prompt = `Você é um especialista em precificação e arbitragem de e-commerce no Brasil comparando TODAS as principais fontes: Amazon BR, Shopee BR, AliExpress, Mercado Livre e CJ Dropshipping.
Analise os produtos abaixo. Para cada um, escolha o MELHOR fornecedor (mais barato e confiável) entre "Shopee BR", "Amazon BR", "AliExpress", "Mercado Livre" ou "CJ", estime o menor custo real de compra ("best_cost") e defina um "competitive_price" lucrativo e competitivo no Brasil (pelo menos 1.55x o best_cost).

Produtos:
${listStr}

Responda APENAS um array JSON válido:
[{"id": 123, "best_supplier": "Shopee BR" | "Amazon BR" | "AliExpress" | "Mercado Livre" | "CJ", "best_cost": 22.0, "competitive_price": 45.9}]`;

        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        });
        const data = await resp.json();
        const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const m = txt.match(/\[[\s\S]*\]/);
        if (m) {
          const results = JSON.parse(m[0]);
          const byId = Object.fromEntries(chunk.map((p) => [p.id, p]));
          for (const item of results) {
            const orig = byId[Number(item.id)];
            if (!orig) continue;
            const compPrice = roundPrice(Number(item.competitive_price) || orig.price);
            const bestSup = String(item.best_supplier || 'CJ');
            const bestCost = Number(item.best_cost);

            if (bestSup !== 'CJ' && bestCost > 5 && bestCost < orig.cost_price * 0.9) {
              const newCost = Number(bestCost.toFixed(2));
              const finalPrice = Math.max(roundPrice(newCost * 1.6), compPrice);
              const q = encodeURIComponent(orig.title.split(' ').slice(0, 5).join(' '));
              const supUrls = {
                'Amazon BR': `https://www.amazon.com.br/s?k=${q}&s=price-asc-rank`,
                'Shopee BR': `https://shopee.com.br/search?keyword=${q}&sortBy=price`,
                'AliExpress': `https://pt.aliexpress.com/wholesale?SearchText=${q}&SortType=price_asc`,
                'Mercado Livre': `https://lista.mercadolivre.com.br/${q.replace(/%20/g, '-')}_OrderId_PRICE`,
              };
              updBr.run(
                newCost,
                finalPrice,
                roundPrice(finalPrice * 1.4),
                `🏆 Melhor Fonte: ${bestSup}`,
                supUrls[bestSup] || supUrls['Shopee BR'],
                '💎 Melhor Preço',
                orig.id
              );
              switchedToBr++;
              repriced++;
            } else if (compPrice > orig.cost_price * 1.35 && Math.abs(compPrice - orig.price) > 2) {
              updPrice.run(compPrice, roundPrice(compPrice * 1.4), orig.id);
              repriced++;
            }
          }
        }
      } catch {}
    }
  } else {
    // Fallback sem Gemini
    const upd = db.prepare('UPDATE products SET price = ?, compare_at_price = ? WHERE id = ?');
    for (const p of products) {
      const target = competitivePriceFromCost(Number(p.cost_price) || 20);
      if (Math.abs(p.price - target) > 0.5) {
        upd.run(target, roundPrice(target * 1.4), p.id);
        repriced++;
      }
    }
  }

  logAutomation(
    'Agente 8 (Arbitragem Mercado)',
    'sucesso',
    `${products.length} produto(s) auditado(s): ${switchedToBr} migrado(s) para compra mais barata no Brasil (Amazon/Shopee) e ${repriced} preço(s) otimizado(s) para competir no mercado!`
  );
  return { audited: products.length, switchedToBr, repriced };
}

// Estado global do Agente Turbo em Massa (roda em segundo plano sem travar HTTP)
let massJobState = {
  running: false,
  target: 0,
  added: 0,
  currentCategory: '',
  startedAt: null,
};

function getMassJobStatus() {
  const currentTotal = db.prepare('SELECT COUNT(*) as c FROM products WHERE active = 1').get().c;
  return { ...massJobState, currentTotal };
}

function stopMassCatalogExpansion() {
  massJobState.running = false;
}

async function startMassCatalogExpansion(targetTotal = 500) {
  if (massJobState.running) {
    return { alreadyRunning: true, status: getMassJobStatus() };
  }
  await getCjAccessToken();

  massJobState = {
    running: true,
    target: Number(targetTotal) || 500,
    added: 0,
    currentCategory: 'Iniciando...',
    startedAt: new Date().toISOString(),
  };

  logAutomation('Agente Turbo (Escala 500)', 'sucesso', `Importação em massa iniciada em segundo plano (meta: ${massJobState.target} produtos reais).`);

  // Pool gigante de 55 nichos/buscas variadas (baratinhos + intermediários + high-ticket em 10 categorias)
  const megaPool = [
    // Achadinhos baratos ($1 - $8)
    { keyword: 'kitchen gadget', category: 'Cozinha', minUsd: 1, maxUsd: 9, badge: '🔥 Achadinho' },
    { keyword: 'garlic press', category: 'Cozinha', minUsd: 1, maxUsd: 9, badge: '🔥 Baratinho' },
    { keyword: 'silicone mold kitchen', category: 'Cozinha', minUsd: 1, maxUsd: 9, badge: '🔥 Achadinho' },
    { keyword: 'coffee frother electric', category: 'Cozinha', minUsd: 1, maxUsd: 12, badge: '⚡ Viral' },
    { keyword: 'led strip light', category: 'Casa & Decoração', minUsd: 2, maxUsd: 15, badge: '🔥 Achadinho' },
    { keyword: 'night light sensor', category: 'Casa & Decoração', minUsd: 1, maxUsd: 10, badge: '🔥 Baratinho' },
    { keyword: 'storage organizer box', category: 'Casa & Decoração', minUsd: 2, maxUsd: 15, badge: '🏠 Organização' },
    { keyword: 'cleaning brush electric', category: 'Casa & Decoração', minUsd: 4, maxUsd: 25, badge: '⚡ Viral' },
    { keyword: 'pet toy interactive', category: 'Pet Shop', minUsd: 1, maxUsd: 12, badge: '🐾 Pet Viral' },
    { keyword: 'cat grooming brush', category: 'Pet Shop', minUsd: 1, maxUsd: 10, badge: '🐾 Achadinho' },
    { keyword: 'dog leash harness', category: 'Pet Shop', minUsd: 2, maxUsd: 15, badge: '🐾 Pet Shop' },
    { keyword: 'pet water fountain', category: 'Pet Shop', minUsd: 5, maxUsd: 35, badge: '🐾 Top Pet' },
    { keyword: 'phone stand holder', category: 'Tech & Gadgets', minUsd: 1, maxUsd: 10, badge: '🔥 Baratinho' },
    { keyword: 'usb hub adapter', category: 'Tech & Gadgets', minUsd: 2, maxUsd: 15, badge: '💻 Tech' },
    { keyword: 'wireless charger pad', category: 'Tech & Gadgets', minUsd: 3, maxUsd: 20, badge: '⚡ Tech' },
    { keyword: 'bluetooth earbuds', category: 'Tech & Gadgets', minUsd: 4, maxUsd: 28, badge: '🎧 Top Vendas' },
    { keyword: 'smart watch fitness', category: 'Tech & Gadgets', minUsd: 6, maxUsd: 45, badge: '⌚ Destaque' },
    { keyword: 'mini projector', category: 'Tech & Gadgets', minUsd: 15, maxUsd: 70, badge: '🎬 Premium' },
    { keyword: 'wifi security camera', category: 'Tech & Gadgets', minUsd: 6, maxUsd: 40, badge: '📹 Top Brasil' },
    { keyword: 'makeup organizer', category: 'Beleza & Cuidados', minUsd: 2, maxUsd: 15, badge: '💄 Beleza' },
    { keyword: 'facial cleansing brush', category: 'Beleza & Cuidados', minUsd: 2, maxUsd: 14, badge: '✨ Skincare' },
    { keyword: 'hair styling brush', category: 'Beleza & Cuidados', minUsd: 5, maxUsd: 35, badge: '💇‍♀️ Top Beleza' },
    { keyword: 'nail lamp uv led', category: 'Beleza & Cuidados', minUsd: 3, maxUsd: 22, badge: '💅 Viral' },
    { keyword: 'hair trimmer men', category: 'Beleza & Cuidados', minUsd: 4, maxUsd: 25, badge: '💈 Masculino' },
    { keyword: 'car phone mount', category: 'Automotivo', minUsd: 1, maxUsd: 12, badge: '🚗 Auto' },
    { keyword: 'car vacuum cleaner', category: 'Automotivo', minUsd: 5, maxUsd: 30, badge: '🚗 Top Carro' },
    { keyword: 'car organizer seat', category: 'Automotivo', minUsd: 2, maxUsd: 16, badge: '🚗 Prático' },
    { keyword: 'tire inflator portable', category: 'Automotivo', minUsd: 10, maxUsd: 45, badge: '🚗 Premium' },
    { keyword: 'car led ambient light', category: 'Automotivo', minUsd: 2, maxUsd: 18, badge: '🚗 Viral' },
    { keyword: 'resistance band workout', category: 'Saúde & Fitness', minUsd: 1, maxUsd: 12, badge: '💪 Fitness' },
    { keyword: 'massage gun mini', category: 'Saúde & Fitness', minUsd: 8, maxUsd: 40, badge: '💪 Top Fitness' },
    { keyword: 'posture corrector back', category: 'Saúde & Fitness', minUsd: 2, maxUsd: 15, badge: '🩺 Saúde' },
    { keyword: 'water bottle sports', category: 'Saúde & Fitness', minUsd: 2, maxUsd: 16, badge: '💧 Fitness' },
    { keyword: 'rfid slim wallet', category: 'Moda & Acessórios', minUsd: 2, maxUsd: 14, badge: '👛 Moda' },
    { keyword: 'sunglasses polarized', category: 'Moda & Acessórios', minUsd: 2, maxUsd: 15, badge: '🕶️ Verão' },
    { keyword: 'laptop backpack usb', category: 'Moda & Acessórios', minUsd: 6, maxUsd: 35, badge: '🎒 Viagem' },
    { keyword: 'crossbody bag waterproof', category: 'Moda & Acessórios', minUsd: 3, maxUsd: 20, badge: '👜 Tendência' },
    { keyword: 'drawing tablet kids', category: 'Infantil & Presentes', minUsd: 2, maxUsd: 14, badge: '🎨 Infantil' },
    { keyword: 'galaxy projector lamp', category: 'Infantil & Presentes', minUsd: 5, maxUsd: 30, badge: '🎁 Presente' },
    { keyword: 'educational toy montessori', category: 'Infantil & Presentes', minUsd: 2, maxUsd: 18, badge: '🧸 Kids' },
    { keyword: 'mini screwdriver set', category: 'Ferramentas & Casa', minUsd: 2, maxUsd: 18, badge: '🔧 Ferramentas' },
    { keyword: 'led flashlight rechargeable', category: 'Ferramentas & Casa', minUsd: 2, maxUsd: 16, badge: '🔦 Utilitário' },
    { keyword: 'portable blender usb', category: 'Cozinha', minUsd: 5, maxUsd: 25, badge: '🥤 Viral' },
    { keyword: 'flame aroma diffuser', category: 'Casa & Decoração', minUsd: 5, maxUsd: 30, badge: '🔥 Destaque' },
    { keyword: 'desk lamp led usb', category: 'Escritório & Setup', minUsd: 3, maxUsd: 25, badge: '🖥️ Setup' },
    { keyword: 'laptop stand aluminum', category: 'Escritório & Setup', minUsd: 4, maxUsd: 25, badge: '💻 Home Office' },
    { keyword: 'gaming mouse rgb', category: 'Tech & Gadgets', minUsd: 3, maxUsd: 22, badge: '🎮 Gamer' },
    { keyword: 'bluetooth speaker portable', category: 'Tech & Gadgets', minUsd: 5, maxUsd: 35, badge: '🔊 Som' },
  ];

  // Executa em segundo plano sem bloquear a resposta HTTP
  (async () => {
    try {
      const settings = getSettings();
      let round = 0;
      while (massJobState.running) {
        const currentTotal = db.prepare('SELECT COUNT(*) as c FROM products WHERE active = 1').get().c;
        if (currentTotal >= massJobState.target) break;

        // Alterna entre pool curado e novas keywords dinâmicas do Gemini
        let batch = megaPool;
        if (round > 0 && settings.gemini_api_key) {
          const dynCheap = await discoverDynamicKeywords('cheap', settings.gemini_api_key);
          const dynWin = await discoverDynamicKeywords('winners', settings.gemini_api_key);
          batch = [
            ...dynCheap.map((x) => ({ ...x, minUsd: 1, maxUsd: 10, badge: '🔥 Achadinho' })),
            ...dynWin.map((x) => ({ ...x, minUsd: 10, maxUsd: 55, badge: '🚀 Tendência' })),
          ];
        }

        for (const q of batch) {
          if (!massJobState.running) break;
          const totalNow = db.prepare('SELECT COUNT(*) as c FROM products WHERE active = 1').get().c;
          if (totalNow >= massJobState.target) break;

          massJobState.currentCategory = `${q.category} (${q.keyword})`;
          try {
            const res = await importFromCj({
              keyword: q.keyword,
              category: q.category,
              limit: 6,
              minUsd: q.minUsd || 1,
              maxUsd: q.maxUsd || 60,
              customBadge: q.badge || null,
            });
            massJobState.added += res.imported.length;
          } catch {}
          await sleep(1100);
        }
        round++;
        if (round >= 12) break;
      }
      logAutomation(
        'Agente Turbo (Escala 500)',
        'sucesso',
        `Escala em massa concluída! +${massJobState.added} novos produtos reais adicionados (total ativo: ${db.prepare('SELECT COUNT(*) as c FROM products WHERE active = 1').get().c}).`
      );
    } catch (err) {
      logAutomation('Agente Turbo (Escala 500)', 'aviso', `Escala interrompida: ${err.message}`);
    } finally {
      massJobState.running = false;
      massJobState.currentCategory = 'Concluído';
    }
  })();

  return { started: true, status: getMassJobStatus() };
}

module.exports = {
  getCjAccessToken,
  importFromCj,
  rebuildFullCatalogFromCj,
  createAndPayCjOrder,
  runCheapViralCjAgent,
  runTrendingWinnersCjAgent,
  runCompetitivePricingSyncAgent,
  startMassCatalogExpansion,
  stopMassCatalogExpansion,
  getMassJobStatus,
};
