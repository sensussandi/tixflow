# Product Requirements Document (PRD): TixFlow — Hybrid Event & Concert Ticketing System

- **Working Name:** TixFlow *(dapat diubah sesuai branding portfolio)*
- **Target Portfolio Role:** Full-stack Engineer
- **Versi Dokumen:** 1.1 (Approved)
- **Status:** Approved

---

## 1. Ringkasan Eksekutif & Tujuan Portfolio

### 1.1 Latar Belakang Masalah
Sistem pemesanan tiket konser dan event memiliki tantangan rekayasa nyata yang tidak ditemui di aplikasi CRUD biasa:
1. **Race Condition & Overselling ("War Tiket"):** Ratusan hingga ribuan pembeli mencoba memesan kursi atau kuota terakhir di detik yang sama. Tanpa penguncian atomik, satu kursi bisa terjual ke lebih dari satu orang.
2. **Kurangnya Visibilitas Real-Time:** Pembeli sering memilih kursi yang ternyata sedang dalam proses pembayaran oleh orang lain, lalu gagal di akhir checkout.
3. **Orphan Hold (Kursi Menggantung):** Pembeli yang menutup tab sebelum membayar tidak boleh membuat kursi terkunci selamanya.
4. **Duplikasi Callback Pembayaran:** *Webhook* dari payment gateway bisa terkirim lebih dari sekali atau datang terlambat setelah batas waktu reservasi habis.
5. **Penipuan & Pemakaian Ulang Tiket:** E-ticket QR yang hanya berisi nomor urut mudah dipalsukan atau dipakai masuk berulang kali oleh orang berbeda.

### 1.2 Tujuan Produk & Nilai Jual Portfolio
**TixFlow** adalah aplikasi web pemesanan tiket event & konser dengan pemilihan tiket *hybrid* (kuota kategori *standing* + *interactive seat map* real-time untuk area *seated*), sistem *temporary hold* anti-*overselling*, pembayaran idempoten (mode *Payment Simulator* + *Midtrans Snap Sandbox*), serta validasi *e-ticket* QR *anti-replay* di pintu masuk.

Untuk *recruiter* dan *engineering manager*, proyek ini dirancang untuk membuktikan empat kompetensi utama **Full-stack Engineer** dalam demo kurang dari 2 menit:
- **Frontend Engineering:** *Interactive seat map* responsif dengan pembaruan status real-time, *countdown timer* tersinkronisasi server, dan *QR scanner* berbasis kamera web.
- **Backend & Concurrency:** Penguncian stok/kursi atomik (0% *overselling*), pelepasan otomatis saat kedaluwarsa, serta pemrosesan *webhook* yang aman dan idempoten.
- **Product & System Thinking:** Penanganan *edge case* dunia nyata (*late payment*, *duplicate webhook*, *duplicate check-in*, *anti-hoarding*).
- **Verifiability:** Dilengkapi uji konkurensi otomatis & skrip *load test* (k6) yang mendemonstrasikan simulasi "war tiket" secara terukur.

---

## 2. Pendekatan yang Dipertimbangkan (Approaches)

Sebelum menyusun spesifikasi ini, tiga pendekatan skala produk dipertimbangkan:

| Pendekatan | Ringkasan Cakupan | Trade-off | Keputusan |
| :--- | :--- | :--- | :--- |
| **Opsi A — Focused "War Tiket" MVP** | Pemesanan berbasis kuota tier saja, *hold* 10 menit, pembayaran, e-ticket QR, dan *scanner*. | Cepat selesai dan kuat di backend, tetapi sisi visual frontend terasa standar tanpa pemilihan kursi interaktif. | Tidak dipilih |
| **Opsi B — Hybrid Ticketing Showcase** | Kuota tier (*standing*) + *Interactive Seat Map* real-time (*seated*) + Organizer Dashboard + QR Gate Scanner + Dual-mode Payment. | Titik tengah optimal untuk Full-stack: kuat secara visual sekaligus dalam secara arsitektur. Butuh batasan *non-goals* ketat agar tetap realistis untuk proyek personal. | **Dipilih** |
| **Opsi C — Multi-Tenant SaaS Ticketing** | Semua fitur Opsi B ditambah pendaftaran banyak EO mandiri, *approval* admin platform, *voucher engine*, dan sistem *payout*. | Ruang lingkup terlalu lebar untuk portfolio personal; berisiko fitur inti kurang matang. | Tidak dipilih |

---

## 3. Goals, Non-Goals & Anti-Goals

### 3.1 Goals (Target Terukur)
1. **Zero Overselling:** 0 penjualan ganda pada uji konkurensi tinggi (target uji: 500 permintaan paralel memperebutkan 20 kursi/kuota menghasilkan tepat 20 reservasi sukses dan 480 penolakan bersih).
2. **Real-Time Seat Sync:** Perubahan status kursi (`AVAILABLE` ↔ `HELD` → `SOLD`) tampil di browser pengguna lain dalam waktu **< 500 ms** pada jaringan normal.
3. **Frictionless Portfolio Demo:** Pengunjung/recruiter dapat mencoba alur lengkap (*pilih kursi → bayar via simulator → dapat QR → scan check-in*) dalam **< 2 menit** tanpa kartu kredit dan tanpa mendaftar akun manual.
4. **Anti-Replay Check-In:** Setiap tiket hanya dapat berstatus `CHECKED_IN` tepat **1 kali**; pemindaian ulang ditolak secara atomik sambil menampilkan waktu *check-in* sebelumnya.

