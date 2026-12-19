let adminPassword = sessionStorage.getItem('tdt_admin_pwd') || '';
const fmtBRL = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      'x-admin-password': adminPassword,
      ...(opts.headers || {}),
    },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Erro na requisição');
  return data;
}

async function doLogin(e) {
  e.preventDefault();
  const pwd = document.getElementById('adminPwd').value;
  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pwd }),
    });
    if (!res.ok) throw new Error('Senha incorreta');
    adminPassword = pwd;
    sessionStorage.setItem('tdt_admin_pwd', pwd);
    enterAdmin();
  } catch (err) {
    alert(err.message);
  }
}

function logout() {
  sessionStorage.removeItem('tdt_admin_pwd');
  location.reload();
}

function showTab(name, btn) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
  document.getElementById(`tab-${name}`).classList.add('active');
  if (btn) btn.classList.add('active');
}

async function enterAdmin() {
  document.getElementById('loginView').style.display = 'none';
  document.getElementById('adminView').style.display = 'grid';
  await refreshAll();
}

async function refreshAll() {
  try {
    const data = await api('/api/admin/overview');
    lastOverviewProducts = data.products || [];
    document.getElementById('kpiRevenue').textContent = fmtBRL(data.stats.paid_revenue);
    document.getElementById('kpiProfit').textContent = fmtBRL(data.stats.paid_profit);
    document.getElementById('kpiOrders').textContent = data.stats.total_orders;
    document.getElementById('kpiProducts').textContent = `${data.stats.active_products} / ${data.stats.total_products}`;

    document.getElementById('navProdCount').textContent = data.products.length;
    document.getElementById('navSupCount').textContent = (data.suppliers || []).length;
    document.getElementById('navOrderCount').textContent = data.orders.length;

    const mj = data.mass_job || {};
    const mjEl = document.getElementById('massJobStatusText');
    if (mjEl) {
      mjEl.innerHTML = mj.running
        ? `🟢 <strong>RODANDO AGORA:</strong> ${mj.currentTotal} / ${mj.target} produtos • Lendo: <em>${mj.currentCategory}</em> (+${mj.added} nesta sessão)`
        : `Importa continuamente produtos reais baratos, médios e premium em 10+ categorias (4+ fotos, português). Atual: <strong>${data.stats.active_products} produtos</strong>.`;
    }
    document.getElementById('navCampCount').textContent = data.campaigns.length;

    // Meta 100 vendas/dia & projeção de lucro
    const activeProds = data.products.filter((p) => p.active === 1);
    const avgProfit = activeProds.length
      ? activeProds.reduce((s, p) => s + (p.price - p.cost_price), 0) / activeProds.length
      : 0;
    const avgMargin = activeProds.length
      ? activeProds.reduce((s, p) => s + ((p.price - p.cost_price) / p.price) * 100, 0) / activeProds.length
      : 0;
    const todayStr = new Date().toISOString().slice(0, 10);
    const todayOrders = data.orders.filter((o) => String(o.created_at || '').startsWith(todayStr)).length;
    const pctGoal = Math.min(100, Math.max(2, Math.round((todayOrders / 100) * 100)));

    document.getElementById('goalProgressText').textContent = `${todayOrders} / 100 pedidos hoje`;
    document.getElementById('goalAvgMargin').textContent = `${avgMargin.toFixed(0)}%`;
    document.getElementById('goalProgressBar').style.width = `${pctGoal}%`;
    document.getElementById('goalProjectionText').innerHTML =
      `Lucro bruto médio por venda: <strong>${fmtBRL(avgProfit)}</strong> • Na meta de 100 vendas/dia = <strong>${fmtBRL(avgProfit * 100)}/dia</strong> (bruto antes de anúncios)`;

    // Logs
    document.getElementById('logsTable').innerHTML = data.logs
      .map(
        (l) => `
        <tr>
          <td>${l.created_at}</td>
          <td><strong>${l.robot}</strong></td>
          <td><span class="pill ${l.status === 'sucesso' ? 'pill-ok' : 'pill-warn'}">${l.status}</span></td>
          <td>${l.summary}</td>
        </tr>`
      )
      .join('');

    // Products
    document.getElementById('productsTable').innerHTML = data.products
      .map((p) => {
        const profit = p.price - p.cost_price;
        const marginPct = p.price > 0 ? Math.round((profit / p.price) * 100) : 0;
        const q = encodeURIComponent(p.title.split(' ').slice(0, 5).join(' '));
        const amazonUrl = `https://www.amazon.com.br/s?k=${q}&s=price-asc-rank`;
        const shopeeUrl = `https://shopee.com.br/search?keyword=${q}&sortBy=price`;
        const aliUrl = `https://pt.aliexpress.com/wholesale?SearchText=${q}&SortType=price_asc`;
        const mlUrl = `https://lista.mercadolivre.com.br/${q.replace(/%20/g, '-')}_OrderId_PRICE`;
        const cjUrl = `https://app.cjdropshipping.com/list-detail.html?search=${q}`;
        const sup = String(p.supplier_name || '');
        const isBest = (name) => sup.includes(name);
        return `
          <tr>
            <td style="display:flex; align-items:center; gap:10px;">
              <img src="${p.image_url}" style="width:42px; height:42px; border-radius:8px; object-fit:cover;" />
              <div>
                <strong>${p.title}</strong>
                <div style="font-size:11px; color:${sup.includes('Melhor Fonte') ? '#059669' : 'var(--muted)'}; font-weight:${sup.includes('Melhor Fonte') ? '700' : '400'};">${sup}</div>
              </div>
            </td>
            <td>${p.category}</td>
            <td>${fmtBRL(p.cost_price)}</td>
            <td><strong>${fmtBRL(p.price)}</strong></td>
            <td style="color:var(--accent-dark); font-weight:700;">+${fmtBRL(profit)} <span class="pill pill-ok">${marginPct}%</span></td>
            <td>
              <div style="display:flex; gap:5px; flex-wrap:wrap;">
                <a class="btn ${isBest('Shopee') ? 'btn-accent' : 'btn-outline'}" style="padding:4px 8px; font-size:11px;" target="_blank" href="${shopeeUrl}">Shopee</a>
                <a class="btn ${isBest('Amazon') ? 'btn-accent' : 'btn-outline'}" style="padding:4px 8px; font-size:11px;" target="_blank" href="${amazonUrl}">Amazon</a>
                <a class="btn ${isBest('AliExpress') ? 'btn-accent' : 'btn-outline'}" style="padding:4px 8px; font-size:11px;" target="_blank" href="${aliUrl}">AliExpress</a>
                <a class="btn ${isBest('Mercado Livre') ? 'btn-accent' : 'btn-outline'}" style="padding:4px 8px; font-size:11px;" target="_blank" href="${mlUrl}">ML</a>
                ${p.supplier_url && p.supplier_url.includes('product-detail') ? `<a class="btn ${!sup.includes('Melhor Fonte') ? 'btn-primary' : 'btn-outline'}" style="padding:4px 8px; font-size:11px;" target="_blank" href="${p.supplier_url}">CJ Exato</a>` : `<a class="btn btn-outline" style="padding:4px 8px; font-size:11px;" target="_blank" href="${cjUrl}">CJ</a>`}
              </div>
            </td>
            <td><span class="pill ${p.active ? 'pill-ok' : 'pill-warn'}">${p.active ? 'Ativo' : 'Rascunho'}</span></td>
            <td>
              <button class="btn btn-outline" style="padding:5px 9px; font-size:12px;" onclick="openRealProductModal(${p.id})">✏️ Fotos & Ficha</button>
              <button class="btn btn-outline" style="padding:5px 9px; font-size:12px;" onclick="toggleProduct(${p.id}, ${p.active ? 0 : 1})">${p.active ? 'Pausar' : 'Publicar'}</button>
              <button class="btn btn-outline" style="padding:5px 9px; font-size:12px; color:var(--danger);" onclick="deleteProduct(${p.id})">Excluir</button>
            </td>
          </tr>`;
      })
      .join('');

    // Suppliers
    document.getElementById('suppliersTable').innerHTML = (data.suppliers || [])
      .map((s) => {
        const wa = String(s.whatsapp || '').replace(/\D/g, '');
        return `
          <tr>
            <td><strong>${s.name}</strong><div style="font-size:11px; color:var(--muted);">${s.notes || ''}</div></td>
            <td>${s.niche}</td>
            <td><strong>${s.origin}</strong><div style="font-size:11px; color:var(--accent-dark);">${s.delivery_days}</div></td>
            <td>${s.requires_cnpj}</td>
            <td><span class="pill ${s.status === 'conectado' ? 'pill-ok' : 'pill-info'}">${s.status}</span></td>
            <td style="display:flex; gap:6px; flex-wrap:wrap;">
              ${s.website_url ? `<a class="btn btn-primary" style="padding:4px 9px; font-size:11px;" target="_blank" href="${s.website_url}">🌐 Acessar Portal</a>` : ''}
              ${wa ? `<a class="btn btn-accent" style="padding:4px 9px; font-size:11px;" target="_blank" href="https://wa.me/${wa}">📲 WhatsApp</a>` : ''}
              <button class="btn btn-outline" style="padding:4px 9px; font-size:11px;" onclick="markSupplierConnected(${s.id})">✅ Ativar</button>
            </td>
          </tr>`;
      })
      .join('');

    // Orders
    document.getElementById('ordersTable').innerHTML =
      data.orders.length === 0
        ? `<tr><td colspan="8" style="text-align:center; color:var(--muted); padding:24px;">Nenhum pedido ainda. Faça um pedido teste na loja para ver a automação em ação!</td></tr>`
        : data.orders
            .map((o) => {
              const phone = o.customer_phone.replace(/\D/g, '');
              const waText = encodeURIComponent(`Olá ${o.customer_name}! Seu pedido ${o.order_code} está com status: ${o.fulfillment_status}. Rastreio: ${o.tracking_code || 'em geração'}.`);
              const firstTitle = (o.items && o.items[0]?.product_title) || '';
              const qSearch = encodeURIComponent(firstTitle.split(' ').slice(0, 5).join(' '));
              const refBadge = o.affiliate_ref ? `<span class="pill pill-ok" style="margin-top:4px; display:inline-block;">@${o.affiliate_ref}</span>` : '';
              return `
                <tr>
                  <td><strong>${o.order_code}</strong><div style="font-size:11px; color:var(--muted);">${o.created_at}</div>${refBadge}</td>
                  <td>${o.customer_name}<div style="font-size:11px; color:var(--muted);">${o.address_city || ''}/${o.address_state || ''}</div></td>
                  <td><strong>${fmtBRL(o.total)}</strong></td>
                  <td style="color:var(--accent-dark); font-weight:700;">+${fmtBRL(o.estimated_profit)}</td>
                  <td><span class="pill ${o.payment_status === 'pago' ? 'pill-ok' : 'pill-warn'}">${o.payment_status}</span></td>
                  <td><span class="pill pill-info">${o.fulfillment_status}</span></td>
                  <td><code>${o.tracking_code || '-'}</code></td>
                  <td style="display:flex; gap:5px; flex-wrap:wrap;">
                    ${o.fulfillment_status !== 'enviado_fornecedor' && o.fulfillment_status !== 'entregue' ? `<button class="btn btn-accent" style="padding:5px 9px; font-size:11px;" onclick="fulfillOrder(${o.id})">⚡ Despachar CJ</button>` : ''}
                    ${qSearch ? `<a class="btn btn-outline" style="padding:5px 8px; font-size:11px;" target="_blank" href="https://pt.aliexpress.com/wholesale?SearchText=${qSearch}&SortType=price_asc" title="Comprar mais barato no AliExpress">🟠 AliExpress</a>` : ''}
                    ${qSearch ? `<a class="btn btn-outline" style="padding:5px 8px; font-size:11px;" target="_blank" href="https://shopee.com.br/search?keyword=${qSearch}&sortBy=price" title="Comprar mais barato na Shopee BR">🛍️ Shopee</a>` : ''}
                    <a class="btn btn-outline" style="padding:5px 8px; font-size:11px;" target="_blank" href="https://wa.me/55${phone}?text=${waText}">📲 WhatsApp</a>
                  </td>
                </tr>`;
            })
            .join('');

    // Growth: Afiliados & VIP Leads
    const navVip = document.getElementById('navVipCount');
    if (navVip) navVip.textContent = data.stats.vip_leads_total || 0;

    const affTable = document.getElementById('affiliatesTable');
    if (affTable) {
      const affs = data.affiliates || [];
      affTable.innerHTML =
        affs.length === 0
          ? `<tr><td colspan="6" style="text-align:center; color:var(--muted); padding:18px;">Nenhum clique ou venda de afiliado ainda. Gere um link acima e envie para seus criadores!</td></tr>`
          : affs
              .map(
                (a) => `
              <tr>
                <td><strong>@${a.ref_code}</strong></td>
                <td>${a.clicks}</td>
                <td>${a.total_orders}</td>
                <td><span class="pill pill-ok">${a.paid_orders}</span></td>
                <td><strong>${fmtBRL(a.paid_revenue)}</strong></td>
                <td style="color:var(--accent-dark); font-weight:800;">${fmtBRL(a.commission_15)}</td>
              </tr>`
              )
              .join('');
    }

    const vipTable = document.getElementById('vipLeadsTable');
    if (vipTable) {
      const leads = data.vip_leads || [];
      vipTable.innerHTML =
        leads.length === 0
          ? `<tr><td colspan="5" style="text-align:center; color:var(--muted); padding:18px;">Nenhum lead VIP capturado ainda. O banner já está ativo na loja!</td></tr>`
          : leads
              .map((l) => {
                const msg = encodeURIComponent(`Olá ${l.name || ''}! Bem-vindo(a) à Lista VIP de Achadinhos da TemDeTudo! Seu cupom de 10% OFF é VIP10.`);
                return `
              <tr>
                <td><strong>${l.name || 'Visitante'}</strong></td>
                <td>${l.whatsapp}</td>
                <td><span class="pill pill-info">${l.source || 'loja'}</span></td>
                <td>${l.created_at}</td>
                <td><a class="btn btn-accent" style="padding:4px 9px; font-size:11px;" target="_blank" href="https://wa.me/55${l.whatsapp}?text=${msg}">📲 Enviar Oferta</a></td>
              </tr>`;
              })
              .join('');
    }
    if (typeof updateAffLinkPreview === 'function') updateAffLinkPreview();

    // Campaigns
    document.getElementById('campaignsList').innerHTML =
      data.campaigns.length === 0
        ? `<div class="panel" style="text-align:center; color:var(--muted);">Nenhuma campanha gerada ainda. Clique em "Gerar Novas Campanhas" acima!</div>`
        : data.campaigns
            .map(
              (c, idx) => `
              <div class="campaign-card">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
                  <div>
                    <span class="pill pill-info">${c.channel}</span>
                    <strong style="margin-left:8px;">${c.product_title}</strong>
                  </div>
                  <button class="btn btn-outline" style="padding:6px 12px; font-size:12px;" onclick="copyCamp(${idx})">📋 Copiar Texto</button>
                </div>
                <div style="font-weight:700; margin-top:8px;">${c.headline}</div>
                <pre id="campText-${idx}">${c.content}</pre>
              </div>`
            )
            .join('');

    // Fill settings form
    const form = document.getElementById('settingsForm');
    for (const [k, v] of Object.entries(data.settings)) {
      if (form.elements[k]) form.elements[k].value = v;
    }
  } catch (err) {
    if (err.message.includes('Senha')) logout();
    else alert(err.message);
  }
}

