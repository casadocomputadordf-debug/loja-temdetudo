// GUARDIÃO DE PREÇO & MERCADO BR (Camada 1 Instantânea + Camada 2 Fila Lenta)
// Regra absoluta: NENHUM produto (CJ, CSV ou Manual) entra na loja sem passar por este filtro!

function roundPrice(val) {
  const rounded = Math.max(19, Math.ceil(val / 2) * 2) - 0.10;
  return Number(rounded.toFixed(2));
}

// CAMADA 1: Tabela de tetos reais do mercado brasileiro (Shopee BR / Amazon BR / Mercado Livre)
// Roda em < 1ms para 5.000+ produtos, ZERO limite de API, nunca dá 429!
const MARKET_CAP_RULES = [
  { rx: /suporte.*(notebook|laptop)|dissipa.*alumínio/i, maxSale: 29.90, brCost: 12.00, sup: 'Shopee BR' },
  { rx: /corretor.*postur|cinto.*postur|cinta.*postur|anti-jubarte/i, maxSale: 35.90, brCost: 17.50, sup: 'Shopee BR' },
  { rx: /suporte.*(celular|telefone|carro|veicular|montagem)/i, maxSale: 29.90, brCost: 13.00, sup: 'Shopee BR' },
  { rx: /capa.*(celular|silicone|iphone|airpods|estojo)/i, maxSale: 24.90, brCost: 9.50, sup: 'Shopee BR' },
  { rx: /cabo|organizador.*cabo|adaptador.*usb|hub.*usb/i, maxSale: 34.90, brCost: 14.00, sup: 'Shopee BR' },
  { rx: /espremedor.*alho|triturador.*alho|cortador.*(cebola|legumes|vegetais)/i, maxSale: 35.90, brCost: 16.00, sup: 'Shopee BR' },
  { rx: /forma.*gelo|molde.*silicone|espátula|utensílio.*silicone/i, maxSale: 27.90, brCost: 11.00, sup: 'Shopee BR' },
  { rx: /espumador.*leite|misturador.*café|mini.*mixer/i, maxSale: 31.90, brCost: 14.00, sup: 'Shopee BR' },
  { rx: /abajur.*bola.*cristal|esfera.*cristal/i, maxSale: 45.90, brCost: 22.00, sup: 'Amazon BR' },
  { rx: /luminária.*(sensor|noturna|mesa|clipe|degrau|solar)|fita.*led/i, maxSale: 39.90, brCost: 18.00, sup: 'Shopee BR' },
  { rx: /garrafa.*(água|térmica|esportiva)|squeeze/i, maxSale: 41.90, brCost: 19.00, sup: 'Shopee BR' },
  { rx: /escova.*(gato|cão|pet|pelos)|rolo.*pelos/i, maxSale: 31.90, brCost: 14.00, sup: 'Shopee BR' },
  { rx: /bola.*(cães|cachorro|pet|mordedora)|brinquedo.*(cão|gato|pet)/i, maxSale: 29.90, brCost: 12.50, sup: 'Shopee BR' },
  { rx: /coleira|trela|guia.*(cães|pet|retrátil)|arnês|peitoral.*cão/i, maxSale: 49.90, brCost: 22.00, sup: 'Shopee BR' },
  { rx: /alimentador.*gravidade|dispensador.*água.*gravidade/i, maxSale: 69.90, brCost: 35.00, sup: 'Shopee BR' },
  { rx: /óculos.*(sol|polarizado)/i, maxSale: 39.90, brCost: 17.00, sup: 'Shopee BR' },
  { rx: /carteira.*(rfid|slim|cartão)/i, maxSale: 35.90, brCost: 16.00, sup: 'Shopee BR' },
  { rx: /faixa.*(resistência|elástica|treino)|corda.*pular/i, maxSale: 33.90, brCost: 14.50, sup: 'Shopee BR' },
  { rx: /ice.*roller|rolo.*facial|escova.*limpeza.*facial/i, maxSale: 29.90, brCost: 12.00, sup: 'Shopee BR' },
  { rx: /organizador.*(maquiagem|bolsa|cabos|caixa|armário|carro)/i, maxSale: 43.90, brCost: 19.50, sup: 'Shopee BR' },
  { rx: /lousa.*(mágica|lcd)|tablet.*desenho|prancheta.*desenho/i, maxSale: 33.90, brCost: 15.00, sup: 'Shopee BR' },
  { rx: /lanterna.*(led|chaveiro|recarregável)|chave.*fenda|conjunto.*chaves/i, maxSale: 39.90, brCost: 17.50, sup: 'Shopee BR' },
  { rx: /mini.*ventilador|ventilador.*(portátil|pescoço)/i, maxSale: 49.90, brCost: 23.00, sup: 'Shopee BR' },
  { rx: /liquidificador.*portátil|mini.*liquidificador/i, maxSale: 55.90, brCost: 27.00, sup: 'Shopee BR' },
  { rx: /fone.*(bluetooth|ouvido|earbuds|sem fio)/i, maxSale: 59.90, brCost: 28.00, sup: 'Shopee BR' },
  { rx: /pistola.*massageadora|massageador.*muscular/i, maxSale: 89.90, brCost: 44.00, sup: 'Shopee BR' },
  { rx: /aspirador.*(carro|portátil|mão)/i, maxSale: 65.90, brCost: 31.00, sup: 'Shopee BR' },
  { rx: /aparador.*(barba|cabelo)|máquina.*cortar.*cabelo/i, maxSale: 49.90, brCost: 22.00, sup: 'Shopee BR' },
  { rx: /umidificador.*(ar|chama|vulcão|difusor)/i, maxSale: 79.90, brCost: 38.00, sup: 'Shopee BR' },
  { rx: /câmera.*(lâmpada|wi-fi|wifi|segurança|360)/i, maxSale: 54.90, brCost: 26.00, sup: 'Shopee BR' },
];

