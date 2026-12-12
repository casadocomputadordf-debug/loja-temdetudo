let storeConfig = { name: 'TemDeTudo', free_shipping_min: 149.9, pix_discount_percent: 5 };
let allProducts = [];
let activeCategory = 'Todos';
let visibleLimit = 24;
let cart = JSON.parse(localStorage.getItem('tdt_cart') || '[]');
let appliedCoupon = '';
let selectedPayMethod = 'pix';

const fmtBRL = (v) =>
  Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function initPixels(metaId, tiktokId) {
  if (metaId && !window.fbq) {
    !(function (f, b, e, v, n, t, s) {
      if (f.fbq) return;
      n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
      if (!f._fbq) f._fbq = n;
      n.push = n; n.loaded = !0; n.version = '2.0'; n.queue = [];
      t = b.createElement(e); t.async = !0; t.src = v;
      s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s);
    })(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
    window.fbq('init', metaId);
    window.fbq('track', 'PageView');
  }
  if (tiktokId && !window.ttq) {
    !(function (w, d, t) {
      w.TiktokAnalyticsObject = t;
      var ttq = (w[t] = w[t] || []);
      ttq.methods = ['page', 'track', 'identify', 'instances', 'debug', 'on', 'off', 'once', 'ready', 'alias', 'group', 'enableCookie'];
      ttq.setAndDefer = function (t, e) { t[e] = function () { t.push([e].concat(Array.prototype.slice.call(arguments, 0))); }; };
      for (var i = 0; i < ttq.methods.length; i++) ttq.setAndDefer(ttq, ttq.methods[i]);
      ttq.load = function (e) {
        var s = d.createElement('script'); s.async = true;
        s.src = 'https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=' + e + '&lib=' + t;
        d.getElementsByTagName('head')[0].appendChild(s);
      };
      ttq.load(tiktokId);
      ttq.page();
    })(window, document, 'ttq');
  }
}

function trackPixelEvent(eventName, params = {}) {
  try {
    if (window.fbq) window.fbq('track', eventName, params);
    if (window.ttq) window.ttq.track(eventName, params);
  } catch {}
}

async function loadStore() {
  const res = await fetch('/api/store');
  const data = await res.json();
  storeConfig = data.store;
  allProducts = data.products;
  initPixels(storeConfig.meta_pixel_id, storeConfig.tiktok_pixel_id);

  document.getElementById('storeName').textContent = storeConfig.name;
  document.getElementById('storeTagline').textContent = storeConfig.tagline;
  document.getElementById('announcementBar').innerHTML =
    `⚡ Frete Grátis acima de ${fmtBRL(storeConfig.free_shipping_min)} • ${storeConfig.pix_discount_percent}% OFF no Pix • Cupom <strong>BEMVINDO10</strong> (10% OFF)`;

  renderCategories(data.categories);
  renderProducts();
  updateCartUI();
}

function renderCategories(categories) {
  const wrap = document.getElementById('categoryPills');
  const list = ['Todos', ...categories];
  wrap.innerHTML = list
    .map(
      (c) =>
        `<button class="cat-pill ${c === activeCategory ? 'active' : ''}" onclick="setCategory('${c.replace(/'/g, "\\'")}')">${c}</button>`
    )
    .join('');
}

function setCategory(cat) {
  activeCategory = cat;
  visibleLimit = 24;
  renderCategories([...new Set(allProducts.map((p) => p.category))]);
  renderProducts();
}

function loadMoreProducts() {
  visibleLimit += 24;
  renderProducts();
}

