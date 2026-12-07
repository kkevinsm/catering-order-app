import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import {
  createOrderAtomic,
  deleteAllOrders,
  deleteOrderById,
  formatIndonesianDateLabel,
  getAllOrders,
  getDisplayWeekRange,
  getIsoDayOfWeek,
  getOrderCutoffStatus,
  getPublicConfig,
  getRawConfig,
  getSummary,
  jakartaNow,
  jakartaTodayIso,
  resolveDayConfig,
  updateConfig,
  updateOrderAtomic,
  updateOrderPaymentStatus,
} from './db.js';
import {
  createSessionToken,
  hashPin,
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
  verifyPin,
  verifySessionToken,
} from './auth.js';
import { computeOrderMetrics, sanitizeItemList } from './pricing.js';
import { addSseClient, broadcastState } from './sse.js';
import { buildOrdersWorkbook } from './excel.js';

const PORT = Number(process.env.PORT || 4000);
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:3000';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const allowedOrigins = FRONTEND_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean);
const isHttps = process.env.COOKIE_SECURE === 'true' || Boolean(process.env.VERCEL);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", 'https://cdn.tailwindcss.com', 'https://cdn.jsdelivr.net'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", 'http://localhost:4000', 'http://localhost:3000', 'https://masakantante.web.id', 'https://www.masakantante.web.id'],
        upgradeInsecureRequests: isHttps ? [] : null,
      },
    },
  })
);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin) || /\.vercel\.app$/.test(origin) || /^https?:\/\/(www\.)?masakantante\.web\.id$/.test(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json({ limit: '2mb' }));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak percobaan login. Coba lagi dalam 15 menit.' },
});

const orderLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak permintaan pesanan. Silakan tunggu sebentar.' },
});

async function requireAdmin(req, res, next) {
  try {
    const token = req.cookies?.[SESSION_COOKIE_NAME];
    const cfg = await getRawConfig();
    const session = verifySessionToken(token, cfg.pin_version);
    if (!session) {
      return res.status(401).json({ error: 'Sesi admin tidak valid atau sudah berakhir' });
    }
    req.adminSession = session;
    return next();
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Gagal memverifikasi sesi admin' });
  }
}

function sanitizeStringArray(arr, maxItems = 50, maxLen = 150) {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

// ---------- Public routes ----------
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/config', async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await getPublicConfig());
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Gagal mengambil konfigurasi' });
  }
});

app.get('/api/events', (req, res) => {
  void addSseClient(req, res);
});