async function addSupplier(e) {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData(e.target).entries());
  await api('/api/admin/suppliers', { method: 'POST', body: JSON.stringify(payload) });
  e.target.reset();
  refreshAll();
}

async function markSupplierConnected(id) {
  await api(`/api/admin/suppliers/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'conectado' }) });
  refreshAll();
}

function downloadCsvTemplate() {
  const sample = [
    'titulo;categoria;custo;preco_venda;fotos;descricao;especificacoes;link_fornecedor',
    'Exemplo Garrafa Térmica Inox 500ml;Cozinha;22.50;;https://exemplo.com/foto1.jpg|https://exemplo.com/foto2.jpg|https://exemplo.com/foto3.jpg|https://exemplo.com/foto4.jpg;Garrafa térmica aço inox com estoque no Brasil.;Material: Aço Inox 304|Capacidade: 500ml|Envio: 2 a 5 dias úteis;https://fornecedor.com.br/produto-1',
  ].join('\n');
  const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'modelo_fornecedor_nacional.csv';
  a.click();
}

async function uploadSupplierCsv() {
  const fileInput = document.getElementById('csvFileInput');
  const supplierName = document.getElementById('csvSupplierName').value.trim() || 'Fornecedor Nacional BR';
  if (!fileInput.files || !fileInput.files[0]) return alert('Selecione um arquivo .csv primeiro.');
  const csvText = await fileInput.files[0].text();
  try {
    const res = await api('/api/admin/suppliers/import-csv', {
      method: 'POST',
      body: JSON.stringify({ csv_text: csvText, supplier_name: supplierName }),
    });
    alert(`🎉 ${res.imported} produto(s) nacional(is) importado(s) com sucesso para a loja!`);
    fileInput.value = '';
    refreshAll();
  } catch (err) {
    alert(err.message);
  }
}

async function startMassImport(target = 500) {
  try {
    await api('/api/admin/robots/mass-import', { method: 'POST', body: JSON.stringify({ target }) });
    alert(`🚀 Agente Turbo iniciado em segundo plano! Ele vai escalar seu catálogo automaticamente rumo a ${target} produtos reais. Você pode continuar usando o site normalmente e atualizar a tela para ver crescer.`);
    refreshAll();
  } catch (err) {
    alert(err.message);
  }
}

async function stopMassImport() {
  await api('/api/admin/robots/mass-import/stop', { method: 'POST', body: '{}' });
  refreshAll();
}

async function runRobot(endpoint, btnId) {
  const btn = btnId ? document.getElementById(btnId) : null;
  const orig = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Executando robô...'; }
  try {
    await api(`/api/admin/robots/${endpoint}`, { method: 'POST', body: JSON.stringify({}) });
    await refreshAll();
    alert('Robô executado com sucesso! Confira os resultados atualizados.');
  } catch (err) {
    alert('Erro: ' + err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
}

let lastOverviewProducts = [];

function openRealProductModal(id) {
  const modal = document.getElementById('realProdModal');
  const form = document.getElementById('realProdForm');
  form.reset();
  document.getElementById('importUrlInput').value = '';

  if (id) {
    const p = lastOverviewProducts.find((x) => x.id === id);
    if (!p) return;
    document.getElementById('realProdModalTitle').textContent = '✏️ Editar Fotos Reais & Ficha Técnica';
    document.getElementById('rpId').value = p.id;
    document.getElementById('rpTitle').value = p.title;
    document.getElementById('rpCategory').value = p.category;
    document.getElementById('rpSupplierUrl').value = p.supplier_url || '';
    document.getElementById('rpCost').value = p.cost_price;
    document.getElementById('rpPrice').value = p.price;
    document.getElementById('rpDesc').value = p.short_description || '';
    document.getElementById('rpBox').value = p.whats_in_box || '';

    let gal = [];
    try { gal = JSON.parse(p.gallery_json || '[]'); } catch {}
    if (!gal.length && p.image_url) gal = [p.image_url];
    document.getElementById('rpGallery').value = gal.join('\n');

    let specs = {};
    try { specs = JSON.parse(p.specs_json || '{}'); } catch {}
    document.getElementById('rpSpecs').value = Object.entries(specs).map(([k, v]) => `${k}: ${v}`).join('\n');
  } else {
    document.getElementById('realProdModalTitle').textContent = '➕ Cadastrar Produto Real do Fornecedor';
    document.getElementById('rpId').value = '';
  }
  modal.classList.add('open');
}

async function extractFromUrl() {
  const url = document.getElementById('importUrlInput').value.trim();
  if (!url) return alert('Cole a URL do anúncio do fornecedor primeiro.');
  try {
    const data = await api('/api/admin/products/import-url', { method: 'POST', body: JSON.stringify({ url }) });
    if (data.title && !document.getElementById('rpTitle').value) document.getElementById('rpTitle').value = data.title;
    if (data.short_description && !document.getElementById('rpDesc').value) document.getElementById('rpDesc').value = data.short_description;
    if (data.supplier_url) document.getElementById('rpSupplierUrl').value = data.supplier_url;
    if (data.images && data.images.length > 0) {
      document.getElementById('rpGallery').value = data.images.join('\n');
      alert(`✅ ${data.images.length} foto(s) real(is) extraída(s)! Confira os dados e salve.`);
    } else {
      alert('O site do fornecedor bloqueou a leitura automática das fotos. Clique com o botão direito nas fotos reais do anúncio -> "Copiar endereço da imagem" e cole aqui (1 por linha).');
    }
  } catch (err) {
    alert(err.message);
  }
}

async function saveRealProduct(e) {
  e.preventDefault();
  const id = document.getElementById('rpId').value;
  const gallery = document.getElementById('rpGallery').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const specs = {};
  document.getElementById('rpSpecs').value.split(/\r?\n/).forEach((line) => {
    const idx = line.indexOf(':');
    if (idx > 0) specs[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  });
  const shortDesc = document.getElementById('rpDesc').value.trim();
  const payload = {
    title: document.getElementById('rpTitle').value.trim(),
    category: document.getElementById('rpCategory').value,
    supplier_url: document.getElementById('rpSupplierUrl').value.trim(),
    cost_price: Number(document.getElementById('rpCost').value),
    price: Number(document.getElementById('rpPrice').value),
    image_url: gallery[0],
    gallery,
    specs,
    whats_in_box: document.getElementById('rpBox').value.trim(),
    short_description: shortDesc,
    description_html: `<p>${shortDesc.replace(/\n/g, '<br>')}</p>`,
    active: true,
  };

  if (id) {
    await api(`/api/admin/products/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
  } else {
    await api('/api/admin/products', { method: 'POST', body: JSON.stringify(payload) });
  }
  document.getElementById('realProdModal').classList.remove('open');
  refreshAll();
}

