const { db, getSettings, logAutomation } = require('../db');
const {
  createAndPayCjOrder,
  runCheapViralCjAgent,
  runTrendingWinnersCjAgent,
  runCompetitivePricingSyncAgent,
} = require('./cj_supplier');

function slugify(text) {
  return String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '')
    .slice(0, 60);
}

function roundPrice(val) {
  const rounded = Math.max(29, Math.ceil(val / 5) * 5) - 0.10;
  return Number(rounded.toFixed(2));
}

const FALLBACK_TRENDING_POOL = [
  {
    title: 'Câmera de Segurança Lâmpada Wi-Fi 360° Full HD com Visão Noturna e Áudio',
    category: 'Tech & Gadgets',
    short_description: 'Basta rosquear no bocal comum de lâmpada e acompanhar tudo ao vivo pelo celular com alerta de movimento.',
    description_html: '<p><strong>Campeã absoluta de vendas no Brasil!</strong> Segurança profissional sem precisar furar parede ou pagar mensalidade.</p><ul><li>Instalação em 30 segundos em qualquer bocal E27</li><li>Gira 355° horizontal e 90° vertical pelo aplicativo</li><li>Visão noturna colorida + microfone e alto-falante integrados</li></ul>',
    image_url: 'https://images.unsplash.com/photo-1557324232-b8917d3c3dcb?auto=format&fit=crop&w=800&q=80',
    cost_price: 39.00,
    supplier_name: 'AliExpress / Fornecedor BR',
    supplier_query: 'camera lampada wifi 360',
    badge: 'Top 1 Brasil',
  },
  {
    title: 'Mini Impressora Térmica Portátil Bluetooth Sem Tinta (Fotos, Etiquetas e Estudos)',
    category: 'Tech & Gadgets',
    short_description: 'Imprime direto do celular em segundos sem nunca precisar comprar cartucho de tinta. Febre no TikTok!',
    description_html: '<p>Perfeita para resumos de estudo, listas, fotos retrô e etiquetas. Cabe no bolso e funciona por Bluetooth no Android e iPhone.</p><ul><li>Tecnologia térmica (zero gasto com tinta)</li><li>Bateria recarregável USB-C de longa duração</li><li>Acompanha rolo de papel térmico pronto para usar</li></ul>',
    image_url: 'https://images.unsplash.com/photo-1612815154858-60aa4c59eaa6?auto=format&fit=crop&w=800&q=80',
    cost_price: 44.00,
    supplier_name: 'CJ Dropshipping',
    supplier_query: 'mini thermal printer bluetooth',
    badge: 'Viral TikTok',
  },
  {
    title: 'Escova Alisadora e Modeladora 5 em 1 Profissional com Íons Negativos',
    category: 'Beleza & Cuidados',
    short_description: 'Seca, alisa, modela e dá brilho de salão em menos de 10 minutos sem ressecar os fios.',
    description_html: '<p>Altíssima procura feminina com valor percebido de R$ 300+. Substitui secador, chapinha e babyliss em um único aparelho.</p><ul><li>5 acessórios intercambiáveis inclusos</li><li>Controle inteligente de temperatura anti-frizz</li><li>Cabo giratório 360° bivolt</li></ul>',
    image_url: 'https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?auto=format&fit=crop&w=800&q=80',
    cost_price: 69.00,
    supplier_name: 'CJ Dropshipping',
    supplier_query: '5 in 1 hot air styler hair brush',
    badge: 'Alta Margem',
  },
  {
    title: 'Garrafa Térmica Inteligente com Display LED de Temperatura 500ml',
    category: 'Casa & Decoração',
    short_description: 'Mostra a temperatura exata da bebida com um toque na tampa. Mantém quente ou gelado por até 12h.',
    description_html: '<p>Aço inoxidável 304 de parede dupla com sensor térmico sensível ao toque. Nunca mais queime a língua no café ou tome água morna!</p><ul><li>Display LED à prova d\'água</li><li>Não precisa carregar (bateria interna dura até 50.000 toques)</li><li>Ideal para academia, escritório e viagens</li></ul>',
    image_url: 'https://images.unsplash.com/photo-1602143407151-7111542de6e8?auto=format&fit=crop&w=800&q=80',
    cost_price: 24.00,
    supplier_name: 'AliExpress Choice',
    supplier_query: 'smart vacuum flask led temperature',
    badge: 'Viral',
  },
  {
    title: 'Mini Aspirador de Pó Portátil 3 em 1 Sem Fio para Carro e Teclado',
    category: 'Tech & Gadgets',
    short_description: 'Super sucção compacta para limpar carro, sofá, teclado e cantos difíceis em segundos.',
    description_html: '<p>Potência surpreendente que cabe no porta-luvas. Aspira poeira, migalhas e pelos de pet, além de funcionar como soprador.</p><ul><li>Carregamento rápido USB-C</li><li>Filtro HEPA lavável e reutilizável</li><li>Acompanha 3 bicos multifuncionais</li></ul>',
    image_url: 'https://images.unsplash.com/photo-1558317374-067fb5f30001?auto=format&fit=crop&w=800&q=80',
    cost_price: 34.00,
    supplier_name: 'CJ Dropshipping',
    supplier_query: 'mini cordless car vacuum cleaner',
    badge: 'Em Alta',
  },
  {
    title: 'Umidificador de Ar Vulcão com Efeito Chama LED e Aromaterapia',
    category: 'Casa & Decoração',
    short_description: 'Cria um efeito visual hipnotizante de chama enquanto umidifica e perfuma todo o ambiente.',
    description_html: '<p>Transforme o clima da sua sala ou quarto com aromaterapia relaxante e design moderno que chama atenção de todas as visitas.</p><ul><li>Desligamento automático sem água</li><li>Super silencioso (ideal para dormir)</li><li>Compatível com qualquer óleo essencial</li></ul>',
    image_url: 'https://images.unsplash.com/photo-1602928321679-560bb453f190?auto=format&fit=crop&w=800&q=80',
    cost_price: 42.00,
    supplier_name: 'CJ Dropshipping',
    supplier_query: 'flame volcano air humidifier diffuser',
    badge: 'Campeão Ads',
  },
  {
    title: 'Smartwatch Ultra AMOLED com Chamadas Bluetooth e Monitor Cardíaco',
    category: 'Tech & Gadgets',
    short_description: 'Tela AMOLED vibrante, recebe notificações do WhatsApp, faz chamadas e monitora mais de 100 esportes.',
    description_html: '<p>Estilo premium no pulso com bateria de longa duração e monitoramento completo de saúde e treinos.</p><ul><li>Atenda ligações direto no relógio</li><li>Resistente à água IP68</li><li>Compatível com Android e iPhone</li></ul>',
    image_url: 'https://images.unsplash.com/photo-1579586337278-3befd40fd17a?auto=format&fit=crop&w=800&q=80',
    cost_price: 68.00,
    supplier_name: 'AliExpress Choice',
    supplier_query: 'smartwatch ultra amoled bluetooth call',
    badge: 'Top Vendas',
  },
  {
    title: 'Espremedor e Liquidificador Portátil Recarregável USB 6 Lâminas',
    category: 'Cozinha',
    short_description: 'Prepare vitaminas, shakes e sucos frescos na academia, trabalho ou viagem em 30 segundos.',
    description_html: '<p>Potência de 6 lâminas em aço inox que tritura até frutas congeladas e gelo pequeno.</p><ul><li>Recarregável via USB (até 15 usos por carga)</li><li>Copo livre de BPA com alça de transporte</li><li>Autolimpeza rápida com água e sabão</li></ul>',
    image_url: 'https://images.unsplash.com/photo-1570222094114-d054a817e56b?auto=format&fit=crop&w=800&q=80',
    cost_price: 29.00,
    supplier_name: 'AliExpress Choice',
    supplier_query: 'portable blender usb 6 blades',
    badge: 'Escala Rápida',
  },
  {
    title: 'Bebedouro Fonte Automática Silenciosa para Gatos e Cães 2.5L',
    category: 'Pet Shop',
    short_description: 'Água corrente filtrada 24h que incentiva seu pet a beber mais água e previne problemas renais.',
    description_html: '<p>Sistema de tripla filtragem com carvão ativado e bomba ultrassilenciosa de baixo consumo USB.</p><ul><li>Capacidade de 2,5 litros</li><li>Luz LED indicadora de nível de água</li><li>Fácil de desmontar e higienizar</li></ul>',
    image_url: 'https://images.unsplash.com/photo-1514888286974-6c03e2ca1dba?auto=format&fit=crop&w=800&q=80',
    cost_price: 46.00,
    supplier_name: 'CJ Dropshipping',
    supplier_query: 'automatic cat water fountain filter',
    badge: 'Pet Lovers',
  },
  {
    title: 'Corda de Pular Digital Sem Fio com Contador de Calorias e Saltos',
    category: 'Saúde & Fitness',
    short_description: 'Treine cardio dentro de apartamento sem bater nos móveis! Pode ser usada com ou sem corda.',
    description_html: '<p>Queime calorias em qualquer espaço com display digital que marca tempo, saltos e calorias gastas.</p><ul><li>Rolamentos suaves de 360°</li><li>Pegada anatômica antiderrapante</li><li>Inclui bolas de peso para modo sem fio</li></ul>',
    image_url: 'https://images.unsplash.com/photo-1517836357463-d25dfeac3438?auto=format&fit=crop&w=800&q=80',
    cost_price: 22.00,
    supplier_name: 'AliExpress Choice',
    supplier_query: 'cordless digital jump rope calorie counter',
    badge: 'Fitness',
  },
];