app.post('/api/order', orderLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const name = String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const floor = String(body.floor || '').replace(/\s+/g, ' ').trim().slice(0, 30);
    const phone = String(body.phone || '').replace(/[^0-9+]/g, '').slice(0, 18);
    const custom_note = String(body.custom_note || '').trim().slice(0, 200);
    const payment_method = body.payment_method === 'qris' ? 'qris' : 'cash';
    const rawProof = typeof body.payment_proof === 'string' ? body.payment_proof.trim() : '';
    const isValidProof = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(rawProof);
    if (rawProof && !isValidProof) {
      return res.status(400).json({ error: 'Format bukti pembayaran tidak valid (gunakan gambar PNG/JPG/WEBP)' });
    }
    if (rawProof.length > 1_000_000) {
      return res.status(400).json({ error: 'Ukuran bukti pembayaran terlalu besar (maks ~750KB)' });
    }
    const payment_proof = rawProof;
    const payment_status = payment_proof ? 'paid' : 'unpaid';

    if (!name) return res.status(400).json({ error: 'Nama pemesan wajib diisi' });
    if (phone.replace(/\D/g, '').length < 8) {
      return res.status(400).json({ error: 'Nomor HP wajib diisi dengan benar (minimal 8 digit)' });
    }

    const cfg = await getRawConfig();
    const nowWib = jakartaNow();
    const todayIso = nowWib.todayIso;
    const { isNextWeek } = getDisplayWeekRange(todayIso);

    const rawDays = Array.isArray(body.days) && body.days.length
      ? body.days
      : [{
          order_date: body.order_date || todayIso,
          main_menus: body.main_menus,
          alacarte_menus: body.alacarte_menus,
          side_menus: body.side_menus,
          custom_items: body.custom_items,
        }];

    const prepared = [];
    const seenDates = new Set();

    for (const d of rawDays) {
      const order_date = String(d?.order_date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(order_date)) {
        return res.status(400).json({ error: 'Format tanggal pesanan tidak valid' });
      }
      const dow = getIsoDayOfWeek(order_date);
      if (dow === 0 || dow === 6) {
        return res.status(400).json({ error: 'Hari Sabtu & Minggu tidak tersedia untuk pemesanan' });
      }
      const cutoff = getOrderCutoffStatus(order_date, nowWib);
      if (!cutoff.canOrder) {
        const msg =
          cutoff.reason === 'cutoff_19'
            ? `Batas waktu pemesanan untuk ${formatIndonesianDateLabel(order_date)} sudah lewat (maks. pukul 19:00 WIB)`
            : `Pemesanan untuk ${formatIndonesianDateLabel(order_date)} sudah ditutup`;
        return res.status(400).json({ error: msg });
      }
      if (seenDates.has(order_date)) {
        return res.status(400).json({ error: `Duplikat tanggal pesanan: ${order_date}` });
      }
      seenDates.add(order_date);

      const dayCfg = resolveDayConfig(cfg, order_date, { requireExplicit: isNextWeek });
      if (!cfg.is_open || !dayCfg.is_open || !dayCfg.has_menu) {
        return res.status(400).json({ error: `Pemesanan untuk ${formatIndonesianDateLabel(order_date)} sedang tutup` });
      }

      const main_menus = sanitizeItemList(d.main_menus, dayCfg.main_menus);
      const alacarte_menus = sanitizeItemList(d.alacarte_menus, dayCfg.alacarte_menus);
      const side_menus = sanitizeItemList(d.side_menus, dayCfg.side_menus);
      const raw_customs = sanitizeItemList(d.custom_items, dayCfg.custom_options);

      if (!main_menus.length && !alacarte_menus.length && !side_menus.length) {
        return res.status(400).json({ error: `Pilih minimal 1 menu untuk ${formatIndonesianDateLabel(order_date)}` });
      }

      const metrics = computeOrderMetrics({
        main_menus,
        alacarte_menus,
        side_menus,
        custom_items: raw_customs,
        quotaAlacartes: dayCfg.quota_alacartes,
      });

      prepared.push({
        order_date,
        order_date_label: formatIndonesianDateLabel(order_date),
        main_menus,
        alacarte_menus,
        side_menus,
        custom_items: metrics.custom_items,
        quota_used: metrics.quota_used,
        total_price: metrics.total_price,
      });
    }

    const createdOrders = [];
    for (const p of prepared) {
      const created = await createOrderAtomic({
        name,
        floor,
        phone,
        main_menus: p.main_menus,
        alacarte_menus: p.alacarte_menus,
        side_menus: p.side_menus,
        custom_items: p.custom_items,
        custom_note,
        payment_method,
        payment_status,
        payment_proof,
        order_date: p.order_date,
        order_date_label: p.order_date_label,
        quota_used: p.quota_used,
        total_price: p.total_price,
      });
      createdOrders.push(created);
    }

    await broadcastState();
    return res.status(201).json({ ok: true, orders: createdOrders, order: createdOrders[0] });
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json({ error: err.message || 'Gagal memproses pesanan' });
  }
});

// ---------- Auth routes ----------
app.post('/api/login', loginLimiter, async (req, res) => {
  try {
    const pin = String(req.body?.pin || '').trim();
    if (!/^\d{6}$/.test(pin)) {
      return res.status(400).json({ error: 'PIN harus 6 digit angka' });
    }
    const cfg = await getRawConfig();
    if (!verifyPin(pin, cfg.pin_hash, cfg.pin_salt)) {
      return res.status(401).json({ error: 'PIN salah' });
    }
    const token = createSessionToken(cfg.pin_version);
    res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions());
    return res.json({ ok: true });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Gagal login' });
  }
});

app.post('/api/logout', (_req, res) => {
  res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  return res.json({ ok: true });
});

app.get('/api/auth/me', async (req, res) => {
  try {
    const token = req.cookies?.[SESSION_COOKIE_NAME];
    const cfg = await getRawConfig();
    const session = verifySessionToken(token, cfg.pin_version);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ authenticated: Boolean(session) });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Gagal memeriksa sesi' });
  }
});

