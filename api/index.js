import express from 'express';
import crypto from 'crypto';

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

const isProduction = () => process.env.MIDTRANS_IS_PRODUCTION === 'true';

const MIDTRANS_SNAP_URL = () =>
  isProduction()
    ? 'https://app.midtrans.com/snap/v1/transactions'
    : 'https://app.sandbox.midtrans.com/snap/v1/transactions';

const MIDTRANS_STATUS_URL = (orderId) =>
  isProduction()
    ? `https://api.midtrans.com/v2/${encodeURIComponent(orderId)}/status`
    : `https://api.sandbox.midtrans.com/v2/${encodeURIComponent(orderId)}/status`;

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

function getMidtransAuthHeader() {
  const serverKey = process.env.MIDTRANS_SERVER_KEY || '';
  return 'Basic ' + Buffer.from(serverKey + ':').toString('base64');
}

// 0. Public Client Config (Client Key & Mode Midtrans untuk Snap.js)
app.get('/api/payment/config', (req, res) => {
  res.json({
    clientKey: process.env.MIDTRANS_CLIENT_KEY || '',
    isProduction: isProduction(),
    configured: Boolean(process.env.MIDTRANS_SERVER_KEY && process.env.MIDTRANS_CLIENT_KEY)
  });
});

// 1. Sinkronisasi Global Konfigurasi Studio
app.get('/api/studio/config', async (req, res) => {
  const cfg = await fbGet('studio_config');
  res.json(cfg || {});
});

app.post('/api/studio/config', async (req, res) => {
  await fbPut('studio_config', req.body);
  res.json({ ok: true });
});

// 1B. Validasi Kode Event & Masa Aktif (Server-Side)
app.post('/api/event/redeem', async (req, res) => {
  const code = (req.body?.code || '').trim().toUpperCase();
  if (!code) {
    return res.status(400).json({ valid: false, message: 'Kode acara wajib diisi.' });
  }

  const cfg = await fbGet('studio_config');
  const events = cfg?.events || {};
  const eventData = events[code];

  if (!eventData) {
    return res.status(404).json({ valid: false, message: 'Kode acara tidak ditemukan.' });
  }

  if (eventData.expiresAt && Number(eventData.expiresAt) > 0 && Date.now() > Number(eventData.expiresAt)) {
    return res.status(410).json({ valid: false, expired: true, message: 'Masa aktif kode acara ini sudah berakhir.' });
  }

  return res.json({ valid: true, code, event: eventData });
});

// 1C. Hapus Kode Event Tertentu via API
app.delete('/api/event/:code', async (req, res) => {
  const code = (req.params.code || '').trim().toUpperCase();
  const cfg = (await fbGet('studio_config')) || {};
  if (cfg.events && cfg.events[code]) {
    delete cfg.events[code];
    await fbPut('studio_config', cfg);
  }
  res.json({ ok: true });
});

// 2. Buat Room LDR Gratis Saat Mode VIP / Promo Aktif (Masa aktif default 6 jam)
app.post('/api/ldr/create-vip', async (req, res) => {
  const { roomCode, durationHours = 6 } = req.body;
  if (!roomCode) return res.status(400).json({ ok: false });
  const code = roomCode.toUpperCase();
  const now = Date.now();
  await fbPatch(`ldr_rooms/${code}`, {
    roomCode: code,
    valid: true,
    guestJoined: false,
    createdAt: now,
    expiresAt: now + Number(durationHours) * 3600 * 1000
  });
  res.json({ ok: true, roomCode: code });
});

// 3. Buat Transaksi Midtrans Snap (Rp 5.000 untuk LDR Booth Berdua)
app.post('/api/qris/create', async (req, res) => {
  try {
    const { orderId, roomCode } = req.body;
    const serverKey = process.env.MIDTRANS_SERVER_KEY;
    const appUrl = (process.env.APP_URL || 'https://hnyabooth.vercel.app').replace(/\/$/, '');
    const paymentAmount = 5000;

    if (!serverKey) {
      return res.status(400).json({
        error: 'MIDTRANS_SERVER_KEY belum diisi di Environment Variables Vercel.'
      });
    }

    const payload = {
      transaction_details: {
        order_id: orderId,
        gross_amount: paymentAmount
      },
      item_details: [
        {
          id: 'LDR-BOOTH-SESSION',
          price: paymentAmount,
          quantity: 1,
          name: `HNYA Booth LDR Room ${roomCode}`
        }
      ],
      customer_details: {
        first_name: 'Tamu HNYA Booth',
        email: 'tamu@hnyabooth.id'
      },
      callbacks: {
        finish: appUrl
      }
    };

    const response = await fetch(MIDTRANS_SNAP_URL(), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: getMidtransAuthHeader()
      },
      body: JSON.stringify(payload)
    });

    const data = await response.json();

    if (!response.ok || !data.token) {
      const errMsg = (data.error_messages && data.error_messages.join(', ')) || 'Gagal membuat sesi pembayaran Midtrans';
      return res.status(400).json({ error: errMsg });
    }

    await fbPatch(`orders/${orderId}`, {
      orderId,
      roomCode,
      amount: paymentAmount,
      status: 'PENDING',
      snapToken: data.token,
      redirectUrl: data.redirect_url || '',
      createdAt: Date.now()
    });

    res.json({
      orderId,
      roomCode,
      snapToken: data.token,
      paymentUrl: data.redirect_url
    });
  } catch (err) {
    res.status(500).json({ error: 'Terjadi gangguan saat menghubungi Midtrans' });
  }
});