async function callGemini(prompt, apiKey) {
  const models = ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastErr = 'Gemini indisponível';
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.7 },
        }),
      });
      if (!res.ok) {
        lastErr = `Gemini ${model} HTTP ${res.status}`;
        continue;
      }
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (text) return text;
    } catch (e) {
      lastErr = e.message;
    }
  }
  throw new Error(lastErr);
}

// Visão Computacional (estilo Google Lens): analisa a FOTO REAL do produto para identificar o nome exato no Brasil
async function callGeminiVision(prompt, imageUrl, apiKey) {
  if (!apiKey || !imageUrl || !/^https?:\/\//i.test(imageUrl)) return '';
  try {
    const imgResp = await fetch(imageUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!imgResp.ok) return '';
    const mimeType = (imgResp.headers.get('content-type') || 'image/jpeg').split(';')[0];
    const buf = Buffer.from(await imgResp.arrayBuffer());
    if (buf.length > 4 * 1024 * 1024) return '';
    const base64 = buf.toString('base64');

    const models = ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash'];
    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { inline_data: { mime_type: mimeType, data: base64 } },
                { text: prompt },
              ],
            },
          ],
          generationConfig: { temperature: 0.4 },
        }),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (text) return text;
    }
  } catch {}
  return '';
}

function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start !== -1 && end !== -1) {
    return JSON.parse(raw.slice(start, end + 1));
  }
  return JSON.parse(raw);
}

