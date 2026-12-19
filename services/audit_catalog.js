const fs = require('fs');
const path = require('path');
const { MARKET_CAP_RULES } = require('./market_guard');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SNAPSHOT_PATH = path.join(DATA_DIR, 'catalog_snapshot.json');
const AUDIT_JSON_PATH = path.join(DATA_DIR, 'audit_catalogo.json');
const AUDIT_LOG_PATH = path.join(DATA_DIR, 'audit_catalogo.log');

// Detect leftover English words (excluding Portuguese-accepted terms like silicone, pet, smart, mouse, led, usb, bluetooth)
const EN_WORDS = /\b(cross-border|battery|life|quickdraw|hidden|rotation|matte|series|compatible|white\s+noise|with|for|and|the|wireless|waterproof|portable|holder|stand|organizer|brush|lamp|light|watch|bag|case|cover|strap|charger|cable|earbuds|speaker|heavy\s+duty|multi-function|multifunctional|outdoor|indoor|home|kitchen|bathroom|car|dog|cat|beauty|face|hair|skin|tool|pcs|piece|pieces|inch|inches|rechargeable|electric|automatic|folding|foldable|adjustable|stainless|steel|plastic|magnetic|vacuum|cleaner|humidifier|projector|camera|toy|kids|baby|men|women|unisex|clipper|curler|scrubber|windproof|teaser|clothes\s+ball|fur\s+ball|tes[aã]o)\b/i;

