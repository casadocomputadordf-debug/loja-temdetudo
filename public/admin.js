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
    document.getElementById('navOrderCount').textContent = data.orders.length;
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
        const aliUrl = `https://pt.aliexpress.com/wholesale?SearchText=${q}&SortType=total_tranpro_desc`;
        const cjUrl = `https://app.cjdropshipping.com/list-detail.html?search=${q}`;
        const shopeeUrl = `https://shopee.com.br/search?keyword=${q}&sortBy=sales`;
        return `
          <tr>
            <td style="display:flex; align-items:center; gap:10px;">
              <img src="${p.image_url}" style="width:42px; height:42px; border-radius:8px; object-fit:cover;" />
              <div>
                <strong>${p.title}</strong>
                <div style="font-size:11px; color:var(--muted);">${p.supplier_name}</div>
              </div>
            </td>
            <td>${p.category}</td>
            <td>${fmtBRL(p.cost_price)}</td>
            <td><strong>${fmtBRL(p.price)}</strong></td>
            <td style="color:var(--accent-dark); font-weight:700;">+${fmtBRL(profit)} <span class="pill pill-ok">${marginPct}%</span></td>
            <td>
              <div style="display:flex; gap:5px; flex-wrap:wrap;">
                <a class="btn btn-outline" style="padding:4px 8px; font-size:11px;" target="_blank" href="${aliUrl}">AliExpress</a>
                <a class="btn btn-outline" style="padding:4px 8px; font-size:11px;" target="_blank" href="${cjUrl}">CJ Drop</a>
                <a class="btn btn-outline" style="padding:4px 8px; font-size:11px;" target="_blank" href="${shopeeUrl}">Shopee BR</a>
              </div>
            </td>
            <td><span class="pill ${p.active ? 'pill-ok' : 'pill-warn'}">${p.active ? 'Ativo' : 'Rascunho'}</span></td>
            <td>
              <button class="btn btn-outline" style="padding:5px 9px; font-size:12px;" onclick="editProductPrompt(${p.id})">✏️ Editar Foto/Preço</button>
              <button class="btn btn-outline" style="padding:5px 9px; font-size:12px;" onclick="toggleProduct(${p.id}, ${p.active ? 0 : 1})">${p.active ? 'Pausar' : 'Publicar'}</button>
              <button class="btn btn-outline" style="padding:5px 9px; font-size:12px; color:var(--danger);" onclick="deleteProduct(${p.id})">Excluir</button>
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
              return `
                <tr>
                  <td><strong>${o.order_code}</strong><div style="font-size:11px; color:var(--muted);">${o.created_at}</div></td>
                  <td>${o.customer_name}<div style="font-size:11px; color:var(--muted);">${o.address_city || ''}/${o.address_state || ''}</div></td>
                  <td><strong>${fmtBRL(o.total)}</strong></td>
                  <td style="color:var(--accent-dark); font-weight:700;">+${fmtBRL(o.estimated_profit)}</td>
                  <td><span class="pill ${o.payment_status === 'pago' ? 'pill-ok' : 'pill-warn'}">${o.payment_status}</span></td>
                  <td><span class="pill pill-info">${o.fulfillment_status}</span></td>
                  <td><code>${o.tracking_code || '-'}</code></td>
                  <td style="display:flex; gap:6px; flex-wrap:wrap;">
                    ${o.fulfillment_status !== 'enviado_fornecedor' && o.fulfillment_status !== 'entregue' ? `<button class="btn btn-accent" style="padding:5px 9px; font-size:12px;" onclick="fulfillOrder(${o.id})">⚡ Despachar</button>` : ''}
                    <a class="btn btn-outline" style="padding:5px 9px; font-size:12px;" target="_blank" href="https://wa.me/55${phone}?text=${waText}">📲 WhatsApp</a>
                  </td>
                </tr>`;
            })
            .join('');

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

async function editProductPrompt(id) {
  const p = lastOverviewProducts.find((x) => x.id === id);
  if (!p) return;
  const newImg = prompt('Cole a URL da nova foto do produto (ou mantenha a atual):', p.image_url);
  if (newImg === null) return;
  const newPrice = prompt('Novo preço de venda (R$):', String(p.price));
  if (newPrice === null) return;
  await api(`/api/admin/products/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ image_url: newImg.trim() || p.image_url, price: Number(newPrice) || p.price }),
  });
  refreshAll();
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

if (adminPassword) enterAdmin();