async function pauseGenericProducts() {
  if (!confirm('Pausar todos os produtos que ainda estão com fotos genéricas (Unsplash), deixando ativos apenas os produtos com fotos reais?')) return;
  const res = await api('/api/admin/products/pause-generic', { method: 'POST', body: '{}' });
  alert(`✅ ${res.paused} produto(s) com foto genérica foram pausados.`);
  refreshAll();
}

async function clearDemoProducts() {
  if (!confirm('Remover todos os produtos modelo e manter APENAS produtos reais importados de fornecedores?')) return;
  const res = await api('/api/admin/products/clear-demo', { method: 'POST', body: '{}' });
  alert(`✅ ${res.removed} produto(s) modelo removido(s). Agora você só tem produtos 100% reais!`);
  refreshAll();
}

async function rebuildCatalogCj() {
  if (!confirm('Isso vai apagar os produtos modelo e importar ~25 a 30 produtos 100% REAIS direto da CJ Dropshipping em todas as categorias (somente itens com 4+ fotos reais). Continuar?')) return;
  const btn = document.getElementById('btnRebuildCj');
  btn.disabled = true;
  btn.textContent = '⏳ Refazendo catálogo real (~30s)...';
  try {
    const res = await api('/api/admin/suppliers/cj/rebuild-catalog', { method: 'POST', body: '{}' });
    alert(`🎉 Pronto! ${res.totalImported} produtos 100% REAIS (4 a 8 fotos cada + link exato CJ) foram publicados na sua loja!\n\n${res.summary.join('\n')}`);
    refreshAll();
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '🚀 Refazer Loja Inteira com Produtos REAIS (4+ fotos)';
  }
}

