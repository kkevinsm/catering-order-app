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
  db,
  getAllOrders,
  getPublicConfig,
  getRawConfig,
  getSummary,
  parseOrderRow,
  withTransaction,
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

function requireAdmin(req, res, next) {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  const cfg = getRawConfig();
  const session = verifySessionToken(token, cfg.pin_version);
  if (!session) {
    return res.status(401).json({ error: 'Sesi admin tidak valid atau sudah berakhir' });
  }
  req.adminSession = session;
  return next();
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

app.get('/api/config', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getPublicConfig());
});

app.get('/api/events', (req, res) => {
  addSseClient(req, res);
});

app.post('/api/order', orderLimiter, (req, res) => {
  try {
    const body = req.body || {};
    const name = String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const floor = String(body.floor || '').replace(/\s+/g, ' ').trim().slice(0, 30);
    const phone = String(body.phone || '').replace(/[^0-9+]/g, '').slice(0, 18);
    const custom_note = String(body.custom_note || '').trim().slice(0, 200);
    const payment_method = body.payment_method === 'qris' ? 'qris' : 'cash';

    if (!name) return res.status(400).json({ error: 'Nama pemesan wajib diisi' });
    if (!floor) return res.status(400).json({ error: 'Info lantai wajib diisi' });
    if (phone.replace(/\D/g, '').length < 8) {
      return res.status(400).json({ error: 'Nomor HP wajib diisi dengan benar (minimal 8 digit)' });
    }

    const createdOrder = withTransaction(() => {
      const cfg = getRawConfig();
      if (!cfg.is_open) {
        const err = new Error('Warung sedang tutup');
        err.status = 400;
        throw err;
      }

      const main_menus = sanitizeItemList(body.main_menus, cfg.main_menus);
      const alacarte_menus = sanitizeItemList(body.alacarte_menus, cfg.alacarte_menus);
      const side_menus = sanitizeItemList(body.side_menus, cfg.side_menus);
      const raw_customs = sanitizeItemList(body.custom_items, cfg.custom_options);

      if (!main_menus.length && !alacarte_menus.length && !side_menus.length) {
        const err = new Error('Pilih minimal 1 menu atau add-on terlebih dahulu');
        err.status = 400;
        throw err;
      }

      const { quota_used, total_price, custom_items } = computeOrderMetrics({
        main_menus,
        alacarte_menus,
        side_menus,
        custom_items: raw_customs,
        quotaAlacartes: cfg.quota_alacartes,
      });

      const usedRow = db.prepare('SELECT COALESCE(SUM(quota_used), 0) AS used FROM orders').get();
      const currentUsed = usedRow ? usedRow.used : 0;
      const remaining = Math.max(0, cfg.global_quota - currentUsed);

      if (quota_used > remaining) {
        const err = new Error(
          remaining <= 0
            ? 'Maaf, kuota hari ini sudah habis (Sold Out).'
            : `Sisa kuota tinggal ${remaining} porsi. Kurangi jumlah pesanan Anda.`
        );
        err.status = 409;
        throw err;
      }

      const timestamp = new Date().toISOString();
      const info = db
        .prepare(
          `INSERT INTO orders (
            timestamp, name, floor, phone, main_menus, alacarte_menus,
            side_menus, custom_items, custom_note, payment_method, quota_used, total_price
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          timestamp,
          name,
          floor,
          phone,
          JSON.stringify(main_menus),
          JSON.stringify(alacarte_menus),
          JSON.stringify(side_menus),
          JSON.stringify(custom_items),
          custom_note,
          payment_method,
          quota_used,
          total_price
        );

      const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(info.lastInsertRowid);
      return parseOrderRow(row);
    });

    broadcastState();
    return res.status(201).json({ ok: true, order: createdOrder });
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json({ error: err.message || 'Gagal memproses pesanan' });
  }
});

// ---------- Auth routes ----------
app.post('/api/login', loginLimiter, (req, res) => {
  const pin = String(req.body?.pin || '').trim();
  if (!/^\d{6}$/.test(pin)) {
    return res.status(400).json({ error: 'PIN harus 6 digit angka' });
  }
  const cfg = getRawConfig();
  if (!verifyPin(pin, cfg.pin_hash, cfg.pin_salt)) {
    return res.status(401).json({ error: 'PIN salah' });
  }
  const token = createSessionToken(cfg.pin_version);
  res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions());
  return res.json({ ok: true });
});

app.post('/api/logout', (_req, res) => {
  res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  return res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  const cfg = getRawConfig();
  const session = verifySessionToken(token, cfg.pin_version);
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ authenticated: Boolean(session) });
});

// ---------- Admin routes ----------
app.get('/api/orders', requireAdmin, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getAllOrders());
});

app.delete('/api/orders', requireAdmin, (_req, res) => {
  db.prepare('DELETE FROM orders').run();
  broadcastState();
  res.json({ ok: true });
});

app.put('/api/orders/:id', requireAdmin, (req, res) => {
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

    if (!name) return res.status(400).json({ error: 'Nama pemesan wajib diisi' });
    if (phone && phone.replace(/\D/g, '').length < 8) {
      return res.status(400).json({ error: 'Nomor HP minimal 8 digit' });
    }

    const updatedOrder = withTransaction(() => {
      const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!existing) {
        const err = new Error('Pesanan tidak ditemukan');
        err.status = 404;
        throw err;
      }

      const cfg = getRawConfig();
      const main_menus = sanitizeItemList(body.main_menus);
      const alacarte_menus = sanitizeItemList(body.alacarte_menus);
      const side_menus = sanitizeItemList(body.side_menus);
      const raw_customs = sanitizeItemList(body.custom_items);

      if (!main_menus.length && !alacarte_menus.length && !side_menus.length) {
        const err = new Error('Minimal 1 menu atau add-on harus dipilih');
        err.status = 400;
        throw err;
      }

      const { quota_used, total_price, custom_items } = computeOrderMetrics({
        main_menus,
        alacarte_menus,
        side_menus,
        custom_items: raw_customs,
        quotaAlacartes: cfg.quota_alacartes,
      });

      const usedRow = db.prepare('SELECT COALESCE(SUM(quota_used), 0) AS used FROM orders WHERE id != ?').get(id);
      const otherUsed = usedRow ? usedRow.used : 0;
      if (otherUsed + quota_used > cfg.global_quota) {
        const err = new Error(`Total kuota terpakai (${otherUsed + quota_used}) melebihi kuota global (${cfg.global_quota})`);
        err.status = 409;
        throw err;
      }

      db.prepare(
        `UPDATE orders SET
          name = ?, floor = ?, phone = ?, main_menus = ?, alacarte_menus = ?,
          side_menus = ?, custom_items = ?, custom_note = ?, payment_method = ?,
          quota_used = ?, total_price = ?
        WHERE id = ?`
      ).run(
        name,
        floor,
        phone,
        JSON.stringify(main_menus),
        JSON.stringify(alacarte_menus),
        JSON.stringify(side_menus),
        JSON.stringify(custom_items),
        custom_note,
        payment_method,
        quota_used,
        total_price,
        id
      );

      return parseOrderRow(db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
    });

    broadcastState();
    return res.json({ ok: true, order: updatedOrder });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Gagal memperbarui pesanan' });
  }
});

app.delete('/api/orders/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID pesanan tidak valid' });
  }
  const result = db.prepare('DELETE FROM orders WHERE id = ?').run(id);
  if (!result.changes) {
    return res.status(404).json({ error: 'Pesanan tidak ditemukan' });
  }
  broadcastState();
  return res.json({ ok: true });
});

app.get('/api/summary', requireAdmin, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getSummary());
});

app.post('/api/config', requireAdmin, (req, res) => {
  const body = req.body || {};
  const cfg = getRawConfig();

  const nextIsOpen = typeof body.is_open === 'boolean' ? (body.is_open ? 1 : 0) : cfg.is_open ? 1 : 0;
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

  db.prepare(
    `UPDATE config SET
      is_open = ?, global_quota = ?, main_menus = ?, alacarte_menus = ?,
      side_menus = ?, custom_options = ?, order_date_label = ?, qr_url = ?,
      pin_hash = ?, pin_salt = ?, pin_version = ?, updated_at = ?
    WHERE id = 1`
  ).run(
    nextIsOpen,
    nextQuota,
    JSON.stringify(nextMain),
    JSON.stringify(nextAla),
    JSON.stringify(nextSide),
    JSON.stringify(nextCustom),
    nextDateLabel,
    nextQr,
    nextPinHash,
    nextPinSalt,
    nextPinVersion,
    new Date().toISOString()
  );

  if (pinChanged) {
    // Re-issue cookie for current admin and invalidate all other sessions
    const token = createSessionToken(nextPinVersion);
    res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions());
  }

  broadcastState();
  return res.json({ ok: true, pin_changed: pinChanged, config: getPublicConfig() });
});

app.get('/api/export/excel', requireAdmin, async (_req, res) => {
  try {
    const buffer = await buildOrdersWorkbook();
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