### 3.2 Non-Goals (Di Luar Cakupan v1)
- **Multi-Tenant EO & Payout:** Di v1 hanya ada satu workspace Organizer/Admin (tidak ada alur pendaftaran EO, verifikasi KYC, atau pencairan dana).
- **Custom Drag-and-Drop Venue Editor:** Organizer memilih dari *preset* tata letak venue, bukan menggambar peta kursi bebas.
- **File Upload / Object Storage:** Banner event menggunakan URL gambar atau *preset cover* bawaan agar infrastruktur v1 tetap ramping (PostgreSQL + Redis tanpa S3/MinIO).
- **Resale / Secondary Ticket Marketplace & Transfer Tiket:** Tiket terikat pada transaksi pembeli di v1.
- **Automated Refund, Reschedule & In-App Re-Issue:** Tidak ada pengembalian dana otomatis lewat gateway atau penerbitan ulang kursi otomatis untuk *late payment* (cukup penandaan manual selesai oleh Organizer).
- **Promo Code / Dynamic Surge Pricing:** Harga per tier bersifat tetap selama event dipublikasikan.
- **Virtual Waiting Room (Queue):** Pengaturan antrean sebelum masuk halaman event masuk ke roadmap v2.
- **Aplikasi Mobile Native:** Web responsif (mobile-first) sudah mencukupi untuk pembeli dan petugas scanner.

### 3.3 Anti-Goals (Kegagalan Kritis Meski Fitur Berjalan)
- Terjadi *overselling* atau dua order aktif mengunci kursi yang sama pada skenario balapan (*race condition*).
- Kursi terkunci permanen (*orphan lock*) saat pembeli menutup tab atau server sempat restart.
- *Webhook* duplikat dari payment gateway menerbitkan e-ticket ganda atau mengubah total pemasukan dua kali.
- Reviewer portfolio terhambat saat mencoba checkout karena sistem mewajibkan kartu kredit asli, atau dua recruiter yang mencoba live demo bersamaan saling memblokir karena memakai satu akun demo yang sama.

---

## 4. Peran Pengguna & Hak Akses (Roles & RBAC)

| Role | Hak Akses & Aktivitas Utama |
| :--- | :--- |
| **Guest (Belum Login)** | Menjelajahi katalog event yang berstatus `PUBLISHED`/`SOLD_OUT`, mencari & memfilter event, melihat detail event, harga tier, sisa stok, dan *seat map* (mode baca). Diarahkan login saat klik reservasi. |
| **Buyer (Pembeli)** | Registrasi/login, memilih tiket (kuota & kursi), melakukan reservasi sementara (10 menit), mengisi/mengonfirmasi data pemesan di checkout, menyelesaikan pembayaran, membatalkan order `PENDING`, melihat riwayat order & halaman e-ticket QR, serta mencetak/mengunduh e-ticket. |
| **Organizer (Admin / Panitia)** | Mengelola event (buat, ubah, publikasikan, tutup), melihat dashboard penjualan & okupansi real-time, melihat daftar peserta/order, menandai order `LATE_PAYMENT_REVIEW` sebagai `RESOLVED_OFFLINE`, melakukan *revoke* tiket secara manual, serta mengakses halaman **QR Gate Scanner** untuk *check-in* peserta. |

### 4.1 Isolasi & Proteksi Live Demo Mode (`ENABLE_DEMO_AUTH=true`)
*(Keputusan arsitektur untuk live demo portfolio)*
- **Quick Demo Buyer (Ephemeral Per-Session):** Mengklik "Masuk sebagai Demo Buyer" membuat akun buyer *ephemeral* unik untuk sesi browser tersebut (mis. `demo-buyer-<random>@demo.tixflow.local`). Dengan demikian, satu recruiter yang membuka dua jendela browser (normal + incognito) — atau dua recruiter bersamaan — tidak saling bentrok pada batas 1 order `PENDING` dan dapat langsung melihat kursi berubah menjadi `HELD` secara real-time di jendela sebelahnya.
- **Quick Demo Organizer (Protected Seeded Events):** Akun Demo Organizer dapat membuat event baru, melihat dashboard, dan mengetes QR Scanner secara penuh, tetapi event contoh bawaan (*seeded showcase events*, `is_demo_protected = true`) dilindungi dari penghapusan agar katalog demo tetap terjaga. Untuk deployment demo publik, disediakan skrip/cron reset data demo berkala (mis. setiap 24 jam).

---

## 5. Kebutuhan Fungsional (Functional Requirements)

### FR-1: Event Discovery & Detail Page
1. **Katalog Event:** Menampilkan daftar event dengan status `PUBLISHED` atau `SOLD_OUT` (event `DRAFT` hanya tampil untuk Organizer; `ENDED` dapat dilihat di tab arsip).
2. **Pencarian & Filter:** Pencarian teks (judul event, artis, lokasi/kota), filter kategori (Konser, Festival, Teater, Seminar), rentang tanggal, dan urutan (Terdekat, Harga Terendah, Populer).
3. **Halaman Detail Event:**
   - Informasi utama: poster/banner, judul, deskripsi, tanggal & jam mulai/selesai, lokasi venue, status ketersediaan.
   - Daftar **Ticket Tiers** (harga, tipe `QUOTA` atau `SEATED`, sisa ketersediaan real-time).
   - Peta venue interaktif untuk tier bertipe `SEATED` (ditampilkan otomatis jika event memiliki tier `SEATED`).