async function importRealFromCj() {
  const keyword = document.getElementById('cjKeyword').value.trim();
  const category = document.getElementById('cjCategory').value;
  if (!keyword) return alert('Digite o produto que deseja importar (ex: pet water fountain, mini projector).');
  const btn = document.getElementById('btnImportCj');
  btn.disabled = true;
  btn.textContent = '⏳ Importando da CJ...';
  try {
    const res = await api('/api/admin/suppliers/cj/import', {
      method: 'POST',
      body: JSON.stringify({ keyword, category, limit: 4 }),
    });
    alert(`✅ ${res.imported.length} produto(s) REAL(is) importado(s) da CJ Dropshipping com galeria multi-fotos e link direto do fornecedor!`);
    refreshAll();
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '⬇️ Importar 4 Produtos Reais da CJ';
  }
}

async function toggleProduct(id, active) {
  await api(`/api/admin/products/${id}`, { method: 'PATCH', body: JSON.stringify({ active: Boolean(active) }) });
  refreshAll();
}

async function deleteProduct(id) {
  if (!confirm('Remover este produto da loja?')) return;
  await api(`/api/admin/products/${id}`, { method: 'DELETE' });
  refreshAll();
}

async function fulfillOrder(id) {
  await api(`/api/admin/orders/${id}`, { method: 'PATCH', body: JSON.stringify({ action: 'auto_fulfill' }) });
  refreshAll();
}

async function saveSettings(e) {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData(e.target).entries());
  await api('/api/admin/settings', { method: 'POST', body: JSON.stringify(payload) });
  alert('✅ Configurações salvas e agendador atualizado!');
  refreshAll();
}

function copyCamp(idx) {
  const text = document.getElementById(`campText-${idx}`).textContent;
  navigator.clipboard.writeText(text);
  alert('Texto da campanha copiado!');
}

function updateAffLinkPreview() {
  const inp = document.getElementById('affCodeInput');
  const out = document.getElementById('affLinkOutput');
  if (!out) return;
  const code = (inp?.value || 'criador1').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'criador1';
  out.value = `${window.location.origin}/?ref=${code}`;
}

function copyAffLink() {
  updateAffLinkPreview();
  const out = document.getElementById('affLinkOutput');
  if (!out || !out.value) return;
  navigator.clipboard.writeText(out.value);
  alert(`✅ Link copiado: ${out.value}`);
}

if (adminPassword) enterAdmin();