// ---------- Admin routes ----------
app.get('/api/orders', requireAdmin, async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await getAllOrders());
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Gagal mengambil pesanan' });
  }
});

app.delete('/api/orders', requireAdmin, async (_req, res) => {
  try {
    await deleteAllOrders();
    await broadcastState();
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Gagal menghapus pesanan' });
  }
});

app.put('/api/orders/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID pesanan tidak valid' });
  }

  try {
    const body = req.body || {};
    const name = String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const floor = String(body.floor || '').replace(/\s+/g, ' ').trim().slice(0, 30);
    const phone = String(body.phone || '').replace(/[^0-9+]/g, '').slice(0, 18);
    const custom_note = String(body.custom_note || '').trim().slice(0, 200);
    const payment_method = body.payment_method === 'qris' ? 'qris' : 'cash';
    const rawProof = typeof body.payment_proof === 'string' ? body.payment_proof.trim() : '';
    const isValidProof = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(rawProof);
    if (rawProof && !isValidProof) {
      return res.status(400).json({ error: 'Format bukti pembayaran tidak valid (gunakan gambar PNG/JPG/WEBP)' });
    }
    if (rawProof.length > 1_000_000) {
      return res.status(400).json({ error: 'Ukuran bukti pembayaran terlalu besar (maks ~750KB)' });
    }
    const payment_proof = rawProof;
    const payment_status = payment_proof ? 'paid' : 'unpaid';

    if (!name) return res.status(400).json({ error: 'Nama pemesan wajib diisi' });
    if (phone && phone.replace(/\D/g, '').length < 8) {
      return res.status(400).json({ error: 'Nomor HP minimal 8 digit' });
    }

    const cfg = await getRawConfig();
    const main_menus = sanitizeItemList(body.main_menus);
    const alacarte_menus = sanitizeItemList(body.alacarte_menus);
    const side_menus = sanitizeItemList(body.side_menus);
    const raw_customs = sanitizeItemList(body.custom_items);

    if (!main_menus.length && !alacarte_menus.length && !side_menus.length) {
      return res.status(400).json({ error: 'Minimal 1 menu atau add-on harus dipilih' });
    }

    const { quota_used, total_price, custom_items } = computeOrderMetrics({
      main_menus,
      alacarte_menus,
      side_menus,
      custom_items: raw_customs,
      quotaAlacartes: cfg.quota_alacartes,
    });

    const updatedOrder = await updateOrderAtomic(id, {
      name,
      floor,
      phone,
      main_menus,
      alacarte_menus,
      side_menus,
      custom_items,
      custom_note,
      payment_method,
      quota_used,
      total_price,
    });

    await broadcastState();
    return res.json({ ok: true, order: updatedOrder });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Gagal memperbarui pesanan' });
  }
});

app.patch('/api/orders/:id/payment', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID pesanan tidak valid' });
  }
  try {
    const status = req.body?.payment_status === 'paid' ? 'paid' : 'unpaid';
    const order = await updateOrderPaymentStatus(id, status);
    await broadcastState();
    return res.json({ ok: true, order });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Gagal memperbarui status pembayaran' });
  }
});

app.delete('/api/orders/:id', requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID pesanan tidak valid' });
    }
    const deleted = await deleteOrderById(id);
    if (!deleted) {
      return res.status(404).json({ error: 'Pesanan tidak ditemukan' });
    }
    await broadcastState();
    return res.json({ ok: true });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Gagal menghapus pesanan' });
  }
});

app.get('/api/summary', requireAdmin, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const filterDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    res.json(await getSummary(filterDate));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Gagal mengambil ringkasan' });
  }
});