### FR-2: Hybrid Ticket Selection & Real-Time Interactive Seat Map
1. **Dukungan Mode Event Fleksibel:** Setiap event dapat dikonfigurasi sebagai **`QUOTA`-only** (tanpa peta kursi), **`SEATED`-only** (tanpa zona standing), atau **`HYBRID`** (gabungan keduanya).
   - **Quota-Based (`QUOTA`):** Contoh *Festival Standing*, *Early Bird*. Pembeli memilih kuantitas dengan tombol `- / +`.
   - **Seat-Based (`SEATED`):** Contoh *VIP Seated*, *Tribune*. Pembeli memilih nomor kursi spesifik (mis. `A-01`, `A-02`) pada peta venue interaktif (berbasis SVG/CSS Grid).
2. **Status Visual Kursi (Aksesibel — Warna + Ikon/Label):**
   - `AVAILABLE`: Dapat diklik/dipilih.
   - `SELECTED`: Sedang dipilih di keranjang lokal pembeli saat ini (belum dikunci di server hingga klik "Lanjut ke Checkout").
   - `HELD`: Sedang dikunci sementara oleh pembeli lain (tidak dapat dipilih, tampil status terkunci).
   - `SOLD`: Sudah terjual permanen (tidak dapat dipilih).
3. **Pembaruan Real-Time:** Saat pembeli lain mengunci (`HELD`), membeli (`SOLD`), atau melepas (`AVAILABLE`) kursi/kuota, seluruh klien yang membuka halaman event tersebut menerima pembaruan secara otomatis melalui **Server-Sent Events (SSE)** tanpa memuat ulang halaman.
4. **Batasan Pemesanan:**
   - Maksimal **4 tiket per transaksi** (gabungan dari kuota dan/atau kursi pada **satu event yang sama**; tidak mendukung multi-event dalam 1 checkout).
   - Maksimal **1 order berstatus `PENDING` aktif per pembeli per event** untuk mencegah penimbunan kursi (*anti-hoarding*). Jika pembeli sudah memiliki order `PENDING` pada event tersebut, UI menampilkan banner untuk melanjutkan pembayaran atau membatalkan order sebelumnya.

### FR-3: Temporary Hold & Anti-Overselling Engine
1. **Reservasi Atomik (All-or-Nothing) — Langkah 1 (`POST /api/orders/reserve`):**
   - Saat pembeli menekan **"Lanjut ke Checkout"**, backend memvalidasi seluruh item dalam satu transaksi atomik:
     - Untuk item `SEATED`: mengurutkan `seat_id` secara menaik (`ORDER BY id ASC`) untuk mencegah *deadlock*, memastikan seluruh kursi berstatus `AVAILABLE` (atau `HELD` dengan `held_until < NOW()`), lalu mengubahnya menjadi `HELD` dengan `held_by_order_id` dan `held_until = NOW() + 10 menit`.
     - Untuk item `QUOTA`: memastikan `available_quota >= qty`, lalu mengurangi `available_quota` secara atomik (`UPDATE ... WHERE available_quota >= qty`).
   - Membuat record `orders` berstatus `PENDING` (mengisi default `contact_name` & `contact_email` dari profil akun pembeli) dan mengembalikan `order_id`, `expires_at`, serta `server_time` — **belum** memanggil payment gateway.
   - Jika satu saja kursi/kuota tidak mencukupi, seluruh reservasi dibatalkan (*rollback*), tidak ada perubahan sebagian, dan API mengembalikan HTTP `409 Conflict` beserta detail item mana yang gagal agar UI menyegarkan peta kursi.
2. **Durasi Hold & Countdown Timer:**
   - Durasi kunci standar: **10 menit (600 detik)**.
   - Frontend menampilkan *countdown* berdasarkan `expires_at` dari server (dengan kompensasi *clock skew* menggunakan `server_time` dari response API).
3. **Auto-Release (Pencegahan Orphan Lock):**
   - **Pembatalan Manual:** Pembeli dapat klik "Batalkan Pesanan" saat `PENDING` → status order menjadi `CANCELLED`, kursi & kuota segera dilepas, dan event `AVAILABLE` disiarkan via SSE.
   - **Kedaluwarsa Otomatis:** Background worker berjalan berkala (setiap 10 detik) mencari order `PENDING` dengan `expires_at <= NOW()`, mengubah status menjadi `EXPIRED`, mengembalikan kuota & mengubah kursi terkait kembali ke `AVAILABLE`, lalu menyiarkan pembaruan SSE.
   - **Lazy Expiry Safety Net:** Selain worker, query ketersediaan dan operasi reservasi turut memeriksa `expires_at < NOW()` sehingga tidak ada kursi yang bisa terkunci selamanya jika worker sempat terhenti.

