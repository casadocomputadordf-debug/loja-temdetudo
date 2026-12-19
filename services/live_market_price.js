// COMPARADOR REAL DE PREÇO DE MERCADO BRASILEIRO (Buscapé / Zoom — agrega Mercado Livre, Amazon BR, Magalu, Shopee, Casas Bahia)
// Regra absoluta: compara o modelo real no varejo BR ANTES de precificar e BLOQUEIA produtos cujo custo no fornecedor é inviável!
const fs = require('node:fs');
const path = require('node:path');

const CACHE_PATH = path.join(__dirname, '..', 'data', 'market_price_cache.json');
let priceCache = {};

try {
  if (fs.existsSync(CACHE_PATH)) {
    priceCache = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
  }
} catch {
  priceCache = {};
}

function saveCache() {
  try {
    const dir = path.dirname(CACHE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CACHE_PATH, JSON.stringify(priceCache, null, 2), 'utf8');
  } catch {}
}

function roundCompetitivePrice(val) {
  const n = Math.max(12, Math.floor(Number(val) || 19));
  return Number((n - 0.1).toFixed(2));
}

// Limpa o título do produto para gerar uma busca precisa do mesmo modelo no varejo BR (3 a 5 palavras-chave)
const QUERY_STOPWORDS = new Set([
  'para', 'com', 'sem', 'por', 'que', 'dos', 'das', 'nos', 'nas', 'uma', 'uns', 'umas',
  'novo', 'nova', 'super', 'ultra', 'mega', 'alto', 'alta', 'forte', 'inteligente',
  'domestico', 'domestica', 'externo', 'externa', 'interno', 'interna', 'multifuncional',
  'multiuso', 'profissional', 'premium', 'portatil', 'recarregavel', 'automatico', 'automatica',
  'impermeavel', 'universal', 'simples', 'moderno', 'moderna', 'classico', 'estilo',
  'design', 'qualidade', 'presente', 'meninos', 'meninas', 'homens', 'mulheres', 'unissex',
  'pecas', 'unidades', 'kit', 'conjunto', 'acessorio', 'acessorios', 'ferramenta', 'ferramentas',
]);

function buildSearchQuery(title) {
  let clean = String(title || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/farol.*head-?mounted|head-?mounted|farol.*cabeca|lanterna.*cabeca/gi, 'lanterna de cabeca led')
    .replace(/pilula.*semanal|pilula.*bolso|caixa.*pilula/gi, 'porta comprimidos semanal')
    .replace(/triturador.*leguminosas/gi, 'triturador legumes manual')
    .replace(/dispensador.*sabonete/gi, 'saboneteira parede')
    .replace(/espelho.*maquiagem.*led/gi, 'espelho maquiagem led')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .toLowerCase();

  const tokens = clean
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !QUERY_STOPWORDS.has(w) && !/^\d+$/.test(w));

  const unique = [...new Set(tokens)];
  return unique.slice(0, 4).join(' ').trim() || clean.trim().split(/\s+/).slice(0, 4).join(' ');
}

