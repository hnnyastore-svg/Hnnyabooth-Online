// api/index.js - Backend Lengkap Tripay QRIS + Firebase Realtime DB + Sync Owner + LDR
import express from 'express';
import crypto from 'crypto';

const app = express();
app.use(express.json({ limit: '15mb' }));

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Callback-Signature');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

const DB_URL = (process.env.FIREBASE_DB_URL || 'https://hnnnyabooth-online-default-rtdb.asia-southeast1.firebasedatabase.app').replace(/\/$/, '');

// Helper baca/tulis langsung ke Firebase Realtime Database
async function fbGet(path) {
  const res = await fetch(`${DB_URL}/${path}.json`);
  return res.ok ? res.json() : null;
}

async function fbSet(path, data) {
  const res = await fetch(`${DB_URL}/${path}.json`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  return res.ok ? res.json() : null;
}

async function fbDelete(path) {
  await fetch(`${DB_URL}/${path}.json`, { method: 'DELETE' });
}

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'Hnnya Booth Online API',
    database: 'Firebase Realtime DB Connected',
    env: process.env.TRIPAY_ENV || 'sandbox'
  });
});

// 1. Sinkronisasi Pengaturan Owner Antar Perangkat (Permanen di Firebase)
app.get('/api/config', async (req, res) => {
  try {
    const config = await fbGet('studio/config');
    res.json({ config: config || null });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/config', async (req, res) => {
  try {
    if (req.body && req.body.config) {
      await fbSet('studio/config', req.body.config);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Pembayaran QRIS Tripay (Sandbox & Produksi Live)
app.post('/api/qris/create', async (req, res) => {
  try {
    const { orderId, amount = 4000 } = req.body;
    if (!orderId) return res.status(400).json({ error: 'orderId wajib diisi' });

    await fbSet(`orders/${orderId}`, {
      status: 'PENDING',
      amount: Number(amount),
      createdAt: Date.now()
    });

    if (!process.env.TRIPAY_API_KEY || !process.env.TRIPAY_PRIVATE_KEY || !process.env.TRIPAY_MERCHANT_CODE) {
      return res.json({
        orderId,
        mode: 'sandbox_fallback',
        message: 'Isi TRIPAY_API_KEY, TRIPAY_PRIVATE_KEY, dan TRIPAY_MERCHANT_CODE di Vercel.'
      });
    }

    const baseUrl = process.env.TRIPAY_ENV === 'production'
      ? 'https://tripay.co.id/api/transaction/create'
      : 'https://tripay.co.id/api-sandbox/transaction/create';

    const signature = crypto
      .createHmac('sha256', process.env.TRIPAY_PRIVATE_KEY)
      .update(process.env.TRIPAY_MERCHANT_CODE + orderId + Number(amount))
      .digest('hex');

    const resp = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.TRIPAY_API_KEY}`
      },
      body: JSON.stringify({
        method: 'QRIS',
        merchant_ref: orderId,
        amount: Number(amount),
        customer_name: 'Pengunjung Hnnya Booth Online',
        customer_email: 'customer@hnnyabooth.id',
        order_items: [{ name: 'Paket Premium 2 Strip PNG + 1 GIF', price: Number(amount), quantity: 1 }],
        callback_url: `https://${req.headers.host}/api/qris/webhook`,
        signature
      })
    });

    const data = await resp.json();
    res.json({
      orderId,
      qrUrl: data?.data?.qr_url || '',
      qrString: data?.data?.qr_string || '',
      reference: data?.data?.reference || ''
    });
  } catch (err) {
    res.status(500).json({ error: 'Gagal membuat QRIS Tripay', detail: err.message });
  }
});

// 3. Webhook Otomatis Lunas dari Tripay
app.post('/api/qris/webhook', async (req, res) => {
  const sig = req.headers['x-callback-signature'];
  if (process.env.TRIPAY_PRIVATE_KEY) {
    const expected = crypto
      .createHmac('sha256', process.env.TRIPAY_PRIVATE_KEY)
      .update(JSON.stringify(req.body))
      .digest('hex');
    if (sig !== expected) return res.status(401).json({ success: false, error: 'Invalid signature' });
  }
  const { merchant_ref, status } = req.body || {};
  if (merchant_ref && status === 'PAID') {
    const existing = (await fbGet(`orders/${merchant_ref}`)) || {};
    await fbSet(`orders/${merchant_ref}`, { ...existing, status: 'PAID', paidAt: Date.now() });
  }
  res.json({ success: true });
});

app.get('/api/qris/status/:orderId', async (req, res) => {
  const record = await fbGet(`orders/${req.params.orderId}`);
  res.json({ status: record ? record.status : 'PENDING' });
});

// 4. Mode LDR 2-Perangkat Lintas HP (Tersimpan di Firebase)
app.get('/api/ldr/room/:code', async (req, res) => {
  const code = req.params.code.toUpperCase();
  const room = await fbGet(`ldrRooms/${code}`);
  res.json(room || { photos: [] });
});

app.post('/api/ldr/room/:code', async (req, res) => {
  const code = req.params.code.toUpperCase();
  const existing = (await fbGet(`ldrRooms/${code}`)) || { photos: [] };
  const incoming = Array.isArray(req.body?.photos) ? req.body.photos : [];
  const merged = [];
  for (let i = 0; i < 8; i++) {
    merged[i] = incoming[i] || (existing.photos && existing.photos[i]) || null;
  }
  await fbSet(`ldrRooms/${code}`, { photos: merged, updatedAt: Date.now() });
  res.json({ ok: true, photos: merged });
});

app.delete('/api/ldr/room/:code', async (req, res) => {
  await fbDelete(`ldrRooms/${req.params.code.toUpperCase()}`);
  res.json({ ok: true });
});

// 5. Verifikasi Keamanan Owner
app.post('/api/owner/verify', (req, res) => {
  const { pin, email, emailVerified } = req.body || {};

  const whitelist = (process.env.OWNER_GMAIL_WHITELIST || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const normalizedEmail = String(email || '').trim().toLowerCase();
  const isEmailAllowed =
    whitelist.length === 0 ? Boolean(normalizedEmail) : whitelist.includes(normalizedEmail);

  // Langkah 1 wajib terpenuhi: email valid & sudah terverifikasi
  if (!emailVerified || !isEmailAllowed) {
    return res.status(403).json({
      authorized: false,
      reason: 'EMAIL_NOT_VERIFIED'
    });
  }

  // Langkah 2 wajib terpenuhi: PIN 6 digit sesuai
  const isPinValid = Boolean(process.env.OWNER_PIN) && pin === process.env.OWNER_PIN;
  if (!isPinValid) {
    return res.status(403).json({
      authorized: false,
      reason: 'INVALID_PIN'
    });
  }

  return res.json({ authorized: true });
});

export default app;
