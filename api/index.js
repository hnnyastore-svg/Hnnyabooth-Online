import express from 'express';
import crypto from 'crypto';

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

const DUITKU_INQUIRY_URL =
  process.env.DUITKU_ENV === 'production'
    ? 'https://passport.duitku.com/webapi/api/merchant/v2/inquiry'
    : 'https://sandbox.duitku.com/webapi/api/merchant/v2/inquiry';

const memoryStore = {
  studioConfig: null,
  orders: {},
  ldr_rooms: {}
};

async function fbPatch(path, data) {
  const dbUrl = process.env.FIREBASE_DATABASE_URL;
  if (!dbUrl) {
    const parts = path.split('/');
    if (parts[0] === 'orders') memoryStore.orders[parts[1]] = { ...(memoryStore.orders[parts[1]] || {}), ...data };
    if (parts[0] === 'ldr_rooms') memoryStore.ldr_rooms[parts[1]] = { ...(memoryStore.ldr_rooms[parts[1]] || {}), ...data };
    return;
  }
  const cleanUrl = dbUrl.replace(/\/$/, '');
  await fetch(`${cleanUrl}/${path}.json`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
}

async function fbPut(path, data) {
  const dbUrl = process.env.FIREBASE_DATABASE_URL;
  if (!dbUrl) {
    if (path === 'studio_config') memoryStore.studioConfig = data;
    return;
  }
  const cleanUrl = dbUrl.replace(/\/$/, '');
  await fetch(`${cleanUrl}/${path}.json`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
}

async function fbGet(path) {
  const dbUrl = process.env.FIREBASE_DATABASE_URL;
  if (!dbUrl) {
    if (path === 'studio_config') return memoryStore.studioConfig;
    const parts = path.split('/');
    if (parts[0] === 'orders') return memoryStore.orders[parts[1]] || null;
    if (parts[0] === 'ldr_rooms') return memoryStore.ldr_rooms[parts[1]] || null;
    return null;
  }
  const cleanUrl = dbUrl.replace(/\/$/, '');
  const res = await fetch(`${cleanUrl}/${path}.json`);
  return res.ok ? await res.json() : null;
}

// 1. Sinkronisasi Global Konfigurasi Studio
app.get('/api/studio/config', async (req, res) => {
  const cfg = await fbGet('studio_config');
  res.json(cfg || {});
});

app.post('/api/studio/config', async (req, res) => {
  await fbPut('studio_config', req.body);
  res.json({ ok: true });
});

// 2. Buat Room LDR Gratis Saat Mode VIP / Promo Aktif
app.post('/api/ldr/create-vip', async (req, res) => {
  const { roomCode } = req.body;
  if (!roomCode) return res.status(400).json({ ok: false });
  const code = roomCode.toUpperCase();
  await fbPatch(`ldr_rooms/${code}`, {
    roomCode: code,
    valid: true,
    guestJoined: false,
    createdAt: Date.now()
  });
  res.json({ ok: true, roomCode: code });
});

// 3. Buat Transaksi QRIS Duitku (Rp 5.000 untuk LDR Booth Berdua)
app.post('/api/qris/create', async (req, res) => {
  try {
    const { orderId, roomCode } = req.body;
    const merchantCode = process.env.DUITKU_MERCHANT_CODE;
    const apiKey = process.env.DUITKU_API_KEY;
    const appUrl = process.env.APP_URL || 'https://www.hnnyabooth.my.id';
    const paymentAmount = 5000;

    const signature = crypto
      .createHash('md5')
      .update(merchantCode + orderId + paymentAmount + apiKey)
      .digest('hex');

    const payload = {
      merchantCode,
      paymentAmount,
      paymentMethod: 'SP',
      merchantOrderId: orderId,
      productDetails: `LDR Live Booth Room ${roomCode}`,
      customerVaName: 'Pelanggan Hnnya Booth',
      email: 'studio@hnnyabooth.my.id',
      callbackUrl: `${appUrl}/api/qris/webhook`,
      returnUrl: appUrl,
      signature,
      expiryPeriod: 15
    };

    const response = await fetch(DUITKU_INQUIRY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await response.json();

    if (data.statusCode !== '00') {
      return res.status(400).json({ error: data.statusMessage || 'Gagal membuat QRIS Duitku' });
    }

    await fbPatch(`orders/${orderId}`, {
      orderId,
      roomCode,
      amount: paymentAmount,
      status: 'PENDING',
      createdAt: Date.now()
    });

    res.json({
      orderId,
      roomCode,
      paymentUrl: data.paymentUrl,
      qrString: data.qrString
    });
  } catch (err) {
    res.status(500).json({ error: 'Terjadi gangguan saat menghubungi Duitku' });
  }
});

// 4. Webhook Callback Otomatis dari Duitku
app.post('/api/qris/webhook', async (req, res) => {
  try {
    const { merchantCode, amount, merchantOrderId, resultCode, signature } = req.body;
    const expectedCode = process.env.DUITKU_MERCHANT_CODE;
    const apiKey = process.env.DUITKU_API_KEY;

    const validSig = crypto
      .createHash('md5')
      .update(merchantCode + amount + merchantOrderId + apiKey)
      .digest('hex');

    if (merchantCode !== expectedCode || signature !== validSig) {
      return res.status(401).send('Invalid Signature');
    }

    if (resultCode === '00') {
      const orderData = await fbGet(`orders/${merchantOrderId}`);
      await fbPatch(`orders/${merchantOrderId}`, {
        status: 'PAID',
        paidAt: Date.now()
      });

      if (orderData && orderData.roomCode) {
        const code = orderData.roomCode.toUpperCase();
        await fbPatch(`ldr_rooms/${code}`, {
          roomCode: code,
          valid: true,
          guestJoined: false,
          createdAt: Date.now()
        });
      }
    }

    res.status(200).send('OK');
  } catch (err) {
    res.status(500).send('Webhook Error');
  }
});

// 5. Cek Status Pembayaran QRIS
app.get('/api/qris/status/:orderId', async (req, res) => {
  const order = await fbGet(`orders/${req.params.orderId}`);
  res.json({ status: order?.status || 'PENDING' });
});

// 6. Cek Validitas Room LDR & Status Pasangan Masuk
app.get('/api/ldr/room/:roomCode', async (req, res) => {
  const room = await fbGet(`ldr_rooms/${req.params.roomCode.toUpperCase()}`);
  res.json({
    valid: Boolean(room?.valid),
    guestJoined: Boolean(room?.guestJoined)
  });
});

// 7. Notifikasi Saat Pasangan Bergabung ke Room
app.post('/api/ldr/join', async (req, res) => {
  const { roomCode } = req.body;
  if (!roomCode) return res.status(400).json({ ok: false });
  await fbPatch(`ldr_rooms/${roomCode.toUpperCase()}`, {
    guestJoined: true,
    joinedAt: Date.now()
  });
  res.json({ ok: true });
});

// 8. Jalur Sinyal WebRTC Antar 2 Perangkat
app.post('/api/ldr/signal/:roomCode', async (req, res) => {
  const code = req.params.roomCode.toUpperCase();
  const { role, type, payload } = req.body;
  if (!code || !role || !type) return res.status(400).json({ ok: false });
  const key = `${role}_${type}_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  await fbPatch(`ldr_rooms/${code}/webrtc/${key}`, {
    role,
    type,
    payload,
    ts: Date.now()
  });
  res.json({ ok: true });
});

app.get('/api/ldr/signal/:roomCode', async (req, res) => {
  const code = req.params.roomCode.toUpperCase();
  const signals = await fbGet(`ldr_rooms/${code}/webrtc`);
  res.json({ signals: signals || {} });
});

// 9. Jalur Relay Frame Kamera Real-Time (Fallback Otomatis Saat WebRTC Terhambat Jaringan)
app.post('/api/ldr/frame/:roomCode', async (req, res) => {
  const code = req.params.roomCode.toUpperCase();
  const { role, frame } = req.body;
  if (!code || !role || !frame) return res.status(400).json({ ok: false });
  await fbPatch(`ldr_rooms/${code}/liveFrames`, {
    [role]: {
      data: frame,
      ts: Date.now()
    }
  });
  res.json({ ok: true });
});

app.get('/api/ldr/frame/:roomCode', async (req, res) => {
  const code = req.params.roomCode.toUpperCase();
  const frames = await fbGet(`ldr_rooms/${code}/liveFrames`);
  res.json({ frames: frames || {} });
});

// 10. Verifikasi Pengelola (PIN + Gmail Whitelist)
app.post('/api/owner/verify', (req, res) => {
  const { pin, email } = req.body;
  const expectedPin = process.env.OWNER_PIN || '050808';
  const validPin = pin === expectedPin;

  const whitelist = (process.env.OWNER_GMAIL_WHITELIST || '')
    .split(',')
    .map(item => item.trim().toLowerCase())
    .filter(Boolean);

  const validEmail =
    whitelist.length === 0 || (email && whitelist.includes(email.toLowerCase()));

  if (validPin && validEmail) {
    return res.json({ authorized: true });
  }
  res.status(403).json({ authorized: false });
});

export default app;
