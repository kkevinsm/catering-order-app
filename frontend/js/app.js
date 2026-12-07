document.addEventListener('dblclick', (e) => { e.preventDefault(); }, { passive: false });
document.addEventListener('gesturestart', (e) => { e.preventDefault(); }, { passive: false });

function app() {
  const API_BASE = (window.MBG_CONFIG && window.MBG_CONFIG.API_BASE) || '';
  let rowId = 0;

  const toRows = (list) => (list || []).map((v) => ({ id: ++rowId, value: v }));
  const emptySummary = () => ({
    total: 0,
    package_total: 0,
    lauk_alacarte: 0,
    order_count: 0,
    total_revenue: 0,
    quota: 0,
    remaining: 0,
    custom_order_count: 0,
    by_main_menu: [],
    by_alacarte_menu: [],
    by_side_menu: [],
    by_custom_option: [],
  });
  const freshDayCart = () => ({
    main_qtys: {},
    alacarte_qtys: {},
    side_qtys: {},
    custom_qtys: {},
  });
  const freshForm = () => ({
    name: '',
    floor: '',
    phone: '',
    cartByDate: {},
    custom_note: '',
    payment_method: 'qris',
    payment_proof: '',
  });

  return {
    view: 'order',
    activeTab: 'all',
    checkoutOpen: false,
    dynamicQrDataUrl: '',
    proofModalOrder: null,
    togglingPaymentId: null,
    loading: true,
    selectedDate: '',
    config: {
      is_open: false,
      global_quota: 0,
      main_menus: [],
      alacarte_menus: [],
      quota_alacartes: [],
      side_menus: [],
      custom_options: [],
      day_configs: {},
      days: [],
      qr_url: '',
      used: 0,
      remaining: 0,
    },
    form: freshForm(),
    submitting: false,
    toast: { show: false, msg: '', type: 'success', timer: null },

    // admin state (session is stored in HttpOnly cookie, never in JS/sessionStorage)
    pinInput: '',
    authed: false,
    loggingIn: false,
    loginError: '',
    shake: false,
    showAdvanced: false,
    adminSelectedDate: '',
    adminOrderDateFilter: '',
    adminDrafts: {},
    admin: {
      is_open: false,
      global_quota: 0,
      main_menus: [],
      alacarte_menus: [],
      side_menus: [],
      custom_options: [],
      qr_url: '',
      new_pin: '',
    },
    orders: [],
    summary: emptySummary(),
    saving: false,
    togglingOpen: false,
    exporting: false,
    refreshing: false,
    quotaSyncStatus: '',
    quotaTimer: null,
    sseSource: null,
    orderPollTimer: null,
    adminPollTimer: null,
    confirmReset: false,
    editModal: false,
    editSaving: false,
    editOrder: null,
    deleteTarget: null,
    deletingOrder: false,

    get activeDay() {
      const days = this.config.days || [];
      if (!days.length) return null;
      const found = days.find((d) => d.date === this.selectedDate && !d.isWeekend);
      return found || days.find((d) => !d.isWeekend) || days[0];
    },
    get activeDayMenus() {
      return this.activeDay || this.config;
    },
    isDayLocked(d) {
      return !d || d.isWeekend || d.is_expired || d.cutoff_reason === 'today' || d.cutoff_reason === 'past';
    },
    get adminActiveDay() {
      const days = this.config.days || [];
      if (!days.length) return null;
      const found = days.find((d) => d.date === this.adminSelectedDate && !this.isDayLocked(d));
      return found || days.find((d) => !this.isDayLocked(d)) || days.find((d) => !d.isWeekend) || days[0];
    },
    get adminDayQuotaPct() {
      const d = this.adminActiveDay;
      if (!d) return 0;
      const quota = Math.max(0, Number(this.admin.global_quota ?? d.global_quota) || 0);
      const used = Math.max(0, Number(d.used) || 0);
      if (quota <= 0) return used > 0 ? 100 : 0;
      return Math.min(100, Math.round((used / quota) * 100));
    },
    get adminDayRemaining() {
      const d = this.adminActiveDay;
      if (!d) return 0;
      const quota = Math.max(0, Number(this.admin.global_quota ?? d.global_quota) || 0);
      const used = Math.max(0, Number(d.used) || 0);
      return Math.max(0, quota - used);
    },
    get filteredOrders() {
      if (!this.adminOrderDateFilter) return this.orders || [];
      return (this.orders || []).filter((o) => o.order_date === this.adminOrderDateFilter);
    },

    get isRealtimeActive() {
      return Boolean(this.config && this.config.is_open && (this.config.remaining || 0) > 0);
    },

    get quotaPct() {
      return this.summary.quota > 0 ? Math.min(100, Math.round((this.summary.total / this.summary.quota) * 100)) : 100;
    },
    get orderQuotaPct() {
      const d = this.activeDayMenus;
      const total = d.global_quota || 0;
      if (total <= 0) return 0;
      return Math.min(100, Math.max(0, Math.round(((d.remaining || 0) / total) * 100)));
    },
    get weekDays() {
      return (this.config.days || []).filter((d) => !d.isWeekend);
    },
    get weekRangeLabel() {
      const wd = this.weekDays;
      if (!wd.length) return this.orderDateLabel();
      const first = wd[0];
      const last = wd[wd.length - 1];
      const year = (last.date || '').slice(0, 4);
      return `${first.dayName}, ${first.dayNum} ${first.monthShort} – ${last.dayName}, ${last.dayNum} ${last.monthShort} ${year}`.trim();
    },
    get hasAnyMainInWeek() {
      return this.weekDays.some((d) => d.main_menus && d.main_menus.length);
    },
    get hasAnyAlacarteInWeek() {
      return this.weekDays.some((d) => d.alacarte_menus && d.alacarte_menus.length);
    },
    get hasAnySideInWeek() {
      return this.weekDays.some((d) => d.side_menus && d.side_menus.length);
    },
    get totalAllMainQty() {
      return this.weekDays.reduce((sum, d) => {
        const c = this.form.cartByDate[d.date];
        if (!c) return sum;
        return sum + (d.main_menus || []).reduce((s, m) => s + (c.main_qtys[m] || 0), 0);
      }, 0);
    },
    get totalAllAlacarteQty() {
      return this.weekDays.reduce((sum, d) => {
        const c = this.form.cartByDate[d.date];
        if (!c) return sum;
        return sum + (d.alacarte_menus || []).reduce((s, a) => s + (c.alacarte_qtys[a] || 0), 0);
      }, 0);
    },
    get totalAllSideQty() {
      return this.weekDays.reduce((sum, d) => {
        const c = this.form.cartByDate[d.date];
        if (!c) return sum;
        return sum + (d.side_menus || []).reduce((s, m) => s + (c.side_qtys[m] || 0), 0);
      }, 0);
    },
    dayQuotaSelected(date) {
      const d = (this.config.days || []).find((x) => x.date === date);
      const c = this.form.cartByDate[date];
      if (!d || !c) return 0;
      const mainQty = (d.main_menus || []).reduce((sum, m) => sum + (c.main_qtys[m] || 0), 0);
      const alaQuota = (d.alacarte_menus || []).reduce(
        (sum, a) => sum + (this.isQuotaAlacarte(a, d) ? c.alacarte_qtys[a] || 0 : 0),
        0
      );
      return mainQty + alaQuota;
    },
    dayCart(date = this.selectedDate) {
      if (!date) return freshDayCart();
      if (!this.form.cartByDate[date]) {
        this.form.cartByDate[date] = freshDayCart();
      }
      return this.form.cartByDate[date];
    },
    get totalMainQty() {
      const c = this.dayCart();
      return (this.activeDayMenus.main_menus || []).reduce((sum, m) => sum + (c.main_qtys[m] || 0), 0);
    },
    get totalAlacarteQty() {
      const c = this.dayCart();
      return (this.activeDayMenus.alacarte_menus || []).reduce((sum, a) => sum + (c.alacarte_qtys[a] || 0), 0);
    },
    get totalSideQty() {
      const c = this.dayCart();
      return (this.activeDayMenus.side_menus || []).reduce((sum, s) => sum + (c.side_qtys[s] || 0), 0);
    },
    get totalQuotaAlacarteQty() {
      const c = this.dayCart();
      return (this.activeDayMenus.alacarte_menus || []).reduce(
        (sum, a) => sum + (this.isQuotaAlacarte(a) ? c.alacarte_qtys[a] || 0 : 0),
        0
      );
    },
    get totalQuotaSelected() {
      return this.totalMainQty + this.totalQuotaAlacarteQty;
    },
    daySelectedCount(date) {
      const c = this.form.cartByDate[date];
      if (!c) return 0;
      const sumObj = (obj) => Object.values(obj || {}).reduce((s, q) => s + (q > 0 ? q : 0), 0);
      return sumObj(c.main_qtys) + sumObj(c.alacarte_qtys) + sumObj(c.side_qtys);
    },
    get selectedDaysList() {
      const days = this.config.days || [];
      const list = [];
      for (const d of days) {
        if (d.isWeekend) continue;
        const c = this.form.cartByDate[d.date];
        if (!c) continue;
        const main_menus = (d.main_menus || []).map((name) => ({ name, qty: c.main_qtys[name] || 0 })).filter((x) => x.qty > 0);
        const alacarte_menus = (d.alacarte_menus || []).map((name) => ({ name, qty: c.alacarte_qtys[name] || 0 })).filter((x) => x.qty > 0);
        const side_menus = (d.side_menus || []).map((name) => ({ name, qty: c.side_qtys[name] || 0 })).filter((x) => x.qty > 0);
        const itemCount =
          main_menus.reduce((s, x) => s + x.qty, 0) +
          alacarte_menus.reduce((s, x) => s + x.qty, 0) +
          side_menus.reduce((s, x) => s + x.qty, 0);
        if (itemCount <= 0) continue;
        const mainCount = main_menus.reduce((s, x) => s + x.qty, 0);
        const custom_items = mainCount > 0
          ? (d.custom_options || []).map((name) => ({ name, qty: Math.min(mainCount, c.custom_qtys[name] || 0) })).filter((x) => x.qty > 0)
          : [];
        const quotaSet = new Set(d.quota_alacartes || []);
        const quota_used = mainCount + alacarte_menus.reduce((s, x) => s + (quotaSet.has(x.name) ? x.qty : 0), 0);
        const total_price = this.calcMenusTotal(c.main_qtys, c.alacarte_qtys, c.side_qtys, c.custom_qtys, mainCount);
        list.push({
          date: d.date,
          label: d.label,
          dayShort: d.dayShort,
          dayNum: d.dayNum,
          monthShort: d.monthShort,
          main_menus,
          alacarte_menus,
          side_menus,
          custom_items,
          custom_options: d.custom_options || [],
          mainCount,
          itemCount,
          quota_used,
          remaining: d.remaining,
          total_price,
        });
      }
      return list;
    },
    get selectedDaysCount() {
      return this.selectedDaysList.length;
    },
    get hasAnyMainOrAlacarte() {
      return this.totalSelectedCount > 0;
    },
    get totalSelectedCount() {
      return this.selectedDaysList.reduce((s, d) => s + d.itemCount, 0);
    },
    get hasAnyQuotaExceeded() {
      return this.selectedDaysList.some((d) => d.quota_used > d.remaining);
    },
    get editTotalMainQty() {
      if (!this.editOrder) return 0;
      return Object.values(this.editOrder.main_qtys || {}).reduce((s, q) => s + (q || 0), 0);
    },
    get editTotalQuotaSelected() {
      if (!this.editOrder) return 0;
      const alaQuota = Object.entries(this.editOrder.alacarte_qtys || {}).reduce(
        (s, [k, q]) => s + (q > 0 && this.isQuotaAlacarte(k) ? q : 0),
        0
      );
      return this.editTotalMainQty + alaQuota;
    },
    get editEstimatedTotal() {
      if (!this.editOrder) return 0;
      return this.calcMenusTotal(
        this.editOrder.main_qtys,
        this.editOrder.alacarte_qtys,
        this.editOrder.side_qtys,
        this.editOrder.custom_qtys,
        this.editTotalMainQty
      );
    },
    calcMenusTotal(mainQtys, alaQtys, sideQtys, customQtys, mainCount) {
      let total = 0;
      const addMap = (qtys) => {
        Object.entries(qtys || {}).forEach(([name, q]) => {
          if (q > 0) total += q * this.menuParts(name).priceNum;
        });
      };
      addMap(mainQtys);
      addMap(alaQtys);
      addMap(sideQtys);
      if (mainCount > 0) addMap(customQtys);
      return Math.max(0, total);
    },
    get estimatedTotal() {
      return this.selectedDaysList.reduce((s, d) => s + d.total_price, 0);
    },

    isQuotaAlacarte(a, dayObj = null) {
      const list = dayObj ? dayObj.quota_alacartes : this.activeDayMenus.quota_alacartes;
      return (list || []).includes(a);
    },

    extractPrice(raw) {
      const str = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!str) return { body: '', priceNum: 0, priceLabel: '', signedLabel: '', compactTag: '' };

      const parseToken = (tok) => {
        const km = String(tok || '').trim().match(/^([+-])?\s*(?:rp\.?\s*)?(\d+(?:[.,]\d+)?)\s*(k|rb|ribu)?$/i);
        if (!km) return null;
        const sign = km[1] === '-' ? -1 : 1;
        const prefix = km[1] === '-' ? '-' : km[1] === '+' ? '+' : '';
        const rawNum = km[2];
        const numRaw = /^\d{1,3}(?:\.\d{3})+$/.test(rawNum) ? rawNum.replace(/\./g, '') : rawNum.replace(/,/g, '.');
        const val = parseFloat(numRaw);
        if (Number.isNaN(val)) return null;
        const absVal = km[3] ? Math.round(val * 1000) : Math.round(val);
        const priceNum = sign * absVal;
        const fmtAbs = absVal === 0 ? 'Rp 0' : absVal >= 1000 ? 'Rp ' + absVal.toLocaleString('id-ID') : String(tok).trim();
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
        if (res) return Object.assign({ body: str.slice(0, pm.index).trim() }, res);
      }

      const bm = str.match(
        /(?:^|\s)((?:[+-]\s*)?(?:rp\.?\s*\d+(?:[.,]\d+)?(?:\s*(?:k|rb|ribu))?|\d+(?:[.,]\d+)?\s*(?:k|rb|ribu)|[+-]\s*\d{3,}|\d{4,}))\s*$/i
      );
      if (bm) {
        const body = str.slice(0, bm.index).trim();
        if (body) {
          const res = parseToken(bm[1]);
          if (res) return Object.assign({ body }, res);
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
            return Object.assign({ body }, res);
          }
        }
      }

      return { body: str, priceNum: 0, priceLabel: '', signedLabel: '', compactTag: '' };
    },

    menuParts(raw) {
      const { body, priceLabel, signedLabel, priceNum } = this.extractPrice(raw);
      let title = body;
      let desc = '';
      const dashIdx = body.indexOf(' - ');
      if (dashIdx > 0) {
        title = body.slice(0, dashIdx).trim();
        desc = body.slice(dashIdx + 3).trim();
      } else if (body.includes('+')) {
        const nonLaukRe =
          /^(nasi|sayur|tumis|capcay|sop|sup|bening|oseng|cah|urap|pecel|krupuk|kerupuk|emping|peyek|sambal|sambel|kuah|lalap|lalapan)\b/i;
        const lauk = body
          .split('+')
          .map((p) => p.trim())
          .find((p) => p && !nonLaukRe.test(p));
        if (lauk) {
          title = 'Paket ' + lauk;
          desc = body;
        }
      }
      return { title, desc, priceLabel, signedLabel, priceNum };
    },

    classifyAlacarteTitle(title) {
      if (/^nasi\b/i.test(title)) return 'Nasi';
      if (/^(sayur|tumis|capcay|sop|sup|bening|oseng|cah|urap|pecel|lalap|lalapan)\b/i.test(title)) return 'Sayur';
      return 'Lauk';
    },

    defaultAlacartePrice(title) {
      const cat = this.classifyAlacarteTitle(title);
      if (cat === 'Nasi') return 5000;
      if (cat === 'Sayur') return 3000;
      return 8000;
    },

    formatMenuWithPrice(title, price) {
      const clean = String(title || '').replace(/\s+/g, ' ').trim();
      if (!clean) return '';
      const p = Math.max(0, parseInt(price, 10) || 0);
      let tag;
      if (p >= 1000 && p % 1000 === 0) tag = `(${p / 1000}k)`;
      else if (p >= 1000 && p % 100 === 0) tag = `(${(p / 1000).toFixed(1)}k)`;
      else tag = `(${p})`;
      return `${clean} ${tag}`;
    },

    toAlacarteRows(list) {
      return (list || [])
        .map((raw) => {
          const ex = this.extractPrice(raw);
          const title = ex.body || String(raw || '').trim();
          return {
            id: ++rowId,
            title,
            price: ex.priceLabel ? Math.max(0, ex.priceNum) : this.defaultAlacartePrice(title),
            category: this.classifyAlacarteTitle(title),
          };
        })
        .filter((r) => r.title);
    },

    syncAdminAlacarte(resetToDefault = false) {
      const existingPriceByKey = new Map();
      if (!resetToDefault) {
        (this.admin.alacarte_menus || []).forEach((r) => {
          if (r && r.title) existingPriceByKey.set(r.title.toLowerCase(), Math.max(0, parseInt(r.price, 10) || 0));
        });
      }

      const nasiList = [];
      const laukList = [];
      const sayurList = [];
      const seen = new Set();
      const skipRe = /^(krupuk|kerupuk|emping|peyek|sambal|sambel)\b/i;

      (this.admin.main_menus || []).forEach((row) => {
        let { body } = this.extractPrice(row.items || row.value || '');
        const dashIdx = body.indexOf(' - ');
        if (dashIdx > 0) body = body.slice(dashIdx + 3).trim();
        if (!body.includes('+')) return;
        body.split('+').forEach((rawPart) => {
          const ex = this.extractPrice(rawPart);
          const cleanTitle = this.extractPrice(this.toTitleCaseMenu(ex.body)).body;
          if (!cleanTitle || skipRe.test(cleanTitle)) return;
          const key = cleanTitle.toLowerCase();
          if (seen.has(key)) return;
          seen.add(key);

          const category = this.classifyAlacarteTitle(cleanTitle);
          const fallbackPrice =
            !resetToDefault && ex.priceLabel ? Math.max(0, ex.priceNum) : this.defaultAlacartePrice(cleanTitle);
          const price = existingPriceByKey.has(key) ? existingPriceByKey.get(key) : fallbackPrice;
          const entry = { id: ++rowId, title: cleanTitle, price, category };
          if (category === 'Nasi') nasiList.push(entry);
          else if (category === 'Sayur') sayurList.push(entry);
          else laukList.push(entry);
        });
      });
      this.admin.alacarte_menus = [...nasiList, ...laukList, ...sayurList];
    },

    customPriceHint(co) {
      const p = this.menuParts(co);
      if (p.priceNum < 0) {
        const sampleBase = (this.config.main_menus || []).map((m) => this.menuParts(m).priceNum).find((v) => v > 0) || 0;
        if (sampleBase > 0 && sampleBase + p.priceNum > 0) {
          return `Jadi ${this.formatIDR(sampleBase + p.priceNum)} / paket (${p.signedLabel})`;
        }
        return `${p.signedLabel} / paket`;
      }
      if (p.priceNum > 0) return `${p.signedLabel} / paket`;
      return 'Harga tetap';
    },

    toTitleCaseMenu(s) {
      const { body, compactTag } = this.extractPrice(s);
      if (!body) return '';
      const suffix = compactTag ? ' ' + compactTag : '';
      const unitRe = /^\d+\s*(k|rb|ribu|pcs|gr|gram|ml|l|bks|porsi)$/i;
      const titled = body
        .split(' ')
        .map((w) => {
          if (!w || ['-', '+', '/', '&'].includes(w)) return w;
          if (unitRe.test(w)) return w.toLowerCase();
          return w.replace(/(^|[\/(\-])([a-zA-ZÀ-ÿ])/g, (_, sep, ch) => sep + ch.toUpperCase());
        })
        .join(' ');
      return (titled + suffix).trim();
    },

    toTitleCaseName(s) {
      return String(s || '')
        .replace(/\s+/g, ' ')
        .trim()
        .split(' ')
        .map((w) => {
          if (!w) return w;
          return w.replace(/(^|[\/(\-.])([a-zA-ZÀ-ÿ])/g, (_, sep, ch) => sep + ch.toUpperCase());
        })
        .join(' ');
    },

    formatFloorInput(s) {
      const clean = String(s || '').replace(/\s+/g, ' ').trim();
      if (!clean) return '';
      if (/^\d+[a-zA-Z]?$/.test(clean)) return 'Lt ' + clean.toUpperCase();
      const m = clean.match(/^(?:lt\.?|lantai)\s*(.+)$/i);
      if (m) return 'Lt ' + this.toTitleCaseName(m[1]);
      return this.toTitleCaseName(clean);
    },

    buyerWAGLabel(o) {
      if (!o) return '';
      return o.floor ? `${o.name} ${o.floor}` : o.name;
    },

    waLink(phone) {
      let d = String(phone || '').replace(/\D/g, '');
      if (!d) return '#';
      if (d.startsWith('0')) d = '62' + d.slice(1);
      return 'https://wa.me/' + d;
    },

    shortName(s) {
      return this.menuParts(s).title || s;
    },

    formatIDR(n) {
      return 'Rp ' + Number(n || 0).toLocaleString('id-ID');
    },

    selectDate(d) {
      if (!d || d.isWeekend) return;
      this.selectedDate = d.date;
      if (this.activeTab === 'alacarte' && !(d.alacarte_menus && d.alacarte_menus.length)) this.activeTab = 'all';
      if (this.activeTab === 'side' && !(d.side_menus && d.side_menus.length)) this.activeTab = 'all';
    },
    clearDayCart(date) {
      if (this.form.cartByDate[date]) {
        delete this.form.cartByDate[date];
      }
      if (!this.hasAnyMainOrAlacarte) this.checkoutOpen = false;
      else if (this.checkoutOpen) this.refreshDynamicQr();
    },
    clampCustomQtys(date = this.selectedDate) {
      const c = this.form.cartByDate[date];
      if (!c) return;
      const dayObj = (this.config.days || []).find((d) => d.date === date) || this.activeDayMenus;
      const max = (dayObj.main_menus || []).reduce((sum, m) => sum + (c.main_qtys[m] || 0), 0);
      Object.keys(c.custom_qtys || {}).forEach((k) => {
        if (c.custom_qtys[k] > max) c.custom_qtys[k] = max;
      });
    },

    getMainQty(m, date = this.selectedDate) {
      return (this.form.cartByDate[date]?.main_qtys?.[m]) || 0;
    },
    incMain(m, date = this.selectedDate) {
      const d = (this.config.days || []).find((x) => x.date === date) || this.activeDayMenus;
      if (d.can_order === false) return;
      const c = this.dayCart(date);
      const mainQty = (d.main_menus || []).reduce((s, x) => s + (c.main_qtys[x] || 0), 0);
      const alaQuota = (d.alacarte_menus || []).reduce(
        (s, x) => s + (this.isQuotaAlacarte(x, d) ? c.alacarte_qtys[x] || 0 : 0),
        0
      );
      if (mainQty + alaQuota >= d.remaining) return;
      c.main_qtys[m] = (c.main_qtys[m] || 0) + 1;
    },
    decMain(m, date = this.selectedDate) {
      const c = this.dayCart(date);
      const cur = c.main_qtys[m] || 0;
      if (cur > 0) {
        c.main_qtys[m] = cur - 1;
        this.clampCustomQtys(date);
      }
    },

    getAlacarteQty(a, date = this.selectedDate) {
      return (this.form.cartByDate[date]?.alacarte_qtys?.[a]) || 0;
    },
    incAlacarte(a, date = this.selectedDate) {
      const d = (this.config.days || []).find((x) => x.date === date) || this.activeDayMenus;
      if (d.can_order === false) return;
      const c = this.dayCart(date);
      if (this.isQuotaAlacarte(a, d)) {
        const mainQty = (d.main_menus || []).reduce((s, x) => s + (c.main_qtys[x] || 0), 0);
        const alaQuota = (d.alacarte_menus || []).reduce(
          (s, x) => s + (this.isQuotaAlacarte(x, d) ? c.alacarte_qtys[x] || 0 : 0),
          0
        );
        if (mainQty + alaQuota >= d.remaining) return;
      }
      c.alacarte_qtys[a] = (c.alacarte_qtys[a] || 0) + 1;
    },
    decAlacarte(a, date = this.selectedDate) {
      const c = this.dayCart(date);
      const cur = c.alacarte_qtys[a] || 0;
      if (cur > 0) c.alacarte_qtys[a] = cur - 1;
    },

    getSideQty(s, date = this.selectedDate) {
      return (this.form.cartByDate[date]?.side_qtys?.[s]) || 0;
    },
    incSide(s, date = this.selectedDate) {
      const d = (this.config.days || []).find((x) => x.date === date) || this.activeDayMenus;
      if (d.can_order === false) return;
      const c = this.dayCart(date);
      c.side_qtys[s] = (c.side_qtys[s] || 0) + 1;
    },
    decSide(s, date = this.selectedDate) {
      const c = this.dayCart(date);
      const cur = c.side_qtys[s] || 0;
      if (cur > 0) c.side_qtys[s] = cur - 1;
    },

    getCustomQty(co, date = this.selectedDate) {
      return (this.form.cartByDate[date]?.custom_qtys?.[co]) || 0;
    },
    tapCustom(co, date = this.selectedDate) {
      const d = (this.config.days || []).find((x) => x.date === date) || this.activeDayMenus;
      const c = this.dayCart(date);
      const mainQty = (d.main_menus || []).reduce((s, x) => s + (c.main_qtys[x] || 0), 0);
      if (mainQty <= 0) {
        return this.notify('Pilih Menu Paket terlebih dahulu untuk custom paket', 'error');
      }
      if (mainQty === 1) {
        c.custom_qtys[co] = (c.custom_qtys[co] || 0) > 0 ? 0 : 1;
      } else {
        this.incCustom(co, date);
      }
      if (this.checkoutOpen) this.refreshDynamicQr();
    },
    incCustom(co, date = this.selectedDate) {
      const d = (this.config.days || []).find((x) => x.date === date) || this.activeDayMenus;
      const c = this.dayCart(date);
      const mainQty = (d.main_menus || []).reduce((s, x) => s + (c.main_qtys[x] || 0), 0);
      if (mainQty <= 0) {
        return this.notify('Pilih Menu Paket terlebih dahulu untuk custom paket', 'error');
      }
      const cur = c.custom_qtys[co] || 0;
      if (cur < mainQty) c.custom_qtys[co] = cur + 1;
      if (this.checkoutOpen) this.refreshDynamicQr();
    },
    decCustom(co, date = this.selectedDate) {
      const c = this.dayCart(date);
      const cur = c.custom_qtys[co] || 0;
      if (cur > 0) c.custom_qtys[co] = cur - 1;
      if (this.checkoutOpen) this.refreshDynamicQr();
    },

    dayPreviewText(d) {
      const parts = [];
      (d.main_menus || []).forEach((m) => parts.push(`${m.qty}x ${this.shortName(m.name)}`));
      (d.alacarte_menus || []).forEach((a) => parts.push(`${a.qty}x ${this.shortName(a.name)}`));
      (d.side_menus || []).forEach((s) => parts.push(`+${s.qty}x ${this.shortName(s.name)}`));
      if (d.custom_items && d.custom_items.length) {
        const custs = d.custom_items.map((ci) => (ci.qty > 1 ? `${ci.qty}x ${this.shortName(ci.name)}` : this.shortName(ci.name)));
        parts.push(`[Custom: ${custs.join(', ')}]`);
      }
      return parts.join(' • ');
    },

    formatItemList(items) {
      if (!Array.isArray(items) || !items.length) return '';
      return items.map((it) => `${it.qty}x ${this.shortName(it.name)}`).join(', ');
    },
    hasCustom(o) {
      return (
        (o.custom_items && o.custom_items.length > 0) ||
        (o.custom_options && o.custom_options.length > 0) ||
        (o.custom_note && o.custom_note.trim() !== '')
      );
    },
    formatCustomOrder(o) {
      let arr = [];
      if (Array.isArray(o.custom_items) && o.custom_items.length) {
        arr = o.custom_items.map((ci) => (ci.qty > 1 ? `${ci.qty}x ${this.shortName(ci.name)}` : this.shortName(ci.name)));
      } else if (Array.isArray(o.custom_options)) {
        arr = [...o.custom_options];
      }
      if (o.custom_note && o.custom_note.trim()) arr.push(o.custom_note.trim());
      return arr.join(', ');
    },

    async init() {
      if (this._inited) return;
      this._inited = true;
      this.view = location.hash === '#admin' ? 'admin' : 'order';
      window.addEventListener('hashchange', () => {
        this.view = location.hash === '#admin' ? 'admin' : 'order';
        this.onViewChange();
      });
      window.addEventListener('keydown', (e) => this.onKey(e));
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && this.isRealtimeActive) {
          this.loadConfig();
          if (this.view === 'admin' && this.authed) this.refreshAdmin(false, false);
        }
      });

      await this.loadConfig();
      try {
        const auth = await this.api('/api/auth/me');
        this.authed = Boolean(auth && auth.authenticated);
      } catch {
        this.authed = false;
      }

      this.loading = false;
      if (this.view === 'admin' && this.authed) {
        await this.refreshAdmin();
      }
      this.syncRealtime();
    },

    syncRealtime() {
      this.connectSSE();
      if (this.isRealtimeActive) {
        if (!this.orderPollTimer) {
          this.orderPollTimer = setInterval(() => {
            if (this.view === 'order' && !document.hidden && this.isRealtimeActive) this.loadConfig();
          }, 4000);
        }
        if (!this.adminPollTimer) {
          this.adminPollTimer = setInterval(() => {
            if (this.view === 'admin' && this.authed && !document.hidden && this.isRealtimeActive) {
              this.refreshAdmin(false, false);
            }
          }, 6000);
        }
      } else {
        if (this.orderPollTimer) {
          clearInterval(this.orderPollTimer);
          this.orderPollTimer = null;
        }
        if (this.adminPollTimer) {
          clearInterval(this.adminPollTimer);
          this.adminPollTimer = null;
        }
      }
    },

    disconnectSSE() {
      if (this.sseSource) {
        try {
          this.sseSource.close();
        } catch {
          // ignore
        }
        this.sseSource = null;
      }
    },

    connectSSE() {
      if (typeof EventSource === 'undefined') return;
      if (this.sseSource && this.sseSource.readyState !== 2) return;
      try {
        this.disconnectSSE();
        const es = new EventSource(`${API_BASE}/api/events`, { withCredentials: true });
        this.sseSource = es;
        es.addEventListener('state', (ev) => {
          try {
            const c = JSON.parse(ev.data);
            this.applyConfigState(c);
            if (this.view === 'admin' && this.authed && !this.refreshing) {
              this.refreshAdmin(false, false);
            }
          } catch {
            // ignore
          }
        });
      } catch {
        // ignore
      }
    },

    applyConfigState(c) {
      if (!c || typeof c !== 'object') return;
      c.alacarte_menus = c.alacarte_menus || [];
      c.quota_alacartes = c.quota_alacartes || [];
      c.custom_options = c.custom_options || [];
      c.days = c.days || [];
      c.day_configs = c.day_configs || {};
      this.config = c;

      const weekdays = c.days.filter((d) => !d.isWeekend);
      const editableWeekdays = weekdays.filter((d) => !this.isDayLocked(d));
      if (weekdays.length) {
        if (!this.selectedDate || !weekdays.some((d) => d.date === this.selectedDate)) {
          const firstOpen = weekdays.find((d) => d.is_open && d.remaining > 0) || editableWeekdays[0] || weekdays[0];
          this.selectedDate = firstOpen.date;
        }
        if (!this.adminSelectedDate || !editableWeekdays.some((d) => d.date === this.adminSelectedDate)) {
          this.adminSelectedDate = (editableWeekdays[0] || weekdays[0]).date;
        }
      }

      const dayMap = new Map(weekdays.map((d) => [d.date, d]));
      Object.keys(this.form.cartByDate || {}).forEach((dateKey) => {
        const d = dayMap.get(dateKey);
        if (!d || d.can_order === false) {
          delete this.form.cartByDate[dateKey];
          return;
        }
        const cart = this.form.cartByDate[dateKey];
        Object.keys(cart.main_qtys || {}).forEach((k) => {
          if (!d.main_menus.includes(k)) delete cart.main_qtys[k];
        });
        Object.keys(cart.alacarte_qtys || {}).forEach((k) => {
          if (!d.alacarte_menus.includes(k)) delete cart.alacarte_qtys[k];
        });
        Object.keys(cart.side_qtys || {}).forEach((k) => {
          if (!d.side_menus.includes(k)) delete cart.side_qtys[k];
        });
        Object.keys(cart.custom_qtys || {}).forEach((k) => {
          if (!d.custom_options.includes(k)) delete cart.custom_qtys[k];
        });
        this.clampCustomQtys(dateKey);
      });

      const activeM = this.activeDayMenus;
      if (this.activeTab === 'alacarte' && !(activeM.alacarte_menus && activeM.alacarte_menus.length)) this.activeTab = 'all';
      if (this.activeTab === 'side' && !(activeM.side_menus && activeM.side_menus.length)) this.activeTab = 'all';
      if (!this.hasAnyMainOrAlacarte) this.checkoutOpen = false;
      this.syncRealtime();
    },

    go(v) {
      this.checkoutOpen = false;
      location.hash = v === 'admin' ? 'admin' : '';
      this.view = v;
      this.onViewChange();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    onViewChange() {
      if (this.view === 'admin' && this.authed) this.refreshAdmin();
      else if (this.view === 'order') this.loadConfig();
    },

    async api(path, opts = {}) {
      const headers = Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' }, opts.headers || {});
      const res = await fetch(
        `${API_BASE}${path}`,
        Object.assign({ cache: 'no-store', credentials: 'include' }, opts, { headers })
      );
      const isJSON = (res.headers.get('content-type') || '').includes('application/json');
      if (!res.ok) {
        const data = isJSON ? await res.json().catch(() => null) : null;
        if (res.status === 401 && path !== '/api/login' && path !== '/api/auth/me' && this.authed) {
          this.logout(true);
        }
        throw new Error((data && data.error) || `Terjadi kesalahan (${res.status})`);
      }
      return opts.raw ? res : isJSON ? res.json() : null;
    },

    notify(msg, type = 'success') {
      clearTimeout(this.toast.timer);
      this.toast.msg = msg;
      this.toast.type = type;
      this.toast.show = true;
      this.toast.timer = setTimeout(() => {
        this.toast.show = false;
      }, 3500);
    },

    async loadConfig() {
      try {
        const c = await this.api('/api/config?_t=' + Date.now());
        this.applyConfigState(c);
      } catch (e) {
        if (this.loading) this.notify('Gagal memuat data: ' + e.message, 'error');
      }
    },

    async submitOrder() {
      if (!this.form.name.trim()) return this.notify('Nama pemesan wajib diisi', 'error');
      const phoneClean = (this.form.phone || '').replace(/[^0-9+]/g, '');
      const phoneDigits = phoneClean.replace(/\D/g, '');
      if (phoneDigits.length < 8) return this.notify('Nomor HP wajib diisi dengan benar', 'error');

      const days = this.selectedDaysList.map((d) => ({
        order_date: d.date,
        main_menus: d.main_menus,
        alacarte_menus: d.alacarte_menus,
        side_menus: d.side_menus,
        custom_items: d.custom_items,
      }));

      if (!days.length) {
        return this.notify('Pilih minimal 1 menu atau add-on terlebih dahulu', 'error');
      }

      const payload = {
        name: this.toTitleCaseName(this.form.name),
        floor: this.formatFloorInput(this.form.floor),
        phone: phoneClean,
        days,
        custom_note: this.form.custom_note.trim(),
        payment_method: this.form.payment_method,
        payment_proof: this.form.payment_method === 'qris' ? (this.form.payment_proof || '') : '',
      };

      this.submitting = true;
      try {
        const res = await this.api('/api/order', { method: 'POST', body: JSON.stringify(payload) });
        const count = Array.isArray(res.orders) ? res.orders.length : 1;
        this.notify(count > 1 ? `Terima kasih, ${res.order.name}! (${count} hari dipesan)` : `Terima kasih, ${res.order.name}!`);
        this.form = freshForm();
        this.dynamicQrDataUrl = '';
        this.checkoutOpen = false;
        this.activeTab = 'all';
      } catch (e) {
        this.notify(e.message, 'error');
      } finally {
        this.submitting = false;
        this.loadConfig();
      }
    },

    crc16Ccitt(str) {
      let crc = 0xffff;
      for (let i = 0; i < str.length; i++) {
        crc ^= str.charCodeAt(i) << 8;
        for (let j = 0; j < 8; j++) {
          if (crc & 0x8000) crc = ((crc << 1) ^ 0x1021) & 0xffff;
          else crc = (crc << 1) & 0xffff;
        }
      }
      return crc.toString(16).toUpperCase().padStart(4, '0');
    },
    parseEmvTlv(s) {
      const tags = [];
      let i = 0;
      while (i + 4 <= s.length) {
        const tag = s.slice(i, i + 2);
        const len = parseInt(s.slice(i + 2, i + 4), 10);
        if (Number.isNaN(len) || i + 4 + len > s.length) break;
        const value = s.slice(i + 4, i + 4 + len);
        tags.push({ tag, value });
        i += 4 + len;
      }
      return tags;
    },
    buildDynamicQris(staticQris, amount) {
      const raw = String(staticQris || '').trim();
      if (!raw || !raw.startsWith('000201')) return '';
      const tags = this.parseEmvTlv(raw).filter((t) => t.tag !== '63' && t.tag !== '54');
      if (!tags.length) return '';
      const amt = Math.max(0, Math.round(Number(amount) || 0));
      const out = [];
      let inserted54 = false;
      for (const t of tags) {
        if (t.tag === '01') {
          out.push({ tag: '01', value: amt > 0 ? '12' : t.value });
        } else {
          if (t.tag === '58' && amt > 0 && !inserted54) {
            out.push({ tag: '54', value: String(amt) });
            inserted54 = true;
          }
          out.push(t);
        }
      }
      if (amt > 0 && !inserted54) out.push({ tag: '54', value: String(amt) });
      const body = out.map((t) => t.tag + String(t.value.length).padStart(2, '0') + t.value).join('') + '6304';
      return body + this.crc16Ccitt(body);
    },
    async openCheckout() {
      this.checkoutOpen = true;
      await this.refreshDynamicQr();
    },
    refreshDynamicQr() {
      const staticQris = (this.config && this.config.qr_url) || '';
      const dynamicStr = this.buildDynamicQris(staticQris, this.estimatedTotal);
      if (!dynamicStr || typeof window.qrcode === 'undefined') {
        this.dynamicQrDataUrl = '';
        return;
      }
      try {
        const qr = window.qrcode(0, 'M');
        qr.addData(dynamicStr);
        qr.make();
        const count = qr.getModuleCount();
        const size = 320;
        const margin = 16;
        const cell = Math.floor((size - margin * 2) / count);
        const actualSize = cell * count + margin * 2;
        const canvas = document.createElement('canvas');
        canvas.width = actualSize;
        canvas.height = actualSize;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, actualSize, actualSize);
        ctx.fillStyle = '#0f172a';
        for (let r = 0; r < count; r++) {
          for (let c = 0; c < count; c++) {
            if (qr.isDark(r, c)) {
              ctx.fillRect(margin + c * cell, margin + r * cell, cell, cell);
            }
          }
        }
        this.dynamicQrDataUrl = canvas.toDataURL('image/png');
      } catch {
        this.dynamicQrDataUrl = '';
      }
    },
    downloadDynamicQr() {
      if (!this.dynamicQrDataUrl) return;
      const a = Object.assign(document.createElement('a'), {
        href: this.dynamicQrDataUrl,
        download: `qris-masakan-tante-${this.estimatedTotal || 0}.png`,
      });
      document.body.appendChild(a);
      a.click();
      a.remove();
    },
    onProofFileChange(ev) {
      const file = ev.target && ev.target.files && ev.target.files[0];
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        ev.target.value = '';
        return this.notify('Pilih file gambar (JPG/PNG)', 'error');
      }
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 900;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const ratio = Math.min(maxDim / width, maxDim / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          this.form.payment_proof = canvas.toDataURL('image/jpeg', 0.78);
        };
        img.onerror = () => this.notify('Gagal membaca gambar bukti bayar', 'error');
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    },
    clearPaymentProof() {
      this.form.payment_proof = '';
      const inp = document.getElementById('proof-upload');
      if (inp) inp.value = '';
    },
    async toggleOrderPayment(o) {
      if (!o || this.togglingPaymentId === o.id) return;
      const next = o.payment_status === 'paid' ? 'unpaid' : 'paid';
      this.togglingPaymentId = o.id;
      try {
        const res = await this.api(`/api/orders/${o.id}/payment`, {
          method: 'PATCH',
          body: JSON.stringify({ payment_status: next }),
        });
        o.payment_status = res.order.payment_status;
        this.notify(next === 'paid' ? `#${String(o.id).padStart(3, '0')} ditandai PAID` : `#${String(o.id).padStart(3, '0')} ditandai UNPAID`);
      } catch (e) {
        this.notify(e.message, 'error');
      } finally {
        this.togglingPaymentId = null;
      }
    },

    keypad(k) {
      this.loginError = '';
      if (k === 'C') this.pinInput = '';
      else if (k === '⌫') this.pinInput = this.pinInput.slice(0, -1);
      else if (this.pinInput.length < 6) {
        this.pinInput += k;
        if (this.pinInput.length === 6) this.login();
      }
    },
    onKey(e) {
      if (this.view !== 'admin' || this.authed || this.loading) return;
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (/^\d$/.test(e.key)) this.keypad(e.key);
      else if (e.key === 'Backspace') this.keypad('⌫');
      else if (e.key === 'Escape') this.keypad('C');
      else if (e.key === 'Enter' && this.pinInput.length === 6) this.login();
    },
    async login() {
      if (this.loggingIn || this.pinInput.length !== 6) return;
      this.loggingIn = true;
      try {
        await this.api('/api/login', { method: 'POST', body: JSON.stringify({ pin: this.pinInput }) });
        this.authed = true;
        this.pinInput = '';
        await this.refreshAdmin();
      } catch (e) {
        this.loginError = e.message;
        this.pinInput = '';
        this.shake = true;
        setTimeout(() => {
          this.shake = false;
        }, 450);
      } finally {
        this.loggingIn = false;
      }
    },
    async logout(expired = false) {
      this.authed = false;
      this.pinInput = '';
      this.orders = [];
      this.summary = emptySummary();
      try {
        await fetch(`${API_BASE}/api/logout`, { method: 'POST', credentials: 'include' });
      } catch {
        // ignore
      }
      if (expired) this.notify('Sesi berakhir, silakan login ulang', 'error');
    },

    toMainMenuRows(list) {
      return (list || []).map((raw) => {
        const { body, compactTag } = this.extractPrice(raw);
        const dashIdx = body.indexOf(' - ');
        if (dashIdx > 0) {
          return {
            id: ++rowId,
            name: body.slice(0, dashIdx).trim(),
            items: (body.slice(dashIdx + 3).trim() + (compactTag ? ' ' + compactTag : '')).trim(),
          };
        }
        return { id: ++rowId, name: '', items: String(raw || '').trim() };
      });
    },
    formatMainMenuRow(row) {
      const items = this.toTitleCaseMenu(row.items || '');
      if (!items) return '';
      const name = this.toTitleCaseMenu(row.name || '');
      return name ? `${name} - ${items}` : items;
    },
    loadAdminDayForm(date) {
      const d = (this.config.days || []).find((x) => x.date === date) || this.config;
      const draft = this.adminDrafts[date];
      if (draft) {
        Object.assign(this.admin, {
          is_open: draft.is_open,
          global_quota: draft.global_quota,
          main_menus: this.toMainMenuRows(draft.main_menus),
          alacarte_menus: this.toAlacarteRows(draft.alacarte_menus),
          side_menus: toRows(draft.side_menus),
          custom_options: toRows(draft.custom_options),
        });
      } else {
        Object.assign(this.admin, {
          is_open: d.is_open,
          global_quota: d.global_quota,
          main_menus: this.toMainMenuRows(d.main_menus),
          alacarte_menus: this.toAlacarteRows(d.alacarte_menus),
          side_menus: toRows(d.side_menus),
          custom_options: toRows(d.custom_options),
        });
      }
      if (!this.admin.alacarte_menus.length) this.syncAdminAlacarte(false);
    },
    syncCurrentAdminToDraft() {
      if (!this.adminSelectedDate) return;
      this.syncAdminAlacarte(false);
      this.adminDrafts[this.adminSelectedDate] = {
        is_open: Boolean(this.admin.is_open),
        global_quota: Math.max(0, parseInt(this.admin.global_quota, 10) || 0),
        main_menus: this.admin.main_menus.map((i) => this.formatMainMenuRow(i)).filter(Boolean),
        alacarte_menus: this.admin.alacarte_menus.map((a) => this.formatMenuWithPrice(a.title, a.price)).filter(Boolean),
        side_menus: this.admin.side_menus.map((i) => this.toTitleCaseMenu(i.value)).filter(Boolean),
        custom_options: this.admin.custom_options.map((i) => this.toTitleCaseMenu(i.value)).filter(Boolean),
      };
    },
    selectAdminDate(d) {
      if (this.isDayLocked(d)) return;
      this.syncCurrentAdminToDraft();
      this.adminSelectedDate = d.date;
      this.loadAdminDayForm(d.date);
    },
    copyAdminDayToAllWeekdays() {
      this.syncCurrentAdminToDraft();
      const src = this.adminDrafts[this.adminSelectedDate];
      if (!src || !src.main_menus.length) {
        return this.notify('Minimal 1 menu paket harus diisi sebelum disalin', 'error');
      }
      (this.config.days || []).forEach((d) => {
        if (!this.isDayLocked(d)) {
          this.adminDrafts[d.date] = JSON.parse(JSON.stringify(src));
        }
      });
      this.notify('Menu & kuota disalin ke semua hari kerja aktif. Klik Simpan Konfigurasi untuk menerapkan.');
    },
    async setAdminOrderFilter(date) {
      this.adminOrderDateFilter = date || '';
      if (!this.authed) return;
      try {
        const qs = this.adminOrderDateFilter ? '?date=' + encodeURIComponent(this.adminOrderDateFilter) : '';
        this.summary = await this.api('/api/summary' + qs);
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },
    async refreshAdmin(manual = false, syncForm = true) {
      if (!this.authed) return;
      this.refreshing = true;
      try {
        const qs = this.adminOrderDateFilter ? '?date=' + encodeURIComponent(this.adminOrderDateFilter) : '';
        const [orders, summary] = await Promise.all([this.api('/api/orders'), this.api('/api/summary' + qs)]);
        this.orders = orders;
        this.summary = summary;
        await this.loadConfig();
        if (syncForm) {
          this.adminDrafts = {};
          this.admin.qr_url = this.config.qr_url;
          this.admin.new_pin = '';
          const targetDate = this.adminSelectedDate || (this.adminActiveDay && this.adminActiveDay.date) || '';
          this.adminSelectedDate = targetDate;
          this.loadAdminDayForm(targetDate);
        }
        if (manual) this.notify('Data diperbarui');
      } catch (e) {
        if (this.authed) this.notify(e.message, 'error');
      } finally {
        this.refreshing = false;
      }
    },
    addRow(key) {
      if (key === 'main_menus') {
        this.admin.main_menus.push({ id: ++rowId, name: '', items: '' });
      } else {
        this.admin[key].push({ id: ++rowId, value: '' });
      }
    },
    adjustQuota(delta) {
      this.admin.global_quota = Math.max(0, (+this.admin.global_quota || 0) + delta);
      this.scheduleQuotaSave();
    },
    scheduleQuotaSave() {
      clearTimeout(this.quotaTimer);
      this.quotaSyncStatus = 'saving';
      this.quotaTimer = setTimeout(() => this.saveQuotaNow(), 400);
    },
    async saveQuotaNow() {
      clearTimeout(this.quotaTimer);
      const q = Math.max(0, parseInt(this.admin.global_quota, 10) || 0);
      this.admin.global_quota = q;
      this.quotaSyncStatus = 'saving';
      try {
        this.syncCurrentAdminToDraft();
        const day_configs = this.buildDayConfigsPayload();
        await this.api('/api/config', { method: 'POST', body: JSON.stringify({ global_quota: q, day_configs }) });
        await this.loadConfig();
        await this.setAdminOrderFilter(this.adminOrderDateFilter);
        this.syncRealtime();
        this.quotaSyncStatus = 'saved';
        setTimeout(() => {
          if (this.quotaSyncStatus === 'saved') this.quotaSyncStatus = '';
        }, 2000);
      } catch (e) {
        this.quotaSyncStatus = '';
        this.notify(e.message, 'error');
      }
    },
    async toggleOpen() {
      const next = !this.admin.is_open;
      this.togglingOpen = true;
      this.admin.is_open = next;
      try {
        this.syncCurrentAdminToDraft();
        const day_configs = this.buildDayConfigsPayload();
        await this.api('/api/config', { method: 'POST', body: JSON.stringify({ is_open: true, day_configs }) });
        await this.loadConfig();
        this.syncRealtime();
        this.notify(next ? `${this.adminActiveDay?.dayName || 'Hari ini'}: Buka` : `${this.adminActiveDay?.dayName || 'Hari ini'}: Tutup`);
      } catch (e) {
        this.admin.is_open = !next;
        this.notify(e.message, 'error');
      } finally {
        this.togglingOpen = false;
      }
    },
    buildDayConfigsPayload() {
      const out = {};
      (this.config.days || []).forEach((d) => {
        if (this.isDayLocked(d)) return;
        const src = this.adminDrafts[d.date] || d;
        out[d.date] = {
          is_open: Boolean(src.is_open),
          global_quota: Math.max(0, parseInt(src.global_quota, 10) || 0),
          main_menus: src.main_menus || [],
          alacarte_menus: src.alacarte_menus || [],
          side_menus: src.side_menus || [],
          custom_options: src.custom_options || [],
        };
      });
      return out;
    },
    async saveConfig() {
      this.syncCurrentAdminToDraft();
      const currentDraft = this.adminDrafts[this.adminSelectedDate];
      if (!currentDraft || !currentDraft.main_menus.length) {
        return this.notify('Minimal 1 menu paket', 'error');
      }
      const day_configs = this.buildDayConfigsPayload();
      const payload = {
        is_open: true,
        global_quota: currentDraft.global_quota,
        main_menus: currentDraft.main_menus,
        alacarte_menus: currentDraft.alacarte_menus,
        side_menus: currentDraft.side_menus,
        custom_options: currentDraft.custom_options,
        day_configs,
        qr_url: this.admin.qr_url || '',
      };
      if (this.admin.new_pin) {
        if (!/^\d{6}$/.test(this.admin.new_pin)) return this.notify('PIN baru harus 6 digit angka', 'error');
        payload.admin_pin = this.admin.new_pin;
      }
      this.saving = true;
      try {
        const res = await this.api('/api/config', { method: 'POST', body: JSON.stringify(payload) });
        this.notify(res.pin_changed ? 'Konfigurasi & PIN tersimpan' : 'Konfigurasi tersimpan');
        await this.refreshAdmin();
      } catch (e) {
        this.notify(e.message, 'error');
      } finally {
        this.saving = false;
      }
    },
    async resetOrders() {
      this.confirmReset = false;
      try {
        await this.api('/api/orders', { method: 'DELETE' });
        this.notify('Data pesanan direset');
        await this.refreshAdmin(false, false);
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },
    editMenuOptions(cfgKey, extraKey) {
      const base = (this.config && this.config[cfgKey]) || [];
      const extra = (this.editOrder && this.editOrder[extraKey]) || [];
      return [...base, ...extra];
    },
    openEditOrder(o) {
      const toQtyState = (items, cfgList) => {
        const map = {};
        const extra = [];
        (items || []).forEach((it) => {
          if (!it || !it.name || it.qty <= 0) return;
          map[it.name] = (map[it.name] || 0) + it.qty;
          if (!(cfgList || []).includes(it.name) && !extra.includes(it.name)) extra.push(it.name);
        });
        return { map, extra };
      };
      const m = toQtyState(o.main_menus, this.config.main_menus);
      const a = toQtyState(o.alacarte_menus, this.config.alacarte_menus);
      const s = toQtyState(o.side_menus, this.config.side_menus);
      const c = toQtyState(o.custom_items, this.config.custom_options);
      this.editOrder = {
        id: o.id,
        name: o.name || '',
        floor: o.floor || '',
        phone: o.phone || '',
        had_floor: Boolean(o.floor),
        had_phone: Boolean(o.phone),
        old_quota_used: o.quota_used || 0,
        main_qtys: m.map,
        extra_mains: m.extra,
        alacarte_qtys: a.map,
        extra_alacartes: a.extra,
        side_qtys: s.map,
        extra_sides: s.extra,
        custom_qtys: c.map,
        extra_customs: c.extra,
        custom_note: o.custom_note || '',
        payment_method: o.payment_method || 'cash',
        payment_status: o.payment_status === 'paid' ? 'paid' : 'unpaid',
        old_payment_status: o.payment_status === 'paid' ? 'paid' : 'unpaid',
      };
      this.editModal = true;
    },
    adjEditQty(groupKey, name, delta) {
      if (!this.editOrder) return;
      const map = this.editOrder[groupKey];
      const next = Math.max(0, (map[name] || 0) + delta);
      if (groupKey === 'custom_qtys') {
        map[name] = Math.min(next, this.editTotalMainQty);
      } else {
        map[name] = next;
      }
      if (groupKey === 'main_qtys') {
        const maxC = this.editTotalMainQty;
        Object.keys(this.editOrder.custom_qtys).forEach((k) => {
          if (this.editOrder.custom_qtys[k] > maxC) this.editOrder.custom_qtys[k] = maxC;
        });
      }
    },
    async saveEditOrder() {
      if (!this.editOrder || this.editSaving) return;
      const eo = this.editOrder;
      if (!eo.name.trim()) return this.notify('Nama pemesan wajib diisi', 'error');
      if (eo.had_floor && !eo.floor.trim()) return this.notify('Info lantai wajib diisi', 'error');
      const phoneClean = (eo.phone || '').replace(/[^0-9+]/g, '');
      if ((eo.had_phone || phoneClean) && phoneClean.replace(/\D/g, '').length < 8) {
        return this.notify('Nomor HP minimal 8 digit', 'error');
      }
      const toList = (options, qtyMap) => options.map((name) => ({ name, qty: qtyMap[name] || 0 })).filter((x) => x.qty > 0);
      const main_menus = toList(this.editMenuOptions('main_menus', 'extra_mains'), eo.main_qtys);
      const alacarte_menus = toList(this.editMenuOptions('alacarte_menus', 'extra_alacartes'), eo.alacarte_qtys);
      const side_menus = toList(this.editMenuOptions('side_menus', 'extra_sides'), eo.side_qtys);
      if (!main_menus.length && !alacarte_menus.length && !side_menus.length) {
        return this.notify('Minimal 1 menu atau add-on harus dipilih', 'error');
      }
      const custom_items = main_menus.length ? toList(this.editMenuOptions('custom_options', 'extra_customs'), eo.custom_qtys) : [];
      const payload = {
        name: this.toTitleCaseName(eo.name),
        floor: this.formatFloorInput(eo.floor),
        phone: phoneClean,
        main_menus,
        alacarte_menus,
        side_menus,
        custom_items,
        custom_note: (eo.custom_note || '').trim(),
        payment_method: eo.payment_method || 'cash',
      };
      this.editSaving = true;
      try {
        await this.api(`/api/orders/${eo.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        if (eo.payment_status !== eo.old_payment_status) {
          await this.api(`/api/orders/${eo.id}/payment`, {
            method: 'PATCH',
            body: JSON.stringify({ payment_status: eo.payment_status }),
          });
        }
        this.editModal = false;
        this.editOrder = null;
        this.notify(`Pesanan #${String(eo.id).padStart(3, '0')} diperbarui`);
        await this.refreshAdmin(false, false);
      } catch (e) {
        this.notify(e.message, 'error');
      } finally {
        this.editSaving = false;
      }
    },
    askDeleteOrder(o) {
      this.deleteTarget = o;
    },
    async confirmDeleteOrder() {
      if (!this.deleteTarget || this.deletingOrder) return;
      const target = this.deleteTarget;
      this.deletingOrder = true;
      try {
        await this.api(`/api/orders/${target.id}`, { method: 'DELETE' });
        this.deleteTarget = null;
        const quotaMsg = target.quota_used > 0 ? ` (${target.quota_used} kuota dikembalikan)` : '';
        this.notify(`Pesanan #${String(target.id).padStart(3, '0')} dihapus${quotaMsg}`);
        await this.refreshAdmin(false, false);
      } catch (e) {
        this.notify(e.message, 'error');
      } finally {
        this.deletingOrder = false;
      }
    },
    async exportExcel() {
      this.exporting = true;
      try {
        const qs = this.adminOrderDateFilter ? '?date=' + encodeURIComponent(this.adminOrderDateFilter) : '';
        const res = await this.api('/api/export/excel' + qs, { raw: true });
        const blob = await res.blob();
        const cd = res.headers.get('content-disposition') || '';
        const name = (cd.match(/filename="?([^"]+)"?/) || [])[1] || 'mbg-orders.xlsx';
        const url = URL.createObjectURL(blob);
        const a = Object.assign(document.createElement('a'), { href: url, download: name });
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        this.notify('File Excel diunduh');
      } catch (e) {
        this.notify(e.message, 'error');
      } finally {
        this.exporting = false;
      }
    },
    kitchenDishName(raw) {
      const s = this.shortName(raw).replace(/^paket\s+/i, '').replace(/^lauk\s+/i, '').trim();
      return s || this.shortName(raw);
    },
    extractPackageLaukComponent(rawPkg) {
      let { body } = this.extractPrice(rawPkg || '');
      const dashIdx = body.indexOf(' - ');
      if (dashIdx > 0) body = body.slice(dashIdx + 3).trim();
      if (!body.includes('+')) return '';
      const nonLaukRe =
        /^(nasi|sayur|tumis|capcay|sop|sup|bening|oseng|cah|urap|pecel|krupuk|kerupuk|emping|peyek|sambal|sambel|kuah|lalap|lalapan)\b/i;
      const found = body
        .split('+')
        .map((p) => this.extractPrice(p).body.trim())
        .find((p) => p && !nonLaukRe.test(p));
      return found ? found.replace(/^lauk\s+/i, '').trim() : '';
    },
    rekapDateLabel() {
      if (this.adminOrderDateFilter) {
        const d = (this.config.days || []).find((x) => x.date === this.adminOrderDateFilter);
        return d ? d.label : this.adminOrderDateFilter;
      }
      return 'Semua Hari';
    },
    rekapDapurText() {
      const lines = ['*REKAP DAPUR MBG*', '📅 ' + this.rekapDateLabel(), ''];
      const ordersList = this.filteredOrders;
      if (!ordersList || !ordersList.length) {
        lines.push('_Belum ada pesanan masuk._');
        return lines.join('\n');
      }

      const dishGroups = new Map();
      const aliasToKey = new Map();

      (this.config.main_menus || []).forEach((m) => {
        const label = this.kitchenDishName(m);
        const key = label.toLowerCase();
        if (!dishGroups.has(key)) dishGroups.set(key, { label, paket: 0, laukSaja: 0 });
        aliasToKey.set(key, key);
        const innerLauk = this.extractPackageLaukComponent(m);
        if (innerLauk) aliasToKey.set(innerLauk.toLowerCase(), key);
      });

      const resolveDishKey = (rawName) => {
        const clean = this.kitchenDishName(rawName);
        const low = clean.toLowerCase();
        if (aliasToKey.has(low)) return aliasToKey.get(low);
        for (const [k] of dishGroups.entries()) {
          if (low === k || low.startsWith(k + ' ') || k.startsWith(low + ' ')) {
            aliasToKey.set(low, k);
            return k;
          }
        }
        dishGroups.set(low, { label: clean, paket: 0, laukSaja: 0 });
        aliasToKey.set(low, low);
        return low;
      };

      let totalPaket = 0;
      let extraNasi = 0;
      let extraSayur = 0;
      let tanpaNasi = 0;
      let nasiSetengah = 0;
      let tanpaSayur = 0;
      let tanpaKrupuk = 0;

      const nasiSetengahPeople = [];
      const tanpaNasiPeople = [];
      const tanpaSayurPeople = [];
      const tanpaKrupukPeople = [];
      const customNotesList = [];

      const nasiRe = /^nasi\b/i;
      const sayurRe = /^(sayur|tumis|capcay|sop|sup|bening|oseng|cah|urap|pecel|lalap|lalapan)\b/i;

      const fmtPersonCustom = (order, customQty) => {
        const who = this.buyerWAGLabel(order);
        const mains = order.main_menus || [];
        const userTotalPkg = mains.reduce((s, m) => s + m.qty, 0);
        if (userTotalPkg <= 1 && customQty <= 1) return who;
        if (customQty >= userTotalPkg && mains.length > 0) {
          const pkgDesc = mains.map((m) => `${m.qty} ${this.shortName(m.name)}`).join(' & ');
          return `${who} [${pkgDesc}]`;
        }
        if (mains.length === 1) {
          return `${who} [${customQty} ${this.shortName(mains[0].name)}]`;
        }
        return `${who} [${customQty} Porsi]`;
      };

      [...ordersList].reverse().forEach((o) => {
        (o.main_menus || []).forEach((m) => {
          totalPaket += m.qty;
          const k = resolveDishKey(m.name);
          dishGroups.get(k).paket += m.qty;
        });
        (o.alacarte_menus || []).forEach((a) => {
          const clean = this.shortName(a.name);
          if (this.isQuotaAlacarte(a.name)) {
            const k = resolveDishKey(a.name);
            dishGroups.get(k).laukSaja += a.qty;
          } else if (nasiRe.test(clean)) {
            extraNasi += a.qty;
          } else if (sayurRe.test(clean)) {
            extraSayur += a.qty;
          } else {
            const k = resolveDishKey(a.name);
            dishGroups.get(k).laukSaja += a.qty;
          }
        });

        (o.custom_items || []).forEach((ci) => {
          const cname = this.shortName(ci.name).toLowerCase();
          if (cname.includes('tanpa nasi')) {
            tanpaNasi += ci.qty;
            tanpaNasiPeople.push(fmtPersonCustom(o, ci.qty));
          } else if (cname.includes('nasi setengah') || cname.includes('setengah nasi')) {
            nasiSetengah += ci.qty;
            nasiSetengahPeople.push(fmtPersonCustom(o, ci.qty));
          }
          if (cname.includes('tanpa sayur') || cname.includes('tanpa tumis')) {
            tanpaSayur += ci.qty;
            tanpaSayurPeople.push(fmtPersonCustom(o, ci.qty));
          }
          if (cname.includes('tanpa kerupuk') || cname.includes('tanpa krupuk')) {
            tanpaKrupuk += ci.qty;
            tanpaKrupukPeople.push(fmtPersonCustom(o, ci.qty));
          }
        });

        if (o.custom_note && o.custom_note.trim()) {
          customNotesList.push(`• ${this.buyerWAGLabel(o)} : ${o.custom_note.trim()}`);
        }
      });

      const sideMap = new Map();
      const pcsRe = /^(.+?)\s+(\d+)\s*pcs$/i;
      [...ordersList].reverse().forEach((o) => {
        (o.side_menus || []).forEach((s) => {
          const clean = this.shortName(s.name);
          const pm = clean.match(pcsRe);
          if (pm) {
            const baseLabel = pm[1].replace(/^gorengan\s+/i, '').trim() || pm[1].trim();
            const pcsPerUnit = parseInt(pm[2], 10) || 1;
            const key = baseLabel.toLowerCase() + '|pcs';
            if (!sideMap.has(key)) sideMap.set(key, { label: baseLabel, count: 0, unit: 'Pcs' });
            sideMap.get(key).count += s.qty * pcsPerUnit;
          } else {
            const key = clean.toLowerCase() + '|porsi';
            if (!sideMap.has(key)) sideMap.set(key, { label: clean, count: 0, unit: 'Porsi' });
            sideMap.get(key).count += s.qty;
          }
        });
      });

      const topRows = [];
      dishGroups.forEach((g) => {
        const total = g.paket + g.laukSaja;
        if (total <= 0) return;
        let detail = '';
        if (g.paket > 0 && g.laukSaja > 0) detail = ` (Rincian: ${g.paket} Paket + ${g.laukSaja} Lauk Saja)`;
        else if (g.paket === 0 && g.laukSaja > 0) detail = ` (Rincian: ${g.laukSaja} Lauk Saja)`;
        topRows.push({ label: g.label, val: `${total} Porsi${detail}` });
      });
      sideMap.forEach((s) => {
        if (s.count > 0) topRows.push({ label: s.label, val: `${s.count} ${s.unit}` });
      });

      const nasiNormal = Math.max(0, totalPaket - tanpaNasi - nasiSetengah) + extraNasi;
      const totalSayur = Math.max(0, totalPaket - tanpaSayur) + extraSayur;
      const totalKrupuk = Math.max(0, totalPaket - tanpaKrupuk);

      const bottomRows = [
        { label: 'Total Paket', val: `${totalPaket} Paket` },
        {
          label: 'Nasi Normal',
          val: `${nasiNormal} Porsi` + (extraNasi > 0 ? ` (Termasuk ${extraNasi} Nasi Ala Carte)` : ''),
        },
      ];
      if (nasiSetengah > 0) {
        bottomRows.push({ label: 'Nasi Setengah', val: `${nasiSetengah} Porsi (${nasiSetengahPeople.join(', ')})` });
      }
      if (tanpaNasi > 0) {
        bottomRows.push({ label: 'Tanpa Nasi', val: `${tanpaNasi} Porsi (${tanpaNasiPeople.join(', ')})` });
      }
      bottomRows.push({ label: 'Total Sayur', val: `${totalSayur} Porsi` });
      if (tanpaSayur > 0) {
        bottomRows.push({ label: 'Tanpa Sayur', val: `${tanpaSayur} Porsi (${tanpaSayurPeople.join(', ')})` });
      }
      if (totalPaket > 0) {
        bottomRows.push({ label: 'Total Krupuk', val: `${totalKrupuk} Bks` });
      }
      if (tanpaKrupuk > 0) {
        bottomRows.push({ label: 'Tanpa Kerupuk', val: `${tanpaKrupuk} Paket (${tanpaKrupukPeople.join(', ')})` });
      }

      const allLabels = [...topRows.map((r) => r.label), ...bottomRows.map((r) => r.label)];
      const maxLen = Math.max(...allLabels.map((l) => l.length), 13);

      lines.push('```');
      topRows.forEach((r) => {
        lines.push(`${r.label.padEnd(maxLen, ' ')} : ${r.val}`);
      });
      lines.push('');
      bottomRows.forEach((r) => {
        lines.push(`${r.label.padEnd(maxLen, ' ')} : ${r.val}`);
      });
      lines.push('```');

      if (customNotesList.length) {
        lines.push('', '*Catatan Tambahan Pembeli:*', ...customNotesList);
      }
      return lines.join('\n');
    },
    rekapWAGText() {
      const s = this.summary;
      const ordersList = this.filteredOrders;
      const lines = [`*LIST PESANAN MBG — ${this.rekapDateLabel()}*`, `Slot Terisi: *${s.total} / ${s.quota}*`, ''];
      if (!ordersList.length) {
        lines.push('1. _Belum ada pesanan_');
        return lines.join('\n');
      }
      const fmtWAGItems = (items) =>
        (items || []).map((it) => (it.qty > 1 ? `${this.shortName(it.name)} (${it.qty})` : this.shortName(it.name)));

      [...ordersList].reverse().forEach((o, i) => {
        const dayPrefix = !this.adminOrderDateFilter && o.order_date_label ? `[${o.order_date_label.split(',')[0]}] ` : '';
        const parts = [...fmtWAGItems(o.main_menus), ...fmtWAGItems(o.alacarte_menus), ...fmtWAGItems(o.side_menus)];
        const custs = [];
        if (Array.isArray(o.custom_items) && o.custom_items.length) {
          o.custom_items.forEach((ci) => custs.push(ci.qty > 1 ? `${this.shortName(ci.name)} ${ci.qty}` : this.shortName(ci.name)));
        } else if (Array.isArray(o.custom_options) && o.custom_options.length) {
          custs.push(...o.custom_options);
        }
        if (o.custom_note && o.custom_note.trim()) custs.push(o.custom_note.trim());
        const custText = custs.length ? ` _(${custs.join(', ')})_` : '';
        lines.push(`${i + 1}. ${dayPrefix}${this.buyerWAGLabel(o)} : ${parts.join(' + ')}${custText}`);
      });
      return lines.join('\n');
    },
    async copyTextToClipboard(text, successMsg) {
      try {
        if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
        else {
          const ta = Object.assign(document.createElement('textarea'), { value: text });
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        this.notify(successMsg);
      } catch {
        this.notify('Gagal menyalin rekap', 'error');
      }
    },
    copyRekapDapur() {
      return this.copyTextToClipboard(this.rekapDapurText(), 'Rekap Dapur disalin ke clipboard!');
    },
    copyRekapWAG() {
      return this.copyTextToClipboard(this.rekapWAGText(), 'List Pesanan WAG disalin ke clipboard!');
    },
    orderDateLabel() {
      if (this.config && this.config.order_date_label) return this.config.order_date_label;
      const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
      const t = new Date();
      t.setDate(t.getDate() + 1);
      return `${days[t.getDay()]}, ${t.getDate()} ${months[t.getMonth()]} ${t.getFullYear()}`;
    },
    todayLabel() {
      return new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    },
    timeOf(ts) {
      return (ts || '').slice(11, 16) || '-';
    },
  };
}