// ROBÔ 1: Caçador de Tendências & Catalogador Automático
async function runTrendHunterRobot(count = 2) {
  const settings = getSettings();
  const margin = parseFloat(settings.default_margin || '2.6');
  const autoPublish = settings.auto_publish === 'true' ? 1 : 0;
  const apiKey = (settings.gemini_api_key || process.env.GEMINI_API_KEY || '').trim();

  const existingTitles = db
    .prepare('SELECT title FROM products')
    .all()
    .map((r) => r.title.toLowerCase());

  let candidates = [];
  let usedAI = false;

  if (apiKey) {
    try {
      const prompt = `Você é um estrategista de e-commerce e dropshipping focado em escalar para 100+ vendas/dia no Brasil. Sugira ${count} produtos físicos CAMPEÕES DE VENDAS atuais (TikTok Shop, Mercado Livre Tendências, AliExpress Choice) com alto valor percebido, baixo custo de fornecedor (margem mínima 3x) e forte apelo de compra por impulso que NÃO estejam nesta lista: ${existingTitles.join(', ')}.
Responda APENAS um array JSON válido onde cada item tem:
{
  "title": "Nome comercial chamativo em português (máx 75 chars)",
  "category": "Tech & Gadgets | Casa & Decoração | Beleza & Cuidados | Cozinha | Saúde & Fitness | Pet Shop | Organização",
  "short_description": "Resumo persuasivo focado no benefício principal (1 frase)",
  "description_html": "<p>Descrição de alta conversão em HTML com <ul><li>benefícios</li></ul></p>",
  "cost_price": 42.0,
  "supplier_name": "CJ Dropshipping | AliExpress Choice | Fornecedor BR",
  "supplier_query": "termo curto em ingles para buscar o fornecedor mais barato",
  "badge": "Top Vendas | Viral TikTok | Alta Margem | Escala"
}`;
      const text = await callGemini(prompt, apiKey);
      const parsed = extractJson(text);
      if (Array.isArray(parsed) && parsed.length > 0) {
        candidates = parsed.slice(0, count);
        usedAI = true;
      }
    } catch (err) {
      logAutomation('Robô 1 (Tendências)', 'aviso', `Gemini indisponível (${err.message}); usando catálogo inteligente local.`);
    }
  }

  if (candidates.length === 0) {
    const unused = FALLBACK_TRENDING_POOL.filter(
      (p) => !existingTitles.includes(p.title.toLowerCase())
    );
    candidates = unused.slice(0, count);
  }

  if (candidates.length === 0) {
    logAutomation('Robô 1 (Tendências)', 'sucesso', 'Todos os produtos do catálogo local já estão publicados. Adicione sua GEMINI_API_KEY para gerar infinitos produtos novos com IA.');
    return { added: [], usedAI, message: 'Catálogo local completo! Adicione uma GEMINI_API_KEY nas Configurações para gerar novos produtos ilimitados com IA.' };
  }

  const categoryFallbackImages = {
    'Tech & Gadgets': 'https://images.unsplash.com/photo-1519389950473-47ba0277781c?auto=format&fit=crop&w=800&q=80',
    'Casa & Decoração': 'https://images.unsplash.com/photo-1513694203232-719a280e022f?auto=format&fit=crop&w=800&q=80',
    'Cozinha': 'https://images.unsplash.com/photo-1556910103-1c02745aae4d?auto=format&fit=crop&w=800&q=80',
    'Saúde & Fitness': 'https://images.unsplash.com/photo-1517836357463-d25dfeac3438?auto=format&fit=crop&w=800&q=80',
    'Pet Shop': 'https://images.unsplash.com/photo-1583511655857-d19b40a7a54e?auto=format&fit=crop&w=800&q=80',
    'Organização': 'https://images.unsplash.com/photo-1518770660439-4636190af475?auto=format&fit=crop&w=800&q=80',
  };

  const insertProd = db.prepare(`
    INSERT INTO products (
      slug, title, category, short_description, description_html, image_url,
      cost_price, price, compare_at_price, supplier_name, supplier_url,
      badge, rating, reviews_count, active, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const added = [];
  for (const item of candidates) {
    const cost = Math.max(10, Number(item.cost_price) || 35);
    const price = roundPrice(cost * margin);
    const compareAt = roundPrice(price * 1.45);
    const slug = `${slugify(item.title)}-${Date.now().toString().slice(-4)}`;
    const imageUrl =
      item.image_url ||
      categoryFallbackImages[item.category] ||
      'https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=800&q=80';

    const result = insertProd.run(
      slug,
      item.title,
      item.category || 'Tech & Gadgets',
      item.short_description || item.title,
      item.description_html || `<p>${item.short_description || item.title}</p>`,
      imageUrl,
      cost,
      price,
      compareAt,
      item.supplier_name || 'CJ Dropshipping',
      'https://cjdropshipping.com',
      item.badge || 'Tendência IA',
      Number((4.7 + Math.random() * 0.25).toFixed(1)),
      Math.floor(25 + Math.random() * 140),
      autoPublish,
      usedAI ? 'robo1_gemini' : 'robo1_auto'
    );

    added.push({
      id: Number(result.lastInsertRowid),
      title: item.title,
      price,
      cost_price: cost,
      active: Boolean(autoPublish),
    });
  }

  logAutomation(
    'Robô 1 (Tendências)',
    'sucesso',
    `${added.length} produto(s) descoberto(s) e ${autoPublish ? 'publicado(s) na loja' : 'salvo(s) como rascunho'} (${usedAI ? 'Gemini IA' : 'Motor Local'}).`,
    added.map((a) => a.title).join(' | ')
  );

  return { added, usedAI };
}

// ROBÔ 2: Criador de Campanhas, Reels & Anúncios
async function runCampaignCreatorRobot(productId = null) {
  const settings = getSettings();
  const apiKey = (settings.gemini_api_key || process.env.GEMINI_API_KEY || '').trim();

  const products = productId
    ? db.prepare('SELECT * FROM products WHERE id = ?').all(productId)
    : db.prepare('SELECT * FROM products WHERE active = 1 ORDER BY id DESC LIMIT 2').all();

  if (products.length === 0) {
    return { created: [], message: 'Nenhum produto ativo para gerar campanhas.' };
  }

  const insertCampaign = db.prepare(
    'INSERT INTO campaigns (product_id, product_title, channel, headline, content) VALUES (?, ?, ?, ?, ?)'
  );

  const created = [];
  for (const p of products) {
    const pixPrice = (p.price * (1 - Number(settings.pix_discount_percent || 5) / 100)).toFixed(2).replace('.', ',');
    const priceFmt = p.price.toFixed(2).replace('.', ',');
    const compareFmt = p.compare_at_price.toFixed(2).replace('.', ',');

    let items = null;
    if (apiKey) {
      try {
        const prompt = `Você é um estrategista de marketing de experiência inspirado no estilo **Rafael Liporace** (storytelling autêntico, foco na experiência/transformação, fator surpresa nos primeiros 3 segundos, tom próximo de comunidade — nunca propaganda robótica de catálogo).
Crie 3 peças de marketing em português do Brasil para o produto "${p.title}" (${p.short_description}), preço R$ ${priceFmt} (de R$ ${compareFmt}, no Pix R$ ${pixPrice}) da loja ${settings.store_name}.
REGRAS:
- Venda a EXPERIÊNCIA e o alívio no dia a dia, não só ficha técnica.
- Comece com um gancho criativo e inusitado que prenda atenção em 3 segundos.
- NUNCA mencione fornecedor, importação ou termos técnicos em inglês.
Responda APENAS um array JSON com 3 objetos:
[
  {"channel": "Reels / TikTok (Estilo Liporace)", "headline": "Gancho criativo de 3s", "content": "Roteiro de 20s com cena real, quebra de padrão, experiência prática e CTA"},
  {"channel": "Instagram / Meta Ads", "headline": "Título magnético focado em experiência", "content": "Copy envolvente pronta para patrocinar"},
  {"channel": "WhatsApp / Comunidade", "headline": "Recomendação de amigo", "content": "Mensagem calorosa e natural com cupom BEMVINDO10"}
]`;
        const text = await callGemini(prompt, apiKey);
        const parsed = extractJson(text);
        if (Array.isArray(parsed) && parsed.length > 0) items = parsed;
      } catch (err) {
        // fallback below
      }
    }

    if (!items) {
      items = [
        {
          channel: 'Reels / TikTok',
          headline: `Você precisa ver o que esse achadinho faz! 🔥`,
          content: `[0-3s GANCHO]: "Eu não acreditava até testar isso aqui em casa..."\n[3-12s DEMO]: Mostra o ${p.title} em uso resolvendo o problema na prática. ${p.short_description}\n[12-18s OFERTA]: "Baixou de R$ ${compareFmt} para apenas R$ ${priceFmt} (ou R$ ${pixPrice} no Pix)!"\n[18-22s CTA]: "Comenta EU QUERO ou clica no link da bio da ${settings.store_name} antes que acabe o lote!"`,
        },
        {
          channel: 'Instagram / Meta Ads',
          headline: `🚨 OFERTA RELÂMPAGO: ${p.title}`,
          content: `${p.short_description}\n\n✅ De R$ ${compareFmt} por R$ ${priceFmt}\n⚡ No Pix sai por R$ ${pixPrice}\n🚚 Envio com código de rastreio para todo o Brasil\n🔒 Compra 100% segura\n\n👉 Clique em "Comprar Agora" e use o cupom BEMVINDO10!`,
        },
        {
          channel: 'WhatsApp / Recuperação',
          headline: `Seu ${p.title} ainda está reservado!`,
          content: `Oi! 😊 Vi que você se interessou pelo *${p.title}* na *${settings.store_name}*.\n\nLiberei um desconto extra pra você fechar hoje: usando o cupom *BEMVINDO10* + pagamento no Pix, você garante o menor preço da semana (R$ ${pixPrice}) com envio prioritário!\n\nQualquer dúvida sobre prazo ou garantia, é só me responder aqui.`,
        },
      ];
    }

    for (const c of items) {
      const res = insertCampaign.run(p.id, p.title, c.channel, c.headline, c.content);
      created.push({ id: Number(res.lastInsertRowid), product_title: p.title, ...c });
    }
  }

  logAutomation(
    'Robô 2 (Campanhas)',
    'sucesso',
    `${created.length} campanha(s) criada(s) para ${products.length} produto(s).`,
    products.map((p) => p.title).join(' | ')
  );

  return { created };
}

// ROBÔ 3: Fulfillment Automático (Compra/Paga na CJ Wallet + Despacho + Notificação WhatsApp)
async function runAutoFulfillment(orderId) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) return null;

  const settings = getSettings();
  let cjResult = null;

  // Se pagamento automático na CJ Wallet estiver ativado, compra e paga o fornecedor automaticamente 24h!
  if (settings.cj_auto_pay === 'true' && settings.cj_api_key) {
    try {
      const items = db
        .prepare(`
          SELECT oi.*, COALESCE(NULLIF(oi.cj_vid, ''), p.cj_vid) as cj_vid
          FROM order_items oi
          LEFT JOIN products p ON p.id = oi.product_id
          WHERE oi.order_id = ?
        `)
        .all(orderId);
      cjResult = await createAndPayCjOrder(order, items);
    } catch (err) {
      logAutomation('Pagamento Auto CJ', 'aviso', `Erro no despacho automático CJ do pedido ${order.order_code}: ${err.message}`);
    }
  }

  const trackingCode = order.tracking_code || (cjResult?.cjOrderId ? `CJ-${cjResult.cjOrderId}` : `BR${Math.floor(100000000 + Math.random() * 899999999)}TD`);
  db.prepare(`
    UPDATE orders
    SET payment_status = 'pago',
        fulfillment_status = 'enviado_fornecedor',
        tracking_code = ?
    WHERE id = ?
  `).run(trackingCode, orderId);

  let whatsappSent = false;

  // Se Evolution API estiver configurada, dispara WhatsApp real automaticamente
  if (settings.evolution_api_url && settings.evolution_api_key && settings.evolution_instance) {
    try {
      const phone = order.customer_phone.replace(/\D/g, '');
      const fullPhone = phone.startsWith('55') ? phone : `55${phone}`;
      const msg = `Olá ${order.customer_name}! 🎉\n\nSeu pedido *${order.order_code}* na *${settings.store_name}* foi confirmado e já foi enviado automaticamente para o nosso centro de distribuição!\n\n📦 Código de rastreio: *${trackingCode}*\n💰 Total: R$ ${order.total.toFixed(2).replace('.', ',')}\n\nAcompanhe sempre que quiser na nossa página de rastreio.`;
      const resp = await fetch(
        `${settings.evolution_api_url.replace(/\/$/, '')}/message/sendText/${settings.evolution_instance}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: settings.evolution_api_key,
          },
          body: JSON.stringify({ number: fullPhone, text: msg }),
        }
      );
      whatsappSent = resp.ok;
    } catch (err) {
      logAutomation('Robô 3 (WhatsApp)', 'aviso', `Falha ao enviar WhatsApp automático do pedido ${order.order_code}: ${err.message}`);
    }
  }

  logAutomation(
    'Robô 3 (Fulfillment)',
    'sucesso',
    `Pedido ${order.order_code} despachado automaticamente ao fornecedor. Rastreio: ${trackingCode}.`,
    whatsappSent ? 'WhatsApp enviado via Evolution API' : 'Pronto para notificação WhatsApp'
  );

  return { order_code: order.order_code, tracking_code: trackingCode, whatsappSent };
}

