/**
 * Server-side menu parsing, classification, quota, and price calculation.
 * Never trust client-submitted prices or quota counts.
 */

export function extractPrice(raw) {
  const str = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!str) return { body: '', priceNum: 0, priceLabel: '', signedLabel: '', compactTag: '' };

  const parseToken = (tok) => {
    const km = String(tok || '')
      .trim()
      .match(/^([+-])?\s*(?:rp\.?\s*)?(\d+(?:[.,]\d+)?)\s*(k|rb|ribu)?$/i);
    if (!km) return null;
    const sign = km[1] === '-' ? -1 : 1;
    const prefix = km[1] === '-' ? '-' : km[1] === '+' ? '+' : '';
    const rawNum = km[2];
    const numRaw = /^\d{1,3}(?:\.\d{3})+$/.test(rawNum)
      ? rawNum.replace(/\./g, '')
      : rawNum.replace(/,/g, '.');
    const val = parseFloat(numRaw);
    if (Number.isNaN(val)) return null;
    const absVal = km[3] ? Math.round(val * 1000) : Math.round(val);
    const priceNum = sign * absVal;
    const fmtAbs =
      absVal === 0
        ? 'Rp 0'
        : absVal >= 1000
          ? 'Rp ' + absVal.toLocaleString('id-ID')
          : String(tok).trim();
    let compact;
    if (absVal >= 1000 && absVal % 1000 === 0) compact = `(${prefix}${absVal / 1000}k)`;
    else if (absVal >= 1000 && absVal % 100 === 0) compact = `(${prefix}${(absVal / 1000).toFixed(1)}k)`;
    else compact = `(${prefix}${absVal})`;
    return {
      priceNum,
      priceLabel: sign < 0 ? '-' + fmtAbs : fmtAbs,
      signedLabel: sign < 0 ? '-' + fmtAbs : '+' + fmtAbs,
      compactTag: compact,
    };
  };

  const pm = str.match(/\(([^()]+)\)\s*$/);
  if (pm) {
    const res = parseToken(pm[1]);
    if (res) return { body: str.slice(0, pm.index).trim(), ...res };
  }

  const bm = str.match(
    /(?:^|\s)((?:[+-]\s*)?(?:rp\.?\s*\d+(?:[.,]\d+)?(?:\s*(?:k|rb|ribu))?|\d+(?:[.,]\d+)?\s*(?:k|rb|ribu)|[+-]\s*\d{3,}|\d{4,}))\s*$/i
  );
  if (bm) {
    const body = str.slice(0, bm.index).trim();
    if (body) {
      const res = parseToken(bm[1]);
      if (res) return { body, ...res };
    }
  }

  const dashIdx = str.indexOf(' - ');
  if (dashIdx > 0) {
    const head = str.slice(0, dashIdx).trim();
    const tail = str.slice(dashIdx + 3).trim();
    const headPm = head.match(/\(([^()]+)\)\s*$/);
    if (headPm) {
      const res = parseToken(headPm[1]);
      if (res) {
        const cleanHead = head.slice(0, headPm.index).trim();
        const body = cleanHead ? `${cleanHead} - ${tail}` : tail;
        return { body, ...res };
      }
    }
  }

  return { body: str, priceNum: 0, priceLabel: '', signedLabel: '', compactTag: '' };
}

export function classifyAlacarteTitle(title) {
  if (/^nasi\b/i.test(title)) return 'Nasi';
  if (/^(sayur|tumis|capcay|sop|sup|bening|oseng|cah|urap|pecel|lalap|lalapan)\b/i.test(title)) return 'Sayur';
  return 'Lauk';
}

export function getQuotaAlacartes(alacarteMenus = []) {
  return (alacarteMenus || []).filter((raw) => {
    const { body } = extractPrice(raw);
    return classifyAlacarteTitle(body || raw) === 'Lauk';
  });
}

export function sanitizeItemList(list, allowedList = null) {
  if (!Array.isArray(list)) return [];
  const merged = new Map();
  for (const item of list) {
    if (!item || typeof item.name !== 'string') continue;
    const name = item.name.trim();
    const qty = Math.floor(Number(item.qty) || 0);
    if (!name || qty <= 0 || qty > 100) continue;
    if (allowedList && !allowedList.includes(name)) continue;
    merged.set(name, (merged.get(name) || 0) + qty);
  }
  return Array.from(merged.entries()).map(([name, qty]) => ({ name, qty }));
}

export function computeOrderMetrics({ main_menus, alacarte_menus, side_menus, custom_items, quotaAlacartes }) {
  const quotaSet = new Set(quotaAlacartes || []);
  const mainCount = main_menus.reduce((s, x) => s + x.qty, 0);
  const alaQuotaCount = alacarte_menus.reduce((s, x) => s + (quotaSet.has(x.name) ? x.qty : 0), 0);
  const quota_used = mainCount + alaQuotaCount;

  // Enforce custom_items only when main_menus > 0, and clamp each custom qty <= mainCount
  const validCustoms =
    mainCount > 0
      ? custom_items
          .map((c) => ({ name: c.name, qty: Math.min(c.qty, mainCount) }))
          .filter((c) => c.qty > 0)
      : [];

  let total = 0;
  for (const it of main_menus) total += it.qty * extractPrice(it.name).priceNum;
  for (const it of alacarte_menus) total += it.qty * extractPrice(it.name).priceNum;
  for (const it of side_menus) total += it.qty * extractPrice(it.name).priceNum;
  for (const it of validCustoms) total += it.qty * extractPrice(it.name).priceNum;

  return {
    quota_used,
    total_price: Math.max(0, total),
    custom_items: validCustoms,
  };
}
