# Panduan Hosting, HTTPS Gratis & Integrasi QRIS Tripay
## Hnnya Booth Online

### 1. Struktur Folder dalam File .ZIP Ini
- `public/index.html` : Aplikasi Photobooth Online & Dashboard Owner lengkap.
- `api/index.js` : Backend Server Node.js/Express untuk membuat QRIS Tripay & menerima Webhook lunas otomatis.
- `package.json` : Daftar dependensi Node.js (`express`).
- `vercel.json` : Pengaturan routing HTTPS otomatis antara frontend dan API.
- `.env.example` : Contoh konfigurasi kunci rahasia Tripay & PIN Owner.

---

### 2. Cara Hosting & Membuat HTTPS (SSL) Gratis di Vercel
Tripay mewajibkan alamat website dan URL Callback/Webhook menggunakan **HTTPS** (sertifikat SSL aktif).
1. Ekstrak seluruh isi file `.zip` ini ke sebuah folder di komputer Anda.
2. Buat akun gratis di **https://github.com** dan **https://vercel.com** (login menggunakan GitHub).
3. Buat repository baru di GitHub bernama `hnnya-booth-online`, lalu unggah semua file hasil ekstrak ke repository tersebut.
4. Buka **Vercel -> Add New Project**, pilih repository `hnnya-booth-online`, lalu klik **Deploy**.
5. Dalam ±45 detik, website Anda langsung aktif dengan HTTPS gratis, misalnya:
   `https://hnnya-booth-online.vercel.app`
6. *(Opsional)* Jika ingin memakai domain sendiri (misal `hnnyabooth.my.id` atau `.com`), masuk ke **Vercel -> Settings -> Domains -> Add**, lalu arahkan DNS sesuai petunjuk Vercel. Sertifikat SSL HTTPS otomatis aktif gratis.

---

### 3. Cara Menyambungkan dengan Tripay (Sandbox & Produksi)
1. Daftar akun merchant di **https://tripay.co.id** dan selesaikan verifikasi identitas/rekening pencairan.
2. Buka menu **Merchant -> Pengaturan API** di Tripay, lalu salin 3 data berikut:
   - `TRIPAY_MERCHANT_CODE`
   - `TRIPAY_API_KEY`
   - `TRIPAY_PRIVATE_KEY`
3. Masuk ke dashboard proyek Anda di **Vercel -> Settings -> Environment Variables**, tambahkan variabel berikut:
   - `TRIPAY_ENV` = `sandbox` *(ubah ke `production` saat siap menerima uang asli)*
   - `TRIPAY_MERCHANT_CODE` = *(isi kode merchant Anda)*
   - `TRIPAY_API_KEY` = *(isi API Key Anda)*
   - `TRIPAY_PRIVATE_KEY` = *(isi Private Key Anda)*
   - `OWNER_PIN` = `050808`
   - `OWNER_GMAIL_WHITELIST` = `owner@hnnyabooth.id`
4. Klik **Redeploy** di Vercel agar konfigurasi aktif.
5. Buka dashboard **Tripay -> Merchant -> Edit -> URL Callback**, isi dengan:
   `https://domain-anda.vercel.app/api/qris/webhook`
6. Buka website Anda -> masuk ke **Owner -> Tab 1 (Pembayaran QRIS)** -> isi kolom **URL Backend Server HTTPS** dengan alamat Vercel Anda -> pilih **Produksi Live**.