function runCatalogAudit() {
  const list = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8'));
  const audit = [];
  const stats = {
    total: list.length,
    ok: 0,
    withIssues: 0,
    titleIssues: 0,
    noMarketRule: 0,
    over50NoRule: 0,
    over80NoRule: 0,
    wrongCategory: 0,
  };
  const byCategory = {};

  for (const p of list) {
    const title = String(p.title || '').trim();
    const cat = p.category || 'Sem categoria';
    byCategory[cat] = (byCategory[cat] || 0) + 1;

    const issues = [];

    // 1. Verificação de Nome / Título PT-BR
    const enMatch = title.match(EN_WORDS);
    if (enMatch) issues.push(`INGLES_NO_TITULO(${enMatch[0]})`);
    if (/\s+(para|com|de|da|do|em|e|ou|no|na|por|que)$/i.test(title)) {
      issues.push('TITULO_TRUNCADO');
    }
    if (/^-|\s-\w/.test(title)) {
      issues.push('HIFEN_QUEBRADO');
    }
    const words = title.toLowerCase().replace(/[^a-zà-ú0-9\s]/gi, ' ').split(/\s+/).filter((w) => w.length > 3);
    const wordCounts = {};
    for (const w of words) wordCounts[w] = (wordCounts[w] || 0) + 1;
    const repeated = Object.entries(wordCounts).filter(([, c]) => c >= 3).map(([w]) => w);
    if (repeated.length > 0) issues.push(`PALAVRA_REPETIDA(${repeated.join(',')})`);

    // 2. Verificação de Cobertura de Teto de Mercado (Varejo BR / AliExpress / Atacado)
    const matchedRule = MARKET_CAP_RULES.find((r) => r.rx.test(title));
    if (!matchedRule) {
      stats.noMarketRule++;
      if (Number(p.price) >= 50) {
        stats.over50NoRule++;
        issues.push('SEM_COMPARACAO_MERCADO_PRECO_ALTO');
      }
      if (Number(p.price) >= 80) stats.over80NoRule++;
    } else if (Number(p.price) > matchedRule.maxSale * 1.65) {
      issues.push(`ACIMA_DO_TETO_MERCADO(max_R$${matchedRule.maxSale.toFixed(2)})`);
    }

    // 3. Verificação de Categoria Incompatível
    if (cat === 'Beleza & Cuidados' && /peixe|pesca|carro|automot|ferramenta|bicicleta|cachorro|gato|pet/i.test(title)) {
      issues.push('CATEGORIA_INCOMPATIVEL');
      stats.wrongCategory++;
    }
    if (cat === 'Pet Shop' && !/pet|c[aã]o|c[aã]es|cachorro|gato|animal|animais|coleira|colar|trela|pelos|ra[cç][aã]o|pata|arranhador|comedor|bebedouro|bebedor|alimentador|mordida/i.test(title)) {
      issues.push('VERIFICAR_CATEGORIA_PET');
      stats.wrongCategory++;
    }

    if (issues.some((i) => i.startsWith('INGLES') || i.startsWith('TITULO') || i.startsWith('PALAVRA') || i.startsWith('HIFEN'))) {
      stats.titleIssues++;
    }
    if (issues.length === 0) stats.ok++;
    else stats.withIssues++;

    audit.push({
      id: p.id,
      slug: p.slug,
      title,
      category: cat,
      cost: Number(p.cost_price) || 0,
      price: Number(p.price) || 0,
      marginPct: p.price > 0 ? Number((((p.price - p.cost_price) / p.price) * 100).toFixed(1)) : 0,
      supplier: p.supplier_name || '',
      hasMarketRule: Boolean(matchedRule),
      marketCapRef: matchedRule ? { maxSale: matchedRule.maxSale, brCost: matchedRule.brCost, sup: matchedRule.sup } : null,
      issues,
    });
  }

  fs.writeFileSync(
    AUDIT_JSON_PATH,
    JSON.stringify({ generatedAt: new Date().toISOString(), stats, byCategory, items: audit }, null, 2),
    'utf8'
  );

  const lines = [
    '==============================================================================',
    `AUDITORIA COMPLETA DE CATALOGO — LOJA TEM DE TUDO (${new Date().toLocaleString('pt-BR')})`,
    `Total: ${stats.total} | OK: ${stats.ok} | Com alertas: ${stats.withIssues}`,
    `Titulos c/ problema: ${stats.titleIssues} | Sem teto de mercado: ${stats.noMarketRule} (>= R$ 50: ${stats.over50NoRule} | >= R$ 80: ${stats.over80NoRule}) | Categoria: ${stats.wrongCategory}`,
    '==============================================================================',
    '',
  ];

  for (const a of audit) {
    const flag = a.issues.length === 0 ? '[OK]' : `[ALERTA: ${a.issues.join(' | ')}]`;
    lines.push(
      `#${String(a.id).padStart(3, '0')} | R$ ${a.price.toFixed(2).padStart(6, ' ')} (custo R$ ${a.cost.toFixed(2).padStart(6, ' ')}, mg ${String(a.marginPct).padStart(4, ' ')}%) | ${a.category.padEnd(18, ' ')} | ${a.title} | ${a.supplier} ${flag}`
    );
  }
  fs.writeFileSync(AUDIT_LOG_PATH, lines.join('\n'), 'utf8');

  return { stats, byCategory, audit };
}

if (require.main === module) {
  const { stats, byCategory, audit } = runCatalogAudit();
  console.log('=== RESUMO AUDITORIA ===');
  console.log(JSON.stringify(stats, null, 2));
  console.log('\n=== POR CATEGORIA ===');
  console.log(JSON.stringify(byCategory, null, 2));
  console.log('\n=== TOP 25 MAIS CAROS SEM TETO DE MERCADO ===');
  audit
    .filter((a) => !a.hasMarketRule)
    .sort((a, b) => b.price - a.price)
    .slice(0, 25)
    .forEach((a) => {
      console.log(`#${a.id} | R$ ${a.price.toFixed(2)} (custo R$ ${a.cost.toFixed(2)}) | ${a.category} | ${a.title}`);
    });
  console.log('\n=== AMOSTRA 15 TITULOS COM ERRO ===');
  audit
    .filter((a) => a.issues.some((i) => i.startsWith('INGLES') || i.startsWith('TITULO') || i.startsWith('PALAVRA') || i.startsWith('HIFEN')))
    .slice(0, 15)
    .forEach((a) => {
      console.log(`#${a.id} | ${a.title} -> ${a.issues.join(', ')}`);
    });
}

module.exports = { runCatalogAudit };
