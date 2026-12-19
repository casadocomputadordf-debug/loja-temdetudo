const { db, getSettings, updateSettings, logAutomation } = require('../db');
const { guardProductBeforeSave } = require('./market_guard');
const { evaluateRealMarketPricing, identifyProductByImage } = require('./live_market_price');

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
  searchPt = '',
  category = 'Pet Shop',
  limit = 4,
  page = 1,
  minUsd = 0,
  maxUsd = 999,
  customBadge = null,
}) {
  const token = await getCjAccessToken();
  const settings = getSettings();
  const usdToBrl = Number(settings.usd_brl_rate || 5.8);
  const margin = Number(settings.default_margin || 2.9);

  const listUrl = `${CJ_BASE}/product/listV2?page=${Math.max(1, Number(page) || 1)}&size=${Math.min(40, Math.max(12, limit * 3))}&keyWord=${encodeURIComponent(keyword)}`;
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
  const checkExistingPid = db.prepare('SELECT 1 FROM products WHERE supplier_url LIKE ? OR slug LIKE ? LIMIT 1');
  const checkExistingTitle = db.prepare('SELECT 1 FROM products WHERE LOWER(title) = LOWER(?) LIMIT 1');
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

    // Pula produtos já cadastrados antes de consultar detalhes na CJ (muito mais rápido!)
    const pidTail = String(pid).slice(-5).toLowerCase();
    if (checkExistingPid.get(`%${pid}%`, `%-${pidTail}`)) continue;

    // Respeita rate limit da CJ (1 QPS) com margem segura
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
      settings.gemini_api_key,
      category
    );
    // Trava anti-inglês: nunca publica produto com título cru em inglês na vitrine!
    if (!enriched || !enriched.title || looksEnglish(enriched.title)) continue;

    // Se há busca PT-BR do nicho (ex: "cafeteira espresso portatil"), exige que o produto da CJ realmente seja desse nicho (evita copo elétrico ou lavadora facial entrarem como cafeteira!)
    if (searchPt) {
      const normTitle = enriched.title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const nicheCoreWords = searchPt
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 4);
      const hasMatch = nicheCoreWords.some((w) => normTitle.includes(w.slice(0, Math.min(w.length, 6))));
      if (!hasMatch) continue;
    }

    // Na dúvida ou para itens de maior valor (>= R$ 60), analisa a FOTO REAL (estilo Google Lens via Gemini Vision) para confirmar o nome exato antes de precificar!
    if (settings.gemini_api_key && images[0] && (costCjBrl >= 60 || enriched.title.length > 52)) {
      const visualName = await identifyProductByImage(images[0], rawTitleEn, settings.gemini_api_key);
      if (visualName && !looksEnglish(visualName)) {
        enriched.title = visualName;
      }
    }

    // REGRA OBRIGATÓRIA ABSOLUTA: consulta o preço REAL do mesmo modelo no varejo brasileiro (Mercado Livre / Amazon / Shopee via Buscapé) ANTES de cadastrar!
    // ZERO EXCEÇÕES: se não houver prova de preço competitivo no Brasil (ou se o fornecedor for caro demais), BLOQUEIA!
    const liveCheck = await evaluateRealMarketPricing({
      title: enriched.title,
      costBrl: costCjBrl,
      minMarginPct: 25,
      fallbackQueryPt: searchPt,
    });
    if (!liveCheck.approved) {
      continue;
    }

    // REGRA OBRIGATÓRIA CAMADA 1: limpeza de título/categoria e tetos de segurança
    const layer1 = guardProductBeforeSave({
      title: enriched.title,
      category,
      cost_price: costCjBrl,
      price: liveCheck.approved ? liveCheck.price : 0,
      photosCount: images.length,
      supplier_name: 'CJ Dropshipping (Real)',
      supplier_url: `https://app.cjdropshipping.com/product-detail.html?id=${pid}`,
      weightG: d.productWeight,
    });
    if (!layer1.approved) continue;

    // Usa sempre o título limpo PT-BR (sem palavras repetidas nem inglês) e bloqueia títulos duplicados!
    const cleanFinalTitle = layer1.title || enriched.title;
    if (!cleanFinalTitle || checkExistingTitle.get(cleanFinalTitle)) continue;
    enriched.title = cleanFinalTitle;
    enriched.short_description = `${cleanFinalTitle} — praticidade real no seu dia a dia com acabamento caprichado, entrega rastreada e garantia de 90 dias.`;
    enriched.description_html = `<p><strong>${cleanFinalTitle}</strong></p><p>Criado para facilitar a sua rotina de <strong>${layer1.category || category}</strong> com praticidade, estilo e eficiência desde o primeiro uso.</p><ul><li>✨ Acabamento selecionado e fácil de usar no dia a dia</li><li>📦 Conferido em embalagem reforçada antes do envio</li><li>🚚 Código de rastreio completo + garantia de 90 dias</li></ul>`;
    enriched.whats_in_box = `1x ${cleanFinalTitle}\n1x Embalagem reforçada para envio seguro`;

    let costBrl = costCjBrl;
    let salePrice = liveCheck.approved ? Math.min(liveCheck.price, layer1.price) : layer1.price;
    let compareAt = liveCheck.approved ? liveCheck.compare_at_price : layer1.compare_at_price;
    let finalSupplierName = 'CJ Dropshipping (Real)';
    let supplierUrl = `https://app.cjdropshipping.com/product-detail.html?id=${pid}`;
    let finalBadge = salePrice >= 150 ? '👑 Linha Premium' : salePrice > 50 ? '⭐ Intermediário' : (liveCheck.approved ? '🔥 Achadinho BR' : (layer1.badge || customBadge || '🔥 Achadinho'));

    // Trava final: garante margem real mínima de 24% sobre o custo REAL do fornecedor (sem inventar custo falso!)
    if (salePrice <= 0 || ((salePrice - costBrl) / salePrice) * 100 < 24) continue;

    const slug = `${slugify(enriched.title)}-${String(pid).slice(-5).toLowerCase()}`;

    const specs = {
      'Material': enriched.material,
      'Peso Aproximado': d.productWeight ? `${d.productWeight} g` : 'Leve e prático',
      'Garantia': '90 dias contra defeitos de fabricação',
      'Envio': 'Embalagem reforçada com código de rastreio',
    };

    // Extrai variantes reais (Cor/Modelo/Tamanho) com foto exata + VID exato (tradução instantânea na vitrine)
    const rawVariants = Array.isArray(d.variants) ? d.variants.slice(0, 10) : [];
    const variants = rawVariants
      .filter((v) => v && v.vid)
      .map((v, i) => ({
        vid: String(v.vid),
        name: String(v.variantKey || v.variantNameEn || `Opção ${i + 1}`).slice(0, 45),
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
      finalBadge,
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

// APENAS palavras estritamente em inglês (nunca colocar palavras usadas em português como bluetooth, kit, pet, fitness, silicone, smart, universal, display!)
const ENGLISH_STOPWORDS = new Set([
  'with', 'for', 'and', 'the', 'from', 'without', 'piece', 'pieces', 'pack',
  'wireless', 'portable', 'rechargeable', 'waterproof', 'automatic', 'electric',
  'foldable', 'adjustable', 'multifunctional', 'professional', 'household',
  'home', 'kitchen', 'bathroom', 'shower', 'women', 'men', 'kids', 'baby', 'travel',
  'outdoor', 'indoor', 'stainless', 'steel', 'plastic', 'leather', 'cotton',
  'brush', 'cleaner', 'holder', 'stand', 'rack', 'bag', 'lamp', 'light', 'lights', 'fan',
  'earbuds', 'headphones', 'speaker', 'watch', 'charger', 'cable', 'adapter',
  'keyboard', 'camera', 'projector', 'humidifier', 'diffuser', 'blender', 'grinder',
  'trimmer', 'massager', 'vacuum', 'mop', 'sponge', 'towel', 'pillow', 'blanket',
  'glasses', 'sunglasses', 'wallet', 'backpack', 'necklace', 'bracelet', 'ring',
  'toy', 'toys', 'gift', 'workout', 'training', 'rope', 'bottle',
  'makeup', 'facial', 'hair', 'nail', 'skin', 'care', 'beauty', 'tool', 'tools',
  'high', 'quality', 'new', 'best', 'selling', 'color', 'size',
  'summer', 'handheld', 'cold', 'generation', 'ice', 'cube', 'mold',
  'maker', 'food', 'grade', 'press', 'tray', 'phone', 'case', 'seal',
  'protection', 'touch', 'screen', 'slip', 'mat', 'absorbent', 'floor', 'garlic', 'crusher',
  'onion', 'vegetables', 'organizer', 'storage', 'cover', 'battery', 'cordless',
  'weighted', 'effective', 'perfect', 'transmitter', 'player', 'pad', 'silk', 'pants',
  'panties', 'butt', 'lifting', 'handles', 'speed', 'sound', 'latency', 'long',
  'mug', 'cup', 'cups', 'stirring', 'mixing', 'coffee', 'milk', 'kettle', 'headlights',
  'motorcycle', 'spotlight', 'roof', 'ceiling', 'balcony', 'aisle', 'snowflake', 'christmas',
  'blackhead', 'pores', 'suction', 'washing', 'cleaning', 'toothbrush', 'nose', 'bracket',
  'body', 'infrared', 'cabinet', 'stair', 'fence', 'step', 'working', 'strip', 'vehicle',
]);

const PT_FUNCTION_WORDS = new Set([
  'de', 'da', 'do', 'dos', 'das', 'para', 'com', 'sem', 'em', 'na', 'no', 'nas', 'nos',
  'por', 'pelo', 'pela', 'um', 'uma', 'ao', 'à', 'às', 'aos', 'e', 'ou',
]);

function looksEnglish(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  const words = s.toLowerCase().replace(/[^a-zà-ú0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  let enHits = 0;
  let ptHits = 0;
  for (const w of words) {
    if (ENGLISH_STOPWORDS.has(w)) enHits++;
    if (PT_FUNCTION_WORDS.has(w)) ptHits++;
  }
  if (enHits >= 2 && ptHits === 0) return true;
  if (enHits >= 3 && enHits > ptHits) return true;
  if (enHits >= 2 && enHits / words.length >= 0.32) return true;
  return false;
}

function cleanPortugueseTitle(raw) {
  let s = String(raw || '').trim();
  const reps = [
    [/à prova d['’]?waterproof|waterproof/gi, 'Impermeável'],
    [/\bwireless\b/gi, 'Sem Fio'],
    [/\bportable\b/gi, 'Portátil'],
    [/\brechargeable\b/gi, 'Recarregável'],
    [/\bmultifunctional\b/gi, 'Multifuncional'],
    [/\bsaco de cintura\b|\bbolsa de cintura\b/gi, 'Pochete'],
    [/\bcrossbody\b/gi, 'Transversal'],
    [/\btelefone móvel\b|\btelemóvel\b/gi, 'Celular'],
    [/\btrela\b/gi, 'Guia'],
    [/\bpreguiçoso\b/gi, 'Articulado'],
    [/\bchopper\b/gi, 'Triturador'],
    [/\bnovo\s+/i, ''],
    [/\s+-\s+/g, ' '],
  ];
  for (const [rx, rep] of reps) s = s.replace(rx, rep);
  s = s.replace(/\b(\w+)(\s+\1\b)+/gi, '$1').replace(/\s+/g, ' ').trim();
  if (s.length > 78) {
    s = s.slice(0, 78).replace(/\s+\S*$/, '').trim();
  }
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 6500) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

async function clients5TranslateEnToPt(text) {
  const clean = String(text || '').trim().slice(0, 260);
  if (!clean) return '';
  try {
    const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=pt&q=${encodeURIComponent(clean)}`;
    const r = await fetchWithTimeout(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    });
    if (!r.ok) return '';
    const d = await r.json();
    const out = Array.isArray(d) ? (typeof d[0] === 'string' ? d[0] : Array.isArray(d[0]) ? d[0][0] : '') : '';
    const trimmed = String(out || '').trim();
    if (!trimmed || trimmed.toLowerCase() === clean.toLowerCase()) return '';
    return trimmed;
  } catch {
    return '';
  }
}

async function googleTranslateEnToPt(text) {
  const clean = String(text || '').trim().slice(0, 260);
  if (!clean) return '';
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=${encodeURIComponent(clean)}`;
    const r = await fetchWithTimeout(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    });
    if (!r.ok) return '';
    const d = await r.json();
    const out = (d?.[0] || []).map((x) => x[0]).join('').trim();
    if (!out || out.toLowerCase() === clean.toLowerCase()) return '';
    return out;
  } catch {
    return '';
  }
}

async function myMemoryTranslateEnToPt(text) {
  const clean = String(text || '').trim().slice(0, 260);
  if (!clean) return '';
  try {
    // Passar parâmetro 'de' libera 50.000 chars/dia sem compartilhar cota anônima de IP do Render
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}&langpair=en|pt-BR&de=contato@temdetudostore.com.br`;
    const r = await fetchWithTimeout(url, {
      headers: { 'User-Agent': 'TemDeTudoStore/1.0' },
    });
    if (!r.ok) return '';
    const d = await r.json();
    const out = String(d?.responseData?.translatedText || '').trim();
    if (!out || /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(out)) return '';
    if (out.toLowerCase() === clean.toLowerCase()) return '';
    return out;
  } catch {
    return '';
  }
}

async function geminiTranslateEnToPt(text, geminiKey) {
  if (!geminiKey) return '';
  const models = ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash'];
  const prompt = `Traduza e adapte este título de produto para português do Brasil comercial, natural e curto (máximo 65 caracteres, responda APENAS o título traduzido sem aspas):\n${String(text || '').slice(0, 200)}`;
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const r = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      }, 8000);
      if (!r.ok) continue;
      const d = await r.json();
      const out = String(d?.candidates?.[0]?.content?.parts?.[0]?.text || '').replace(/^["']|["']$/g, '').trim();
      if (out) return out;
    } catch {}
  }
  return '';
}

function localEcommerceTranslateEnToPt(raw, category = '') {
  let s = String(raw || '').trim();
  if (!s) return `Produto ${category || 'Destaque'}`.trim();

  // Remove códigos de modelo/SKU no início (ex: "KP-221", "M90", "2024 New") e spam SEO
  s = s
    .replace(/\b[A-Z]{1,4}-?\d{2,5}[A-Z]?\b/g, ' ')
    .replace(/\b(202[0-9]|best[- ]?selling|hot\s+sale|new\s+arrival|high[- ]?quality|ultra[- ]?long|factory\s+direct|dropshipping|wholesale|free\s+shipping|generation|effective|perfect|upgrade|upgraded)\b/gi, ' ');

  // Frases compostas primeiro (ordem importa!)
  const phrases = [
    [/\bice cube mold\b|\bice tray\b/gi, 'Forma de Gelo'],
    [/\bice maker\b/gi, 'Fazedor de Gelo'],
    [/\bgarlic press\b|\bgarlic crusher\b/gi, 'Espremedor de Alho'],
    [/\bonion chopper\b|\bvegetable cutter\b|\bvegetable chopper\b/gi, 'Triturador de Legumes'],
    [/\bcoffee frother\b|\bmilk frother\b/gi, 'Misturador de Café e Leite'],
    [/\bportable blender\b/gi, 'Liquidificador Portátil'],
    [/\bsilicone mold\b/gi, 'Forma de Silicone'],
    [/\bkitchen gadget\b/gi, 'Utensílio de Cozinha'],
    [/\bled strip light\b|\bled strip\b/gi, 'Fita de LED'],
    [/\bnight light\b/gi, 'Luminária Noturna'],
    [/\bmotion sensor\b|\bsensor\b/gi, 'com Sensor'],
    [/\bstorage organizer box\b|\bstorage organizer\b|\borganizer box\b/gi, 'Caixa Organizadora'],
    [/\bcleaning brush\b|\bspin scrubber\b/gi, 'Escova de Limpeza'],
    [/\bpet water fountain\b|\bwater fountain\b/gi, 'Bebedouro Fonte para Pets'],
    [/\bpet toy\b|\bcat toy\b|\bdog toy\b/gi, 'Brinquedo para Pets'],
    [/\bgrooming brush\b|\bpet brush\b|\bcat brush\b|\bdog brush\b/gi, 'Escova para Pets'],
    [/\bdog leash\b|\bleash harness\b/gi, 'Guia e Peitoral para Cães'],
    [/\bphone stand\b|\bphone holder\b|\bphone mount\b/gi, 'Suporte para Celular'],
    [/\bphone box\b|\bphone case\b/gi, 'Suporte Impermeável para Celular'],
    [/\busb hub\b/gi, 'Hub USB'],
    [/\bwireless charger\b|\bcharger pad\b/gi, 'Carregador Sem Fio'],
    [/\bbluetooth earbuds\b|\bwireless earbuds\b|\bearbuds\b/gi, 'Fone de Ouvido Bluetooth'],
    [/\bsmart watch\b|\bsmartwatch\b/gi, 'Smartwatch'],
    [/\bmini projector\b|\bprojector\b/gi, 'Mini Projetor'],
    [/\bsecurity camera\b|\bwifi camera\b/gi, 'Câmera de Segurança Wi-Fi'],
    [/\bmakeup organizer\b/gi, 'Organizador de Maquiagem'],
    [/\bfacial cleansing brush\b|\bfacial brush\b/gi, 'Escova de Limpeza Facial'],
    [/\bhair styling brush\b|\bhair dryer brush\b/gi, 'Escova Modeladora de Cabelo'],
    [/\bnail lamp\b/gi, 'Cabine LED UV para Unhas'],
    [/\bhair trimmer\b|\bbeard trimmer\b/gi, 'Aparador de Cabelo e Barba'],
    [/\bcar vacuum cleaner\b|\bvacuum cleaner\b/gi, 'Aspirador de Pó Portátil'],
    [/\bcar organizer\b/gi, 'Organizador para Carro'],
    [/\btire inflator\b|\bair compressor\b/gi, 'Compressor de Ar Portátil'],
    [/\bambient light\b/gi, 'Luz Ambiente LED'],
    [/\bresistance band\b/gi, 'Faixa Elástica de Treino'],
    [/\bjump rope\b/gi, 'Corda de Pular'],
    [/\bmassage gun\b/gi, 'Pistola Massageadora'],
    [/\bposture corrector\b/gi, 'Corretor Postural'],
    [/\bwater bottle\b/gi, 'Garrafa de Água'],
    [/\bslim wallet\b|\bwallet\b/gi, 'Carteira Slim'],
    [/\bsunglasses\b/gi, 'Óculos de Sol'],
    [/\blaptop backpack\b|\bbackpack\b/gi, 'Mochila para Notebook'],
    [/\bcrossbody bag\b|\bshoulder bag\b/gi, 'Bolsa Transversal'],
    [/\bdrawing tablet\b/gi, 'Lousa Mágica Digital Infantil'],
    [/\bgalaxy projector\b|\bastronaut projector\b/gi, 'Projetor Galáxia LED'],
    [/\beducational toy\b|\bmontessori\b/gi, 'Brinquedo Educativo Infantil'],
    [/\bscrewdriver set\b|\bmini screwdriver\b/gi, 'Kit Chave de Fenda de Precisão'],
    [/\bled flashlight\b|\bflashlight\b/gi, 'Lanterna LED Recarregável'],
    [/\baroma diffuser\b|\bflame diffuser\b|\bhumidifier\b/gi, 'Umidificador e Difusor Aromático'],
    [/\bdesk lamp\b/gi, 'Luminária de Mesa LED'],
    [/\blaptop stand\b/gi, 'Suporte para Notebook'],
    [/\bgaming mouse\b/gi, 'Mouse Gamer RGB'],
    [/\bbluetooth speaker\b/gi, 'Caixa de Som Bluetooth'],
    [/\bfm transmitter\b/gi, 'Transmissor FM Bluetooth Automotivo'],
    [/\banti[- ]?slip mat\b|\bfloor mat\b|\bbath mat\b/gi, 'Tapete Antiderrapante Absorvente'],
    [/\bturbo jet fan\b|\bhandheld fan\b|\bmini fan\b/gi, 'Mini Ventilador Portátil Turbo'],
    [/\bice silk pad\b|\bcooling mat\b/gi, 'Tapete Gelado Refrescante'],
    [/\bbutt[- ]?lifting\b|\bbutt pad\b/gi, 'Short Modelador'],
  ];
  for (const [rx, rep] of phrases) s = s.replace(rx, ` ${rep} `);

  // Palavras individuais mais comuns
  const words = [
    [/\bwireless\b/gi, 'Sem Fio'], [/\bcordless\b/gi, 'Sem Fio'],
    [/\bportable\b/gi, 'Portátil'], [/\brechargeable\b/gi, 'Recarregável'],
    [/\bwaterproof\b/gi, 'Impermeável'], [/\bautomatic\b/gi, 'Automático'],
    [/\belectric\b/gi, 'Elétrico'], [/\bmanual\b/gi, 'Manual'],
    [/\bfoldable\b/gi, 'Dobrável'], [/\badjustable\b/gi, 'Ajustável'],
    [/\bmultifunctional\b|\bmulti[- ]?purpose\b/gi, 'Multifuncional'],
    [/\buniversal\b/gi, 'Universal'], [/\bprofessional\b/gi, 'Profissional'],
    [/\bhousehold\b|\bhome\b/gi, 'Doméstico'], [/\bkitchen\b/gi, 'Cozinha'],
    [/\bbathroom\b|\bshower\b/gi, 'Banheiro'], [/\bcar\b/gi, 'Automotivo'],
    [/\bpet\b|\bdog\b|\bcat\b/gi, 'Pet'], [/\bwomen\b/gi, 'Feminino'],
    [/\bmen\b/gi, 'Masculino'], [/\bkids\b|\bchildren\b/gi, 'Infantil'],
    [/\bbaby\b/gi, 'Bebê'], [/\btravel\b/gi, 'Viagem'],
    [/\boutdoor\b/gi, 'Externo'], [/\bindoor\b/gi, 'Interno'],
    [/\bsilicone\b/gi, 'Silicone'], [/\bstainless steel\b/gi, 'Aço Inox'],
    [/\baluminum\b/gi, 'Alumínio'], [/\bplastic\b/gi, 'Plástico'],
    [/\bleather\b/gi, 'Couro'], [/\bpolarized\b/gi, 'Polarizado'],
    [/\binteractive\b/gi, 'Interativo'], [/\babsorbent\b/gi, 'Absorvente'],
    [/\bmagnetic\b/gi, 'Magnético'], [/\bdigital\b/gi, 'Digital'],
    [/\bfitness\b|\bworkout\b|\btraining\b/gi, 'Fitness'], [/\bsports\b/gi, 'Esportivo'],
    [/\bsummer\b/gi, 'Verão'], [/\bhandheld\b/gi, 'Portátil'],
    [/\bgadget\b|\btool\b|\btools\b/gi, 'Acessório'], [/\bholder\b|\bstand\b|\brack\b/gi, 'Suporte'],
    [/\bbox\b/gi, 'Caixa'], [/\bbag\b/gi, 'Bolsa'], [/\bmat\b/gi, 'Tapete'],
    [/\bbrush\b/gi, 'Escova'], [/\bcleaner\b/gi, 'Limpador'], [/\bfan\b/gi, 'Ventilador'],
    [/\blamp\b|\blight\b/gi, 'Luminária'], [/\bcharger\b/gi, 'Carregador'],
    [/\badapter\b/gi, 'Adaptador'], [/\bdisplay\b/gi, 'Visor'], [/\bbattery\b/gi, 'Bateria'],
    [/\btouch screen\b/gi, 'Tela Touch'], [/\bprotection\b|\bseal\b/gi, 'Proteção'],
    [/\bfood grade\b/gi, 'Uso Alimentar'], [/\bpress\b/gi, 'Prensa'],
    [/\bcrusher\b|\bchopper\b/gi, 'Triturador'], [/\bvegetables\b/gi, 'Legumes'],
    [/\bonion\b/gi, 'Cebola'], [/\bgarlic\b/gi, 'Alho'], [/\bset\b|\bkit\b/gi, 'Kit'],
    [/\bwith\b/gi, 'com'], [/\bfor\b/gi, 'para'], [/\band\b/gi, 'e'], [/\bwithout\b/gi, 'sem'],
    [/\bthe\b|\bof\b|\bin\b|\bon\b|\bto\b/gi, ' '],
  ];
  for (const [rx, rep] of words) s = s.replace(rx, ` ${rep} `);

  // Remove quaisquer palavras em inglês residuais conhecidas
  s = s
    .split(/\s+/)
    .filter((w) => {
      const lw = w.toLowerCase().replace(/[^a-z]/g, '');
      return !lw || !ENGLISH_STOPWORDS.has(lw);
    })
    .join(' ');

  s = cleanPortugueseTitle(s);
  if (!s || s.length < 8) {
    return `${category ? category.split('&')[0].trim() : 'Produto'} Premium Multiuso`;
  }
  return s;
}

async function translateEnToPtReliable(text, geminiKey = '', category = '') {
  const source = String(text || '').trim();
  if (!source) return '';

  // 1. Tenta clients5 (Google dict-chrome-ex — rápido e limpo)
  let out = await clients5TranslateEnToPt(source);
  if (out && !looksEnglish(out)) return cleanPortugueseTitle(out);

  // 2. Fallback: MyMemory com cota dedicada por e-mail
  out = await myMemoryTranslateEnToPt(source);
  if (out && !looksEnglish(out)) return cleanPortugueseTitle(out);

  // 3. Fallback: Google Tradutor gtx
  out = await googleTranslateEnToPt(source);
  if (out && !looksEnglish(out)) return cleanPortugueseTitle(out);

  // 4. Fallback: Gemini (tenta 2.5-flash-lite, 2.5-flash, 2.0-flash)
  if (geminiKey) {
    out = await geminiTranslateEnToPt(source, geminiKey);
    if (out && !looksEnglish(out)) return cleanPortugueseTitle(out);
  }

  // 5. Fallback offline garantido (zero bloqueio de IP, 100% PT-BR!)
  return localEcommerceTranslateEnToPt(source, category);
}

async function translateExistingEnglishProducts() {
  const settings = getSettings();
  const gKey = (settings.gemini_api_key || process.env.GEMINI_API_KEY || '').trim();
  const rows = db.prepare('SELECT id, title, short_description, description_html, whats_in_box FROM products WHERE active = 1').all();
  const upd = db.prepare('UPDATE products SET title = ?, short_description = ?, description_html = ?, whats_in_box = ? WHERE id = ?');
  let fixed = 0;

  for (const p of rows) {
    if (!looksEnglish(p.title)) continue;
    const pt = await translateEnToPtReliable(p.title, gKey);
    if (pt && !looksEnglish(pt)) {
      const newShort = String(p.short_description || '').replace(p.title, pt);
      const newHtml = String(p.description_html || '').replaceAll(p.title, pt);
      const newBox = String(p.whats_in_box || '').replace(p.title, pt);
      upd.run(pt, newShort, newHtml, newBox, p.id);
      fixed++;
    }
    await sleep(250);
  }

  if (fixed > 0) {
    logAutomation('Tradutor PT-BR Blindado', 'sucesso', `${fixed} produto(s) que estavam em inglês foram traduzidos automaticamente para português.`);
  }
  return { fixed };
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

  // Fallback seguro caso Gemini esteja em pausa (429): aprova itens leves (<= 800g) e acessíveis (custo <= R$ 75) com preço competitivo
  if (costCjBrl > 75 || (weightNum > 800 && costCjBrl > 45)) {
    return { approved: false, reason: 'Item pesado/caro barrado automaticamente no fallback' };
  }
  return {
    approved: true,
    best_supplier: 'CJ',
    cost_brl: costCjBrl,
    sale_price: competitivePriceFromCost(costCjBrl),
  };
}

async function translateAndEnrichProduct(rawTitleEn, materialEn, weightG, photosCount, geminiKey, category = '') {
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

  // Tradução blindada multi-provedor (clients5 -> MyMemory -> Google -> Gemini -> Offline PT-BR garantido!)
  const ptTitleFast = (await translateEnToPtReliable(fallbackTitle, geminiKey, category)).slice(0, 82);

  return {
    title: ptTitleFast,
    short_description: `${ptTitleFast} — Produto real com ${photosCount} fotos de vários ângulos e envio rastreado.`,
    description_html: `<p><strong>${ptTitleFast}</strong></p><p>Confira todas as <strong>${photosCount} fotos reais</strong> acima para ver detalhes e ângulos exatos do produto enviado.</p><ul><li>Material: ${cleanMat}</li><li>Peso: ${weightG ? `${weightG} g` : 'Padrão fabricante'}</li><li>Envio com código de rastreio e garantia de 90 dias</li></ul>`,
    material: cleanMat,
    whats_in_box: `1x ${ptTitleFast}\n1x Embalagem reforçada para envio seguro`,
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

// AGENTE 2 (Arbitrador REAL de Preço & Mercado BR):
// Consulta o preço REAL do mesmo modelo no varejo brasileiro (Mercado Livre / Amazon / Shopee via Buscapé):
// - Se o custo do fornecedor não permite competir no preço real do Brasil, PAUSA o produto (active = 0)!
// - Se for viável, ajusta o preço de venda para ficar competitivo com o mercado real BR!
async function runCompetitivePricingSyncAgent() {
  const products = db.prepare('SELECT * FROM products WHERE active = 1 ORDER BY id DESC LIMIT 120').all();
  const updPrice = db.prepare('UPDATE products SET price = ?, compare_at_price = ?, badge = ? WHERE id = ?');
  const pauseProd = db.prepare('UPDATE products SET active = 0 WHERE id = ?');

  let repriced = 0;
  let pausedOutOfMarket = 0;
  let checkedReal = 0;

  for (const p of products) {
    const res = await evaluateRealMarketPricing({
      title: p.title,
      costBrl: Number(p.cost_price) || 0,
      minMarginPct: 24,
    });
    if (res.market?.found) checkedReal++;

    if (!res.approved && !res.noMarketData) {
      pauseProd.run(p.id);
      pausedOutOfMarket++;
    } else if (res.approved) {
      if (Math.abs(Number(p.price) - res.price) >= 1) {
        updPrice.run(res.price, res.compare_at_price, '💎 Preço Mercado BR', p.id);
        repriced++;
      }
    }
    await sleep(180);
  }

  logAutomation(
    'Agente 2 (Comparador Real Mercado BR)',
    'sucesso',
    `${products.length} produto(s) auditado(s) (${checkedReal} comparados ao vivo no varejo BR): ${repriced} preço(s) ajustado(s) ao mercado real e ${pausedOutOfMarket} item(ns) fora de mercado pausado(s).`
  );
  return { audited: products.length, checkedReal, repriced, pausedOutOfMarket };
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

async function startMassCatalogExpansion(targetTotal = 900) {
  if (massJobState.running) {
    return { alreadyRunning: true, status: getMassJobStatus() };
  }
  await getCjAccessToken();

  massJobState = {
    running: true,
    target: Number(targetTotal) || 900,
    added: 0,
    currentCategory: 'Iniciando...',
    startedAt: new Date().toISOString(),
  };

  logAutomation('Agente Turbo (Escala 900)', 'sucesso', `Importação em massa iniciada em segundo plano (meta: ${massJobState.target} produtos reais validados no mercado BR).`);

  // Pool equilibrado em 3 FAIXAS (👑 Linha Premium R$ 150-550 + ⭐ Intermediário R$ 50-150 + 🔥 Achadinhos até R$ 50)
  const megaPool = [
    // 👑 LINHA PREMIUM / ALTO VALOR PERCEBIDO (R$ 150 – R$ 550) — Cada nicho com busca PT-BR exata para comparar no mercado real!
    { keyword: 'portable espresso coffee maker electric', searchPt: 'cafeteira espresso portatil', category: 'Cozinha', minUsd: 22, maxUsd: 75, badge: '👑 Linha Premium' },
    { keyword: 'smart projector 4k android wifi', searchPt: 'mini projetor portatil', category: 'Tech & Gadgets', minUsd: 20, maxUsd: 55, badge: '👑 Linha Premium' },
    { keyword: 'robot vacuum cleaner mop smart', searchPt: 'robo aspirador inteligente', category: 'Casa & Decoração', minUsd: 18, maxUsd: 55, badge: '👑 Linha Premium' },
    { keyword: '5 in 1 hot air styler brush set', searchPt: 'escova secadora 5 em 1', category: 'Beleza & Cuidados', minUsd: 18, maxUsd: 55, badge: '👑 Linha Premium' },
    { keyword: 'ipl laser hair removal cooling', searchPt: 'depilador laser ipl', category: 'Beleza & Cuidados', minUsd: 20, maxUsd: 65, badge: '👑 Linha Premium' },
    { keyword: 'amoled smartwatch gps waterproof', searchPt: 'smartwatch amoled gps', category: 'Tech & Gadgets', minUsd: 18, maxUsd: 55, badge: '👑 Linha Premium' },
    { keyword: '4k action camera waterproof sports', searchPt: 'camera acao 4k', category: 'Tech & Gadgets', minUsd: 18, maxUsd: 55, badge: '👑 Linha Premium' },
    { keyword: 'professional massage gun deep tissue', searchPt: 'pistola massageadora profissional', category: 'Saúde & Fitness', minUsd: 18, maxUsd: 55, badge: '👑 Linha Premium' },
    { keyword: 'car jump starter air compressor power bank', searchPt: 'auxiliar partida compressor ar carro', category: 'Automotivo', minUsd: 22, maxUsd: 70, badge: '👑 Linha Premium' },
    { keyword: 'automatic pet feeder camera wifi', searchPt: 'alimentador automatico pet wifi', category: 'Pet Shop', minUsd: 22, maxUsd: 70, badge: '👑 Linha Premium' },
    { keyword: 'stainless steel cat water fountain', searchPt: 'bebedouro fonte inox gatos', category: 'Pet Shop', minUsd: 14, maxUsd: 42, badge: '👑 Linha Premium' },
    { keyword: 'mechanical gaming keyboard wireless rgb', searchPt: 'teclado mecanico sem fio rgb', category: 'Escritório & Setup', minUsd: 18, maxUsd: 60, badge: '👑 Linha Premium' },
    { keyword: 'anc over ear bluetooth headphones', searchPt: 'headphone bluetooth anc', category: 'Tech & Gadgets', minUsd: 18, maxUsd: 55, badge: '👑 Linha Premium' },
    { keyword: 'portable car refrigerator mini fridge', searchPt: 'mini geladeira automotiva portatil', category: 'Automotivo', minUsd: 22, maxUsd: 75, badge: '👑 Linha Premium' },
    { keyword: 'cordless electric spin scrubber pro', searchPt: 'escova eletrica limpeza giratoria', category: 'Casa & Decoração', minUsd: 16, maxUsd: 48, badge: '👑 Linha Premium' },
    { keyword: 'handheld garment steamer pro', searchPt: 'passadeira vapor portatil', category: 'Casa & Decoração', minUsd: 16, maxUsd: 48, badge: '👑 Linha Premium' },
    { keyword: 'smart door lock fingerprint wifi', searchPt: 'fechadura digital biometria wifi', category: 'Casa & Decoração', minUsd: 24, maxUsd: 80, badge: '👑 Linha Premium' },
    { keyword: 'retro handheld game console linux', searchPt: 'videogame portatil retro', category: 'Infantil & Presentes', minUsd: 18, maxUsd: 55, badge: '👑 Linha Premium' },

    // 🏃 CROSS-SELL ESPORTE, MODA & LIFESTYLE (quem compra relógio/smartwatch também leva bermuda de treino, óculos, fone esportivo, bolsa academia!)
    { keyword: 'mens running shorts compression gym', searchPt: 'bermuda treino masculina compressao', category: 'Saúde & Fitness', minUsd: 4, maxUsd: 22, badge: '🏃 Esporte & Treino' },
    { keyword: 'womens gym leggings high waist', searchPt: 'calca legging academia feminina', category: 'Saúde & Fitness', minUsd: 4, maxUsd: 22, badge: '🏃 Esporte & Treino' },
    { keyword: 'gym duffel bag sports waterproof', searchPt: 'bolsa academia esportiva impermeavel', category: 'Saúde & Fitness', minUsd: 6, maxUsd: 28, badge: '🏃 Esporte & Treino' },
    { keyword: 'polarized cycling sunglasses uv400', searchPt: 'oculos sol esportivo polarizado uv400', category: 'Moda & Acessórios', minUsd: 3, maxUsd: 22, badge: '🕶️ Óculos Estilo' },
    { keyword: 'sports bluetooth earphones waterproof running', searchPt: 'fone bluetooth esportivo corrida', category: 'Tech & Gadgets', minUsd: 5, maxUsd: 28, badge: '🎧 Esporte & Treino' },
    { keyword: 'mens stainless steel chronograph watch', searchPt: 'relogio masculino aco inox cronografo', category: 'Moda & Acessórios', minUsd: 8, maxUsd: 45, badge: '⌚ Destaque' },
    { keyword: 'quick dry sports t shirt men gym', searchPt: 'camiseta dry fit treino masculina', category: 'Saúde & Fitness', minUsd: 3, maxUsd: 18, badge: '🏃 Esporte & Treino' },
    { keyword: 'running waist pack phone belt', searchPt: 'pochete esportiva corrida celular', category: 'Saúde & Fitness', minUsd: 2, maxUsd: 14, badge: '🏃 Esporte & Treino' },

    // 🏆 TOP 40 MAIS VENDIDOS NO BRASIL (Shopee + Mercado Livre + Amazon BR) — Intermediários & Achadinhos!
    { keyword: 'mini thermal printer bluetooth', category: 'Tech & Gadgets', minUsd: 4, maxUsd: 25, badge: '🏆 Top Brasil' },
    { keyword: 'wifi security camera bulb 360', category: 'Tech & Gadgets', minUsd: 5, maxUsd: 35, badge: '🏆 Top Brasil' },
    { keyword: 'mini projector portable wifi', category: 'Tech & Gadgets', minUsd: 15, maxUsd: 70, badge: '🏆 Top Brasil' },
    { keyword: 'bluetooth earbuds anc', category: 'Tech & Gadgets', minUsd: 4, maxUsd: 28, badge: '🏆 Top Brasil' },
    { keyword: 'smart watch amoled call', category: 'Tech & Gadgets', minUsd: 6, maxUsd: 45, badge: '🏆 Top Brasil' },
    { keyword: 'magsafe magnetic power bank', category: 'Tech & Gadgets', minUsd: 5, maxUsd: 30, badge: '🏆 Top Brasil' },
    { keyword: 'rgb lamp wireless charger speaker', category: 'Casa & Decoração', minUsd: 5, maxUsd: 35, badge: '🏆 Top Brasil' },
    { keyword: 'flame volcano humidifier diffuser', category: 'Casa & Decoração', minUsd: 4, maxUsd: 28, badge: '🏆 Top Brasil' },
    { keyword: 'led strip light rgb wifi', category: 'Casa & Decoração', minUsd: 2, maxUsd: 18, badge: '🏆 Top Brasil' },
    { keyword: 'robot vacuum cleaner 3 in 1', category: 'Casa & Decoração', minUsd: 8, maxUsd: 55, badge: '🏆 Top Brasil' },
    { keyword: 'magnetic led motion sensor light bar', category: 'Casa & Decoração', minUsd: 1, maxUsd: 12, badge: '🏆 Top Brasil' },
    { keyword: 'mini electric garlic chopper usb', category: 'Cozinha', minUsd: 2, maxUsd: 14, badge: '🏆 Top Brasil' },
    { keyword: 'portable blender usb 6 blades', category: 'Cozinha', minUsd: 4, maxUsd: 24, badge: '🏆 Top Brasil' },
    { keyword: 'smart vacuum flask led temperature', category: 'Cozinha', minUsd: 2, maxUsd: 15, badge: '🏆 Top Brasil' },
    { keyword: 'digital kitchen scale stainless steel', category: 'Cozinha', minUsd: 2, maxUsd: 15, badge: '🏆 Top Brasil' },
    { keyword: 'vegetable chopper 14 in 1', category: 'Cozinha', minUsd: 3, maxUsd: 20, badge: '🏆 Top Brasil' },
    { keyword: '5 in 1 hot air styler hair brush', category: 'Beleza & Cuidados', minUsd: 6, maxUsd: 40, badge: '🏆 Top Brasil' },
    { keyword: 'ipl laser hair removal device', category: 'Beleza & Cuidados', minUsd: 8, maxUsd: 45, badge: '🏆 Top Brasil' },
    { keyword: 'vintage metal hair trimmer cordless', category: 'Beleza & Cuidados', minUsd: 3, maxUsd: 20, badge: '🏆 Top Brasil' },
    { keyword: 'led makeup mirror touch', category: 'Beleza & Cuidados', minUsd: 3, maxUsd: 22, badge: '🏆 Top Brasil' },
    { keyword: 'massage gun mini lcd', category: 'Saúde & Fitness', minUsd: 6, maxUsd: 38, badge: '🏆 Top Brasil' },
    { keyword: 'smart posture corrector vibration', category: 'Saúde & Fitness', minUsd: 2, maxUsd: 16, badge: '🏆 Top Brasil' },
    { keyword: 'cordless digital jump rope', category: 'Saúde & Fitness', minUsd: 2, maxUsd: 15, badge: '🏆 Top Brasil' },
    { keyword: 'resistance bands set 11pcs', category: 'Saúde & Fitness', minUsd: 2, maxUsd: 18, badge: '🏆 Top Brasil' },
    { keyword: 'mini cordless car vacuum cleaner', category: 'Automotivo', minUsd: 4, maxUsd: 28, badge: '🏆 Top Brasil' },
    { keyword: 'portable digital tire inflator compressor', category: 'Automotivo', minUsd: 8, maxUsd: 45, badge: '🏆 Top Brasil' },
    { keyword: 'magnetic car phone mount 360', category: 'Automotivo', minUsd: 1, maxUsd: 12, badge: '🏆 Top Brasil' },
    { keyword: 'pet steam brush grooming', category: 'Pet Shop', minUsd: 2, maxUsd: 15, badge: '🏆 Top Brasil' },
    { keyword: 'pet water fountain automatic', category: 'Pet Shop', minUsd: 5, maxUsd: 32, badge: '🏆 Top Brasil' },
    { keyword: 'interactive rolling ball pet toy', category: 'Pet Shop', minUsd: 2, maxUsd: 14, badge: '🏆 Top Brasil' },
    { keyword: 'anti theft laptop backpack usb', category: 'Moda & Acessórios', minUsd: 5, maxUsd: 35, badge: '🏆 Top Brasil' },
    { keyword: 'polarized sunglasses uv400', category: 'Moda & Acessórios', minUsd: 2, maxUsd: 15, badge: '🏆 Top Brasil' },
    { keyword: 'rfid slim aluminum wallet', category: 'Moda & Acessórios', minUsd: 2, maxUsd: 14, badge: '🏆 Top Brasil' },
    { keyword: 'astronaut galaxy projector lamp', category: 'Infantil & Presentes', minUsd: 5, maxUsd: 30, badge: '🏆 Top Brasil' },
    { keyword: 'lcd writing tablet kids 10 inch', category: 'Infantil & Presentes', minUsd: 2, maxUsd: 14, badge: '🏆 Top Brasil' },
    { keyword: 'retro handheld game console 400', category: 'Infantil & Presentes', minUsd: 3, maxUsd: 22, badge: '🏆 Top Brasil' },
    { keyword: 'portable garment steamer iron', category: 'Casa & Decoração', minUsd: 5, maxUsd: 30, badge: '🏆 Top Brasil' },
    { keyword: 'mini bag sealer heat plastic', category: 'Cozinha', minUsd: 1, maxUsd: 10, badge: '🏆 Top Brasil' },
    { keyword: 'electric lint remover fabric shaver', category: 'Casa & Decoração', minUsd: 2, maxUsd: 15, badge: '🏆 Top Brasil' },
    { keyword: 'ring light led tripod selfie', category: 'Tech & Gadgets', minUsd: 3, maxUsd: 22, badge: '🏆 Top Brasil' },

    // Achadinhos baratos & escala complementar até 500 produtos
    { keyword: 'kitchen gadget', category: 'Cozinha', minUsd: 1, maxUsd: 9, badge: '🔥 Achadinho' },
    { keyword: 'garlic press', category: 'Cozinha', minUsd: 1, maxUsd: 9, badge: '🔥 Baratinho' },
    { keyword: 'silicone mold kitchen', category: 'Cozinha', minUsd: 1, maxUsd: 9, badge: '🔥 Achadinho' },
    { keyword: 'coffee frother electric', category: 'Cozinha', minUsd: 1, maxUsd: 12, badge: '⚡ Viral' },
    { keyword: 'storage organizer box', category: 'Casa & Decoração', minUsd: 2, maxUsd: 15, badge: '🏠 Organização' },
    { keyword: 'cleaning brush electric', category: 'Casa & Decoração', minUsd: 4, maxUsd: 25, badge: '⚡ Viral' },
    { keyword: 'dog leash harness', category: 'Pet Shop', minUsd: 2, maxUsd: 15, badge: '🐾 Pet Shop' },
    { keyword: 'phone stand holder', category: 'Tech & Gadgets', minUsd: 1, maxUsd: 10, badge: '🔥 Baratinho' },
    { keyword: 'usb hub adapter', category: 'Tech & Gadgets', minUsd: 2, maxUsd: 15, badge: '💻 Tech' },
    { keyword: 'makeup organizer', category: 'Beleza & Cuidados', minUsd: 2, maxUsd: 15, badge: '💄 Beleza' },
    { keyword: 'facial cleansing brush', category: 'Beleza & Cuidados', minUsd: 2, maxUsd: 14, badge: '✨ Skincare' },
    { keyword: 'nail lamp uv led', category: 'Beleza & Cuidados', minUsd: 3, maxUsd: 22, badge: '💅 Viral' },
    { keyword: 'car organizer seat', category: 'Automotivo', minUsd: 2, maxUsd: 16, badge: '🚗 Prático' },
    { keyword: 'car led ambient light', category: 'Automotivo', minUsd: 2, maxUsd: 18, badge: '🚗 Viral' },
    { keyword: 'water bottle sports', category: 'Saúde & Fitness', minUsd: 2, maxUsd: 16, badge: '💧 Fitness' },
    { keyword: 'crossbody bag waterproof', category: 'Moda & Acessórios', minUsd: 3, maxUsd: 20, badge: '👜 Tendência' },
    { keyword: 'educational toy montessori', category: 'Infantil & Presentes', minUsd: 2, maxUsd: 18, badge: '🧸 Kids' },
    { keyword: 'mini screwdriver set', category: 'Ferramentas & Casa', minUsd: 2, maxUsd: 18, badge: '🔧 Ferramentas' },
    { keyword: 'led flashlight rechargeable', category: 'Ferramentas & Casa', minUsd: 2, maxUsd: 16, badge: '🔦 Utilitário' },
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
              searchPt: q.searchPt || '',
              category: q.category,
              limit: 12,
              page: 1 + round,
              minUsd: q.minUsd || 1,
              maxUsd: q.maxUsd || 60,
              customBadge: q.badge || null,
            });
            massJobState.added += res.imported.length;
          } catch {}
          await sleep(800);
        }
        round++;
        if (round >= 20) break;
      }
      logAutomation(
        'Agente Turbo (Escala 900)',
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
  translateEnToPtReliable,
  translateExistingEnglishProducts,
  looksEnglish,
};