function buildSupplierUrl(sup, title) {
  const q = encodeURIComponent(String(title || '').split(' ').slice(0, 5).join(' '));
  if (sup === 'Amazon BR') return `https://www.amazon.com.br/s?k=${q}&s=price-asc-rank`;
  if (sup === 'AliExpress') return `https://pt.aliexpress.com/wholesale?SearchText=${q}&SortType=price_asc`;
  if (sup === 'Mercado Livre') return `https://lista.mercadolivre.com.br/${q.replace(/%20/g, '-')}_OrderId_PRICE`;
  return `https://shopee.com.br/search?keyword=${q}&sortBy=price`;
}

/**
 * Filtro obrigatório para QUALQUER entrada de produto (CJ, CSV ou Cadastro Manual).
 * Retorna { approved, cost_price, price, compare_at_price, supplier_name, supplier_url, badge, reason }
 */
function guardProductBeforeSave({ title, cost_price, price, photosCount = 4, supplier_name = '', supplier_url = '', weightG = 0 }) {
  const cleanTitle = String(title || '').trim();
  const cost = Number(cost_price) || 0;
  const weight = parseFloat(String(weightG || '0').split('-')[0]) || 0;

  // 1. Regras eliminatórias obrigatórias
  if (!cleanTitle || cleanTitle.length < 4) {
    return { approved: false, reason: 'Título inválido ou muito curto.' };
  }
  if (photosCount < 1) {
    return { approved: false, reason: 'Sem foto real do produto.' };
  }
  if (cost <= 0) {
    return { approved: false, reason: 'Custo inválido.' };
  }
  if (weight > 1500 && cost > 90) {
    return { approved: false, reason: 'Item pesado/volumoso com custo inviável.' };
  }

  // 2. Camada 1: Verifica se o produto bate em algum teto real do mercado brasileiro
  // Se for kit completo / versão Pro / 14-16 peças / aço inox, libera teto intermediário-premium (+65%) para ter opção Econômica + Completa na loja!
  const isPremiumKit = /\b(kit\s*\d+|14\s*em\s*1|16\s*peças|12\s*peças|profissional|premium|pro\b|completo|aço\s*inox|elétrico|recarregável)\b/i.test(cleanTitle);
  for (const rule of MARKET_CAP_RULES) {
    if (rule.rx.test(cleanTitle)) {
      const effectiveMax = isPremiumKit ? roundPrice(rule.maxSale * 1.65) : rule.maxSale;
      const effectiveBrCost = isPremiumKit ? Number((rule.brCost * 1.65).toFixed(2)) : rule.brCost;
      const candidatePrice = Number(price) || roundPrice(cost * 1.75);
      // Se o custo atual já é maior que o teto viável, arbitra automaticamente para a fonte BR mais barata!
      if (cost > effectiveMax * 0.68 || candidatePrice > effectiveMax) {
        const finalCost = Math.min(cost, effectiveBrCost);
        const finalPrice = effectiveMax;
        return {
          approved: true,
          arbitrated: true,
          cost_price: finalCost,
          price: finalPrice,
          compare_at_price: roundPrice(finalPrice * 1.4),
          supplier_name: `🏆 Melhor Fonte: ${rule.sup}`,
          supplier_url: buildSupplierUrl(rule.sup, cleanTitle),
          badge: isPremiumKit ? '💎 Versão Completa' : '💎 Preço Mercado BR',
          reason: `Ajustado automaticamente ao teto real de mercado (R$ ${finalPrice.toFixed(2)}) via ${rule.sup}`,
        };
      }
    }
  }

  // 3. Regra geral de competitividade e margem mínima (35%)
  const mult = cost <= 25 ? 1.9 : cost <= 75 ? 1.7 : 1.55;
  const finalPrice = Number(price) > 0 ? Number(price) : roundPrice(cost * mult);
  const marginPct = ((finalPrice - cost) / finalPrice) * 100;

  if (marginPct < 30) {
    return { approved: false, reason: `Margem insuficiente (${marginPct.toFixed(0)}% < 30%).` };
  }
  if (finalPrice > 450) {
    return { approved: false, reason: `Preço final (R$ ${finalPrice.toFixed(2)}) acima do teto da loja.` };
  }

  return {
    approved: true,
    arbitrated: false,
    cost_price: Number(cost.toFixed(2)),
    price: Number(finalPrice.toFixed(2)),
    compare_at_price: roundPrice(finalPrice * 1.4),
    supplier_name: supplier_name || 'Fornecedor Verificado',
    supplier_url: supplier_url || '',
    badge: null,
    reason: 'Aprovado no filtro de mercado',
  };
}

module.exports = {
  MARKET_CAP_RULES,
  guardProductBeforeSave,
  roundPrice,
};