app.post('/api/config', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const cfg = await getRawConfig();

    const nextIsOpen = typeof body.is_open === 'boolean' ? body.is_open : cfg.is_open;
    const nextQuota =
      body.global_quota !== undefined ? Math.max(0, Math.floor(Number(body.global_quota) || 0)) : cfg.global_quota;
    const nextMain = body.main_menus !== undefined ? sanitizeStringArray(body.main_menus) : cfg.main_menus;
    const nextAla = body.alacarte_menus !== undefined ? sanitizeStringArray(body.alacarte_menus) : cfg.alacarte_menus;
    const nextSide = body.side_menus !== undefined ? sanitizeStringArray(body.side_menus) : cfg.side_menus;
    const nextCustom = body.custom_options !== undefined ? sanitizeStringArray(body.custom_options) : cfg.custom_options;
    const nextQr = typeof body.qr_url === 'string' ? body.qr_url.slice(0, 2_000_000) : cfg.qr_url;
    const nextDateLabel =
      typeof body.order_date_label === 'string' ? body.order_date_label.trim().slice(0, 60) : cfg.order_date_label;

    if (!nextMain.length) {
      return res.status(400).json({ error: 'Minimal 1 menu paket harus tersedia' });
    }

    let nextDayConfigs = cfg.day_configs || {};
    if (body.day_configs && typeof body.day_configs === 'object' && !Array.isArray(body.day_configs)) {
      const todayIso = jakartaTodayIso();
      const cleaned = {};
      for (const [dateKey, existingVal] of Object.entries(cfg.day_configs || {})) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateKey) && dateKey <= todayIso) {
          cleaned[dateKey] = existingVal;
        }
      }
      for (const [dateKey, val] of Object.entries(body.day_configs)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !val || typeof val !== 'object') continue;
        if (dateKey <= todayIso) continue;
        const dMain = Array.isArray(val.main_menus) ? sanitizeStringArray(val.main_menus) : nextMain;
        if (!dMain.length) {
          return res.status(400).json({ error: `Minimal 1 menu paket harus tersedia untuk ${dateKey}` });
        }
        cleaned[dateKey] = {
          is_open: typeof val.is_open === 'boolean' ? val.is_open : nextIsOpen,
          global_quota:
            val.global_quota !== undefined ? Math.max(0, Math.floor(Number(val.global_quota) || 0)) : nextQuota,
          main_menus: dMain,
          alacarte_menus: Array.isArray(val.alacarte_menus) ? sanitizeStringArray(val.alacarte_menus) : nextAla,
          side_menus: Array.isArray(val.side_menus) ? sanitizeStringArray(val.side_menus) : nextSide,
          custom_options: Array.isArray(val.custom_options) ? sanitizeStringArray(val.custom_options) : nextCustom,
        };
      }
      nextDayConfigs = cleaned;
    }

    let pinChanged = false;
    let nextPinHash = cfg.pin_hash;
    let nextPinSalt = cfg.pin_salt;
    let nextPinVersion = cfg.pin_version;

    if (body.admin_pin !== undefined && body.admin_pin !== '') {
      const newPin = String(body.admin_pin).trim();
      if (!/^\d{6}$/.test(newPin)) {
        return res.status(400).json({ error: 'PIN baru harus 6 digit angka' });
      }
      const hashed = hashPin(newPin);
      nextPinHash = hashed.hash;
      nextPinSalt = hashed.salt;
      nextPinVersion += 1;
      pinChanged = true;
    }

    await updateConfig({
      is_open: nextIsOpen,
      global_quota: nextQuota,
      main_menus: nextMain,
      alacarte_menus: nextAla,
      side_menus: nextSide,
      custom_options: nextCustom,
      order_date_label: nextDateLabel,
      qr_url: nextQr,
      day_configs: nextDayConfigs,
      pin_hash: nextPinHash,
      pin_salt: nextPinSalt,
      pin_version: nextPinVersion,
    });

    if (pinChanged) {
      // Re-issue cookie for current admin and invalidate all other sessions
      const token = createSessionToken(nextPinVersion);
      res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions());
    }

    await broadcastState();
    return res.json({ ok: true, pin_changed: pinChanged, config: await getPublicConfig() });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Gagal menyimpan konfigurasi' });
  }
});

app.get('/api/export/excel', requireAdmin, async (req, res) => {
  try {
    const filterDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const buffer = await buildOrdersWorkbook(filterDate);
    const dateSlug = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="mbg-orders-${dateSlug}.xlsx"`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(500).json({ error: 'Gagal membuat file Excel: ' + err.message });
  }
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '../../frontend');
if (!process.env.VERCEL && process.env.SERVE_FRONTEND !== 'false' && fs.existsSync(frontendDir)) {
  app.use(express.static(frontendDir));
  app.get('/', (_req, res) => {
    res.sendFile(path.join(frontendDir, 'index.html'));
  });
}

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`MBG App running on http://localhost:${PORT} (CORS origin: ${FRONTEND_ORIGIN})`);
  });
}

export default app;