### FR-4: Checkout & Dual-Mode Payment (Simulator + Midtrans Snap Sandbox)
1. **Halaman Checkout & Inisiasi Pembayaran — Langkah 2 (`/checkout/:orderId` & `POST /api/orders/:id/pay`):**
   - Menampilkan rincian tiket (tier, nomor kursi/jumlah), subtotal, biaya layanan (5% flat, ditampilkan transparan), total pembayaran, dan *countdown timer*.
   - Menampilkan form **1 data pemesan per order** (`contact_name` & `contact_email`), otomatis terisi dari profil akun login dan dapat diubah sebelum bayar. Data ini akan disalin sebagai identitas pemegang tiket saat e-ticket diterbitkan.
   - Saat pembeli klik **"Bayar Sekarang"**, backend memvalidasi order masih `PENDING` dan belum melewati `expires_at`, menyimpan `contact_name`/`contact_email`, memanggil `PaymentProvider.createSession()`, menyimpan `payment_ref`, lalu mengembalikan `payment_url` (atau Snap token) ke frontend. Jika tombol ditekan ulang pada order yang sudah punya `payment_ref` valid, server mengembalikan sesi pembayaran yang sama secara idempoten.
2. **Abstraksi Pembayaran (`PaymentProvider` Interface):**
   Dipilih melalui konfigurasi environment (`PAYMENT_PROVIDER=simulator | midtrans`), dengan desain interface yang tetap mudah diperluas ke provider lain di masa depan:
   - **Mode 1 — Built-in Payment Simulator (Default untuk Demo Portfolio):**
     - Mengarahkan pembeli ke halaman simulasi pembayaran internal (`/mock-pay/:paymentRef`) yang meniru halaman payment gateway.
     - Menyediakan tombol aksi interaktif yang mengirimkan *signed webhook* asli ke endpoint `/api/webhooks/payment/simulator`:
       1. **Bayar Berhasil (`Simulate Success`)** — mensimulasikan pembayaran lunas.
       2. **Pembayaran Gagal (`Simulate Failed`)** — mensimulasikan transaksi ditolak.
       3. **Simulasikan Kedaluwarsa (`Simulate Expired`)** — mempercepat status expired.
       4. **Kirim Webhook Duplikat (`Trigger Duplicate Webhook`)** — mengirim ulang payload sukses dengan `provider_event_id` yang sama untuk membuktikan *idempotency* secara langsung.
   - **Mode 2 — Midtrans Snap Sandbox:**
     - Membuat transaksi melalui Midtrans Snap Sandbox API (menyetel custom expiry agar selaras dengan sisa `expires_at` order), menampilkan Snap popup/redirect, dan menerima notifikasi HTTP webhook pada `/api/webhooks/payment/midtrans`.
3. **Keamanan & Idempotensi Webhook (Per-Provider Adapter):**
   Karena tiap penyedia pembayaran memiliki skema autentikasi dan format payload berbeda, verifikasi signature dan ekstraksi *idempotency key* dienkapsulasi di dalam masing-masing adapter `PaymentProvider`:
   - **Simulator Adapter:** Verifikasi `HMAC-SHA256` (*timing-safe*) pada header `X-Simulator-Signature` + *idempotency key* langsung dari `provider_event_id`.
   - **Midtrans Adapter:** Verifikasi `SHA-512(order_id + status_code + gross_amount + serverKey)` (*timing-safe*) terhadap `signature_key` + *idempotency key* komposit dari `transaction_id + ":" + transaction_status` (atau `order_id + ":" + transaction_status + ":" + status_code`).
   - **Idempotency Log:** Setiap `(provider, idempotency_key)` dicatat di `payment_webhook_logs` dengan constraint `UNIQUE`. Jika webhook duplikat tiba, server langsung membalas HTTP `200 OK` tanpa efek samping ulang.
   - **Penanganan Late Payment (Edge Case Penting):** Jika webhook sukses tiba saat order sudah berstatus `EXPIRED`, sistem **TIDAK BOLEH** memaksa mengklaim kursi yang mungkin sudah dibeli orang lain. Sistem mengubah status order menjadi `LATE_PAYMENT_REVIEW`, mencatat log audit, dan memunculkan peringatan di Organizer Dashboard untuk tindak lanjut offline (refund manual). Order `LATE_PAYMENT_REVIEW` **tidak dihitung** dalam KPI *Confirmed Gross Revenue*; Organizer dapat menandainya menjadi `RESOLVED_OFFLINE` disertai catatan resolusi (`resolution_note`).

### FR-5: E-Ticket Generation & Anti-Replay QR Check-In
1. **Penerbitan E-Ticket:**
   - Saat order bertransisi dari `PENDING` → `PAID`, sistem menerbitkan tepat 1 entitas `Ticket` untuk setiap unit tiket dalam order tersebut (termasuk nomor kursi masing-masing untuk tier `SEATED`), dengan `owner_name` dan `owner_email` diambil dari `orders.contact_name` dan `orders.contact_email`.
   - Setiap tiket memiliki:
     - `ticket_code` unik yang mudah dibaca manusia (format: `TIX-XXXX-XXXX`).
     - Payload QR bertanda tangan digital (compact token berisi `ticket_id`, `event_id`, dan `HMAC-SHA256` signature) agar tidak dapat dipalsukan dengan menebak urutan ID.
