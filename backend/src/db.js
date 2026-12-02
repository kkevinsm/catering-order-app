import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashPin } from './auth.js';
import { getQuotaAlacartes } from './pricing.js';

const defaultDbPath = process.env.VERCEL ? '/tmp/mbg.sqlite' : './data/mbg.sqlite';
const dbPath = path.resolve(process.cwd(), process.env.DB_PATH || defaultDbPath);
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
  CREATE TABLE IF NOT EXISTS config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    is_open INTEGER NOT NULL DEFAULT 0,
    global_quota INTEGER NOT NULL DEFAULT 60,
    main_menus TEXT NOT NULL,
    alacarte_menus TEXT NOT NULL,
    side_menus TEXT NOT NULL,
    custom_options TEXT NOT NULL,
    order_date_label TEXT NOT NULL DEFAULT '',
    qr_url TEXT NOT NULL DEFAULT '',
    pin_hash TEXT NOT NULL,
    pin_salt TEXT NOT NULL,
    pin_version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    name TEXT NOT NULL,
    floor TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    main_menus TEXT NOT NULL,
    alacarte_menus TEXT NOT NULL,
    side_menus TEXT NOT NULL,
    custom_items TEXT NOT NULL,
    custom_note TEXT NOT NULL DEFAULT '',
    payment_method TEXT NOT NULL DEFAULT 'cash',
    quota_used INTEGER NOT NULL DEFAULT 0,
    total_price INTEGER NOT NULL DEFAULT 0
  );
