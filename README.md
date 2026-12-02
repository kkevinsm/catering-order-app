# MBG Ordering System (Decoupled Architecture)

Replikasi sistem pemesanan **MBG — Makanan Beraneka Gizi** dengan pemisahan **Backend API** dan **Frontend Statis**, serta pengamanan kredensial admin.

## Struktur Proyek

- `backend/` — Express + Supabase (`@supabase/supabase-js`) + SSE + ExcelJS
  - `src/server.js` — REST API, CORS, Helmet, Rate Limiter, SSE endpoint
  - `src/auth.js` — Hashing PIN (`scrypt` + `timingSafeEqual`) & HMAC-SHA256 HttpOnly Session Cookie
  - `src/db.js` — Klien Supabase + pemanggilan RPC PostgreSQL atomik untuk penguncian kuota
  - `src/pricing.js` — Kalkulasi harga & kuota di sisi server (anti-manipulasi klien)
  - `src/sse.js` — Real-time state broadcaster (`/api/events`)
  - `src/excel.js` — Generator laporan `.xlsx`
- `supabase/schema.sql` — Skema tabel `config` & `orders` (dengan RLS) serta fungsi RPC atomik (`create_order_atomic`, `update_order_atomic`)
- `frontend/` — Static HTML + Tailwind CSS + Alpine.js
  - `index.html`, `css/app.css`, `js/config.js`, `js/app.js`, `assets/logo.svg`

## Keamanan yang Diterapkan

1. **PIN Admin Tidak Pernah Disimpan/Dikirim Polos di Frontend:**
   - PIN di-hash dengan `crypto.scryptSync` + salt acak di SQLite, diverifikasi dengan `crypto.timingSafeEqual`.
   - Tidak ada `sessionStorage` atau header `X-Admin-Pin`. Login menerbitkan cookie `mbg_session` bertipe `HttpOnly; SameSite=Lax` yang ditandatangani HMAC-SHA256 (`SESSION_SECRET`).
2. **Invalidasi Sesi Otomatis:** Mengganti PIN admin menaikkan `pin_version` di database sehingga seluruh sesi lama otomatis ditolak.
3. **Rate Limiting:** Pembatasan percobaan login (`POST /api/login`, maks 8x / 15 menit) dan pembatasan spam order (`POST /api/order`).
4. **Kalkulasi Harga & Kuota Server-Side:** Total tagihan dan kuota selalu dihitung ulang di server dalam transaksi SQLite atomik untuk mencegah *race condition* dan manipulasi harga.

## Cara Menjalankan

### 1. Jalankan Backend (Port 4000)
```bash
cd backend
cp .env.example .env   # sesuaikan ADMIN_PIN dan SESSION_SECRET
npm install
npm start
```

### 2. Jalankan Frontend (Port 3000)
```bash
cd frontend
npm start
```
Buka `http://localhost:3000` (atau `http://localhost:3000/#admin`, PIN default di `.env`: `123456`).

## Deploy ke Vercel

Proyek ini sudah siap untuk Vercel melalui `vercel.json` dan `api/index.js`.
Di **Vercel Dashboard → Project Settings → Environment Variables**, tambahkan variabel berikut:
- `SUPABASE_URL` — URL project Supabase Anda
- `SUPABASE_SERVICE_ROLE_KEY` — Secret key (`sb_secret_...` atau `service_role`) Supabase Anda
- `ADMIN_PIN` — 6 digit PIN admin awal (contoh: `123456`)
- `SESSION_SECRET` — String acak panjang untuk signing cookie sesi admin
