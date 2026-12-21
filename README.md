# Mazy Store Telegram

Bot toko digital dengan Node.js 26, Express, Telegram Bot API, dan Cloudflare D1 REST. Tidak memerlukan Worker, payment gateway, domain, atau webhook publik.

## Memperbarui bot WhatsApp yang sudah ada

1. Hentikan bot lama. Cadangkan D1, direktori data WA, `.env`, serta DATA_KEY. Branch cadangan kode tidak menggantikan backup database atau data lokal.
2. Jalankan `git pull origin main`, lalu `npm ci --omit=dev` memakai Node.js 26.
3. Buat bot baru melalui [BotFather](https://t.me/BotFather), lalu tambahkan tiga konfigurasi berikut pada `.env` yang sudah ada:

```dotenv
TELEGRAM_BOT_TOKEN=token-dari-botfather
ADMIN_TELEGRAM_USERNAME=username-akun-pribadi-tanpa-at
ADMIN_TELEGRAM_ID=id-numerik-akun-pribadi
TELEGRAM_DATA_DIR=./data/telegram
```

Username admin adalah akun pribadi yang menerima CLAIM, bukan username bot. Jangan mengganti DATA_KEY atau konfigurasi D1/QRIS. ADMIN_NUMBER, PAIRING_NUMBER, dan DATA_DIR lama tidak dipakai oleh versi Telegram; biarkan direktori WA lama tetap tersimpan.

4. Untuk mengetahui ID admin, isi token dan username akun pribadimu dahulu, lalu jalankan `npm run telegram:id` saat bot panel berhenti. Kirim `/start` ke bot dari akun dengan username tersebut. Salin ID numerik yang ditampilkan ke ADMIN_TELEGRAM_ID. Gunakan perintah ini hanya pada pengaturan awal bot baru.
5. Jalankan `npm start`. Admin dan pelanggan membuka bot lalu menekan Start. Gunakan `/admin` untuk pengelolaan.

Tidak ada migrasi D1, seed ulang, atau deploy Worker untuk perpindahan ini. Data produk, stok terenkripsi, snapshot, dan ID pesanan dipertahankan. Pelanggan Telegram memakai identitas `tg:<user_id>` dan tidak otomatis ditautkan ke nomor WhatsApp.

Riwayat WhatsApp tetap dapat dibaca dari menu admin, tetapi tidak dapat diubah atau diposting ulang sebagai testimoni Telegram. Pelanggan WA tidak masuk jumlah pelanggan atau broadcast Telegram. Semua transaksi WA diasumsikan sudah selesai sebelum perpindahan.

## Instalasi baru

Jalankan `npm install`, kemudian `npm run setup`. Setup membuat `.env` dan konfigurasi Wrangler lokal hanya jika belum ada; tidak menimpa file lama. Isi konfigurasi Telegram, D1, DATA_KEY, QRIS, dan PORT sesuai `.env.example`.

Buat database D1, isi `database_id` pada `worker/wrangler.local.jsonc`, dan jalankan `npm run db:remote` untuk menerapkan migrasi yang belum tercatat. Riwayat migrasi dipertahankan. Token Cloudflare memerlukan izin D1 Read/Write pada akun terkait; simpan token hanya di server.

Impor QRIS sendiri memakai `npm run qris:import -- path/ke/qris.png`. Sesuaikan EXPECTED_MERCHANT. QRIS dibentuk sesuai nominal order; uang masuk tetap diverifikasi admin melalui aplikasi merchant.

## Menu dan transaksi

Daftar command didaftarkan otomatis melalui Bot API saat startup, tanpa mengisi satu per satu di BotFather. Ubah daftar di `src/commands.js`, lalu restart bot. Command pengelolaan hanya ditampilkan pada chat ID admin; otorisasi tetap diperiksa oleh handler. Jika admin belum pernah membuka bot ketika startup, kirim `/start` dari akun admin agar daftar khusus admin didaftarkan kembali. Tombol Menu membuka daftar command.

Menu utama menetap dengan Katalog pada baris pertama, serta Pesanan saya dan Hubungi admin pada baris kedua. `/start` membuka beranda buyer, termasuk ketika dipakai admin untuk mencoba pembelian. `/admin` hanya tersedia untuk ID admin. `/id` menampilkan ID akun pengirim.

Kategori diurutkan A–Z. Varian diurutkan dari harga termurah ke termahal; harga sama diurutkan berdasarkan nama. Katalog menampilkan seluruh varian nonarsip beserta harga masing-masing tanpa ringkasan harga "Mulai". Jumlah stok otomatis tidak ditampilkan pada katalog utama; jumlahnya terlihat saat kategori dibuka. Nama dan harga varian yang tidak tersedia dicoret tanpa tambahan label Kosong. Kategori ikut dicoret jika semua variannya tidak tersedia. Tombol kategori hijau selama setidaknya satu varian tersedia, dan merah hanya jika seluruh varian kosong. Warna tombol varian mengikuti stoknya sendiri, bukan kata pada nama atau deskripsi. Judul katalog dan petunjuk singkat ditampilkan sekali tanpa judul PILIHAN MENU yang berulang. Daftar memakai maksimal 10 pilihan per halaman, tombol nomor maksimal empat per baris, serta Sebelumnya/Berikutnya dan navigasi kembali. Navigasi memperbarui kartu yang sama; notifikasi transaksi membuat pesan baru. Warna tombol mengikuti dukungan aplikasi Telegram. Header memakai garis atas, kiri, dan bawah tanpa sisi kanan; daftar produk dan pilihan memakai blok ┌ / │ / └ atau cabang ├ / └. Teks judul tetap tebal dengan rincian regular, tanpa monospace pada menu. Seluruh teks bawaan tanpa emoji.

Jumlah awal adalah 1. Gunakan tombol - / + atau pilih Masukkan kuantitas custom sebelum mengetik angka di chat. Input custom mengembalikan ringkasan jumlah dan total; order baru dibuat setelah memilih Lanjut bayar. Jumlah dibatasi stok tersedia dan MAX_QUANTITY, dengan pemeriksaan ulang sebelum checkout.

Alur pembelian: kategori → varian → jumlah → QRIS → Kirim Bukti Pembayaran → foto bukti → persetujuan admin. Satu buyer hanya dapat memiliki satu order aktif. Pembayaran mengirim satu kartu: gambar QRIS dengan rincian pada caption dan tombol tindakan langsung di bawahnya, tanpa banner Mazy Store. Bukti diterima admin sebagai satu kartu foto asli dengan rincian dan tombol. Setelah memilih Kirim Bukti Pembayaran, buyer menerima banner baru dengan instruksi KIRIM BUKTI BAYAR, petunjuk screenshot di chat ini, serta mode balasan otomatis. Keyboard sementara hanya Batalkan pesanan; menu dan kontak admin kembali setelah bukti berhasil diteruskan atau order dibatalkan. /start, /pesanan, /chat, dan kartu lama mengikuti status order terkini. Bukti hanya diterima sebagai Foto; File ditolak tanpa mengubah status. Permintaan bukti ulang memakai alur yang sama dan menyertakan alasan admin. Media atau rincian panjang dipisahkan bila melampaui batas caption Telegram, tanpa mengulang isinya.

Buyer dapat membatalkan sebelum pembayaran disetujui. Setelah persetujuan, admin menawarkan refund dengan alasan, buyer menyetujui, lalu admin mengembalikan uang dan menandai refund selesai.

Admin menerima notifikasi order AutoGoPay setelah pembayaran terverifikasi. Untuk pembayaran manual, bot mengirim foto bukti saat buyer mengunggahnya agar admin dapat memverifikasi pembayaran. Buyer tetap menerima informasi jika pembayaran kedaluwarsa.

Order manual menjadi Diproses dan menampilkan tombol CLAIM ke akun Telegram pribadi admin dengan draft rincian pembelian. Buyer mengirim draft tersebut sendiri. Penyerahan barang dan OTP dilakukan langsung dengan admin; bot tidak meneruskan percakapan. Admin menandai Selesai setelah penyerahan. Link kontak buyer mengikuti pengaturan privasi Telegram.

Order otomatis mengalokasikan stok saat checkout, mengirim satu unit per pesan, dan menjadi Selesai setelah semua kiriman berhasil dicatat. Barang tidak dikirim ulang otomatis ketika hasil kiriman meragukan. Periksa chat buyer sebelum menandai pesanan selesai atau memulai refund. Telegram tidak menyediakan kunci idempotensi pengiriman; timeout setelah kirim dapat berarti pesan sudah sampai.

## Chat dan Klaim

Buat supergrup Telegram privat khusus admin, aktifkan **Topik**, dan beri bot izin **Kelola Topik** sebagai admin. Salin link undangan grup dari profil grup, lalu tempel di **Admin → Pengaturan → Forum Bantuan Buyer → Atur Forum Bantuan**. Jika Telegram meminta konfirmasi, tekan **Pilih Grup Bantuan** dan pilih grup tersebut. Pengaturan forum yang sudah aktif dan variabel `TICKET_FORUM_ID` tetap bisa dipakai.

Setiap buyer memakai satu topik dengan nama tampilan Telegram. Bot memakai **@username** atau ID Telegram sebagai cadangan. Saat buyer mengirim pesan bantuan, bot memperbarui judul topik jika nama tampilannya berubah. Ikon topik mengikuti tampilan bawaan Telegram. Topik dibuat saat buyer memilih **Hubungi Admin**, **Laporkan Masalah**, atau **Klaim Pesanan**. Bot memakai salah satu topik lama buyer jika tersedia. Pesan lama tetap berada di topik asalnya.

Buyer memakai `/chat` untuk membuka sesi bantuan. Bot meneruskan semua bagian pesan dan media ke topik buyer, lalu menampilkan konfirmasi setelah Telegram menerima kiriman. Tombol **Akhiri Sesi Chat** mengembalikan keyboard toko. Saat buyer mencoba membuka menu selama sesi aktif, bot menawarkan **Akhiri Sesi Chat & Buka Katalog**. Jika admin mengirim pesan saat sesi ditutup, pesan itu punya tombol **Buka Sesi Chat Dengan Admin**. Buyer memakai tombol yang sama dari kartu klaim atau laporan untuk mulai mengirim pesan.

Admin membalas dengan mengetik langsung di topik buyer menggunakan akun yang disetel sebagai `ADMIN_TELEGRAM_ID`. Awali pesan atau caption album dengan `/catatan` untuk catatan internal. Di daftar command grup, `/hubungi` membuka chat Telegram langsung ke buyer dan `/pesanan` menampilkan riwayat pesanannya. Kartu pintasan di topik menyediakan tombol **Hubungi Buyer** dan **Lihat Pesanan**. Buka ulang detail pesanan di admin untuk menambahkan kartu pintasan ke topik lama.

Dari detail pesanan, **Hubungi Buyer** membuat topik jika buyer belum punya topik. Tombol berubah menjadi **Buka Topik Buyer** dan mengarah ke topik di grup. Jika topik sudah ada, kartu pesanan baru langsung menampilkan tautan topiknya. Gunakan **Perbarui Topik** jika topik sudah dihapus setelah kartu dikirim. Bot akan membuat topik pengganti.

Klaim manual membuat kartu untuk pesanan tersebut dengan tombol **Tandai Pesanan Selesai** dan, untuk pesanan yang memenuhi syarat, **Tawarkan Refund**. Refund mengikuti persetujuan buyer. Topik tetap bisa dipakai setelah pesanan selesai.

Referensi tombol disimpan terenkripsi tanpa kedaluwarsa. Setiap klik memeriksa pemilik, chat, pesan, status, dan versi data. Klik ganda tidak menggandakan transaksi. Shortcut reply `/setujui`, `/selesai`, `/tolakbukti alasan`, `/batal alasan`, dan `/refund alasan` tersedia pada notifikasi order Telegram. Pesan WA lama tidak menjadi tombol Telegram.

## Katalog dan gudang

Tombol **Salin Link Katalog** tersedia setelah membuka satu katalog di menu Admin atau Buyer. Link langsung membuka daftar varian katalog tersebut di chat pribadi bot. Telegram dapat meminta penerima menekan **Mulai** saat pertama kali membuka bot.

Admin dapat menambah, mengubah, atau menghapus kategori dan varian. Semua penghapusan memerlukan konfirmasi. Riwayat order menyimpan snapshot sendiri sehingga perubahan atau penghapusan produk tidak mengubah transaksi lama.

Varian Manual memakai Ready/Kosong. Varian Otomatis memakai jumlah stok tersedia. Stok baru dapat ditambah satuan atau batch teks/file .txt UTF-8 maksimal 256 KiB, hingga 100 unit per batch. Pisahkan unit dengan baris `---`; isi tiap unit maksimal 2000 karakter. Satu blok adalah satu paket barang.

Stok Tersedia dapat diedit, dihapus satuan, atau melalui Hapus semua stok tersedia. Stok Dipesan/Terjual dilindungi. Jika stok berubah sejak konfirmasi, penghapusan massal ditolak. Stok dienkripsi memakai DATA_KEY sebelum masuk D1; kehilangan kunci membuat stok lama tidak dapat dibaca.

## Broadcast dan autotesti

Broadcast menerima teks atau foto dengan caption opsional maksimal 2000 karakter. Foto maksimal 5 MB. Menu menampilkan jumlah pelanggan Telegram dan antrean saat ini; nomor admin/bot dan pelanggan WA dikecualikan. Telegram hanya dapat menghubungi pelanggan yang sudah memulai percakapan dengan bot.

Promosikan satu katalog melalui Admin → Katalog → pilih katalog → Promosikan katalog. Kirim foto untuk setiap promosi, lalu deskripsi tambahan maksimal 500 karakter atau pilih Lewati. Pratinjau menampilkan varian tersedia dari harga termurah ke termahal dengan judul READY ALL VARIANT [NAMA KATALOG] TERMURAH serta tombol ORDER SEKARANG menuju katalog tersebut di bot. Pilih Saluran, Broadcast pelanggan, atau Keduanya. Status autotesti tidak membatasi promosi ke channel. Caption tetap satu foto, maksimal 1024 karakter; varian yang tidak muat dapat dilihat melalui bot. Harga/stok yang berubah meminta pratinjau baru. Satu draft hanya dikirim sekali; Kembali/Beranda membatalkan draft.

File ID Telegram dipakai ulang untuk gambar broadcast, banner, dan testimoni. Antrean disimpan terenkripsi, bertahan setelah restart, memakai jeda minimal 100 ms antarpercobaan broadcast (maksimal 10 penerima/detik, bergantung latensi Telegram), dan mendahulukan transaksi. `retry_after` dihormati; pelanggan yang memblokir bot tidak menahan pelanggan lain. Sisa antrean dapat dihentikan. Kiriman meragukan memerlukan pemeriksaan sebelum retry manual.

Buka Admin → Pengaturan → Channel Wajib Gabung untuk menambah tujuan wajib gabung, melihat atau menghapus tujuan, dan memilih Channel Utama. Bot harus menjadi admin serta bisa memeriksa anggota sebelum tujuan tersimpan. Kirim @username, link publik t.me, atau ID chat negatif. Untuk chat privat tanpa link, bot memerlukan izin mengundang pengguna agar bisa membuat tautan.

Pelanggan wajib bergabung ke semua tujuan sebelum menjalankan command, tombol, atau mengirim input. Bot menampilkan tombol untuk tujuan yang belum diikuti. Coba Lagi memeriksa ulang daftar dan meneruskan tindakan sebelumnya setelah semua syarat dipenuhi. Admin dapat memperbaiki konfigurasi saat pengecekan gagal. Daftar kosong tidak membatasi akses.

Atur Channel Utama menampilkan channel dari daftar wajib gabung. Bot perlu izin posting untuk menggunakannya sebagai tujuan testimoni dan promosi katalog. Channel lama otomatis menjadi tujuan wajib gabung dan Channel Utama dengan status autotesti yang sama. Menghapus Channel Utama mengosongkan pilihan dan menonaktifkan autotesti. Izin posting diperiksa lagi sebelum pengiriman.

Posting memakai `assets/testimoni.png`, snapshot order Selesai, identitas buyer tersamarkan, dan waktu Asia/Jakarta. Tidak memuat OTP, kredensial, bukti pembayaran, atau ulasan buatan. Posting otomatis mengikuti penyelesaian yang berhasil dan tidak mempunyai retry otomatis. Posting manual boleh diulang melalui detail order Selesai atau `/post` dari detail yang aktif. Kegagalan posting tidak membatalkan status Selesai.

## Giveaway

Terapkan [migrasi D1 0009](worker/migrations/0009_giveaways.sql) sebelum menjalankan versi bot dengan fitur ini. Gunakan `npm run db:remote` dengan konfigurasi D1 lokal yang menunjuk ke database toko.

Di chat pribadi bot utama, buka **Admin → Giveaway → Buat Giveaway** dan pilih varian. Ketik ID Telegram untuk mengunci link ke satu penerima, atau pilih **Siapa saja dengan link**. Penerima bisa mendapatkan ID-nya dengan mengetik `/id` di bot. Salin link dari detail Giveaway. Link memberi satu unit, berlaku 24 jam, dan dapat dicabut sebelum diklaim.

Tombol **Klaim Hadiah** membuat pesanan Rp0 tanpa QRIS. Stok varian otomatis baru ditahan saat klaim berhasil, lalu diproses oleh antrean pengiriman. Varian manual masuk status **Menunggu pengiriman admin** dan bot mengirim notifikasi ke admin. Penerima yang masih punya pesanan aktif dapat mencoba lagi setelah pesanan itu selesai. Riwayat hadiah tersedia di **Pesanan saya** ketika tidak ada pesanan aktif.

## Bot AI admin

Buat bot kedua lewat BotFather. Di bot toko, buka **Admin → Pengaturan → Pengaturan AI**. Isi token bot kedua, Base URL HTTPS (misalnya https://api.openai.com/v1), nama model, dan API key melalui tombol masing-masing. Untuk mengganti API key, pilih **Ubah API Key** dan kirim nilai barunya. Konfigurasi disimpan terenkripsi di SQLite. Bot tetap memakai pengaturan aktif sampai konfigurasi baru lolos pemeriksaan. Buka **Buka Bot AI** lalu kirim /start. Hanya ID admin yang bisa menggunakan bot tersebut.

Ketik permintaan seperti “Cek pesanan yang menunggu verifikasi”. Pembayaran, refund, penghapusan, broadcast, dan tindakan sensitif lain membutuhkan tombol Konfirmasi. Menu command bot AI menampilkan /start, /reset, /batal, dan /stokdata. Command toko tetap tersedia di bot utama.

Setiap tool Bot AI admin menerima satu set argumen atau `items` berisi hingga 20 set argumen. Untuk permintaan seperti “Batalkan semua pesanan yang belum dibayar”, periksa daftar pesanan lalu tekan **Konfirmasi** sekali per batch. Bot tetap memproses item berikutnya jika pembatalan satu pesanan gagal atau belum terkonfirmasi. Setelah batch selesai, bot melanjutkan permintaan awal dan meminta konfirmasi baru jika masih ada tindakan pada batch berikutnya.

Kirim foto langsung untuk mendapat penjelasan singkat, tambahkan permintaan di caption, atau balas pesan foto dengan permintaan. Foto dari pesan saat ini dan pesan yang dibalas dikirim sebagai input gambar melalui Responses API, sehingga model harus mendukung gambar. Untuk memasang foto katalog, gunakan caption seperti “Ganti gambar katalog Gemini”. Untuk menyertakan foto dalam broadcast, lampirkan atau balas foto dan minta agar disertakan. Tool AI memilih sumber foto lewat parameter `photoRef`. Broadcast tanpa parameter tersebut berisi teks saja.

Kirim lampiran .txt untuk data gudang. Jika ingin menempel teks langsung, ketik /stokdata diikuti isi stok. Bot menampung isian itu sementara untuk perintah tambah atau edit stok berikutnya dan memasukkannya ke gudang tanpa mengirim isian ke model.

### Jawaban AI di grup

Di grup tempat bot toko jadi admin, anggota baru menerima pesan selamat datang dengan petunjuk untuk tag bot dan tombol **Buka Katalog & Order**. Pesan selamat datang memakai teks tetap. Tag bot tanpa teks tambahan diproses oleh AI grup, yang juga menerima konteks jika tag dikirim sebagai balasan.

Di grup atau supergrup tempat bot toko jadi admin, anggota bisa mengetik `@mazystoreid_bot Apa bedanya Gemini inject dan non-inject?` dengan username bot toko yang aktif. Balas jawaban bot langsung untuk bertanya lagi tanpa tag. Bot memakai maksimal dua putaran terakhir dari rangkaian balasan selama satu jam. Jika konteks itu sudah lewat atau proses bot baru dimulai, bot memakai teks pesan yang dibalas. Tag pada balasan ke anggota lain juga bisa menyertakan teks pesan yang dikutip. Bot memakai pengaturan model yang sama dengan Bot AI admin dan hanya mengirim konteks balasan yang relevan.

Balasan memakai tampilan progres dan format Markdown Telegram yang sama dengan Agent admin. Tool grup hanya membaca katalog, ketersediaan stok publik, tautan toko, channel dan grup publik, serta status layanan. Jika pengguna ingin membeli, AI mengarahkan ke chat pribadi bot toko untuk order. Satu pertanyaan memicu satu panggilan model dan maksimal satu panggilan tambahan jika memakai tool. Grup memakai adapter Responses API yang sama dengan Agent admin. Teks pertanyaan maksimal 800 karakter. Bot menangani satu pertanyaan grup sekaligus dengan jeda lima detik sebelum menerima tag baru. Balasan langsung bisa diterima segera setelah bot selesai menjawab. `GROUP_AI_DAILY_LIMIT` membatasi penggunaan semua grup menjadi 100 panggilan per hari WIB secara default. Isi 0 untuk menonaktifkan.

## Operasional dan backup

Pembayaran berlaku 10 menit sejak pesanan dibuat. Kartu QRIS menampilkan batas waktu dalam WIB. Bot memeriksa pesanan kedaluwarsa setiap 15 detik. Pembayaran AutoGoPay yang sudah terverifikasi diproses. Jika status pembayaran masih belum pasti, bot tetap membatalkan pesanan di toko dan mengembalikan stok agar buyer bisa checkout lagi. Transaksi QRIS lama tetap diperiksa dan dibatalkan di provider jika memungkinkan. Jika dana baru terverifikasi setelah pesanan ditutup, bot memberi tahu buyer dan admin agar dana dapat ditangani. Pesanan manual yang bukti bayarnya sudah diajukan tetap menunggu verifikasi admin.

Pesan transaksi yang baru masuk antrean langsung memicu pengiriman; timer dua detik hanya sebagai pemeriksaan pemulihan. Pembacaan pelanggan digabung menjadi satu batch REST dan penyimpanan sesi memakai satu upsert agar navigasi tidak menunggu request D1 berulang. Pengakuan callback Telegram berjalan tanpa menahan tindakan menu.

Bot memakai long polling dan menyimpan offset update setelah penanganan selesai. Hanya jalankan satu proses untuk satu token; error 409 mengindikasikan proses lain sedang polling. Express memakai PORT/SERVER_PORT panel. `/healthz` memeriksa proses; `/readyz` memakai status Telegram serta hasil probe D1 terakhir, tanpa query tambahan per request.

Direktori default Telegram adalah `data/telegram`. Jangan menyalin bot.sqlite WA ke sana. Cadangkan direktori tersebut dan DATA_KEY secara terpisah. `npm run backup` membuat backup SQLite Telegram; perintah itu tidak mengekspor D1. Konfigurasi Wrangler lokal dan `.env` diabaikan Git.

Rollback kode WhatsApp tersedia pada branch cadangan pengguna, dengan konfigurasi dan direktori WA lama. Jangan menjalankan kedua versi bersamaan terhadap transaksi aktif yang sama. Kredensial Telegram dan Cloudflare tidak dicetak ke log atau dimasukkan ke repo.

## AutoGoPay (GoPay Merchant)

Apply migration 0008 before updating the bot. Set `AUTOGOPAY_API_KEY` in the deployment environment, restart, and remove any previously configured AutoGoPay callback. Admin → Pengaturan → AutoGoPay toggles the method for new orders only (default OFF). Buyers press Sudah Bayar (or /sudahbayar) to check their own saved transaction through POST /qris/status. No webhook or general scheduled payment polling is required. The bot retries cancellation requests automatically while AutoGoPay confirms the outcome. A failed/ambiguous generate is deliberately not retried: inspect the merchant dashboard before any manual recovery. Never share the API key. Verify real status response fields and make a small end-to-end test before enabling for customers.

### Supplier API

Terapkan migrasi D1 `worker/migrations/0010_suppliers.sql` melalui alur migrasi yang dipakai untuk database bot sebelum menjalankan versi ini. Gunakan satu profil per saldo deposit supplier. Profil disimpan terenkripsi di D1 dengan `DATA_KEY`.

Di Telegram, buka **Admin → Pengaturan → Supplier API → Tambah supplier**. Kirim JSON yang sudah disesuaikan dengan API supplier. Berikut contoh untuk API JSON dengan saldo, harga dan biaya dalam rupiah bulat.

```json
{
  "name": "Supplier Contoh",
  "baseUrl": "https://supplier.example.com",
  "authHeader": "Authorization",
  "authPrefix": "Bearer ",
  "apiKey": "ISI_DI_CHAT_ADMIN",
  "orderFee": 0,
  "balance": { "method": "GET", "path": "/wallet", "amount": "data.balance" },
  "catalog": {
    "method": "GET",
    "path": "/products",
    "items": "data.items",
    "sku": "code",
    "name": "name",
    "price": "unit_price",
    "stock": "available_units"
  },
  "purchase": {
    "method": "POST",
    "path": "/orders",
    "body": { "sku": "{{sku}}", "qty": "{{quantity}}", "reference": "{{reference}}" },
    "state": "data.state",
    "id": "data.order_id",
    "delivery": "data.items",
    "success": "done",
    "pending": "pending",
    "failed": "failed"
  },
  "status": {
    "method": "GET",
    "path": "/orders/status?reference={{reference}}",
    "state": "data.state",
    "id": "data.order_id",
    "delivery": "data.items",
    "success": "done",
    "pending": "pending",
    "failed": "failed"
  }
}
```

- Gunakan **Cek saldo** untuk melihat saldo deposit, cadangan Mazy, dan sisa yang tersedia. `balance.amount` harus menunjuk saldo yang bisa dibelanjakan. Masukkan `unitFee` pada pemetaan katalog jika API menampilkan biaya tambahan per unit. Gunakan `orderFee` untuk biaya tetap per transaksi.
- Buka detail varian manual, tekan **Hubungkan supplier**, pilih profil, lalu kirim SKU dan untung per unit pada dua baris. Daftar katalog menghitung harga langsung dari modal supplier, biaya, dan untung. Nominal transaksi dikunci saat checkout. Catatan katalog **Ready** berarti varian aktif, sedangkan stok dan saldo upstream diperiksa setiap checkout.
- Path boleh memakai query string. Nilai dinamis di path akan di-encode dan nilai `{{quantity}}` di body JSON dikirim sebagai angka. `{{apiKey}}` juga tersedia di body JSON untuk supplier yang meminta key di payload.
- API pembelian harus menerima referensi Mazy dan API status harus bisa mencari referensi yang sama meski ID transaksi supplier belum diketahui. Petakan `failed` hanya ke status gagal final tanpa pemenuhan. Respons tidak ditemukan atau timeout tetap diperiksa lewat endpoint status dan tidak memicu pembelian ulang.
- Pemetaan `delivery` harus menghasilkan teks atau array teks berisi semua barang untuk pesanan itu, maksimal 3.400 karakter setelah digabung. Bot mengirimkannya hanya ke chat buyer setelah pembayaran terverifikasi.
- Versi ini mendukung endpoint HTTPS dengan respons JSON, autentikasi statis atau token dari request pendahuluan, dan empat operasi di atas. Untuk API signing atau respons non-JSON, hubungkan API perantara yang menerjemahkannya ke kontrak ini. Giveaway memakai varian manual atau stok lokal.

#### Editor Supplier API di Telegram

Buka **Admin → Pengaturan → Supplier API → Tambah supplier → Susun alur supplier**. Isi **Koneksi**, **Saldo**, **Katalog**, **Buat pesanan**, dan **Cek status & hasil** melalui tombol. Setiap blok bisa diedit per field, ditempel sebagai JSON, atau dimuat sekaligus lewat **Impor Profil JSON**.

Gunakan **Tes Saldo & Katalog** untuk memanggil alur saldo dan katalog. Setelah profil disimpan, buka detail varian Mazy, tekan **Hubungkan supplier**, lalu pilih SKU dan isi untung per unit. Harga jual dihitung dari modal supplier dan biaya, ditambah untung.

#### Request pendahuluan

**Request pendahuluan** di blok **Koneksi** berlaku untuk setiap operasi. Request di blok lainnya hanya berlaku pada operasi itu. Atur urutannya dengan tombol geser. Masing-masing mendukung hingga tiga request HTTPS dengan respons JSON. Gunakan langkah ini untuk autentikasi dan lookup, lalu gunakan endpoint utama **Buat pesanan** untuk pembelian.

Contoh request pendahuluan untuk mengambil token:

```json
{
  "method": "POST",
  "path": "/token",
  "bodyType": "form",
  "body": { "key": "{{apiKey}}" },
  "capture": { "token": "data.access_token" }
}
```

Request berikutnya bisa berisi `"headers": {"Authorization": "Bearer {{vars.token}}"}`. Gunakan `query` untuk parameter URL dan `bodyType` untuk memilih `json` atau `form`. Pada impor JSON, simpan langkah bersama sebagai `prepare` di tingkat profil dan langkah per blok sebagai `before` pada blok itu. Jangan tempatkan endpoint pembelian di langkah pendahuluan saldo atau katalog karena langkah itu ikut dipanggil saat tes.

Pemetaan tambahan yang bisa diisi tanpa mengubah kode:

- Pada `catalog`, isi `children` untuk daftar varian dalam tiap produk dan `parentName` untuk menampilkan nama produk induk. Atur `tiers`, `tierQuantity`, dan `tierPrice` untuk memilih harga grosir.
- `{{numericSku}}` mengirim SKU angka. `{{maxUnitPrice}}` mengirim batas per unit dari modal yang dicadangkan. `status` dapat memakai `{{providerId}}` jika `purchase.id` mengambil ID order supplier, atau `{{reference}}` untuk langsung mencari referensi Mazy.
- Pada `purchase` dan `status`, `deliveryItem` mengambil kolom barang dari sebuah array objek, `skipItem` mengabaikan item dengan nilai boolean `true`, dan `requireItemCount` meminta jumlah barang sama dengan kuantitas pesanan.
- Aktifkan `purchase.replayOnMissingId` hanya apabila supplier menjamin request dengan referensi dan payload yang sama tidak membeli dua kali. `purchase.rejectedStatuses` hanya boleh berisi HTTP 4xx yang didokumentasikan sebagai penolakan final untuk pembelian pertama.