// 4. Webhook Notification Otomatis dari Midtrans
app.post('/api/qris/webhook', async (req, res) => {
  try {
    const {
      order_id,
      status_code,
      gross_amount,
      signature_key,
      transaction_status,
      fraud_status
    } = req.body;

    const serverKey = process.env.MIDTRANS_SERVER_KEY || '';
    const expectedSig = crypto
      .createHash('sha512')
      .update(`${order_id}${status_code}${gross_amount}${serverKey}`)
      .digest('hex');

    if (!signature_key || signature_key !== expectedSig) {
      return res.status(401).send('Invalid Signature');
    }

    const isSuccess =
      transaction_status === 'settlement' ||
      (transaction_status === 'capture' && (!fraud_status || fraud_status === 'accept'));

    const isFailed =
      transaction_status === 'cancel' ||
      transaction_status === 'deny' ||
      transaction_status === 'expire';

    if (isSuccess) {
      const orderData = await fbGet(`orders/${order_id}`);
      const now = Date.now();
      await fbPatch(`orders/${order_id}`, {
        status: 'PAID',
        paidAt: now
      });

      if (orderData && orderData.roomCode) {
        const code = orderData.roomCode.toUpperCase();
        await fbPatch(`ldr_rooms/${code}`, {
          roomCode: code,
          valid: true,
          guestJoined: false,
          createdAt: now,
          expiresAt: now + 6 * 3600 * 1000
        });
      }
    } else if (isFailed) {
      await fbPatch(`orders/${order_id}`, {
        status: 'FAILED'
      });
    }

    res.status(200).send('OK');
  } catch (err) {
    res.status(500).send('Webhook Error');
  }
});

// 5. Cek Status Pembayaran
app.get('/api/qris/status/:orderId', async (req, res) => {
  const { orderId } = req.params;
  const order = await fbGet(`orders/${orderId}`);
  if (order?.status === 'PAID') {
    return res.json({ status: 'PAID' });
  }

  if (process.env.MIDTRANS_SERVER_KEY) {
    try {
      const mtRes = await fetch(MIDTRANS_STATUS_URL(orderId), {
        headers: {
          Accept: 'application/json',
          Authorization: getMidtransAuthHeader()
        }
      });
      if (mtRes.ok) {
        const mtData = await mtRes.json();
        const txStatus = mtData.transaction_status;
        if (txStatus === 'settlement' || txStatus === 'capture') {
          const now = Date.now();
          await fbPatch(`orders/${orderId}`, {
            status: 'PAID',
            paidAt: now
          });
          if (order?.roomCode) {
            const code = order.roomCode.toUpperCase();
            await fbPatch(`ldr_rooms/${code}`, {
              roomCode: code,
              valid: true,
              guestJoined: false,
              createdAt: now,
              expiresAt: now + 6 * 3600 * 1000
            });
          }
          return res.json({ status: 'PAID' });
        }
      }
    } catch (e) {}
  }

  res.json({ status: order?.status || 'PENDING' });
});

// 6. Cek Validitas Room LDR & Masa Aktif
app.get('/api/ldr/room/:roomCode', async (req, res) => {
  const room = await fbGet(`ldr_rooms/${req.params.roomCode.toUpperCase()}`);
  if (!room || !room.valid) {
    return res.json({ valid: false, guestJoined: false });
  }
  if (room.expiresAt && Date.now() > Number(room.expiresAt)) {
    return res.json({ valid: false, expired: true, guestJoined: Boolean(room.guestJoined) });
  }
  res.json({
    valid: true,
    guestJoined: Boolean(room.guestJoined)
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

// 9. Jalur Relay Frame Kamera Real-Time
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