2. **Halaman "Tiket Saya" (Buyer):**
   - Menampilkan daftar tiket aktif & lampau, detail event, nomor kursi/kategori, kode QR resolusi tajam, status (`VALID`, `CHECKED_IN`, `CANCELLED`), dan tombol **Cetak / Simpan PDF** (*browser print-friendly layout*).
3. **QR Gate Scanner (Organizer):**
   - Halaman khusus panitia (`/organizer/events/:id/checkin`) yang mengakses kamera perangkat via browser (WebRTC) + kolom **input manual `ticket_code`** sebagai cadangan jika kamera bermasalah.
   - **Validasi Atomik di Backend (`POST /api/checkin/verify`):**
     - Verifikasi signature QR (`HMAC-SHA256` *timing-safe*) dan kecocokan `event_id` dengan event yang sedang di-scan.
     - Lakukan update atomik: `UPDATE tickets SET status = 'CHECKED_IN', checked_in_at = NOW(), checked_in_by = $staffId WHERE id = $ticketId AND status = 'VALID'`.
   - **Respon UI (Visual + Audio Feedback):**
     - **Hijau (`SUCCESS`):** "Tiket Valid — Silakan Masuk" + tampil nama pemegang tiket, tier, dan nomor kursi.
     - **Kuning/Merah (`ALREADY_USED`):** "Tiket Sudah Digunakan!" + tampil jam *check-in* sebelumnya (`checked_in_at`) untuk mencegah pemakaian ulang.
     - **Merah (`CANCELLED` / `INVALID`):** "Tiket Dibatalkan" (jika `status = CANCELLED`) atau "Tiket Tidak Valid / Salah Event" (jika signature salah atau milik event lain).

### FR-6: Organizer Dashboard & Manajemen Event
1. **Ringkasan Analitik Real-Time:**
   - KPI Cards per event: Total Tiket Terjual (`PAID`) vs Kapasitas, Persentase Okupansi, **Confirmed Gross Revenue** (hanya dari order `PAID`), Progres *Check-In* (Hadir vs Terjual), serta badge peringatan terpisah bila ada order berstatus `LATE_PAYMENT_REVIEW`.
   - Grafik penjualan per tier, daftar transaksi terbaru (termasuk tombol **"Tandai Selesai Offline"** + input catatan untuk order `LATE_PAYMENT_REVIEW`), serta daftar peserta.
2. **Manual Ticket Revoke (Pembatalan Tiket Individual):**
   - Pada daftar peserta, Organizer dapat melakukan aksi **Revoke / Batalkan Tiket** pada tiket berstatus `VALID` → mengubah status tiket menjadi `CANCELLED` (tanpa refund otomatis dan tanpa membuka ulang kursi agar riwayat audit tetap bersih). Tiket yang dibatalkan otomatis ditolak oleh QR Gate Scanner.
3. **Manajemen Event, Banner & Preset Venue Layout:**
   - Membuat & mengedit event (`DRAFT` → `PUBLISHED` → `ENDED`).
   - **Banner Event:** Organizer memilih dari koleksi *preset cover* bawaan atau memasukkan URL gambar eksternal (`banner_url`).
   - **Preset Venue Layout Deterministik (Fixed Zone-to-Row Mapping):**
     - *Preset 1 — Intimate Theater (40 kursi seated):* Zona `VIP Seated` (Baris A–B, 16 kursi), Zona `Regular Seated` (Baris C–E, 24 kursi), plus opsional Zona `Standing` (kuota bebas).
     - *Preset 2 — Concert Hall (96 kursi seated):* Zona `VIP Seated` (Baris A–C, 36 kursi), Zona `Tribune Seated` (Baris D–H, 60 kursi), plus opsional Zona `Festival Standing` (kuota bebas).
     - *Preset 3 — Open Field / Standing Only:* Tanpa peta kursi, hanya tier `QUOTA` (mis. Early Bird, Presale, Festival).
     - Organizer cukup mengaktifkan/menonaktifkan zona yang diinginkan dan mengisi harga (serta kuota untuk zona `QUOTA`), sehingga generator kursi dan renderer SVG tetap deterministik dan rapi.
   - **Aturan Edit Event:** Setelah event berstatus `PUBLISHED` dan sudah ada tiket terjual/di-hold, preset venue tidak boleh diubah, tier yang sudah dipakai tidak boleh dihapus, dan kuota tidak boleh diturunkan di bawah jumlah yang sudah terjual/di-hold.

---

## 6. Siklus Hidup & Alur Sistem (State Machines & Sequence)

### 6.1 Siklus Hidup Order (Order State Machine)

```mermaid
stateDiagram-v2
    [*] --> PENDING : Reserve berhasil (Hold 10 menit)
    PENDING --> PAID : Webhook sukses (dalam batas waktu)
    PENDING --> CANCELLED : Pembeli membatalkan manual
    PENDING --> FAILED : Webhook pembayaran gagal
    PENDING --> EXPIRED : Batas waktu 10 menit habis (Auto-release)
    EXPIRED --> LATE_PAYMENT_REVIEW : Webhook sukses datang terlambat
    LATE_PAYMENT_REVIEW --> RESOLVED_OFFLINE : Organizer menandai selesai + catatan
    PAID --> [*]
    CANCELLED --> [*]
    FAILED --> [*]
    RESOLVED_OFFLINE --> [*]
```

