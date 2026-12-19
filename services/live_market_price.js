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
  // Quando há busca limpa em PT-BR (ex: "mini projetor portatil"), usa ela PRIMEIRO para evitar ruído de título traduzido!
  const cleanFallback = fallbackQueryPt ? buildSearchQuery(fallbackQueryPt) : '';
  const primaryQuery = buildSearchQuery(title);
  const query = cleanFallback || primaryQuery;
  if (!query) return { found: false, query: '', offersCount: 0, sampleOffers: [] };

  const cacheKey = `${query}|${primaryQuery}`.toLowerCase();
  const cacheEntry = priceCache[cacheKey];
  const maxAgeMs = 7 * 24 * 60 * 60 * 1000; // 7 dias
  if (useCache && cacheEntry && Date.now() - (cacheEntry.ts || 0) < maxAgeMs) {
    return cacheEntry.data;
  }

  let usedQuery = query;
  let offers = await fetchBuscapeOffers(query);

  if (offers.length < 2 && primaryQuery && primaryQuery !== query) {
    const fbOffers = await fetchBuscapeOffers(primaryQuery);
    if (fbOffers.length > offers.length) {
      offers = fbOffers;
      usedQuery = primaryQuery;
    }
  }

  // Se ainda voltou vazio, tenta com as 2 palavras principais
  if (offers.length < 2 && usedQuery.split(' ').length > 2) {
    const shorter = usedQuery.split(' ').slice(0, 2).join(' ');
    const shOffers = await fetchBuscapeOffers(shorter);
    if (shOffers.length > offers.length) {
      offers = shOffers;
      usedQuery = shorter;
    }
  }

  // Remove acessórios avulsos (ex.: "controle remoto para projetor" a R$ 25) se o produto principal não for acessório
  const titleIsAccessory = ACCESSORY_RX.test(String(title || ''));
  if (!titleIsAccessory) {
    const nonAcc = offers.filter((o) => !ACCESSORY_RX.test(o.name));
    if (nonAcc.length >= 2) offers = nonAcc;
  }

  if (offers.length === 0) {
    const empty = { found: false, query: usedQuery, offersCount: 0, sampleOffers: [] };
    priceCache[cacheKey] = { ts: Date.now(), data: empty };
    return empty;
  }

  // Pontua relevância do modelo comparado à busca usada
  const qWords = new Set(normalizeWords(usedQuery));
  const scored = offers.map((o) => {
    const oWords = normalizeWords(o.name);
    let overlap = 0;
    for (const w of oWords) {
      if (qWords.has(w)) overlap++;
    }
    return { ...o, overlap };
  });

  const bestOverlap = Math.max(...scored.map((s) => s.overlap));
  const minOverlap = bestOverlap >= 2 ? 2 : bestOverlap;
  const relevant = minOverlap >= 1 ? scored.filter((s) => s.overlap >= minOverlap) : scored;
  const sorted = [...relevant].sort((a, b) => a.price - b.price);

  // Remove outliers extremos de cima (produtos de marca cara/industrial)
  const trimmed = sorted.length >= 4 ? sorted.slice(0, Math.ceil(sorted.length * 0.65)) : sorted;
  const prices = trimmed.map((x) => x.price);
  const marketMin = prices[0];
  // Dropshipping compete direto com os anúncios mais baratos do mesmo modelo genérico no ML/Shopee (entre 1º e 2º menor preço real)
  const secondLowest = prices[Math.min(1, prices.length - 1)];
  const p50Idx = Math.min(prices.length - 1, Math.floor(prices.length * 0.5));
  const marketCompetitive = Number(Math.min(secondLowest, marketMin * 1.55).toFixed(2));
  const marketMedian = Number(prices[p50Idx].toFixed(2));

  const result = {
    found: true,
    query: usedQuery,
    marketMin,
    marketCompetitive,
    marketMedian,
    offersCount: trimmed.length,
    sampleOffers: trimmed.slice(0, 4).map((x) => ({ name: x.name.slice(0, 65), price: x.price })),
  };

  priceCache[cacheKey] = { ts: Date.now(), data: result };
  saveCache();
  return result;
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

module.exports = {
  buildSearchQuery,
  lookupBrazilMarketPrice,
  evaluateRealMarketPricing,
  saveCache,
};
