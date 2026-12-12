const QRCode = require('qrcode');
const { getSettings } = require('../db');

function normalizeAscii(str, maxLen) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .trim()
    .toUpperCase()
    .slice(0, maxLen);
}

function tlv(id, value) {
  const str = String(value);
  const len = String(str.length).padStart(2, '0');
  return `${id}${len}${str}`;
}

function crc16Ccitt(payload) {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function formatPixKey(rawKey) {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed) return '';
  // Se for email, chave aleatoria (UUID) ou ja com +55, mantem
  if (trimmed.includes('@') || trimmed.includes('-') || trimmed.startsWith('+')) {
    return trimmed;
  }
  const digits = trimmed.replace(/\D/g, '');
  // Se tiver 10 ou 11 digitos (DDD + celular brasileiro), converte para +55...
  if (digits.length === 10 || digits.length === 11) {
    return `+55${digits}`;
  }
  return trimmed;
}

function buildBacenPixPayload({ pixKey, merchantName, merchantCity, amount, txid }) {
  const key = formatPixKey(pixKey);
  const name = normalizeAscii(merchantName || 'TEMDETUDO', 25) || 'TEMDETUDO';
  const city = normalizeAscii(merchantCity || 'BRASIL', 15) || 'BRASIL';
  const cleanTxid = String(txid || 'PEDIDO')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 25) || 'PEDIDO';

  const merchantAccount = tlv('00', 'br.gov.bcb.pix') + tlv('01', key);
  const additionalData = tlv('05', cleanTxid);

  let payload =
    tlv('00', '01') +
    tlv('26', merchantAccount) +
    tlv('52', '0000') +
    tlv('53', '986');

  if (Number(amount) > 0) {
    payload += tlv('54', Number(amount).toFixed(2));
  }

  payload +=
    tlv('58', 'BR') +
    tlv('59', name) +
    tlv('60', city) +
    tlv('62', additionalData) +
    '6304';

  return payload + crc16Ccitt(payload);
}

async function createPayment({ orderCode, total, customerName, customerEmail, customerCpf, paymentMethod }) {
  const settings = getSettings();
  const mpToken = (settings.mp_access_token || process.env.MERCADOPAGO_ACCESS_TOKEN || '').trim();
  const directPixKey = (settings.pix_key || '').trim();

  // 1. Mercado Pago API (se configurado)
  if (mpToken && paymentMethod === 'pix') {
    try {
      const [firstName, ...rest] = customerName.trim().split(' ');
      const lastName = rest.join(' ') || 'Cliente';
      const resp = await fetch('https://api.mercadopago.com/v1/payments', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mpToken}`,
          'X-Idempotency-Key': orderCode,
        },
        body: JSON.stringify({
          transaction_amount: Number(total.toFixed(2)),
          description: `Pedido ${orderCode} - ${settings.store_name}`,
          payment_method_id: 'pix',
          payer: {
            email: customerEmail,
            first_name: firstName,
            last_name: lastName,
            identification: {
              type: 'CPF',
              number: customerCpf.replace(/\D/g, ''),
            },
          },
        }),
      });

      const data = await resp.json();
      if (resp.ok && data?.point_of_interaction?.transaction_data?.qr_code) {
        return {
          mode: 'mercadopago',
          mp_payment_id: String(data.id),
          pix_code: data.point_of_interaction.transaction_data.qr_code,
          qr_code_base64: data.point_of_interaction.transaction_data.qr_code_base64 || '',
          pix_recipient: settings.pix_merchant_name || settings.store_name,
          status: data.status || 'pending',
        };
      }
    } catch {
      // fallback abaixo
    }
  }

  // 1B. Mercado Pago Cartão de Crédito Real (Checkout Pro oficial — até 12x com antifraude MP)
  if (mpToken && paymentMethod === 'cartao') {
    try {
      const storeUrl = process.env.RENDER_EXTERNAL_URL || 'https://loja-temdetudo.onrender.com';
      const resp = await fetch('https://api.mercadopago.com/checkout/preferences', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mpToken}`,
        },
        body: JSON.stringify({
          external_reference: orderCode,
          items: [
            {
              title: `Pedido ${orderCode} - ${settings.store_name || 'TemDeTudo'}`,
              quantity: 1,
              currency_id: 'BRL',
              unit_price: Number(total.toFixed(2)),
            },
          ],
          payer: {
            name: customerName,
            email: customerEmail,
          },
          payment_methods: {
            installments: 12,
          },
          back_urls: {
            success: `${storeUrl}/?pedido=${orderCode}&status=aprovado`,
            pending: `${storeUrl}/?pedido=${orderCode}&status=pendente`,
            failure: `${storeUrl}/?pedido=${orderCode}&status=falhou`,
          },
          auto_return: 'approved',
          notification_url: `${storeUrl}/api/webhooks/mercadopago`,
        }),
      });
      const data = await resp.json();
      if (resp.ok && data?.init_point) {
        return {
          mode: 'mercadopago_card',
          mp_payment_id: String(data.id),
          checkout_url: data.init_point,
          pix_code: '',
          qr_code_base64: '',
          pix_recipient: settings.store_name || 'TemDeTudo',
          status: 'pending',
        };
      }
    } catch {
      // fallback abaixo
    }
  }

  // 2. Pix Direto Oficial BACEN (QR Code + Copia e Cola na chave configurada)
  if (directPixKey && paymentMethod === 'pix') {
    const pixCode = buildBacenPixPayload({
      pixKey: directPixKey,
      merchantName: settings.pix_merchant_name || settings.store_name,
      merchantCity: settings.pix_merchant_city || 'BRASIL',
      amount: total,
      txid: orderCode,
    });
    const qrDataUrl = await QRCode.toDataURL(pixCode, { width: 260, margin: 1 });
    const base64 = qrDataUrl.replace(/^data:image\/png;base64,/, '');

    return {
      mode: 'pix_direto',
      mp_payment_id: `PIX-${orderCode}`,
      pix_code: pixCode,
      qr_code_base64: base64,
      pix_recipient: settings.pix_merchant_name || settings.store_name,
      pix_key_display: directPixKey,
      status: 'pending',
    };
  }

  // 3. Fallback simulação
  return {
    mode: 'simulacao',
    mp_payment_id: `SIM-${orderCode}`,
    pix_code: '',
    qr_code_base64: '',
    pix_recipient: settings.store_name || 'TemDeTudo',
    status: paymentMethod === 'cartao' ? 'approved' : 'pending',
  };
}

module.exports = {
  createPayment,
  buildBacenPixPayload,
};