`);

function defaultDateLabel() {
  const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const t = new Date();
  t.setDate(t.getDate() + 1);
  return `${days[t.getDay()]}, ${t.getDate()} ${months[t.getMonth()]} ${t.getFullYear()}`;
}

const existingConfig = db.prepare('SELECT id FROM config WHERE id = 1').get();
if (!existingConfig) {
  const initialPin = /^\d{6}$/.test(process.env.ADMIN_PIN || '') ? process.env.ADMIN_PIN : '123456';
  const { hash, salt } = hashPin(initialPin);
  const now = new Date().toISOString();

  const defaultMain = [
    'Nasi + Ayam Pepes + Sayur Tahu + Krupuk (15k)',
    'Nasi + Telur Ceplok Balado + Sayur Tahu + Krupuk (15k)',
  ];
  const defaultAlacarte = ['Nasi (5k)', 'Ayam Pepes (8k)', 'Telur Ceplok Balado (8k)', 'Sayur Tahu (3k)'];
  const defaultSide = ['Tempe Tepung 2pcs (3k)', 'Tempe Tepung 4pcs (5k)', 'Bihun Goreng (3k)', 'Terong Balado (3k)'];
  const defaultCustom = ['Nasi Setengah', 'Tanpa Nasi (-4k)', 'Dada', 'Paha'];

  db.prepare(`
    INSERT INTO config (
      id, is_open, global_quota, main_menus, alacarte_menus, side_menus,
      custom_options, order_date_label, qr_url, pin_hash, pin_salt, pin_version, updated_at
    ) VALUES (1, 1, 60, ?, ?, ?, ?, ?, '', ?, ?, 1, ?)
  `).run(
    JSON.stringify(defaultMain),
    JSON.stringify(defaultAlacarte),
    JSON.stringify(defaultSide),
    JSON.stringify(defaultCustom),
    defaultDateLabel(),
    hash,
    salt,
    now
  );
}

export function withTransaction(fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

export function getRawConfig() {
  const row = db.prepare('SELECT * FROM config WHERE id = 1').get();
  const main_menus = JSON.parse(row.main_menus);
  const alacarte_menus = JSON.parse(row.alacarte_menus);
  const side_menus = JSON.parse(row.side_menus);
  const custom_options = JSON.parse(row.custom_options);
  return {
    is_open: Boolean(row.is_open),
    global_quota: row.global_quota,
    main_menus,
    alacarte_menus,
    quota_alacartes: getQuotaAlacartes(alacarte_menus),
    side_menus,
    custom_options,
    order_date_label: row.order_date_label || defaultDateLabel(),
    qr_url: row.qr_url || '',
    pin_hash: row.pin_hash,
    pin_salt: row.pin_salt,
    pin_version: row.pin_version,
  };
}

export function getPublicConfig() {
  const cfg = getRawConfig();
  const usedRow = db.prepare('SELECT COALESCE(SUM(quota_used), 0) AS used FROM orders').get();
  const used = usedRow ? usedRow.used : 0;
  const remaining = Math.max(0, cfg.global_quota - used);

  // Explicitly omit pin_hash, pin_salt, pin_version
  return {
    is_open: cfg.is_open,
    global_quota: cfg.global_quota,
    main_menus: cfg.main_menus,
    alacarte_menus: cfg.alacarte_menus,
    quota_alacartes: cfg.quota_alacartes,
    side_menus: cfg.side_menus,
    custom_options: cfg.custom_options,
    order_date_label: cfg.order_date_label,
    qr_url: cfg.qr_url,
    used,
    remaining,
  };
}

export function parseOrderRow(row) {
  return {
    id: row.id,
    timestamp: row.timestamp,
    name: row.name,
    floor: row.floor,
    phone: row.phone,
    main_menus: JSON.parse(row.main_menus),
    alacarte_menus: JSON.parse(row.alacarte_menus),
    side_menus: JSON.parse(row.side_menus),
    custom_items: JSON.parse(row.custom_items),
    custom_note: row.custom_note,
    payment_method: row.payment_method,
    quota_used: row.quota_used,
    total_price: row.total_price,
  };
}

export function getAllOrders() {
  const rows = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
  return rows.map(parseOrderRow);
}

export function getSummary() {
  const cfg = getPublicConfig();
  const orders = getAllOrders();
  const quotaSet = new Set(cfg.quota_alacartes);

  let package_total = 0;
  let lauk_alacarte = 0;
  let total_revenue = 0;
  let custom_order_count = 0;

  const mainMap = new Map();
  const alaMap = new Map();
  const sideMap = new Map();
  const customMap = new Map();

  for (const m of cfg.main_menus) mainMap.set(m, 0);
  for (const a of cfg.alacarte_menus) alaMap.set(a, 0);
  for (const s of cfg.side_menus) sideMap.set(s, 0);
  for (const c of cfg.custom_options) customMap.set(c, 0);

  for (const o of orders) {
    total_revenue += o.total_price || 0;
    if ((o.custom_items && o.custom_items.length) || (o.custom_note && o.custom_note.trim())) {
      custom_order_count += 1;
    }
    for (const m of o.main_menus) {
      package_total += m.qty;
      mainMap.set(m.name, (mainMap.get(m.name) || 0) + m.qty);
    }
    for (const a of o.alacarte_menus) {
      if (quotaSet.has(a.name)) lauk_alacarte += a.qty;
      alaMap.set(a.name, (alaMap.get(a.name) || 0) + a.qty);
    }
    for (const s of o.side_menus) {
      sideMap.set(s.name, (sideMap.get(s.name) || 0) + s.qty);
    }
    for (const c of o.custom_items) {
      customMap.set(c.name, (customMap.get(c.name) || 0) + c.qty);
    }
  }

  const toArr = (map) => Array.from(map.entries()).map(([name, count]) => ({ name, count }));

  return {
    is_open: cfg.is_open,
    total: cfg.used,
    package_total,
    lauk_alacarte,
    order_count: orders.length,
    total_revenue,
    quota: cfg.global_quota,
    remaining: cfg.remaining,
    custom_order_count,
    by_main_menu: toArr(mainMap),
    by_alacarte_menu: toArr(alaMap),
    by_side_menu: toArr(sideMap),
    by_custom_option: toArr(customMap),
  };
}
