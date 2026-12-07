import { createClient } from '@supabase/supabase-js';
import { hashPin } from './auth.js';
import { getQuotaAlacartes } from './pricing.js';

let supabaseClient = null;
let seededPromise = null;

function getSupabase() {
  if (supabaseClient) return supabaseClient;

  const url = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceRoleKey) {
    const err = new Error(
      'Konfigurasi Supabase belum lengkap. Pastikan SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY sudah diisi di .env / environment variables.'
    );
    err.status = 500;
    throw err;
  }

  supabaseClient = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return supabaseClient;
}

const DAYS_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const DAYS_SHORT_ID = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const DEFAULT_QRIS_STATIC =
  '00020101021126590013ID.CO.BNI.WWW011893600009155940447602096151316430303UMI51440014ID.CO.QRIS.WWW0215ID10266570408160303UMI5204581253033605802ID5913Masakan Tante6013JAKARTA TIMUR61051312062070703A0163048C8B';

export function jakartaTodayIso() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

export function addDaysIso(isoDate, offset) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offset));
  return dt.toISOString().slice(0, 10);
}

export function getIsoDayOfWeek(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function formatIndonesianDateLabel(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ''))) return defaultDateLabel();
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${DAYS_ID[dt.getUTCDay()]}, ${dt.getUTCDate()} ${MONTHS_ID[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
}

export function getUpcoming7Days(startIso = jakartaTodayIso()) {
  const days = [];
  for (let i = 0; i < 7; i++) {
    const date = addDaysIso(startIso, i);
    const [y, m, d] = date.split('-').map(Number);
    const dow = getIsoDayOfWeek(date);
    days.push({
      date,
      label: `${DAYS_ID[dow]}, ${d} ${MONTHS_ID[m - 1]} ${y}`,
      dayName: DAYS_ID[dow],
      dayShort: DAYS_SHORT_ID[dow],
      dayNum: d,
      monthShort: MONTHS_ID[m - 1],
      isWeekend: dow === 0 || dow === 6,
    });
  }
  return days;
}

function defaultDateLabel() {
  const tomorrow = addDaysIso(jakartaTodayIso(), 1);
  return formatIndonesianDateLabel(tomorrow);
}

function parseJsonObject(val) {
  if (val && typeof val === 'object' && !Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function parseJsonArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function mapRpcError(error, fallbackMessage) {
  const err = new Error(error?.message || fallbackMessage);
  if (error?.code === 'P0001') err.status = 400;
  else if (error?.code === 'P0002') err.status = 404;
  else if (error?.code === 'P0003') err.status = 409;
  else err.status = 500;
  return err;
}

async function seedDefaultConfig() {
  const supabase = getSupabase();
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

  const { error } = await supabase.from('config').upsert(
    {
      id: 1,
      is_open: true,
      global_quota: 60,
      main_menus: defaultMain,
      alacarte_menus: defaultAlacarte,
      side_menus: defaultSide,
      custom_options: defaultCustom,
      order_date_label: defaultDateLabel(),
      qr_url: DEFAULT_QRIS_STATIC,
      pin_hash: hash,
      pin_salt: salt,
      pin_version: 1,
      updated_at: now,
    },
    { onConflict: 'id', ignoreDuplicates: true }
  );

  if (error) {
    throw new Error(`Gagal inisialisasi config default di Supabase: ${error.message}`);
  }
}

export async function ensureConfigSeeded() {
  if (!seededPromise) {
    seededPromise = (async () => {
      const supabase = getSupabase();
      const { data, error } = await supabase.from('config').select('id').eq('id', 1).maybeSingle();
      if (error) {
        throw new Error(`Gagal membaca tabel config di Supabase: ${error.message}`);
      }
      if (!data) {
        await seedDefaultConfig();
      }
    })().catch((err) => {
      seededPromise = null;
      throw err;
    });
  }
  return seededPromise;
}

export async function getRawConfig() {
  await ensureConfigSeeded();
  const supabase = getSupabase();
  const { data: row, error } = await supabase.from('config').select('*').eq('id', 1).single();
  if (error || !row) {
    throw new Error(`Gagal mengambil konfigurasi: ${error?.message || 'Data tidak ditemukan'}`);
  }

  const main_menus = parseJsonArray(row.main_menus);
  const alacarte_menus = parseJsonArray(row.alacarte_menus);
  const side_menus = parseJsonArray(row.side_menus);
  const custom_options = parseJsonArray(row.custom_options);
  const day_configs = parseJsonObject(row.day_configs);

  return {
    is_open: Boolean(row.is_open),
    global_quota: Number(row.global_quota) || 0,
    main_menus,
    alacarte_menus,
    quota_alacartes: getQuotaAlacartes(alacarte_menus),
    side_menus,
    custom_options,
    day_configs,
    order_date_label: row.order_date_label || defaultDateLabel(),
    qr_url: row.qr_url || DEFAULT_QRIS_STATIC,
    pin_hash: row.pin_hash,
    pin_salt: row.pin_salt,
    pin_version: Number(row.pin_version) || 1,
  };
}

export function resolveDayConfig(cfg, isoDate) {
  const override = (cfg.day_configs && cfg.day_configs[isoDate]) || null;
  const main_menus =
    override && Array.isArray(override.main_menus) && override.main_menus.length
      ? override.main_menus
      : cfg.main_menus;
  const alacarte_menus =
    override && Array.isArray(override.alacarte_menus) ? override.alacarte_menus : cfg.alacarte_menus;
  const side_menus = override && Array.isArray(override.side_menus) ? override.side_menus : cfg.side_menus;
  const custom_options =
    override && Array.isArray(override.custom_options) ? override.custom_options : cfg.custom_options;
  const is_open = override && typeof override.is_open === 'boolean' ? override.is_open : cfg.is_open;
  const global_quota =
    override && override.global_quota !== undefined
      ? Math.max(0, Math.floor(Number(override.global_quota) || 0))
      : cfg.global_quota;

  return {
    is_open,
    global_quota,
    main_menus,
    alacarte_menus,
    quota_alacartes: getQuotaAlacartes(alacarte_menus),
    side_menus,
    custom_options,
  };
}

export async function getPublicConfig() {
  const supabase = getSupabase();
  const [cfg, quotaRes] = await Promise.all([
    getRawConfig(),
    supabase.from('orders').select('order_date, quota_used'),
  ]);

  if (quotaRes.error) {
    throw new Error(`Gagal menghitung kuota terpakai: ${quotaRes.error.message}`);
  }

  const usedByDate = {};
  let totalUsedAll = 0;
  for (const r of quotaRes.data || []) {
    const q = Number(r.quota_used) || 0;
    totalUsedAll += q;
    const d = r.order_date || '';
    if (d) usedByDate[d] = (usedByDate[d] || 0) + q;
  }

  const days = getUpcoming7Days().map((d) => {
    const resolved = resolveDayConfig(cfg, d.date);
    const used = usedByDate[d.date] || 0;
    const remaining = d.isWeekend ? 0 : Math.max(0, resolved.global_quota - used);
    return {
      ...d,
      is_open: d.isWeekend ? false : resolved.is_open,
      global_quota: resolved.global_quota,
      used,
      remaining,
      main_menus: resolved.main_menus,
      alacarte_menus: resolved.alacarte_menus,
      quota_alacartes: resolved.quota_alacartes,
      side_menus: resolved.side_menus,
      custom_options: resolved.custom_options,
    };
  });

  const activeWeekdays = days.filter((d) => !d.isWeekend);
  const anyOpen = activeWeekdays.some((d) => d.is_open);
  const totalRemaining = activeWeekdays.reduce((s, d) => s + (d.is_open ? d.remaining : 0), 0);
  const totalQuota = activeWeekdays.reduce((s, d) => s + d.global_quota, 0);

  // Explicitly omit pin_hash, pin_salt, pin_version
  return {
    is_open: cfg.is_open && anyOpen,
    global_quota: cfg.global_quota,
    main_menus: cfg.main_menus,
    alacarte_menus: cfg.alacarte_menus,
    quota_alacartes: cfg.quota_alacartes,
    side_menus: cfg.side_menus,
    custom_options: cfg.custom_options,
    day_configs: cfg.day_configs,
    days,
    order_date_label: cfg.order_date_label,
    qr_url: cfg.qr_url,
    used: totalUsedAll,
    remaining: totalRemaining,
    total_week_quota: totalQuota,
  };
}

export function parseOrderRow(row) {
  return {
    id: Number(row.id),
    timestamp: row.timestamp,
    name: row.name,
    floor: row.floor || '',
    phone: row.phone || '',
    main_menus: parseJsonArray(row.main_menus),
    alacarte_menus: parseJsonArray(row.alacarte_menus),
    side_menus: parseJsonArray(row.side_menus),
    custom_items: parseJsonArray(row.custom_items),
    custom_note: row.custom_note || '',
    payment_method: row.payment_method || 'cash',
    payment_status: row.payment_status === 'paid' ? 'paid' : 'unpaid',
    payment_proof: row.payment_proof || '',
    order_date: row.order_date || '',
    order_date_label: row.order_date_label || '',
    quota_used: Number(row.quota_used) || 0,
    total_price: Number(row.total_price) || 0,
  };
}

export async function getAllOrders() {
  const supabase = getSupabase();
  const { data, error } = await supabase.from('orders').select('*').order('id', { ascending: false });
  if (error) {
    throw new Error(`Gagal mengambil daftar pesanan: ${error.message}`);
  }
  return (data || []).map(parseOrderRow);
}

export async function createOrderAtomic({
  name,
  floor,
  phone,
  main_menus,
  alacarte_menus,
  side_menus,
  custom_items,
  custom_note,
  payment_method,
  payment_status = 'unpaid',
  payment_proof = '',
  order_date = '',
  order_date_label = '',
  quota_used,
  total_price,
}) {
  await ensureConfigSeeded();
  const supabase = getSupabase();
  const { data, error } = await supabase.rpc('create_order_atomic', {
    p_name: name,
    p_floor: floor,
    p_phone: phone,
    p_main_menus: main_menus,
    p_alacarte_menus: alacarte_menus,
    p_side_menus: side_menus,
    p_custom_items: custom_items,
    p_custom_note: custom_note,
    p_payment_method: payment_method,
    p_quota_used: quota_used,
    p_total_price: total_price,
    p_order_date: order_date,
    p_order_date_label: order_date_label,
    p_payment_status: payment_status === 'paid' ? 'paid' : 'unpaid',
    p_payment_proof: payment_proof || '',
  });

  if (error) {
    throw mapRpcError(error, 'Gagal memproses pesanan');
  }

  return parseOrderRow(data);
}

export async function updateOrderAtomic(
  id,
  {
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
  }
) {
  await ensureConfigSeeded();
  const supabase = getSupabase();
  const { data, error } = await supabase.rpc('update_order_atomic', {
    p_id: id,
    p_name: name,
    p_floor: floor,
    p_phone: phone,
    p_main_menus: main_menus,
    p_alacarte_menus: alacarte_menus,
    p_side_menus: side_menus,
    p_custom_items: custom_items,
    p_custom_note: custom_note,
    p_payment_method: payment_method,
    p_quota_used: quota_used,
    p_total_price: total_price,
  });

  if (error) {
    throw mapRpcError(error, 'Gagal memperbarui pesanan');
  }

  return parseOrderRow(data);
}

export async function updateOrderPaymentStatus(id, payment_status) {
  const supabase = getSupabase();
  const nextStatus = payment_status === 'paid' ? 'paid' : 'unpaid';
  const { data, error } = await supabase
    .from('orders')
    .update({ payment_status: nextStatus })
    .eq('id', id)
    .select('*')
    .single();
  if (error || !data) {
    const err = new Error(`Gagal memperbarui status pembayaran: ${error?.message || 'Pesanan tidak ditemukan'}`);
    err.status = error?.code === 'PGRST116' ? 404 : 500;
    throw err;
  }
  return parseOrderRow(data);
}

export async function deleteOrderById(id) {
  const supabase = getSupabase();
  const { data, error } = await supabase.from('orders').delete().eq('id', id).select('id');
  if (error) {
    throw new Error(`Gagal menghapus pesanan: ${error.message}`);
  }
  return Array.isArray(data) && data.length > 0;
}

export async function deleteAllOrders() {
  const supabase = getSupabase();
  const { error } = await supabase.from('orders').delete().gt('id', 0);
  if (error) {
    throw new Error(`Gagal menghapus semua pesanan: ${error.message}`);
  }
}

export async function updateConfig(fields) {
  await ensureConfigSeeded();
  const supabase = getSupabase();
  const { error } = await supabase
    .from('config')
    .update({
      ...fields,
      updated_at: new Date().toISOString(),
    })
    .eq('id', 1);

  if (error) {
    throw new Error(`Gagal menyimpan konfigurasi: ${error.message}`);
  }
}

export async function getSummary(filterDate = '') {
  const [cfg, allOrders] = await Promise.all([getPublicConfig(), getAllOrders()]);
  const orders = filterDate ? allOrders.filter((o) => o.order_date === filterDate) : allOrders;
  const dayInfo = filterDate ? (cfg.days || []).find((d) => d.date === filterDate) : null;
  const quotaSet = new Set(dayInfo ? dayInfo.quota_alacartes : cfg.quota_alacartes);

  let package_total = 0;
  let lauk_alacarte = 0;
  let total_revenue = 0;
  let custom_order_count = 0;

  const mainMap = new Map();
  const alaMap = new Map();
  const sideMap = new Map();
  const customMap = new Map();

  for (const m of dayInfo ? dayInfo.main_menus : cfg.main_menus) mainMap.set(m, 0);
  for (const a of dayInfo ? dayInfo.alacarte_menus : cfg.alacarte_menus) alaMap.set(a, 0);
  for (const s of dayInfo ? dayInfo.side_menus : cfg.side_menus) sideMap.set(s, 0);
  for (const c of dayInfo ? dayInfo.custom_options : cfg.custom_options) customMap.set(c, 0);

  let totalUsed = 0;
  for (const o of orders) {
    totalUsed += o.quota_used || 0;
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
  const quotaVal = dayInfo ? dayInfo.global_quota : cfg.total_week_quota || cfg.global_quota;
  const remainingVal = dayInfo ? dayInfo.remaining : Math.max(0, quotaVal - totalUsed);

  return {
    is_open: dayInfo ? dayInfo.is_open : cfg.is_open,
    total: totalUsed,
    package_total,
    lauk_alacarte,
    order_count: orders.length,
    total_revenue,
    quota: quotaVal,
    remaining: remainingVal,
    custom_order_count,
    by_main_menu: toArr(mainMap),
    by_alacarte_menu: toArr(alaMap),
    by_side_menu: toArr(sideMap),
    by_custom_option: toArr(customMap),
  };
}