### 6.2 Siklus Hidup Kursi (Seat State Machine)

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE : Event dibuat dari Preset Layout
    AVAILABLE --> HELD : Reservasi atomik (Order PENDING)
    HELD --> SOLD : Order menjadi PAID
    HELD --> AVAILABLE : Order CANCELLED / FAILED / EXPIRED
    SOLD --> [*]
```

### 6.3 Alur End-to-End Pemesanan (2-Step Checkout) & Check-In

```mermaid
sequenceDiagram
    actor Buyer
    participant Web as Frontend (Next.js)
    participant API as Backend API
    participant Redis as Redis (Pub/Sub & Rate Limit)
    participant DB as PostgreSQL
    participant Pay as Simulator / Midtrans Snap
    actor Staff as Organizer (QR Scanner)

    Buyer->>Web: Pilih kursi VIP + kuota Festival, klik Lanjut ke Checkout
    Web->>API: POST /api/orders/reserve
    API->>DB: BEGIN TX -> Lock seats (ORDER BY id ASC) & decrement quota -> Create Order (PENDING, +10m)
    DB-->>API: Commit sukses
    API->>Redis: Publish seat_update (HELD)
    Redis-->>Web: SSE broadcast ke semua klien di event sama
    API-->>Web: 201 Created (order_id, expires_at, server_time)

    Buyer->>Web: Konfirmasi nama/email pemesan di Checkout, klik Bayar Sekarang
    Web->>API: POST /api/orders/:id/pay (contact_name, contact_email)
    API->>DB: Validasi PENDING & belum expired -> Simpan contact info
    API->>Pay: PaymentProvider.createSession(order)
    Pay-->>API: payment_ref + payment_url
    API-->>Web: 200 OK (payment_url)

    Buyer->>Pay: Selesaikan pembayaran (Simulator / Midtrans Snap)
    Pay->>API: POST /api/webhooks/payment/:provider
    API->>API: Provider.verifyWebhook() & extractIdempotencyKey()
    API->>DB: Insert payment_webhook_logs (UNIQUE idempotency_key)
    API->>DB: BEGIN TX -> Order PENDING->PAID, Seats HELD->SOLD, Issue Signed Tickets
    API->>Redis: Publish seat_update (SOLD)
    API-->>Pay: 200 OK

    Buyer->>Web: Buka halaman "Tiket Saya" (Tampil QR Code)
    Staff->>Web: Scan QR Code di pintu masuk
    Web->>API: POST /api/checkin/verify (qr_payload, event_id)
    API->>DB: Verify HMAC & atomic UPDATE tickets VALID->CHECKED_IN
    API-->>Web: 200 OK (VALID + info pemegang) / 409 (ALREADY_USED) / 400 (CANCELLED/INVALID)
