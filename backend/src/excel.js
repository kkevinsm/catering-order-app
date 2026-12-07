import ExcelJS from 'exceljs';
import { getAllOrders, getSummary } from './db.js';

function formatItems(items) {
  if (!Array.isArray(items) || !items.length) return '-';
  return items.map((i) => `${i.qty}x ${i.name}`).join(', ');
}

export async function buildOrdersWorkbook(filterDate = '') {
  const [allOrders, summary] = await Promise.all([getAllOrders(), getSummary(filterDate)]);
  const orders = filterDate ? allOrders.filter((o) => o.order_date === filterDate) : allOrders;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'MBG Ordering System';
  wb.created = new Date();

  const sheet = wb.addWorksheet('Daftar Pesanan');
  sheet.columns = [
    { header: 'ID', key: 'id', width: 8 },
    { header: 'Waktu', key: 'timestamp', width: 22 },
    { header: 'Tanggal Menu', key: 'order_date_label', width: 20 },
    { header: 'Nama', key: 'name', width: 22 },
    { header: 'Lantai', key: 'floor', width: 12 },
    { header: 'Nomor HP', key: 'phone', width: 18 },
    { header: 'Menu Paket', key: 'main_menus', width: 38 },
    { header: 'Ala Carte', key: 'alacarte_menus', width: 28 },
    { header: 'Add-ons', key: 'side_menus', width: 28 },
    { header: 'Custom', key: 'custom_items', width: 26 },
    { header: 'Catatan', key: 'custom_note', width: 26 },
    { header: 'Metode Bayar', key: 'payment_method', width: 16 },
    { header: 'Status Bayar', key: 'payment_status', width: 14 },
    { header: 'Kuota', key: 'quota_used', width: 10 },
    { header: 'Total (Rp)', key: 'total_price', width: 15 },
  ];

  sheet.getRow(1).font = { bold: true };

  // Oldest first for chronological order list
  for (const o of [...orders].reverse()) {
    sheet.addRow({
      id: `#${String(o.id).padStart(3, '0')}`,
      timestamp: o.timestamp,
      order_date_label: o.order_date_label || o.order_date || '-',
      name: o.name,
      floor: o.floor || '-',
      phone: o.phone || '-',
      main_menus: formatItems(o.main_menus),
      alacarte_menus: formatItems(o.alacarte_menus),
      side_menus: formatItems(o.side_menus),
      custom_items: formatItems(o.custom_items),
      custom_note: o.custom_note || '-',
      payment_method: o.payment_method === 'qris' ? 'QRIS' : 'Langsung ke Seller',
      payment_status: o.payment_status === 'paid' ? (o.payment_proof ? 'PAID (Bukti QRIS)' : 'PAID (Manual Admin)') : 'UNPAID',
      quota_used: o.quota_used,
      total_price: o.total_price,
    });
  }

  const sumSheet = wb.addWorksheet('Ringkasan');
  sumSheet.columns = [
    { header: 'Metrik', key: 'metric', width: 32 },
    { header: 'Nilai', key: 'value', width: 22 },
  ];
  sumSheet.getRow(1).font = { bold: true };
  sumSheet.addRows([
    { metric: 'Total Pemesan', value: summary.order_count },
    { metric: 'Kuota Terpakai', value: summary.total },
    { metric: 'Total Kuota', value: summary.quota },
    { metric: 'Sisa Kuota', value: summary.remaining },
    { metric: 'Paket Terjual', value: summary.package_total },
    { metric: 'Lauk Ala Carte Terjual', value: summary.lauk_alacarte },
    { metric: 'Estimasi Total Tagihan (Rp)', value: summary.total_revenue },
  ]);

  return wb.xlsx.writeBuffer();
}