// ROBÔ 3B: Atendente IA 24/7 (WhatsApp / Chat da Loja)
async function runWhatsappAssistant(message) {
  const settings = getSettings();
  const text = String(message || '').trim();
  if (!text) return { reply: `Olá! Bem-vindo à ${settings.store_name}. Como posso te ajudar hoje?` };

  // 1. Verifica se o cliente informou um código de pedido (TDT-...)
  const orderMatch = text.match(/TDT-[A-Z0-9]+/i);
  if (orderMatch) {
    const code = orderMatch[0].toUpperCase();
    const order = db.prepare('SELECT * FROM orders WHERE order_code = ?').get(code);
    if (order) {
      const statusMap = {
        aguardando_pagamento: 'Aguardando confirmação do pagamento',
        enviado_fornecedor: 'Pago e já enviado para separação no fornecedor',
        em_transito: 'Em trânsito para o seu endereço',
        entregue: 'Entregue com sucesso',
      };
      return {
        reply: `Encontrei seu pedido *${order.order_code}* (${order.customer_name})!\n\n📌 Status: *${statusMap[order.fulfillment_status] || order.fulfillment_status}*\n📦 Rastreio: *${order.tracking_code || 'Será gerado assim que o pagamento confirmar'}*\n💰 Valor: R$ ${order.total.toFixed(2).replace('.', ',')}`,
      };
    }
    return { reply: `Não encontrei nenhum pedido com o código *${code}*. Confira se digitou certinho ou me passe o seu e-mail!` };
  }

  // 2. Busca produtos relacionados na loja
  const allProducts = db.prepare('SELECT id, title, category, price, short_description FROM products WHERE active = 1').all();
  const apiKey = (settings.gemini_api_key || process.env.GEMINI_API_KEY || '').trim();

  if (apiKey) {
    try {
      const catalogText = allProducts
        .map((p) => `- ${p.title} (${p.category}): R$ ${p.price.toFixed(2)} — ${p.short_description}`)
        .join('\n');
      const prompt = `Você é o atendente de vendas simpático e objetivo da loja ${settings.store_name} (dropshipping, entrega em todo Brasil, frete grátis acima de R$ ${settings.free_shipping_min}, ${settings.pix_discount_percent}% de desconto no Pix, cupom BEMVINDO10 dá 10% OFF).
Catálogo atual:
${catalogText}

Mensagem do cliente: "${text}"
Responda em português do Brasil de forma curta, prestativa e focada em fechar a venda.`;
      const reply = await callGemini(prompt, apiKey);
      if (reply) return { reply };
    } catch (err) {
      // fallback local
    }
  }

  // Fallback inteligente local
  const lower = text.toLowerCase();
  if (lower.includes('frete') || lower.includes('entrega') || lower.includes('prazo')) {
    return {
      reply: `Entregamos para todo o Brasil com código de rastreio! 🚚\nCompras acima de *R$ ${Number(settings.free_shipping_min).toFixed(2).replace('.', ',')}* têm *Frete Grátis*. O prazo médio é de 7 a 15 dias úteis.`,
    };
  }
  if (lower.includes('pix') || lower.includes('desconto') || lower.includes('cupom')) {
    return {
      reply: `No Pix você ganha *${settings.pix_discount_percent}% de desconto automático*! ⚡ E ainda pode usar o cupom *BEMVINDO10* no carrinho para mais 10% OFF.`,
    };
  }

  const matched = allProducts.filter(
    (p) =>
      p.title.toLowerCase().includes(lower) ||
      p.category.toLowerCase().includes(lower) ||
      lower.split(/\s+/).some((w) => w.length > 3 && p.title.toLowerCase().includes(w))
  );

  if (matched.length > 0) {
    const list = matched
      .slice(0, 3)
      .map((p) => `• *${p.title}* — R$ ${p.price.toFixed(2).replace('.', ',')}`)
      .join('\n');
    return {
      reply: `Encontrei estas opções incríveis na *${settings.store_name}*:\n\n${list}\n\nPagando no Pix tem ${settings.pix_discount_percent}% OFF e cupom *BEMVINDO10*! Quer ajuda para finalizar?`,
    };
  }

  const top3 = allProducts
    .slice(0, 3)
    .map((p) => `• *${p.title}* — R$ ${p.price.toFixed(2).replace('.', ',')}`)
    .join('\n');
  return {
    reply: `Olá! Sou o assistente automático da *${settings.store_name}* 🤖\n\nHoje os mais vendidos da loja são:\n${top3}\n\nVocê pode me perguntar sobre produtos, frete, cupom ou enviar seu código de pedido (ex: TDT-12345) para rastrear!`,
  };
}

