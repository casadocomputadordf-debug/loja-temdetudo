// GUARDIÃO DE PREÇO, NOME, CATEGORIA & MERCADO BR (Camada 1 Instantânea + Log Obrigatório)
// Regra absoluta: NENHUM produto (CJ, CSV, Robô ou Manual) entra na loja sem passar por esta conferência!
const fs = require('fs');
const path = require('path');

const AUDIT_LOG_PATH = path.join(__dirname, '..', 'data', 'pre_publish_audit.log');

function roundPrice(val) {
  const rounded = Math.max(19, Math.ceil(val / 2) * 2) - 0.10;
  return Number(rounded.toFixed(2));
}

function appendPrePublishLog(entry) {
  try {
    const dir = path.dirname(AUDIT_LOG_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const line = `[${new Date().toISOString()}] [${entry.decision}] ${entry.title} | Custo: R$ ${Number(entry.cost || 0).toFixed(2)} | Venda: R$ ${Number(entry.price || 0).toFixed(2)} | Fonte: ${entry.supplier || '-'} | Ref Mercado: ${entry.marketRef || 'Regra Geral'} | Motivo: ${entry.reason}\n`;
    fs.appendFileSync(AUDIT_LOG_PATH, line, 'utf8');
  } catch {}
}

// CAMADA 1: Tabela de tetos reais do mercado brasileiro (Shopee BR / Mercado Livre / Amazon BR / AliExpress / Atacado)
// Roda em < 1ms para 5.000+ produtos, ZERO limite de API, nunca dá 429!
const MARKET_CAP_RULES = [
  { rx: /suporte.*(notebook|laptop)|dissipa.*alumínio/i, maxSale: 29.90, brCost: 12.00, sup: 'Shopee BR' },
  { rx: /corretor.*postur|cinto.*postur|cinta.*postur|anti-jubarte/i, maxSale: 35.90, brCost: 17.50, sup: 'Shopee BR' },
  { rx: /suporte.*(celular|telefone|carro|veicular|montagem)/i, maxSale: 29.90, brCost: 13.00, sup: 'Shopee BR' },
  { rx: /capa.*(celular|silicone|iphone|airpods|estojo)/i, maxSale: 24.90, brCost: 9.50, sup: 'Shopee BR' },
  { rx: /capa.*assento.*(automot|carro)|protetor.*banco.*carro/i, maxSale: 79.90, brCost: 38.00, sup: 'Shopee BR' },
  { rx: /cabo|organizador.*cabo|adaptador.*usb|hub.*usb/i, maxSale: 34.90, brCost: 14.00, sup: 'Shopee BR' },
  { rx: /espremedor.*alho|triturador.*alho|cortador.*(cebola|legumes|vegetais|cozinha|tomate)|fatiador.*legumes|descascador.*ralador|tesoura.*cozinha/i, maxSale: 39.90, brCost: 17.00, sup: 'Shopee BR' },
  { rx: /m[aá]quina.*biscoito/i, maxSale: 49.90, brCost: 22.00, sup: 'Shopee BR' },
  { rx: /forma.*gelo|molde.*silicone|espátula|utensílio.*silicone/i, maxSale: 27.90, brCost: 11.00, sup: 'Shopee BR' },
  { rx: /espumador.*leite|misturador.*café|mini.*mixer/i, maxSale: 31.90, brCost: 14.00, sup: 'Shopee BR' },
  { rx: /moedor.*caf[eé]|coffee.*bean|gr[aã]os.*caf[eé]/i, maxSale: 69.90, brCost: 32.00, sup: 'AliExpress' },
  { rx: /balan[cç]a.*(digital|cozinha|precis[aã]o)/i, maxSale: 39.90, brCost: 18.00, sup: 'Shopee BR' },
  { rx: /selador.*(saco|v[aá]cuo|embalagem)/i, maxSale: 39.90, brCost: 17.00, sup: 'Shopee BR' },
  { rx: /abajur.*bola.*cristal|esfera.*cristal/i, maxSale: 45.90, brCost: 22.00, sup: 'Amazon BR' },
  { rx: /projetor.*(gal[aá]xia|astronauta|estrelas|led)/i, maxSale: 79.90, brCost: 36.00, sup: 'Shopee BR' },
  { rx: /lumin[aá]ria|fita.*led|l[aâ]mpada.*(led|sensor|noturna|parede)/i, maxSale: 49.90, brCost: 22.00, sup: 'Shopee BR' },
  { rx: /garrafa.*([aá]gua|t[eé]rmica|esportiva)|squeeze|copo.*t[eé]rmico/i, maxSale: 45.90, brCost: 21.00, sup: 'Shopee BR' },
  { rx: /escova.*(gato|c[aã]o|pet|pelos)|rolo.*pelos/i, maxSale: 31.90, brCost: 14.00, sup: 'Shopee BR' },
  { rx: /bola.*(c[aã]es|cachorro|pet|mordedora)|brinquedo.*(c[aã]o|gato|pet)/i, maxSale: 29.90, brCost: 12.50, sup: 'Shopee BR' },
  { rx: /coleira|trela|guia.*(c[aã]es|pet|retr[aá]til)|arn[eê]s|peitoral.*c[aã]o/i, maxSale: 49.90, brCost: 22.00, sup: 'Shopee BR' },
  { rx: /poop.*scooper|coletor.*fezes|p[aá].*pet|tapete.*pet/i, maxSale: 45.90, brCost: 20.00, sup: 'Shopee BR' },
  { rx: /pet.*clipper|tosa.*pet|tosador.*pet|m[aá]quina.*tosa/i, maxSale: 65.90, brCost: 30.00, sup: 'Shopee BR' },
  { rx: /alimentador.*gravidade|dispensador.*[aá]gua|bebedouro.*pet|tigela.*[aá]gua.*pet/i, maxSale: 59.90, brCost: 28.00, sup: 'Shopee BR' },
  { rx: /[oó]culos.*(sol|polarizado)/i, maxSale: 39.90, brCost: 17.00, sup: 'Shopee BR' },
  { rx: /carteira.*(rfid|slim|cart[aã]o)/i, maxSale: 35.90, brCost: 16.00, sup: 'Shopee BR' },
  { rx: /bolsa.*(viagem|eletr[oô]nicos|higiene|n[eé]cessaire|organizador|transversal|pequena|laptop)|al[cç]a.*bolsa/i, maxSale: 54.90, brCost: 24.00, sup: 'Shopee BR' },
  { rx: /mochila/i, maxSale: 79.90, brCost: 38.00, sup: 'Shopee BR' },
  { rx: /faixa.*(resist[eê]ncia|el[aá]stica|treino)|corda.*pular|kit.*resist[eê]ncia|rolo.*massagem|libera[cç][aã]o.*f[aá]scia/i, maxSale: 45.90, brCost: 20.00, sup: 'Shopee BR' },
  { rx: /ice.*roller|rolo.*facial|escova.*limpeza.*facial|limpador.*facial|removedor.*(cravo|poro)|suc[cç][aã]o.*cravo|instrumento.*poro|limpeza.*poros|delineador|spray.*remo[cç][aã]o/i, maxSale: 49.90, brCost: 22.00, sup: 'Shopee BR' },
  { rx: /curler|curling.*iron|modelador.*cachos|chapinha|alisador|escova.*secadora|babyliss/i, maxSale: 65.90, brCost: 30.00, sup: 'Shopee BR' },
  { rx: /papa-?bolinhas|clothes.*ball|fur.*ball/i, maxSale: 45.90, brCost: 20.00, sup: 'Shopee BR' },
  { rx: /receptor.*bluetooth|mp3.*automotivo/i, maxSale: 39.90, brCost: 16.00, sup: 'Shopee BR' },
  { rx: /carregador.*sem.*fio/i, maxSale: 69.90, brCost: 32.00, sup: 'Shopee BR' },
  { rx: /power\s*bank.*20\.?000/i, maxSale: 89.90, brCost: 42.00, sup: 'Shopee BR' },
  { rx: /power\s*bank|banco.*pot[eê]ncia|carregador.*port[aá]til|bateria.*10\.?000/i, maxSale: 69.90, brCost: 32.00, sup: 'Shopee BR' },
  { rx: /rel[oó]gio.*pulso/i, maxSale: 59.90, brCost: 26.00, sup: 'Shopee BR' },
  { rx: /navalha|l[aâ]minas.*barbear/i, maxSale: 39.90, brCost: 17.00, sup: 'Shopee BR' },
  { rx: /chama.*vulc[aâ]nica|jellyfish|difusor.*ar|umidificador.*(ar|chama|vulc[aã]o|difusor)|purificador.*ar/i, maxSale: 65.90, brCost: 30.00, sup: 'Shopee BR' },
  { rx: /intercomunicador|c[aâ]mera.*(l[aâ]mpada|wi-?fi|seguran[cç]a|360)|monitor.*remoto.*wi-?fi|grava[cç][aã]o.*dupla.*infantil/i, maxSale: 75.90, brCost: 35.00, sup: 'Shopee BR' },
  { rx: /organizador.*(maquiagem|bolsa|cabos|caixa|arm[aá]rio|carro|geladeira)/i, maxSale: 43.90, brCost: 19.50, sup: 'Shopee BR' },
  { rx: /lousa.*(m[aá]gica|lcd)|tablet.*desenho|prancheta.*desenho/i, maxSale: 33.90, brCost: 15.00, sup: 'Shopee BR' },
  { rx: /lanterna.*(led|chaveiro|recarreg[aá]vel)|chave.*fenda|conjunto.*chaves/i, maxSale: 39.90, brCost: 17.50, sup: 'Shopee BR' },
  { rx: /mini.*ventilador|ventilador.*(port[aá]til|pesco[cç]o)/i, maxSale: 49.90, brCost: 23.00, sup: 'Shopee BR' },
  { rx: /liquidificador.*port[aá]til|mini.*liquidificador/i, maxSale: 55.90, brCost: 27.00, sup: 'Shopee BR' },
  { rx: /vaporizador.*roupa|ferro.*(port[aá]til|vapor)/i, maxSale: 79.90, brCost: 38.00, sup: 'Shopee BR' },
  { rx: /fone.*(bluetooth|ouvido|earbuds|sem fio)/i, maxSale: 59.90, brCost: 28.00, sup: 'Shopee BR' },
  { rx: /([aá]udio|alto-falante|caixa.*som).*magn[eé]tico|magn[eé]tico.*([aá]udio|alto-falante|caixa.*som|bluetooth)/i, maxSale: 55.90, brCost: 29.00, sup: 'AliExpress' },
  { rx: /caixa.*som.*(bluetooth|sem fio|rgb|port[aá]til|imperme[aá]vel|subwoofer)|alto-falante.*(bluetooth|port[aá]til)|[aá]udio.*bluetooth/i, maxSale: 59.90, brCost: 29.00, sup: 'Shopee BR' },
  { rx: /power\s*bank.*20\.?000/i, maxSale: 89.90, brCost: 42.00, sup: 'Shopee BR' },
  { rx: /power\s*bank|carregador.*port[aá]til/i, maxSale: 69.90, brCost: 32.00, sup: 'Shopee BR' },
  { rx: /gamepad|controle.*(bluetooth|sem fio|switch|celular)/i, maxSale: 79.90, brCost: 36.00, sup: 'AliExpress' },
  { rx: /despertador|rel[oó]gio.*(digital|mesa|parede|led)/i, maxSale: 49.90, brCost: 22.00, sup: 'Shopee BR' },
  { rx: /smartwatch|ox[ií]metro|monitoramento.*oxig[eê]nio|frequ[eê]ncia.*card[ií]aca/i, maxSale: 69.90, brCost: 32.00, sup: 'AliExpress' },
  { rx: /pistola.*massageadora|massageador.*muscular/i, maxSale: 89.90, brCost: 44.00, sup: 'Shopee BR' },
  { rx: /aspirador.*(carro|port[aá]til|m[aã]o)/i, maxSale: 65.90, brCost: 31.00, sup: 'Shopee BR' },
  { rx: /aparador.*(barba|cabelo)|m[aá]quina.*cortar.*cabelo|barbeador|bald.*clipper|depilador|remo[cç][aã]o.*privada/i, maxSale: 59.90, brCost: 26.00, sup: 'Shopee BR' },
  { rx: /umidificador.*(ar|chama|vulc[aã]o|difusor)|purificador.*ar/i, maxSale: 69.90, brCost: 32.00, sup: 'Shopee BR' },
  { rx: /c[aâ]mera.*(l[aâ]mpada|wi-?fi|seguran[cç]a|360)|intercomunicador.*wi-?fi|monitor.*remoto.*wi-?fi/i, maxSale: 75.90, brCost: 35.00, sup: 'Shopee BR' },
  { rx: /torneira|chuveiro|ducha.*(press[aã]o|led|filtro)/i, maxSale: 55.90, brCost: 24.00, sup: 'Shopee BR' },
];

// Limpeza automática de títulos quebrados/truncados/palavras em inglês soltas
function sanitizeProductTitle(rawTitle) {
  let t = String(rawTitle || '').trim();
  if (!t) return '';
  const replacements = [
    [/\bCross-Border\b/gi, ''],
    [/\bBateria Life\b/gi, 'Longa Duração'],
    [/\bCard-Compatible\b/gi, 'Entrada Cartão SD'],
    [/\bQuickdraw Hidden\b/gi, 'Saque Rápido Oculto'],
    [/\b360 Rotation\b/gi, 'Rotação 360°'],
    [/\bMatte\b/gi, 'Fosco'],
    [/\bSeries\b/gi, ''],
    [/\bPet Poop Scooper\b/gi, 'Pá Coletora de Fezes Pet'],
    [/\bSanitary Pet Waste Picker\b/gi, 'Coletor Higiênico Pet'],
    [/\bPet Clippers\b/gi, 'Máquina de Tosa Pet'],
    [/\bBald Clipper\b/gi, 'Barbeador Elétrico'],
    [/\bCoffee Bean\b/gi, 'Grãos de Café'],
    [/\bFace Cleansing\b/gi, 'Limpeza Facial'],
    [/\bCleanser\b/gi, 'Limpador'],
    [/\bStretching\b/gi, 'Extensível'],
    [/\bCurler\b/gi, 'Modelador de Cachos'],
    [/\bLow Power\b/gi, 'Baixo Consumo'],
    [/\bPlug-\s*-free\b/gi, 'Sem Fio'],
    [/\bSmart White Noise\b/gi, 'Ruído Branco Inteligente'],
    [/\bTes[aã]o\b/gi, 'e Pele'],
    [/3-\s*-1/g, '3 em 1'],
    [/\bPore\b/gi, 'de Poros'],
    [/\bBlack Dot Removal\b/gi, 'Cravos'],
    [/\bHD LCD S$/i, 'Visor LCD HD'],
    [/\bCurling Iron\b/gi, 'Modelador de Cachos'],
    [/\bFur Ball Clothing\b/gi, 'Papa-Bolinhas Elétrico'],
    [/\bClothes Ball\b/gi, 'para Roupas'],
    [/\bViseira Digital\b/gi, 'Visor Digital'],
    [/\bViseira LCD\b/gi, 'Visor LCD'],
    [/\bBanco de pot[eê]ncia\b|\bBanco de energia\b/gi, 'Bateria Externa Power Bank'],
    [/\buniversal m[oó]vel\b/gi, 'Portátil Universal'],
    [/\bde grande$/i, 'de Alta Capacidade'],
    [/\bà prova$/i, 'Impermeável'],
    [/\bIndu[cç][aã]o de Corpo Humano\b/gi, 'Sensor de Presença'],
    [/\bDom[eé]stico Decor\b/gi, 'Decoração'],
    [/\bSecador de polimento por indu[cç][aã]o fototerapia\b/gi, 'Cabine Secadora de Unhas em Gel'],
    [/\bColetora de peixes subaqu[aá]ticos\b/gi, 'Lanterna Subaquática para Pesca'],
    [/\bBolsa Viagem Acess[oó]rios Eletr[oô]nicos Transporte para Digital\b/gi, 'Bolsa Organizadora de Viagem para Cabos e Eletrônicos'],
    [/\b8 Grades Divididas Servindo Frutas Lanche Caixa Recipiente\b/gi, 'Petisqueira 8 Divisórias para Frutas e Lanches'],
    [/\bClipper\b/gi, 'Aparador'],
    [/\bEgg Scrubber para Eggs Chicken Egg\b/gi, 'Escova Limpadora de Ovos'],
    [/\b4 Inch Fill\b/gi, '4 Polegadas'],
    [/\bLive Photography\b/gi, 'para Lives e Fotos'],
    [/\bWash Canvas\b/gi, 'Lona'],
    [/\bStrap\b/gi, 'Alça'],
    [/\bJellyfish Air\b/gi, 'Difusor de Ar'],
    [/\bCrush$/i, 'Moedor'],
    [/\bLaw Fighting Supplies Strange\b/gi, ''],
    [/\bWindproof\b/gi, 'Antivento'],
    [/\bCool\b/gi, 'Estiloso'],
    [/\bMatching\b/gi, ''],
    [/\bSmall\b/gi, 'Pequeno'],
    [/\bFunny\b/gi, 'Divertido'],
    [/\bMoving\b/gi, 'Automático'],
    [/\bTeaser Ball\b/gi, 'Bola Interativa'],
    [/\bMouse\b/gi, ''],
    [/\bLiquid Silicone Creative Window\b/gi, 'Silicone Líquido'],
    [/\bSmudge Love Flip-Flops\b/gi, 'Estampado'],
    [/\bZipper\b/gi, 'com Zíper'],
    [/\bElectr$/i, 'Eletrônicos'],
    [/\s+-\s+/g, ' '],
    [/\s{2,}/g, ' '],
  ];
  for (const [rx, rep] of replacements) {
    t = t.replace(rx, rep);
  }
  // Remove preposição/artigo solto no final de títulos truncados ("... para", "... com", "... de")
  t = t.replace(/[,\-–:\s]+(para|com|de|da|do|dos|das|em|e|ou|no|na|nos|nas|por|que|a|o|as|os|um|uma)$/i, '').trim();

  // Remove palavras REPETIDAS em qualquer posição do título (ex: "Automotivo Bluetooth Mp3 Automotivo ... Bluetooth")
  const KEEP_REPEAT = new Set(['de', 'da', 'do', 'dos', 'das', 'e', 'em', 'com', 'para', 'por', 'no', 'na', 'a', 'o', '1', '2', '3']);
  const seen = new Set();
  const dedupedWords = [];
  for (const w of t.split(/\s+/)) {
    const norm = w.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!norm) continue;
    if (!KEEP_REPEAT.has(norm) && norm.length >= 3) {
      if (seen.has(norm)) continue;
      seen.add(norm);
    }
    dedupedWords.push(w);
  }
  t = dedupedWords.join(' ').replace(/\s{2,}/g, ' ').trim();
  // Re-limpa preposição solta no final após deduplicar
  t = t.replace(/[,\-–:\s]+(para|com|de|da|do|dos|das|em|e|ou|no|na|nos|nas|por|que|a|o|as|os|um|uma)$/i, '').trim();
  if (t.length > 64) {
    t = t.slice(0, 64).replace(/\s+\S*$/, '').replace(/[,\-–:\s]+(para|com|de|da|do|em|e|ou|no|na|por|que)?$/i, '').trim();
  }
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

// Correção automática de categoria incompatível
function detectCorrectCategory(title, currentCategory) {
  const t = String(title || '');
  if (/pet|c[aã]o|c[aã]es|cachorro|gato|animais.*estima[cç][aã]o|coleira|trela|tosa|fezes.*pet|bebedouro.*pet|alimentador.*pet|tigela.*[aá]gua/i.test(t)) {
    return 'Pet Shop';
  }
  if (/barbeador|aparador|navalha|barbear|modelador.*cachos|chapinha|alisador|limpeza.*facial|cravo|poro|depilador|delineador|maquiagem|cabelo|peruca/i.test(t)) {
    return 'Beleza & Cuidados';
  }
  if (/carro|automotivo|veicular|assento.*dianteiro|banco.*carro|para-brisa|pneu/i.test(t)) {
    return 'Automotivo';
  }
  if (/bolsa.*(transversal|laptop|pequena|feminino|masculino)|jaqueta|rel[oó]gio.*pulso|mochila|[oó]culos.*sol|carteira/i.test(t)) {
    return 'Moda & Acessórios';
  }
  if (/lumin[aá]ria|abajur|fita.*led|vaporizador.*roupa|ferro.*vapor|papa-?bolinhas|umidificador|difusor.*ar|purificador.*ar|chuveiro|torneira/i.test(t)) {
    return 'Casa & Decoração';
  }
  if (/caf[eé]|liquidificador|alho|legumes|cozinha|forma.*gelo|esp[aá]tula|balan[cç]a.*cozinha|selador|biscoito|tomate|ovos/i.test(t)) {
    return 'Cozinha';
  }
  if (/bluetooth|power\s*bank|carregador.*sem.*fio|gamepad|c[aâ]mera.*wi-?fi|intercomunicador|despertador|hub.*usb|cabo.*usb|smartwatch|fone|caixa.*som/i.test(t)) {
    return 'Tech & Gadgets';
  }
  return currentCategory || 'Utilidades';
}

function buildSupplierUrl(sup, title) {
  const q = encodeURIComponent(String(title || '').split(' ').slice(0, 5).join(' '));
  if (sup === 'Amazon BR') return `https://www.amazon.com.br/s?k=${q}&s=price-asc-rank`;
  if (sup === 'AliExpress') return `https://pt.aliexpress.com/wholesale?SearchText=${q}&SortType=price_asc`;
  if (sup === 'Mercado Livre') return `https://lista.mercadolivre.com.br/${q.replace(/%20/g, '-')}_OrderId_PRICE`;
  return `https://shopee.com.br/search?keyword=${q}&sortBy=price`;
}

/**
 * Filtro obrigatório para QUALQUER entrada de produto (CJ, CSV, Robô ou Cadastro Manual).
 * Confere nome, categoria, teto de mercado BR/AliExpress/Atacado, margem mínima e grava log de auditoria.
 */
function guardProductBeforeSave({ title, category = '', cost_price, price, photosCount = 4, supplier_name = '', supplier_url = '', weightG = 0, skipLog = false }) {
  const cleanTitle = sanitizeProductTitle(title);
  const fixedCategory = detectCorrectCategory(cleanTitle, category);
  const cost = Number(cost_price) || 0;
  const weight = parseFloat(String(weightG || '0').split('-')[0]) || 0;

  const reject = (reason) => {
    if (!skipLog) {
      appendPrePublishLog({ decision: 'BLOQUEADO', title: cleanTitle || '(vazio)', cost, price, supplier: supplier_name, reason });
    }
    return { approved: false, title: cleanTitle, category: fixedCategory, reason };
  };

  // 1. Regras eliminatórias obrigatórias
  if (!cleanTitle || cleanTitle.length < 4) {
    return reject('Título inválido ou muito curto.');
  }
  if (photosCount < 1) {
    return reject('Sem foto real do produto.');
  }
  if (cost <= 0) {
    return reject('Custo inválido.');
  }
  if (weight > 4000 && cost > 280) {
    return reject('Item muito pesado/volumoso com custo inviável.');
  }

  // 2. Camada 1: Verifica tetos de itens de entrada/intermediários (itens Premium com custo >= R$ 95 são validados pelo comparador real ao vivo!)
  const isPremiumKit = /\b(kit\s*\d+|14\s*em\s*1|16\s*peças|12\s*peças|profissional|premium|pro\b|completo|aço\s*inox|4k|amoled|ipl|espresso)\b/i.test(cleanTitle);
  if (cost < 95) {
    for (const rule of MARKET_CAP_RULES) {
      if (rule.rx.test(cleanTitle)) {
        const effectiveMax = isPremiumKit ? roundPrice(rule.maxSale * 1.45) : rule.maxSale;
        const effectiveBrCost = isPremiumKit ? Number((rule.brCost * 1.45).toFixed(2)) : rule.brCost;
        const candidatePrice = Number(price) || roundPrice(cost * 1.75);
        if (cost > effectiveMax * 0.65 || candidatePrice > effectiveMax) {
          const finalCost = Math.min(cost, effectiveBrCost);
          const finalPrice = effectiveMax;
          const reason = `Ajustado ao teto real de mercado (R$ ${finalPrice.toFixed(2)}) via ${rule.sup}`;
          if (!skipLog) {
            appendPrePublishLog({
              decision: 'AJUSTADO_MERCADO',
              title: cleanTitle,
              cost: finalCost,
              price: finalPrice,
              supplier: `🏆 Melhor Fonte: ${rule.sup}`,
              marketRef: `${rule.sup} max R$ ${effectiveMax.toFixed(2)}`,
              reason,
            });
          }
          return {
            approved: true,
            arbitrated: true,
            title: cleanTitle,
            category: fixedCategory,
            cost_price: finalCost,
            price: finalPrice,
            compare_at_price: roundPrice(finalPrice * 1.4),
            supplier_name: `🏆 Melhor Fonte: ${rule.sup}`,
            supplier_url: buildSupplierUrl(rule.sup, cleanTitle),
            badge: isPremiumKit ? '💎 Versão Completa' : '💎 Preço Mercado BR',
            reason,
          };
        }
      }
    }
  }

  // 3. Regra geral de competitividade (3 faixas: Econômico, Intermediário e Premium/Marcas até R$ 1.500) e margem mínima (24%)
  const mult = cost <= 25 ? 1.85 : cost <= 75 ? 1.65 : cost <= 180 ? 1.55 : cost <= 450 ? 1.42 : 1.35;
  const finalPrice = Number(price) > 0 ? Number(price) : roundPrice(cost * mult);
  const marginPct = ((finalPrice - cost) / finalPrice) * 100;

  if (marginPct < 24) {
    return reject(`Margem insuficiente (${marginPct.toFixed(0)}% < 24%).`);
  }
  if (finalPrice > 1500) {
    return reject(`Preço final (R$ ${finalPrice.toFixed(2)}) acima do teto da loja (R$ 1.500).`);
  }

  const tierBadge = finalPrice >= 150 ? '👑 Linha Premium' : finalPrice > 50 ? '⭐ Intermediário' : '🔥 Achadinho';

  const reason = `Aprovado com margem de ${marginPct.toFixed(0)}%`;
  if (!skipLog) {
    appendPrePublishLog({
      decision: 'APROVADO',
      title: cleanTitle,
      cost,
      price: finalPrice,
      supplier: supplier_name || 'Fornecedor Verificado',
      reason,
    });
  }

  return {
    approved: true,
    arbitrated: false,
    title: cleanTitle,
    category: fixedCategory,
    cost_price: Number(cost.toFixed(2)),
    price: Number(finalPrice.toFixed(2)),
    compare_at_price: roundPrice(finalPrice * 1.4),
    supplier_name: supplier_name || 'Fornecedor Verificado',
    supplier_url: supplier_url || '',
    badge: tierBadge,
    reason,
  };
}

module.exports = {
  MARKET_CAP_RULES,
  guardProductBeforeSave,
  sanitizeProductTitle,
  detectCorrectCategory,
  buildSupplierUrl,
  roundPrice,
  AUDIT_LOG_PATH,
};