function normalizeWords(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

async function fetchBuscapeOffers(query) {
  if (!query || query.length < 3) return [];
  const url = `https://www.buscape.com.br/search?q=${encodeURIComponent(query)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const resp = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'pt-BR,pt;q=0.9',
        'Accept': 'text/html,application/xhtml+xml',
      },
    });
    if (!resp.ok) return [];
    const html = await resp.text();
    const re = /data-testid="product-card::name"[^>]*>([^<]+)<[\s\S]{0,1400}?data-testid="product-card::price"[^>]*>[\s\S]{0,120}?R\$\s*([\d.]+,\d{2})/g;
    const offers = [];
    for (const m of html.matchAll(re)) {
      const name = m[1].replace(/\s+/g, ' ').trim();
      const price = parseFloat(m[2].replace(/\./g, '').replace(',', '.'));
      if (name && price >= 6 && price <= 2500) {
        offers.push({ name, price });
      }
      if (offers.length >= 20) break;
    }
    return offers;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

const ACCESSORY_RX = /\b(controle\s+remoto|capa\s+para|pel[ií]cula|suporte\s+para|cabo\s+para|refil\s+para|filtro\s+para|bolsa\s+para|carregador\s+para|fonte\s+para)\b/i;

/**
 * Consulta o preço REAL do mesmo modelo no varejo brasileiro (Mercado Livre / Amazon / Magalu / Shopee via Buscapé).
 * Retorna: { found, query, marketMin, marketCompetitive, marketMedian, offersCount, sampleOffers }
 */
async function lookupBrazilMarketPrice(title, { useCache = true, fallbackQueryPt = '' } = {}) {
  const primaryQuery = buildSearchQuery(title);
  const cleanFallback = fallbackQueryPt ? buildSearchQuery(fallbackQueryPt) : '';
  if (!primaryQuery && !cleanFallback) return { found: false, query: '', offersCount: 0, sampleOffers: [] };

  const cacheKey = `v2|${primaryQuery}|${cleanFallback}`.toLowerCase();
  const cacheEntry = priceCache[cacheKey];
  const maxAgeMs = 7 * 24 * 60 * 60 * 1000; // 7 dias
  if (useCache && cacheEntry && Date.now() - (cacheEntry.ts || 0) < maxAgeMs) {
    return cacheEntry.data;
  }

  async function querySingle(q) {
    if (!q) return null;
    let offers = await fetchBuscapeOffers(q);
    if (offers.length < 2 && q.split(' ').length > 2) {
      const shorter = q.split(' ').slice(0, 2).join(' ');
      const sh = await fetchBuscapeOffers(shorter);
      if (sh.length > offers.length) {
        offers = sh;
        q = shorter;
      }
    }
    const titleIsAccessory = ACCESSORY_RX.test(String(title || ''));
    if (!titleIsAccessory) {
      const nonAcc = offers.filter((o) => !ACCESSORY_RX.test(o.name));
      if (nonAcc.length >= 2) offers = nonAcc;
    }
    if (offers.length < 2) return null;

    const qWords = new Set(normalizeWords(q));
    const scored = offers.map((o) => {
      const oWords = normalizeWords(o.name);
      let overlap = 0;
      for (const w of oWords) if (qWords.has(w)) overlap++;
      return { ...o, overlap };
    });
    const bestOverlap = Math.max(...scored.map((s) => s.overlap));
    const minOverlap = bestOverlap >= 2 ? 2 : bestOverlap;
    const relevant = minOverlap >= 1 ? scored.filter((s) => s.overlap >= minOverlap) : scored;
    if (relevant.length === 0) return null;

    const sorted = [...relevant].sort((a, b) => a.price - b.price);
    const trimmed = sorted.length >= 4 ? sorted.slice(0, Math.ceil(sorted.length * 0.65)) : sorted;
    const prices = trimmed.map((x) => x.price);
    const marketMin = prices[0];
    const secondLowest = prices[Math.min(1, prices.length - 1)];
    const p50Idx = Math.min(prices.length - 1, Math.floor(prices.length * 0.5));
    return {
      found: true,
      query: q,
      marketMin,
      marketCompetitive: Number(Math.min(secondLowest, marketMin * 1.55).toFixed(2)),
      marketMedian: Number(prices[p50Idx].toFixed(2)),
      offersCount: trimmed.length,
      sampleOffers: trimmed.slice(0, 4).map((x) => ({ name: x.name.slice(0, 65), price: x.price })),
    };
  }

  // Consulta AMBAS (título do próprio produto E nicho limpo PT-BR) e usa SEMPRE o MENOR preço de mercado real!
  // Isso impede que um copo elétrico ou lavadora facial herde o preço de R$ 605 de uma cafeteira espresso!
  const ownRes = await querySingle(primaryQuery);
  const fbRes = cleanFallback && cleanFallback !== primaryQuery ? await querySingle(cleanFallback) : null;

  let chosen = null;
  if (ownRes && fbRes) {
    chosen = ownRes.marketCompetitive <= fbRes.marketCompetitive ? ownRes : fbRes;
  } else if (ownRes) {
    chosen = ownRes;
  } else if (fbRes) {
    // Só aceita fallback do nicho se o próprio título contiver pelo menos 1 palavra-chave do nicho!
    const titleNorm = new Set(normalizeWords(title));
    const fbWords = normalizeWords(cleanFallback);
    const matchesNiche = fbWords.some((w) => titleNorm.has(w));
    if (matchesNiche) chosen = fbRes;
  }

  if (!chosen) {
    const empty = { found: false, query: primaryQuery || cleanFallback, offersCount: 0, sampleOffers: [] };
    priceCache[cacheKey] = { ts: Date.now(), data: empty };
    return empty;
  }

  priceCache[cacheKey] = { ts: Date.now(), data: chosen };
  saveCache();
  return chosen;
}

/**
 * Avalia viabilidade REAL de um produto:
 * 1. Compara o custo real do fornecedor (costBrl) contra o preço REAL de venda no Brasil (marketCompetitive).
 * 2. Se o fornecedor for caro demais para competir no mercado BR com margem mínima (>= 25% de margem bruta), REPROVA!
 * 3. Se for viável, define o preço final competitivo (nunca acima do mercado real BR).
 */
async function evaluateRealMarketPricing({ title, costBrl, minMarginPct = 25, fallbackQueryPt = '' }) {
  const cost = Number(costBrl) || 0;
  if (cost <= 0) return { approved: false, reason: 'Custo de fornecedor inválido.' };

  const market = await lookupBrazilMarketPrice(title, { fallbackQueryPt });
  if (!market.found) {
    return { approved: false, noMarketData: true, market, reason: `Sem referência real de preço no varejo BR para "${market.query}".` };
  }

  // Teto real competitivo: o MENOR entre o preço real do varejo BR (percentil 25%) e 2.1x o custo do fornecedor
  const maxFromMarket = roundCompetitivePrice(market.marketCompetitive);
  const maxFromCost = roundCompetitivePrice(cost * 2.1);
  const finalPrice = Math.min(maxFromMarket, maxFromCost);
  const marginPct = finalPrice > 0 ? Number((((finalPrice - cost) / finalPrice) * 100).toFixed(1)) : 0;

  if (cost >= market.marketCompetitive * 0.76 || marginPct < minMarginPct) {
    return {
      approved: false,
      market,
      reason: `Fornecedor fora de mercado: custo R$ ${cost.toFixed(2)} vs mercado BR real R$ ${market.marketCompetitive.toFixed(2)} (mín R$ ${market.marketMin.toFixed(2)}, margem ${marginPct}%).`,
    };
  }

  return {
    approved: true,
    cost_price: Number(cost.toFixed(2)),
    price: finalPrice,
    compare_at_price: roundCompetitivePrice(Math.max(finalPrice * 1.32, market.marketMedian * 1.15)),
    marginPct,
    market,
    reason: `Competitivo no varejo BR: venda R$ ${finalPrice.toFixed(2)} vs mercado real R$ ${market.marketCompetitive.toFixed(2)} (margem ${marginPct}%).`,
  };
}

// Identificação Visual pela Foto (estilo Google Lens via Gemini Vision):
// Olha a imagem real do produto para confirmar o nome exato no Brasil antes de pesquisar o preço de mercado!
async function identifyProductByImage(imageUrl, rawTitle, geminiKey) {
  if (!geminiKey || !imageUrl || !/^https?:\/\//i.test(imageUrl)) return '';
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 7000);
    const imgResp = await fetch(imageUrl, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
    clearTimeout(t);
    if (!imgResp.ok) return '';
    const mimeType = (imgResp.headers.get('content-type') || 'image/jpeg').split(';')[0];
    const buf = Buffer.from(await imgResp.arrayBuffer());
    if (buf.length > 4 * 1024 * 1024) return '';
    const base64 = buf.toString('base64');

    const prompt = `Olhe a foto deste produto (título original: "${String(rawTitle || '').slice(0, 100)}").
Responda APENAS o nome exato e comercial deste produto em português do Brasil (3 a 7 palavras, sem aspas, sem inglês, como um cliente buscaria no Mercado Livre, ex: "Mini Projetor Portátil Smart Wi-Fi" ou "Escova Elétrica de Limpeza Facial").`;

    for (const model of ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash']) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ inline_data: { mime_type: mimeType, data: base64 } }, { text: prompt }] }],
          generationConfig: { temperature: 0.2 },
        }),
      });
      if (!r.ok) continue;
      const d = await r.json();
      const out = String(d?.candidates?.[0]?.content?.parts?.[0]?.text || '').replace(/^["'\s]+|["'\s]+$/g, '').trim();
      if (out && out.length >= 6 && out.length <= 75) return out;
    }
  } catch {}
  return '';
}

module.exports = {
  buildSearchQuery,
  lookupBrazilMarketPrice,
  evaluateRealMarketPricing,
  identifyProductByImage,
  saveCache,
};