function renderProducts() {
  const q = document.getElementById('searchInput').value.trim().toLowerCase();
  const sort = document.getElementById('sortSelect').value;
  const priceRange = document.getElementById('priceRangeSelect')?.value || 'all';

  let list = allProducts.filter((p) => {
    const matchCat = activeCategory === 'Todos' || p.category === activeCategory;
    const matchQ =
      !q ||
      p.title.toLowerCase().includes(q) ||
      p.short_description.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q);
    const matchPrice =
      priceRange === 'all' ||
      (priceRange === 'under50' && p.price <= 50) ||
      (priceRange === '50to150' && p.price > 50 && p.price <= 150) ||
      (priceRange === 'over150' && p.price > 150);
    return matchCat && matchQ && matchPrice;
  });

  if (sort === 'price_asc') list.sort((a, b) => a.price - b.price);
  if (sort === 'price_desc') list.sort((a, b) => b.price - a.price);
  if (sort === 'rating') list.sort((a, b) => b.rating - a.rating);

  const counterEl = document.getElementById('catalogCounter');
  if (counterEl) {
    counterEl.textContent = list.length > 0 ? `Mostrando ${Math.min(visibleLimit, list.length)} de ${list.length} produtos disponíveis` : '';
  }

  const loadMoreWrap = document.getElementById('loadMoreWrap');
  if (loadMoreWrap) {
    loadMoreWrap.style.display = list.length > visibleLimit ? 'block' : 'none';
  }

  const grid = document.getElementById('productGrid');
  if (list.length === 0) {
    grid.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:56px 20px; background:#fff; border:1px solid var(--border); border-radius:16px; color:var(--muted);"><h3 style="color:var(--text); margin-bottom:8px;">🛍️ Catálogo em atualização</h3><p>Estamos cadastrando novos produtos reais com fotos originais e garantia. Volte em instantes!</p></div>`;
    return;
  }

  grid.innerHTML = list.slice(0, visibleLimit)
    .map((p) => {
      const discount = Math.max(5, Math.round((1 - p.price / p.compare_at_price) * 100));
      const pixPrice = p.price * (1 - storeConfig.pix_discount_percent / 100);
      return `
        <article class="card">
          <div class="card-img-wrap" onclick="openProduct(${p.id})">
            <img src="${p.image_url}" alt="${p.title}" loading="lazy" onerror="this.src='https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=800&q=80'" />
            ${p.badge ? `<span class="card-badge">${p.badge}</span>` : ''}
            <span class="card-discount">-${discount}%</span>
          </div>
          <div class="card-body">
            <div class="card-cat">${p.category}</div>
            <div class="card-title" onclick="openProduct(${p.id})">${p.title}</div>
            <div class="card-rating">★★★★★ <span>${p.rating} (${p.reviews_count})</span></div>
            <div class="price-block">
              <div class="compare-price">${fmtBRL(p.compare_at_price)}</div>
              <div class="main-price">${fmtBRL(p.price)}</div>
              <div class="pix-price">⚡ ${fmtBRL(pixPrice)} no Pix (${storeConfig.pix_discount_percent}% OFF)</div>
              <div class="card-actions">
                <button class="btn btn-primary" onclick="addToCart(${p.id}, true)">Comprar</button>
                <button class="btn btn-outline" onclick="addToCart(${p.id}, false)" title="Adicionar ao carrinho">+ 🛒</button>
              </div>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

function translateVariantLabel(raw) {
  let s = String(raw || '').trim();
  if (!s) return 'Padrão';
  const map = [
    [/\blight blue\b/gi, 'Azul Claro'], [/\bdark blue\b/gi, 'Azul Escuro'], [/\bnavy blue\b|\bnavy\b/gi, 'Azul Marinho'],
    [/\bsky blue\b/gi, 'Azul Celeste'], [/\broyal blue\b/gi, 'Azul Royal'], [/\blight green\b/gi, 'Verde Claro'],
    [/\bdark green\b/gi, 'Verde Escuro'], [/\barmy green\b/gi, 'Verde Militar'], [/\blight gray\b|\blight grey\b/gi, 'Cinza Claro'],
    [/\bdark gray\b|\bdark grey\b/gi, 'Cinza Escuro'], [/\brose gold\b/gi, 'Ouro Rosé'], [/\bhot pink\b/gi, 'Rosa Pink'],
    [/\blight pink\b/gi, 'Rosa Claro'], [/\bwine red\b|\bburgundy\b/gi, 'Vinho'], [/\boff white\b/gi, 'Off-White'],
    [/\bblack\b/gi, 'Preto'], [/\bwhite\b/gi, 'Branco'], [/\bpink\b/gi, 'Rosa'], [/\bblue\b/gi, 'Azul'],
    [/\bred\b/gi, 'Vermelho'], [/\bgray\b|\bgrey\b/gi, 'Cinza'], [/\byellow\b/gi, 'Amarelo'], [/\bgreen\b/gi, 'Verde'],
    [/\bpurple\b/gi, 'Roxo'], [/\bbrown\b/gi, 'Marrom'], [/\borange\b/gi, 'Laranja'], [/\bbeige\b/gi, 'Bege'],
    [/\bgold\b|\bgolden\b/gi, 'Dourado'], [/\bsilver\b/gi, 'Prata'], [/\bkhaki\b/gi, 'Cáqui'], [/\bcoffee\b/gi, 'Café'],
    [/\bcream\b|\bivory\b/gi, 'Creme'], [/\bapricot\b/gi, 'Damasco'], [/\bmint\b/gi, 'Menta'], [/\blavender\b/gi, 'Lavanda'],
    [/\bchampagne\b/gi, 'Champanhe'], [/\bolive\b/gi, 'Oliva'], [/\bteal\b/gi, 'Azul Petróleo'], [/\bcyan\b/gi, 'Ciano'],
    [/\btransparent\b|\bclear\b/gi, 'Transparente'], [/\bcolorful\b|\bmulticolor\b/gi, 'Colorido'], [/\brandom\b/gi, 'Sortido'],
    [/\bsmall\b/gi, 'Pequeno (P)'], [/\bmedium\b/gi, 'Médio (M)'], [/\blarge\b/gi, 'Grande (G)'],
    [/\b3xl\b|\bxxxl\b/gi, 'Tam. XXG'], [/\b2xl\b|\bxxl\b/gi, 'Tam. XG'], [/\bxl\b/gi, 'Tam. GG'],
    [/\bxs\b/gi, 'Tam. PP'], [/(?:^|[\s\-_/])S(?:$|[\s\-_/])/g, ' Tam. P '], [/(?:^|[\s\-_/])L(?:$|[\s\-_/])/g, ' Tam. G '],
    [/\beu plug\b|\bus plug\b|\buk plug\b/gi, 'Padrão BR'], [/\binches\b|\binch\b/gi, 'Pol.'],
    [/\bpiece\b|\bpcs\b/gi, 'Un.'], [/\bset\b|\bpack\b/gi, 'Kit'], [/\bstyle\b/gi, 'Modelo'], [/\btype\b/gi, 'Tipo'],
    [/\bcolor\b/gi, 'Cor'], [/\bsize\b/gi, 'Tam.'], [/\bdenim\b|\bjeans\b/gi, 'Jeans'],
    [/\bleopard\b/gi, 'Oncinha'], [/\bcamo\b|\bcamouflage\b/gi, 'Camuflado'], [/\bwith\b/gi, 'com'], [/\band\b/gi, 'e'],
  ];
  for (const [rx, rep] of map) s = s.replace(rx, rep);
  return s.replace(/\s+/g, ' ').trim();
}

let selectedModalVariant = null;

function selectVariant(idx, btnEl, imgUrl, name, vid) {
  selectedModalVariant = { name, vid, image: imgUrl };
  if (imgUrl) {
    const main = document.getElementById('pmMainImg');
    if (main) main.src = imgUrl;
  }
  document.querySelectorAll('.var-pill').forEach((el) => {
    el.style.borderColor = 'var(--border)';
    el.style.background = '#fff';
    el.style.color = 'var(--text)';
  });
  if (btnEl) {
    btnEl.style.borderColor = 'var(--primary)';
    btnEl.style.background = '#eef2ff';
    btnEl.style.color = 'var(--primary)';
  }
}

function switchProductPhoto(url, thumbEl) {
  const main = document.getElementById('pmMainImg');
  if (main) main.src = url;
  document.querySelectorAll('.pm-thumb').forEach((el) => (el.style.borderColor = 'var(--border)'));
  if (thumbEl) thumbEl.style.borderColor = 'var(--primary)';
}

function openProduct(id) {
  const p = allProducts.find((x) => x.id === id);
  if (!p) return;
  trackPixelEvent('ViewContent', { content_name: p.title, value: p.price, currency: 'BRL' });
  const pixPrice = p.price * (1 - storeConfig.pix_discount_percent / 100);
  const discount = Math.max(5, Math.round((1 - p.price / p.compare_at_price) * 100));

  let gallery = [];
  try { gallery = JSON.parse(p.gallery_json || '[]'); } catch {}
  if (!Array.isArray(gallery) || gallery.length === 0) gallery = [p.image_url];
  else if (!gallery.includes(p.image_url)) gallery.unshift(p.image_url);

  let variants = [];
  try { variants = JSON.parse(p.variants_json || '[]'); } catch {}
  variants = variants.map((v) => ({ ...v, name: translateVariantLabel(v.name) }));
  selectedModalVariant = variants.length > 0
    ? { name: variants[0].name, vid: variants[0].vid, image: variants[0].image || gallery[0] }
    : { name: 'Padrão', vid: p.cj_vid || '', image: gallery[0] };

  const variantsHtml =
    variants.length > 1
      ? `<div style="margin:12px 0;">
          <div style="font-size:12px; font-weight:700; color:var(--muted); margin-bottom:6px;">🎨 Escolha a Cor / Modelo exato:</div>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            ${variants
              .map(
                (v, i) =>
                  `<button type="button" class="var-pill" onclick="selectVariant(${i}, this, '${String(v.image || gallery[0]).replace(/'/g, "\\'")}', '${String(v.name || '').replace(/'/g, "\\'")}', '${String(v.vid || '').replace(/'/g, "\\'")}')" style="padding:6px 11px; border-radius:8px; font-size:12px; font-weight:600; cursor:pointer; border:2px solid ${i === 0 ? 'var(--primary)' : 'var(--border)'}; background:${i === 0 ? '#eef2ff' : '#fff'}; color:${i === 0 ? 'var(--primary)' : 'var(--text)'};">${v.name}</button>`
              )
              .join('')}
          </div>
        </div>`
      : '';

  let specs = {};
  try { specs = JSON.parse(p.specs_json || '{}'); } catch {}
  const specEntries = Object.entries(specs).filter(([k, v]) => k && v);
  const specsRows =
    specEntries.length > 0
      ? specEntries
          .map(
            ([k, v]) =>
              `<tr><td style="padding:5px 0; color:var(--muted); border-bottom:1px solid #e2e8f0;">${k}</td><td style="padding:5px 0; font-weight:600; text-align:right; border-bottom:1px solid #e2e8f0;">${v}</td></tr>`
          )
          .join('')
      : `<tr><td style="padding:5px 0; color:var(--muted);">Categoria</td><td style="padding:5px 0; font-weight:600; text-align:right;">${p.category}</td></tr>`;

  const thumbsHtml =
    gallery.length > 1
      ? `<div style="display:flex; gap:8px; justify-content:center; margin-top:10px; flex-wrap:wrap;">
          ${gallery
            .map(
              (url, idx) =>
                `<img class="pm-thumb" src="${url}" onclick="switchProductPhoto('${url.replace(/'/g, "\\'")}', this)" style="width:58px; height:58px; object-fit:cover; border-radius:8px; cursor:pointer; border:2px solid ${idx === 0 ? 'var(--primary)' : 'var(--border)'}; background:#fff;" />`
            )
            .join('')}
        </div>`
      : '';

  document.getElementById('pmTitle').textContent = p.title;
  document.getElementById('pmBody').innerHTML = `
    <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px,1fr)); gap:22px; align-items:start;">
      <div style="background:#f8fafc; border:1px solid var(--border); border-radius:16px; padding:12px; text-align:center;">
        <img id="pmMainImg" src="${gallery[0]}" alt="${p.title}" style="width:100%; border-radius:12px; object-fit:contain; max-height:340px; background:#fff;" />
        ${thumbsHtml}
        <div style="display:flex; justify-content:center; gap:8px; margin-top:10px; flex-wrap:wrap; font-size:11px; color:var(--muted); font-weight:600;">
          <span>✅ Em estoque</span>
          <span>• 🚚 Rastreio completo</span>
          <span>• 🛡️ Garantia 90 dias</span>
        </div>
      </div>
      <div>
        <div class="card-cat">${p.category} • ${p.badge || 'Destaque'}</div>
        <div class="card-rating" style="margin:6px 0 10px;">★★★★★ <span>${p.rating} (${p.reviews_count} clientes satisfeitos)</span></div>
        <div style="display:flex; align-items:center; gap:10px;">
          <span class="compare-price">${fmtBRL(p.compare_at_price)}</span>
          <span style="background:#dcfce7; color:#166534; font-size:11px; font-weight:800; padding:2px 8px; border-radius:999px;">ECONOMIZE ${discount}%</span>
        </div>
        <div class="main-price" style="font-size:30px; margin-top:2px;">${fmtBRL(p.price)}</div>
        <div class="pix-price" style="font-size:14px;">⚡ ${fmtBRL(pixPrice)} no Pix (${storeConfig.pix_discount_percent}% OFF) ou até 12x de ${fmtBRL(p.price / 12)}</div>
        ${variantsHtml}

        <button class="btn btn-accent" style="width:100%; padding:14px; font-size:15px; margin:12px 0;" onclick="closeModal('productModal'); addToCart(${p.id}, true, selectedModalVariant);">
          🛒 Comprar Agora com Desconto
        </button>

        <div style="background:#f8fafc; border:1px solid var(--border); border-radius:12px; padding:14px; margin-top:12px;">
          <h4 style="font-size:13px; margin-bottom:8px; color:var(--text);">📋 Descrição & Diferenciais</h4>
          <div style="font-size:13px; color:#334155; line-height:1.6;">${p.description_html}</div>
        </div>

        ${p.whats_in_box ? `<div style="background:#f8fafc; border:1px solid var(--border); border-radius:12px; padding:14px; margin-top:10px;"><h4 style="font-size:13px; margin-bottom:6px;">📦 O que vem na embalagem</h4><div style="font-size:13px; color:#334155; white-space:pre-wrap;">${p.whats_in_box}</div></div>` : ''}

        <div style="background:#f8fafc; border:1px solid var(--border); border-radius:12px; padding:14px; margin-top:10px;">
          <h4 style="font-size:13px; margin-bottom:8px; color:var(--text);">⚙️ Especificações Técnicas & Garantias</h4>
          <table style="width:100%; font-size:12px; border-collapse:collapse;">
            ${specsRows}
            <tr><td style="padding:5px 0; color:var(--muted);">Garantia</td><td style="padding:5px 0; font-weight:600; text-align:right;">90 dias contra defeitos</td></tr>
            <tr><td style="padding:5px 0; color:var(--muted);">Troca / Devolução</td><td style="padding:5px 0; font-weight:600; text-align:right;">Grátis em até 7 dias</td></tr>
            <tr><td style="padding:5px 0; color:var(--muted);">Envio</td><td style="padding:5px 0; font-weight:600; text-align:right;">Todo Brasil com Rastreio</td></tr>
          </table>
        </div>
      </div>
    </div>
  `;
  document.getElementById('productModal').classList.add('open');
}

function saveCart() {
  localStorage.setItem('tdt_cart', JSON.stringify(cart));
  updateCartUI();
}

function addToCart(productId, openDrawer = false, variant = null) {
  const p = allProducts.find((x) => x.id === productId);
  if (!p) return;
  const vName = variant?.name || '';
  const vVid = variant?.vid || p.cj_vid || '';
  const vImg = variant?.image || p.image_url;
  const existing = cart.find((c) => c.product_id === productId && (c.cj_vid || '') === vVid);
  if (existing) existing.quantity += 1;
  else cart.push({ product_id: p.id, title: vName && vName !== 'Padrão' ? `${p.title} (${vName})` : p.title, price: p.price, image_url: vImg, quantity: 1, variant_name: vName, cj_vid: vVid });
  saveCart();
  trackPixelEvent('AddToCart', { content_name: p.title, value: p.price, currency: 'BRL' });
  if (openDrawer) toggleCart(true);
}

function changeQty(productId, delta) {
  const item = cart.find((c) => c.product_id === productId);
  if (!item) return;
  item.quantity += delta;
  if (item.quantity <= 0) cart = cart.filter((c) => c.product_id !== productId);
  saveCart();
}

function getCartTotals() {
  const subtotal = cart.reduce((s, i) => s + i.price * i.quantity, 0);
  let discount = 0;
  if (appliedCoupon === 'BEMVINDO10') discount = subtotal * 0.1;
  if (appliedCoupon === 'VIP15') discount = subtotal * 0.15;
  const shipping = subtotal === 0 || subtotal >= storeConfig.free_shipping_min ? 0 : 19.9;
  const pixDiscount = selectedPayMethod === 'pix' ? (subtotal - discount) * (storeConfig.pix_discount_percent / 100) : 0;
  const total = Math.max(0, subtotal - discount - pixDiscount + shipping);
  return { subtotal, discount: discount + pixDiscount, shipping, total };
}

function updateCartUI() {
  const totalQty = cart.reduce((s, i) => s + i.quantity, 0);
  document.getElementById('cartCount').textContent = totalQty;

  const { subtotal, total } = getCartTotals();
  const missing = Math.max(0, storeConfig.free_shipping_min - subtotal);
  document.getElementById('shippingProgress').innerHTML =
    missing === 0 && subtotal > 0
      ? '🎉 Parabéns! Você ganhou <strong>FRETE GRÁTIS</strong> neste pedido!'
      : `🚚 Falta <strong>${fmtBRL(missing)}</strong> para ganhar <strong>Frete Grátis</strong>!`;

  const container = document.getElementById('cartItems');
  if (cart.length === 0) {
    container.innerHTML = `<p style="text-align:center; color:var(--muted); padding:30px 0;">Seu carrinho está vazio.</p>`;
  } else {
    container.innerHTML = cart
      .map(
        (i) => `
      <div class="cart-item">
        <img src="${i.image_url}" alt="${i.title}" />
        <div style="flex:1;">
          <div style="font-size:13px; font-weight:700;">${i.title}</div>
          <div style="font-size:14px; font-weight:800; color:var(--primary);">${fmtBRL(i.price)}</div>
          <div class="qty-controls">
            <button onclick="changeQty(${i.product_id}, -1)">-</button>
            <span>${i.quantity}</span>
            <button onclick="changeQty(${i.product_id}, 1)">+</button>
          </div>
        </div>
      </div>`
      )
      .join('');
  }

  document.getElementById('cartSubtotal').textContent = fmtBRL(subtotal);
  document.getElementById('cartTotal').textContent = fmtBRL(total);
}

function applyCoupon() {
  const val = document.getElementById('couponInput').value.trim().toUpperCase();
  const fb = document.getElementById('couponFeedback');
  if (val === 'BEMVINDO10' || val === 'VIP15') {
    appliedCoupon = val;
    fb.textContent = `✅ Cupom ${val} aplicado com sucesso!`;
    fb.style.color = 'var(--accent-dark)';
  } else {
    appliedCoupon = '';
    fb.textContent = 'Cupom inválido. Tente BEMVINDO10.';
    fb.style.color = 'var(--danger)';
  }
  updateCartUI();
}

function toggleCart(open) {
  document.getElementById('cartOverlay').classList.toggle('open', open);
}

function closeModal(id) {
  document.getElementById(id).classList.remove('open');
}

function openCheckout() {
  if (cart.length === 0) return alert('Adicione pelo menos 1 produto ao carrinho.');
  toggleCart(false);
  document.getElementById('checkoutForm').style.display = 'block';
  document.getElementById('orderConfirmation').style.display = 'none';
  updateCheckoutSummary();
  const t = getCartTotals();
  trackPixelEvent('InitiateCheckout', { value: t.total, currency: 'BRL' });
  document.getElementById('checkoutModal').classList.add('open');
}

function selectPayMethod(method) {
  selectedPayMethod = method;
  document.getElementById('optPix').classList.toggle('active', method === 'pix');
  document.getElementById('optCard').classList.toggle('active', method === 'cartao');
  updateCheckoutSummary();
}

function updateCheckoutSummary() {
  const t = getCartTotals();
  document.getElementById('checkoutSummary').innerHTML = `
    <div style="display:flex; justify-content:space-between;"><span>Subtotal:</span><span>${fmtBRL(t.subtotal)}</span></div>
    <div style="display:flex; justify-content:space-between; color:var(--accent-dark);"><span>Descontos (${selectedPayMethod === 'pix' ? 'Pix + Cupom' : 'Cupom'}):</span><span>- ${fmtBRL(t.discount)}</span></div>
    <div style="display:flex; justify-content:space-between;"><span>Frete:</span><span>${t.shipping === 0 ? 'GRÁTIS' : fmtBRL(t.shipping)}</span></div>
    <div style="display:flex; justify-content:space-between; font-size:17px; font-weight:800; margin-top:6px; border-top:1px solid var(--border); padding-top:6px;">
      <span>Total a pagar:</span><span>${fmtBRL(t.total)}</span>
    </div>
  `;
}

async function lookupCep() {
  const cep = document.getElementById('cepInput').value.replace(/\D/g, '');
  if (cep.length !== 8) return;
  try {
    const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
    const d = await r.json();
    if (!d.erro) {
      document.getElementById('streetInput').value = d.logradouro || '';
      document.getElementById('cityInput').value = d.localidade || '';
      document.getElementById('stateInput').value = d.uf || '';
    }
  } catch {}
}

async function submitOrder(e) {
  e.preventDefault();
  const btn = document.getElementById('submitOrderBtn');
  btn.disabled = true;
  btn.textContent = 'Processando pedido...';

  const fd = new FormData(e.target);
  const payload = Object.fromEntries(fd.entries());
  payload.payment_method = selectedPayMethod;
  payload.coupon_code = appliedCoupon;
  payload.items = cart.map((c) => ({ product_id: c.product_id, quantity: c.quantity, variant_name: c.variant_name || '', cj_vid: c.cj_vid || '' }));

  try {
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao finalizar.');

    trackPixelEvent('Purchase', { value: data.total, currency: 'BRL', order_id: data.order_code });
    cart = [];
    appliedCoupon = '';
    saveCart();

    document.getElementById('checkoutForm').style.display = 'none';
    const box = document.getElementById('orderConfirmation');
    box.style.display = 'block';

    if (data.payment_mode === 'mercadopago_card' && data.checkout_url) {
      box.innerHTML = `
        <div class="pix-box">
          <h3>💳 Pedido ${data.order_code} pronto para pagamento no Cartão!</h3>
          <p style="margin:8px 0;">Total: <strong>${fmtBRL(data.total)}</strong> em até <strong>12x no Cartão</strong> via ambiente seguro do Mercado Pago.</p>
          <a class="btn btn-accent" style="display:inline-flex; margin-top:10px; padding:14px 24px; font-size:15px;" href="${data.checkout_url}">
            🔒 Pagar Agora com Cartão no Mercado Pago →
          </a>
        </div>
      `;
    } else if (data.payment_method === 'pix' && data.payment_status !== 'pago') {
      const modeLabel =
        data.payment_mode === 'mercadopago'
          ? 'Mercado Pago'
          : data.payment_mode === 'pix_direto'
          ? 'Pix Oficial BACEN'
          : 'Modo Simulação';
      const waNum = String(data.store_whatsapp || storeConfig.whatsapp || '').replace(/\D/g, '');
      const waMsg = encodeURIComponent(
        `Olá! Acabei de fazer o Pix do pedido *${data.order_code}* no valor de *${fmtBRL(data.total)}*. Segue o comprovante:`
      );
      box.innerHTML = `
        <div class="pix-box">
          <h3>⚡ Pedido ${data.order_code} criado!</h3>
          <p style="margin:6px 0;">Valor no Pix: <strong>${fmtBRL(data.total)}</strong> (${modeLabel})</p>
          ${data.pix_recipient ? `<p style="font-size:13px; color:#065f46; margin-bottom:6px;">Favorecido: <strong>${data.pix_recipient}</strong>${data.pix_key_display ? ` • Chave: <code>${data.pix_key_display}</code>` : ''}</p>` : ''}
          ${data.qr_code_base64 ? `<img src="data:image/png;base64,${data.qr_code_base64}" alt="QR Code Pix" style="width:210px; height:210px; margin:10px auto; display:block; border-radius:12px; border:1px solid #bbf7d0; background:#fff; padding:6px;" />` : ''}
          <textarea class="pix-code" rows="3" readonly id="pixCopyText">${data.pix_code}</textarea>
          <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
            <button class="btn btn-primary" onclick="navigator.clipboard.writeText(document.getElementById('pixCopyText').value); alert('Código Pix Copia e Cola copiado!')">📋 Copiar Pix</button>
            ${waNum ? `<a class="btn btn-accent" target="_blank" href="https://wa.me/${waNum}?text=${waMsg}">📲 Enviar Comprovante no WhatsApp</a>` : ''}
            <button class="btn btn-outline" onclick="confirmSimulatedPix('${data.order_code}')">✅ Já Paguei (Testar Robô 3)</button>
          </div>
        </div>
      `;
    } else {
      box.innerHTML = `
        <div class="pix-box">
          <h3>🎉 Pagamento Aprovado! Pedido ${data.order_code}</h3>
          <p style="margin:8px 0;">O <strong>Robô 3 (Fulfillment)</strong> já enviou seu pedido automaticamente ao fornecedor!</p>
          <p>📦 Código de Rastreio: <strong>${data.tracking_code || 'Gerando...'}</strong></p>
          <button class="btn btn-primary" style="margin-top:14px;" onclick="closeModal('checkoutModal')">Continuar Comprando</button>
        </div>
      `;
    }
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Confirmar Pedido Agora';
  }
}

async function confirmSimulatedPix(orderCode) {
  const res = await fetch(`/api/orders/${orderCode}/confirm-pix`, { method: 'POST' });
  const data = await res.json();
  document.getElementById('orderConfirmation').innerHTML = `
    <div class="pix-box">
      <h3>🎉 Pix Confirmado! Pedido ${orderCode}</h3>
      <p style="margin:8px 0;">O <strong>Robô 3</strong> processou e despachou seu pedido automaticamente!</p>
      <p>📦 Rastreio gerado: <strong>${data.tracking_code || 'Processado'}</strong></p>
      <button class="btn btn-primary" style="margin-top:14px;" onclick="closeModal('checkoutModal')">Voltar para a Loja</button>
    </div>
  `;
}

function openTrackModal() {
  document.getElementById('trackModal').classList.add('open');
}

async function searchOrder() {
  const q = document.getElementById('trackQuery').value.trim();
  if (!q) return;
  const res = await fetch(`/api/orders/track/${encodeURIComponent(q)}`);
  const data = await res.json();
  const wrap = document.getElementById('trackResults');
  if (!data.orders || data.orders.length === 0) {
    wrap.innerHTML = `<p style="color:var(--muted);">Nenhum pedido encontrado para "${q}".</p>`;
    return;
  }
  const labels = {
    aguardando_pagamento: '⏳ Aguardando Pagamento',
    pago: '✅ Pago',
    enviado_fornecedor: '🤖 Enviado ao Fornecedor (Automático)',
    em_transito: '🚚 Em Trânsito',
    entregue: '🎉 Entregue',
  };
  wrap.innerHTML = data.orders
    .map(
      (o) => `
      <div style="border:1px solid var(--border); border-radius:12px; padding:14px; margin-bottom:10px;">
        <div style="display:flex; justify-content:space-between; font-weight:700;">
          <span>Pedido ${o.order_code}</span>
          <span>${fmtBRL(o.total)}</span>
        </div>
        <div style="font-size:13px; color:var(--primary); margin:6px 0; font-weight:600;">${labels[o.fulfillment_status] || o.fulfillment_status}</div>
        <div style="font-size:12px; color:var(--muted);">Rastreio: <strong>${o.tracking_code || 'Aguardando pagamento'}</strong> • ${o.created_at}</div>
      </div>`
    )
    .join('');
}

function toggleChat(force) {
  const box = document.getElementById('chatBox');
  if (typeof force === 'boolean') box.classList.toggle('open', force);
  else box.classList.toggle('open');
}

async function sendChat(e) {
  e.preventDefault();
  const input = document.getElementById('chatInput');
  const msg = input.value.trim();
  if (!msg) return;
  input.value = '';
  const list = document.getElementById('chatMessages');
  list.innerHTML += `<div class="msg user">${msg}</div>`;
  list.scrollTop = list.scrollHeight;

  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: msg }),
  });
  const data = await res.json();
  list.innerHTML += `<div class="msg bot">${data.reply}</div>`;
  list.scrollTop = list.scrollHeight;
}

document.getElementById('searchInput').addEventListener('input', () => { visibleLimit = 24; renderProducts(); });
document.getElementById('sortSelect').addEventListener('change', renderProducts);
document.getElementById('priceRangeSelect')?.addEventListener('change', () => { visibleLimit = 24; renderProducts(); });

loadStore();