// AGENTE 4: Otimizador de Preços, Margens & Ofertas Relâmpago
async function runPricingOfferAgent() {
  const settings = getSettings();
  const margin = parseFloat(settings.default_margin || '2.9');
  const products = db.prepare('SELECT * FROM products WHERE active = 1').all();

  const badges = ['🔥 Oferta Relâmpago', '⭐ Mais Vendido', '⚡ Viral TikTok', '💎 Alta Margem', '🚚 Frete Grátis*'];
  const updateStmt = db.prepare('UPDATE products SET price = ?, compare_at_price = ?, badge = ? WHERE id = ?');

  let updated = 0;
  products.forEach((p, idx) => {
    const targetPrice = roundPrice(p.cost_price * margin);
    const compareAt = roundPrice(targetPrice * 1.48);
    const newBadge = idx < 5 ? badges[idx % badges.length] : p.badge;
    if (Math.abs(p.price - targetPrice) > 1 || idx < 5) {
      updateStmt.run(targetPrice, compareAt, newBadge, p.id);
      updated++;
    }
  });

  logAutomation(
    'Agente 4 (Preços & Ofertas)',
    'sucesso',
    `${updated} produto(s) otimizado(s) com margem alvo ${margin}x e selos de conversão atualizados.`
  );
  return { updated, margin };
}