```

---

## 7. Model Data Inti (High-Level Schema)

Entitas dan *database constraints* kunci untuk menjamin integritas data di lapisan penyimpanan:

| Tabel | Kolom Utama | Constraint & Index Kritis |
| :--- | :--- | :--- |
| `users` | `id`, `name`, `email`, `password_hash`, `role` (`BUYER` \| `ORGANIZER`), `is_ephemeral`, `created_at` | `UNIQUE(email)` |
| `events` | `id`, `organizer_id`, `slug`, `title`, `description`, `category`, `venue_name`, `city`, `banner_url`, `start_at`, `end_at`, `venue_preset`, `is_demo_protected`, `status` (`DRAFT`\|`PUBLISHED`\|`SOLD_OUT`\|`ENDED`) | `UNIQUE(slug)`, Index pada `(status, start_at)` |
| `ticket_tiers` | `id`, `event_id`, `name`, `zone_key`, `type` (`QUOTA`\|`SEATED`), `price_idr`, `total_quota`, `available_quota`, `is_active`, `sort_order` | `CHECK(available_quota >= 0)`, `CHECK(available_quota <= total_quota)` |
| `seats` | `id`, `event_id`, `tier_id`, `section`, `row_label`, `seat_number`, `status` (`AVAILABLE`\|`HELD`\|`SOLD`), `held_by_order_id`, `held_until`, `version` | `UNIQUE(event_id, section, row_label, seat_number)`, Index pada `(event_id, status)` |
| `orders` | `id`, `order_code`, `user_id`, `event_id`, `contact_name`, `contact_email`, `subtotal_idr`, `service_fee_idr`, `total_idr`, `status`, `expires_at`, `payment_provider`, `payment_ref`, `payment_url`, `paid_at`, `resolution_note`, `resolved_at`, `created_at` | `UNIQUE(order_code)`, Partial Unique Index: `UNIQUE(user_id, event_id) WHERE status = 'PENDING'` (menjamin max 1 order pending per user per event) |
| `order_items` | `id`, `order_id`, `tier_id`, `seat_id` (nullable untuk `QUOTA`), `quantity`, `unit_price_idr` | `CHECK(quantity > 0)` |
| `tickets` | `id`, `order_id`, `event_id`, `tier_id`, `seat_id` (nullable), `owner_name`, `owner_email`, `ticket_code`, `qr_signature`, `status` (`VALID`\|`CHECKED_IN`\|`CANCELLED`), `checked_in_at`, `checked_in_by`, `cancelled_at` | `UNIQUE(ticket_code)`, Index pada `(event_id, status)` |
| `payment_webhook_logs` | `id`, `provider`, `idempotency_key`, `order_id`, `event_type`, `payload_json`, `processed_at`, `result_status` | `UNIQUE(provider, idempotency_key)` (menjamin idempotency per provider) |

---

## 8. Persyaratan Non-Fungsional (Non-Functional Requirements)

1. **Integritas Data & Konkurensi:**
   - Menggunakan **PostgreSQL row-level locking (`SELECT ... FOR UPDATE`) / atomic conditional update** sebagai *source of truth* yang dikombinasikan dengan **Redis** untuk rate limiting, worker scheduling, dan *Pub/Sub* real-time.
   - Seluruh operasi reservasi kursi mengurutkan `seat_id` secara konsisten (`ORDER BY id ASC`) sebelum mengunci baris di DB untuk mencegah **deadlock** saat dua user memilih kombinasi kursi yang bersilangan (mis. User 1 pilih A1+A2, User 2 pilih A2+A1).
2. **Performa & Real-Time:**
   - Waktu respons p95 untuk katalog event < 200 ms, reservasi tiket < 400 ms.
   - Broadcast pembaruan kursi lewat SSE mencapai klien lain dalam < 500 ms.
   - Jika koneksi SSE terputus, browser otomatis *reconnect* dan mengambil snapshot status kursi terbaru agar state tidak pernah tertinggal.
3. **Keamanan:**
   - Autentikasi berbasis HTTP-only `Secure` Cookie (JWT / session) + hashing password menggunakan `bcrypt` atau `argon2`.
   - Otorisasi berbasis role (RBAC) di setiap endpoint Organizer dan validasi kepemilikan (*ownership check*) agar Buyer A tidak dapat melihat order/QR milik Buyer B.
   - Rate limiting pada endpoint sensitif (`/auth/login`, `/orders/reserve`, `/checkin/verify`) berbasis IP dan user ID via Redis.
   - Verifikasi kriptografis (*timing-safe comparison*) pada webhook pembayaran per adapter dan pada payload QR tiket.
4. **Kualitas UX & Responsivitas:**
   - *Mobile-first responsive design* (terutama halaman pemilihan kursi yang dapat di-zoom/pan ringan di layar kecil, halaman e-ticket QR, dan halaman QR Scanner).
   - Indikator status kursi memadukan warna, ikon, dan tooltip teks agar ramah bagi pengguna buta warna.
5. **Observabilitas & Kemudahan Menjalankan Proyek:**
   - Structured JSON logging untuk setiap transisi order, kegagalan lock, penerimaan webhook, dan aktivitas check-in.
   - Satu perintah (`docker compose up`) untuk menjalankan PostgreSQL, Redis, dan aplikasi secara lokal lengkap dengan *seed data* 3 contoh konser realistis.

---

## 9. Rekomendasi Tech Stack (Modern Full-Stack Portfolio)

Stack berikut direkomendasikan karena relevan dengan industri saat ini, *type-safe* end-to-end, dan kuat untuk didemokan pada wawancara *Full-stack Engineer* *(dapat disesuaikan bila kamu lebih nyaman dengan stack lain)*:

| Lapisan | Teknologi Rekomendasi | Alasan Pemilihan |
| :--- | :--- | :--- |
| **Frontend** | **Next.js (App Router) + TypeScript + Tailwind CSS + shadcn/ui** | SSR untuk SEO halaman katalog event, ekosistem UI modern yang cepat dipoles, dan *shared types* dengan backend. |
| **Backend API** | **Node.js + Fastify (atau NestJS) + TypeScript** | Pemisahan API & real-time SSE yang bersih, performa tinggi, mudah diuji dan di-deploy sebagai service terpisah maupun monorepo. |
| **Database & ORM** | **PostgreSQL + Drizzle ORM (atau Prisma)** | Mendukung transaksi ACID, `SELECT FOR UPDATE`, `CHECK` constraints, dan *partial unique index* yang krusial untuk anti-*overselling*. |
| **Cache, Pub/Sub & Worker** | **Redis + BullMQ (atau lightweight interval worker)** | Menangani *real-time broadcast* SSE via Redis Pub/Sub, rate limiting, dan *auto-release* order kedaluwarsa. |
| **Real-Time Transport** | **Server-Sent Events (SSE)** | Lebih ringan dari WebSocket penuh untuk *one-way broadcast* peta kursi, ramah HTTP/2 & reverse proxy, serta punya *auto-reconnect* bawaan browser. |
| **Payment Gateway** | **Built-in Simulator + Midtrans Snap Sandbox** | Demo instan tanpa kartu kredit via Simulator, ditambah integrasi gateway lokal paling umum di Indonesia. |
| **QR & Scanner** | `qrcode` (generator) + `html5-qrcode` (scanner kamera web) | Ringan, berjalan langsung di browser mobile/desktop tanpa aplikasi tambahan. |
| **Testing & Benchmark** | **Vitest** (unit & concurrency test) + **Playwright** (E2E) + **k6** (load test war tiket) | Bukti konkret kualitas engineering di README & wawancara teknis. |
| **Deployment** | **Docker Compose** (lokal) + **Vercel** (web) + **Railway/Render** (API) + **Neon** (Postgres) + **Upstash** (Redis) | Tersedia *free/hobby tier* yang mudah diakses publik oleh recruiter. |

---

## 10. Roadmap Implementasi & Deliverables Portfolio

### Fase 1 — Fondasi & Katalog Event
- Setup monorepo, PostgreSQL schema + migrasi, Docker Compose, dan *seed data* (Demo Organizer, 3 event konser contoh dengan variasi preset `HYBRID`, `SEATED`-only, dan `QUOTA`-only).
- Autentikasi (Register/Login + Quick Demo Login *ephemeral buyer* & *protected organizer*), RBAC, Katalog Event, Pencarian/Filter, dan Halaman Detail Event.

### Fase 2 — Hybrid Ticketing Engine & Real-Time Seat Map
- Implementasi UI *Interactive Seat Map* (SVG/Grid berbasis 3 preset deterministik) + pemilih kuota kategori.
- Engine reservasi atomik (`POST /api/orders/reserve` dengan `ORDER BY id ASC`, `SELECT FOR UPDATE`, partial unique index anti-hoarding, batas 4 tiket/order).
- SSE endpoint + Redis Pub/Sub untuk pembaruan status kursi real-time antar tab browser.
- Background expiry worker + *lazy expiry check* untuk pelepasan otomatis setelah 10 menit.

### Fase 3 — Checkout, Pembayaran, E-Ticket & QR Check-In
- Halaman Checkout 2-langkah (konfirmasi 1 data pemesan per order + `POST /api/orders/:id/pay`).
- `PaymentProvider` adapter: **Built-in Payment Simulator** (lengkap dengan tombol *Success / Failed / Expired / Duplicate Webhook*) + **Midtrans Snap Sandbox**.
- Endpoint webhook per provider (`/api/webhooks/payment/:provider`), verifikasi signature per adapter, tabel idempotensi, dan penanganan *late payment* (`LATE_PAYMENT_REVIEW` → `RESOLVED_OFFLINE`).
- Penerbitan e-ticket QR bertanda tangan digital, halaman "Tiket Saya" + cetak PDF.
- **Organizer Dashboard** (analitik penjualan, daftar peserta + *manual revoke ticket*) & **QR Gate Scanner** dengan validasi *anti-replay*.

### Fase 4 — Pengujian Konkurensi & Poles Portfolio
- Integration test paralel (memastikan 0% *overselling* dan 0% *double check-in*) + E2E test Playwright.
- Skrip **k6 "War Tiket" Load Test** (500 virtual users memperebutkan 20 tiket) beserta dokumentasi hasil benchmark (screenshot/grafik) di `README.md`.
- Deploy live demo publik (termasuk jadwal reset data demo berkala), lengkapi `README.md` dengan diagram arsitektur, alur demo 2 menit, dan penjelasan keputusan teknis (*trade-offs*).

---

## 11. Ringkasan Keputusan & Ruang Penyesuaian

### Keputusan Produk yang Sudah Disepakati
- **Fokus Portfolio & Domain:** Full-stack Engineer — Event & Konser (*Opsi B: Hybrid Ticketing Showcase*).
- **Pembayaran v1:** Built-in Payment Simulator (default demo) + **Midtrans Snap Sandbox**.
- **Data Pemegang Tiket:** 1 data pemesan (`contact_name`, `contact_email`) per order, terisi otomatis dari profil login dan dapat diubah di halaman Checkout.

### Keputusan Arsitektur & Default Tambahan (Dapat Dikoreksi Sebelum Implementasi)
1. **Nama produk sementara:** `TixFlow`.
2. **Batas pembelian & timer:** Maksimal 4 tiket per transaksi (1 event), maksimal 1 order `PENDING` aktif per pembeli per event, durasi hold **10 menit**, biaya layanan **5% flat**.
3. **Verifikasi webhook & idempotency per adapter:** Simulator memakai HMAC-SHA256 + `provider_event_id`; Midtrans memakai `SHA-512` (`signature_key`) + kunci komposit `transaction_id:transaction_status`.
4. **Penanganan `LATE_PAYMENT_REVIEW`:** Tidak masuk ke KPI *Confirmed Gross Revenue*; Organizer menandainya selesai secara manual (`RESOLVED_OFFLINE` + catatan) tanpa re-issue kursi otomatis.
5. **Isolasi Live Demo:** Tombol *Quick Demo Buyer* membuat akun *ephemeral* per sesi (supaya tes 2 tab real-time & multi-recruiter tidak saling bentrok), sedangkan *Demo Organizer* tidak dapat menghapus event contoh bawaan.
6. **Preset Venue Deterministik & Banner:** 3 preset venue tetap (*Intimate Theater*, *Concert Hall*, *Open Field*) yang mendukung mode `HYBRID`, `SEATED`-only, atau `QUOTA`-only; banner menggunakan URL gambar atau *preset cover* bawaan tanpa object storage.
7. **Revoke Tiket Manual:** Organizer dapat membatalkan tiket `VALID` → `CANCELLED` (tanpa refund otomatis / re-open kursi) agar seluruh status QR Scanner (`VALID`, `ALREADY_USED`, `CANCELLED/INVALID`) dapat didemokan.
8. **Tech stack rekomendasi:** TypeScript Monorepo (Next.js + Fastify + PostgreSQL + Redis + SSE).
