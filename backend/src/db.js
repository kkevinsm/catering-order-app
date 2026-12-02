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

function defaultDateLabel() {
  const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const t = new Date();
  t.setDate(t.getDate() + 1);
  return `${days[t.getDay()]}, ${t.getDate()} ${months[t.getMonth()]} ${t.getFullYear()}`;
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
      qr_url: '',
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

  return {
    is_open: Boolean(row.is_open),
    global_quota: Number(row.global_quota) || 0,
    main_menus,
    alacarte_menus,
    quota_alacartes: getQuotaAlacartes(alacarte_menus),
    side_menus,
    custom_options,
    order_date_label: row.order_date_label || defaultDateLabel(),
    qr_url: row.qr_url || '',
    pin_hash: row.pin_hash,
    pin_salt: row.pin_salt,
    pin_version: Number(row.pin_version) || 1,
  };
}

export async function getPublicConfig() {
  const supabase = getSupabase();
  const [cfg, quotaRes] = await Promise.all([
    getRawConfig(),
    supabase.from('orders').select('quota_used'),
  ]);

  if (quotaRes.error) {
    throw new Error(`Gagal menghitung kuota terpakai: ${quotaRes.error.message}`);
  }

  const used = (quotaRes.data || []).reduce((sum, r) => sum + (Number(r.quota_used) || 0), 0);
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

export async function getSummary() {
  const [cfg, orders] = await Promise.all([getPublicConfig(), getAllOrders()]);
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