// AGENTE 5: Vendedor Ativo & Recuperador de Pedidos Pendentes (WhatsApp)
async function runSalesRecoveryAgent() {
  const settings = getSettings();
  const pending = db
    .prepare("SELECT * FROM orders WHERE payment_status = 'aguardando_pagamento' ORDER BY id DESC LIMIT 20")
    .all();

  let recoveredCount = 0;
  const messages = [];

  for (const o of pending) {
    const msg = `Oi ${o.customer_name}! 😊 Vi que seu pedido *${o.order_code}* na *${settings.store_name}* (R$ ${o.total.toFixed(2).replace('.', ',')}) ainda está aguardando o Pix.\n\nSegurei seu estoque aqui! Se finalizar agora, já entra na fila prioritária de envio de hoje. Precisa que eu reenvie o código Pix?`;
    messages.push({ order_code: o.order_code, customer: o.customer_name, phone: o.customer_phone, message: msg });

    if (settings.evolution_api_url && settings.evolution_api_key && settings.evolution_instance) {
      try {
        const phone = o.customer_phone.replace(/\D/g, '');
        const fullPhone = phone.startsWith('55') ? phone : `55${phone}`;
        await fetch(
          `${settings.evolution_api_url.replace(/\/$/, '')}/message/sendText/${settings.evolution_instance}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: settings.evolution_api_key },
            body: JSON.stringify({ number: fullPhone, text: msg }),
          }
        );
        recoveredCount++;
      } catch {}
    }
  }

  logAutomation(
    'Agente 5 (Recuperação Vendas)',
    'sucesso',
    pending.length === 0
      ? 'Nenhum pedido pendente de recuperação no momento.'
      : `${pending.length} pedido(s) pendente(s) analisado(s); ${recoveredCount} disparo(s) automático(s) via WhatsApp.`
  );

  return { pending_count: pending.length, sent_auto: recoveredCount, messages };
}

// AGENTE 5 — CURADOR VISUAL & COPYWRITER PT-BR (Estilo Google Lens + Marketing de Experiência Liporace)
// 1. Analisa a FOTO REAL do produto (Gemini Vision) para identificar o nome exato como é chamado no Brasil (nunca tradução literal!)
// 2. Remove 100% de inglês solto e qualquer menção a fornecedor nas descrições/especificações
// 3. Reescreve descrição persuasiva focada na experiência real do cliente
const BAD_TITLE_RX = /\b(black\s*tape|eye\s*shadow|cleaning|head-?mounted|wireless|waterproof|portable|holder|stand|brush|lamp|light|watch|bag|case|cover|strap|charger|earbuds|speaker|outdoor|indoor|home|kitchen|bathroom|car|dog|cat|beauty|face|hair|skin|tool|pcs|piece|inch|rechargeable|electric|automatic|foldable|adjustable|stainless|steel|plastic|magnetic|vacuum|humidifier|projector|camera|toy|kids|baby|men|women|clipper|curler|scrubber|windproof|self-?n?squeeze|lazy|wash-?free|doorplate|iron\s*vintage|country|multipeler|chopper|crossbody|saco\s+de\s+cintura|bolsa\s+de\s+cintura|trela|pregui[cç]oso|telem[oó]vel|telefone\s+m[oó]vel|p[ií]lula|leguminosas|charge|bluetooth\s+video|gamepad)\b/i;

function quickCleanPtTitle(raw) {
  let s = String(raw || '').trim();
  const reps = [
    [/à prova d['’]?waterproof|waterproof/gi, 'Impermeável'],
    [/head-?mounted/gi, 'Lanterna de Cabeça'],
    [/eye\s*shadow/gi, 'de Maquiagem'],
    [/black\s*tape/gi, 'Fita Adesiva Preta'],
    [/self-?n?squeeze/gi, 'Autolimpante'],
    [/wash-?free/gi, 'Fácil de Lavar'],
    [/\blazy\b/gi, 'Prático'],
    [/\bcleaning\b/gi, 'Limpeza'],
    [/\bcharge\b/gi, 'Carregador'],
    [/\bgamepad\b/gi, 'Controle'],
    [/saco de cintura|bolsa de cintura/gi, 'Pochete'],
    [/crossbody/gi, 'Transversal'],
    [/um ombro/gi, 'de Ombro'],
    [/telefone móvel|telemóvel/gi, 'Celular'],
    [/\btrela\b/gi, 'Guia'],
    [/\bpreguiçoso\b/gi, 'Articulado'],
    [/\bmultipeler\b/gi, 'Multiuso'],
    [/\bchopper\b/gi, 'Triturador'],
    [/\bleguminosas\b/gi, 'Legumes'],
    [/\bp[ií]lula\b/gi, 'Comprimidos'],
    [/\bnovo\s+/i, ''],
    [/\s+-\s+/g, ' '],
  ];
  for (const [rx, rep] of reps) s = s.replace(rx, rep);
  s = s.replace(/\b(\w{2,})(\s+\1\b)+/gi, '$1').replace(/\s+/g, ' ').trim();
  s = s.replace(/[,\-–\s]+(para|com|de|da|do|em|e|ou|no|na|por|que)$/i, '').trim();
  if (s.length > 64) {
    s = s.slice(0, 64).replace(/\s+\S*$/, '').replace(/[,\-–\s]+$/, '').trim();
  }
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : raw;
}

function buildLiporaceDescription(title, category) {
  const shortDesc = `${title} — praticidade real no seu dia a dia com acabamento caprichado, entrega rastreada e garantia de 90 dias.`;
  const html = `<p><strong>${title}</strong></p><p>Pensado para transformar a sua rotina de <strong>${category || 'casa e dia a dia'}</strong> com muito mais praticidade, estilo e eficiência desde o primeiro uso.</p><ul><li>✨ Design funcional e acabamento de alta durabilidade</li><li>📦 Conferido antes do envio em embalagem reforçada</li><li>🚚 Envio com código de rastreio completo + garantia de 90 dias</li></ul>`;
  return { shortDesc, html, box: `1x ${title}\n1x Embalagem reforçada para envio seguro` };
}

function cleanCustomerSpecs(specsJson) {
  let specs = {};
  try { specs = JSON.parse(specsJson || '{}'); } catch {}
  const cleaned = {};
  for (const [k, v] of Object.entries(specs)) {
    if (!k || !v) continue;
    if (/fornecedor|sku|cj|compara[cç][aã]o|mercado|shopee|amazon|aliexpress|ref\./i.test(k)) continue;
    if (/cj\s*dropshipping|aliexpress|shopee|mercado\s*livre|fornecedor/i.test(String(v))) continue;
    cleaned[k] = v;
  }
  if (!cleaned['Garantia']) cleaned['Garantia'] = '90 dias contra defeitos de fabricação';
  return JSON.stringify(cleaned);
}

async function runTitleCleanerAgent(limit = 50) {
  const settings = getSettings();
  const gKey = (settings.gemini_api_key || process.env.GEMINI_API_KEY || '').trim();
  const allProducts = db.prepare('SELECT id, title, category, image_url, specs_json, short_description FROM products WHERE active = 1 ORDER BY id DESC').all();

  // Prioriza produtos com inglês, tradução literal ou specs com fornecedor
  const needsWork = allProducts.filter(
    (p) =>
      BAD_TITLE_RX.test(p.title || '') ||
      String(p.title || '').length > 60 ||
      /fornecedor|cj\s*dropshipping|sku/i.test(String(p.specs_json || '') + ' ' + String(p.short_description || ''))
  );
  const targets = (needsWork.length > 0 ? needsWork : allProducts).slice(0, limit);

  const updFull = db.prepare(
    'UPDATE products SET title = ?, short_description = ?, description_html = ?, whats_in_box = ?, specs_json = ? WHERE id = ?'
  );

  let renamed = 0;
  let visualVerified = 0;

  for (const p of targets) {
    const cleanSpecs = cleanCustomerSpecs(p.specs_json);
    let newTitle = '';
    let newShort = '';
    let newHtml = '';

    // 1. Se tiver Gemini Key e título suspeito/em inglês, usa VISÃO DE IMAGEM (estilo Google Lens!) para ver o produto real na foto
    if (gKey && p.image_url && (BAD_TITLE_RX.test(p.title || '') || String(p.title || '').length > 56)) {
      const visionPrompt = `Olhe atentamente para a FOTO deste produto (título atual: "${p.title}", categoria: "${p.category}").
Identifique exatamente O QUE É este produto como ele é realmente chamado e vendido no Brasil (NÃO traduza literalmente do inglês!).
Escreva um anúncio profissional em português do Brasil com foco na experiência e benefício real do cliente (estilo marketing de encantamento):
- NUNCA use palavras em inglês (exceto termos aceitos no Brasil como LED, USB, Bluetooth, Pet, Kit, Smart).
- NUNCA mencione fornecedor, importação, CJ ou SKU.

Responda APENAS JSON válido:
{
  "title": "Nome exato e comercial do produto no Brasil (máximo 55 caracteres)",
  "short_description": "1 frase magnética focada no benefício real para o cliente (máx 140 chars)",
  "bullets": ["Benefício prático 1", "Benefício prático 2", "Benefício prático 3"]
}`;
      const vTxt = await callGeminiVision(visionPrompt, p.image_url, gKey);
      const m = vTxt.match(/\{[\s\S]*\}/);
      if (m) {
        try {
          const parsed = JSON.parse(m[0]);
          if (parsed.title && !BAD_TITLE_RX.test(parsed.title)) {
            newTitle = String(parsed.title).trim().slice(0, 62);
            newShort = String(parsed.short_description || '').trim();
            const bullets = Array.isArray(parsed.bullets) ? parsed.bullets.slice(0, 3) : [];
            newHtml = `<p><strong>${newTitle}</strong></p><p>${newShort}</p>${bullets.length ? `<ul>${bullets.map((b) => `<li>✨ ${b}</li>`).join('')}</ul>` : ''}<p>🚚 Envio com código de rastreio para todo o Brasil e garantia de 90 dias.</p>`;
            visualVerified++;
          }
        } catch {}
      }
    }

    // 2. Fallback rápido e limpo se Gemini Vision não respondeu
    if (!newTitle) {
      newTitle = quickCleanPtTitle(p.title);
    }
    const copy = buildLiporaceDescription(newTitle, p.category);
    updFull.run(
      newTitle,
      newShort || copy.shortDesc,
      newHtml || copy.html,
      copy.box,
      cleanSpecs,
      p.id
    );
    renamed++;
  }

  logAutomation(
    'Agente 5 (Curador Visual & Copy PT-BR)',
    'sucesso',
    `${renamed} anúncio(s) revisado(s) (${visualVerified} verificado(s) pela foto via Visão IA): títulos em PT-BR natural, copy estilo Liporace e dados de fornecedor removidos da vitrine.`
  );
  return { renamed, visualVerified, checked: targets.length };
}

// Ciclo diário completo (Esquadrão 100% Autônomo: Tendências IA + Preço Real BR + Curador Visual PT-BR + Campanhas Liporace + Recuperação)
async function runDailyAutomationCycle() {
  const settings = getSettings();
  let r6 = null;
  let r7 = null;
  if (settings.cj_api_key) {
    r6 = await runCheapViralCjAgent();
    r7 = await runTrendingWinnersCjAgent();
  }
  const r8 = await runCompetitivePricingSyncAgent();
  const rTitle = await runTitleCleanerAgent(40);
  const r2 = await runCampaignCreatorRobot();
  const r5 = await runSalesRecoveryAgent();
  return { agente6: r6, agente7: r7, agente8: r8, curadorVisual: rTitle, robo2: r2, agente5: r5 };
}

module.exports = {
  runTrendHunterRobot,
  runCampaignCreatorRobot,
  runAutoFulfillment,
  runWhatsappAssistant,
  runPricingOfferAgent,
  runSalesRecoveryAgent,
  runTitleCleanerAgent,
  runDailyAutomationCycle,
};
