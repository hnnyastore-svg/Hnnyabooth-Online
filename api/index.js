import express from 'express';
import crypto from 'crypto';

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const DUITKU_INQUIRY_URL =
  process.env.DUITKU_ENV === 'production'
    ? 'https://passport.duitku.com/webapi/api/merchant/v2/inquiry'
    : 'https://sandbox.duitku.com/webapi/api/merchant/v2/inquiry';

// Helper Firebase Realtime Database
async function fbPatch(path, data) {
  const dbUrl = process.env.FIREBASE_DATABASE_URL;
  if (!dbUrl) return;
  const cleanUrl = dbUrl.replace(/\/$/, '');
  await fetch(`${cleanUrl}/${path}.json`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
}

async function fbGet(path) {
  const dbUrl = process.env.FIREBASE_DATABASE_URL;
  if (!dbUrl) return null;
  const cleanUrl = dbUrl.replace(/\/$/, '');
  const res = await fetch(`${cleanUrl}/${path}.json`);
  return res.ok ? await res.json() : null;
}

// 1. Buat Transaksi QRIS Duitku (Rp 5.000 untuk LDR Booth Berdua)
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

// 2. Webhook Callback Otomatis dari Duitku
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
        await fbPatch(`ldr_rooms/${orderData.roomCode}`, {
          roomCode: orderData.roomCode,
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

// 3. Cek Status Pembayaran QRIS
app.get('/api/qris/status/:orderId', async (req, res) => {
  const order = await fbGet(`orders/${req.params.orderId}`);
  res.json({ status: order?.status || 'PENDING' });
});

// 4. Cek Validitas Room LDR & Status Pasangan Masuk
app.get('/api/ldr/room/:roomCode', async (req, res) => {
  const room = await fbGet(`ldr_rooms/${req.params.roomCode.toUpperCase()}`);
  res.json({
    valid: Boolean(room?.valid),
    guestJoined: Boolean(room?.guestJoined)
  });
});

// 5. Notifikasi Saat Pasangan Bergabung ke Room
app.post('/api/ldr/join', async (req, res) => {
  const { roomCode } = req.body;
  if (!roomCode) return res.status(400).json({ ok: false });
  await fbPatch(`ldr_rooms/${roomCode.toUpperCase()}`, {
    guestJoined: true,
    joinedAt: Date.now()
  });
  res.json({ ok: true });
});

// 6. Verifikasi Pengelola (PIN + Gmail Whitelist)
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
