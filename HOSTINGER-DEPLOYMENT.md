# Panduan deploy Ciomy ke Hostinger

Paket ini disiapkan sebagai **Node.js Web App**. Untuk paket sekitar Rp600.000, pastikan produk yang dibeli bernama **Cloud Startup** atau paket lain yang menampilkan pilihan **Node.js Web App** di hPanel. Paket HTML/PHP saja tidak dapat menjalankan API dan penyimpanan aplikasi ini.

## Yang dijalankan

- Node.js 22 dengan entrypoint `npm start`.
- Build Worker dijalankan dengan `npm run build`.
- Server memakai port dari Hostinger (`PORT`) dan HTTPS dari reverse proxy Hostinger.
- Data operasional yang disimpan melalui aplikasi—akun, jadwal, target, absensi, report, pengaturan, lampiran yang menjadi bagian state, dan data terkait—disimpan ke MySQL Hostinger ketika variabel `DB_*` diisi. Aplikasi mempertahankan bentuk state dan API yang sudah ada dengan menyimpan snapshot JSON terkompresi; ini bukan skema tabel bisnis per report/host.
- Kredensial SMTP dan WhatsApp Cloud API disimpan pada tabel MySQL terpisah dalam bentuk terenkripsi. Nilai rahasia tidak ditulis sebagai plaintext di tabel tersebut.
- `state.json` dan salinan privat konfigurasi integrasi tetap berada di `CIOMY_DATA_DIR` sebagai cache/pemulihan lokal. Pada startup, bila database belum memiliki snapshot atau konfigurasi integrasi, data privat lokal yang ada dimigrasikan ke MySQL. Bila database sudah memiliki data, versi database dipulihkan ke salinan lokal.
- Kunci enkripsi konfigurasi integrasi disimpan privat sebagai `.private-config-encryption.key` di `CIOMY_DATA_DIR`, terpisah dari database dan dari ciphertext. Pertahankan file ini bersama folder data saat mengganti ZIP, memindahkan server, atau memulihkan backup; tanpa kunci yang sama, kredensial SMTP/WhatsApp di database tidak dapat dibuka. Bila memakai `CIOMY_PRIVATE_CONFIG_ENCRYPTION_KEY`, simpan nilai yang sama secara aman dan jangan menggantinya setelah konfigurasi disimpan.
- Tanpa seluruh variabel MySQL wajib, aplikasi tetap berjalan dalam mode JSON lokal. Jika variabel MySQL diisi tetapi koneksi atau migrasi gagal, server berhenti saat startup agar tidak diam-diam menulis ke penyimpanan yang berbeda.
- Upload ini **belum mengaktifkan website di akun Hostinger**. Pemilik akun tetap perlu membuat Node.js Web App, menghubungkan domain, mengatur variabel, dan menekan Deploy di hPanel.

## Sebelum mengunggah

1. Pastikan paket Hostinger Anda menyediakan **Websites → Add Website → Node.js Web App**. Cloud Startup dan Business Web Hosting tercantum mendukung Node.js Web App. Jika opsi ini tidak ada di paket Anda, aplikasi Node.js ini tidak bisa dijalankan pada paket tersebut.
2. Siapkan domain atau gunakan domain sementara Hostinger untuk uji coba.
3. Jika memindahkan data dari website lama, siapkan `state.json` dari **server yang sedang berjalan**. Hentikan server lama sebelum menyalin file agar salinan tidak setengah tertulis.
4. Buat database dan user MySQL dari hPanel. Simpan salinan backup state lama secara terpisah sebelum migrasi.
5. Sebelum upload, jalankan `npm test` dan `npm run build` pada folder paket. Keduanya memeriksa jalur dasar aplikasi dan validitas artefak; tetap lakukan pemeriksaan dari domain HTTPS setelah deploy.

## Deploy melalui hPanel

1. Buka **Websites → Add Website → Node.js Web App**.
2. Pilih domain atau domain sementara, lalu pilih unggah file ZIP.
3. Unggah ZIP deploy yang disertakan. Di dalam arsip, `package.json` berada di root.
4. Pilih Node.js **22.x** dan tipe **Other** jika hPanel meminta framework.
5. Gunakan perintah build `npm run build` dan start `npm start`. Jika hPanel menjalankan instalasi otomatis, biarkan dependensi dipasang sebelum build.
6. Isi environment variables pada pengaturan aplikasi:

   | Nama | Nilai |
   | --- | --- |
   | `NODE_ENV` | `production` |
   | `CIOMY_PRODUCTION` | `true` |
   | `CIOMY_ONLINE_ONLY` | `true` |
   | `CIOMY_TRUST_PROXY` | `true` |
   | `CIOMY_DATA_DIR` | Path absolut ke folder privat, misalnya `/home/u123456789/.ciomy-live-operations/data` |
   | `CIOMY_RESET_BACKUP_DIR` | Path privat di luar data, misalnya `/home/u123456789/.ciomy-live-operations/backups` |
   | `CIOMY_CRON_SECRET` | Token acak minimal 32 karakter; buat sendiri dan simpan privat |
   | `CIOMY_FREE_STOCK_ACCESS_CODE` | Opsional. Kode menu Input Penyerapan Stok Free; default `TeamGudang26`. Isi hanya jika ingin memakai kode pengganti. |
   | `DB_HOST` | `127.0.0.1` untuk MySQL website Hostinger |
   | `DB_PORT` | `3306` |
   | `DB_NAME` | Nama database persis seperti ditampilkan hPanel, termasuk prefix akun |
   | `DB_USER` | Nama user database persis seperti ditampilkan hPanel, termasuk prefix akun |
   | `DB_PASSWORD` | Password user database yang dibuat di hPanel |
   | `CIOMY_PRIVATE_CONFIG_ENCRYPTION_KEY` | Opsional. Secret minimal 32 karakter untuk mengenkripsi SMTP/WhatsApp; bila dikosongkan, kunci acak privat dibuat dalam `CIOMY_DATA_DIR` |
   | `CIOMY_DISABLE_SCHEDULED_BACKUP` | `true` setelah Cron backup harian dibuat |

   Ganti `u123456789` dengan username/path akun Anda yang sebenarnya. Gunakan **path absolut**; hPanel tidak selalu memperluas `$HOME` di dalam nilai environment variable. Jika tidak mengisi `CIOMY_DATA_DIR`, entrypoint memakai folder `.ciomy-live-operations/data` di dalam HOME proses Node.
Jika memakai `CIOMY_PRIVATE_CONFIG_ENCRYPTION_KEY`, gunakan secret yang kuat dan simpan nilai yang sama di tempat aman untuk pemulihan. Jangan mengganti atau menghapus kunci ini setelah mengatur SMTP/WhatsApp. Tanpa variabel itu, aplikasi membuat kunci acak 32 byte pada folder data privat dan menggunakannya kembali saat restart.

Ini juga berlaku bila hPanel menjalankan `server.js` langsung. Jika versi sebelumnya menyimpan `data/state.json` di folder aplikasi dan folder data privat yang baru masih kosong, server menyalin state lama itu ke folder privat. Saat MySQL sudah memiliki snapshot, snapshot database tetap diprioritaskan atas salinan state lama tersebut.

Isi semua variabel `DB_*` agar mode MySQL aktif. Jangan menaruh password database di file ZIP, kode sumber, screenshot, atau chat. Hostinger menampilkan nama database dan user dengan prefix akun; salin nilai lengkapnya dari **Websites → Manage → Databases → Management**. Gunakan `127.0.0.1` sebagai host database. Simpan perubahan environment lalu Deploy/Restart agar aplikasi membaca konfigurasi baru.

7. Buat folder data dan backup melalui File Manager/Terminal Hostinger. Pastikan proses Node dapat menulis ke keduanya. Jangan letakkan folder data di dalam `public_html` atau folder yang dipublikasikan.
8. Simpan variabel lalu Deploy/Restart. Aktifkan SSL domain di hPanel dan gunakan HTTPS sebelum pengguna login.
9. Setelah login PIC, buka profil PIC dan ganti password menjadi password unik yang kuat sebelum mengundang Host/SPV.

### Mengganti ZIP pada aplikasi Node.js yang sudah aktif

1. Buat backup database/state dan pastikan alamat website aktif sebelum mengganti file.
2. Di hPanel aplikasi Node.js yang sama, buka **Deployments → Upload new files**, lalu unggah ZIP pengganti ini.
3. Pertahankan seluruh environment variables yang sudah aktif, khususnya `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `CIOMY_DATA_DIR`, `CIOMY_RESET_BACKUP_DIR`, dan kunci enkripsi bila sudah diatur. Jangan mengosongkan variabel tersebut atau membuat database kosong untuk proses penggantian ZIP.
4. Pertahankan database MySQL dan folder privat data yang sama. Deploy baru membaca snapshot database tersebut; jangan menghapus tabel `ciomy_state_snapshot_*`, konfigurasi terenkripsi, atau folder data privat.
5. Setelah deploy berstatus selesai, buka `/api/health` dan pastikan `persistence.driver` bernilai `mysql` serta `persistence.healthy` bernilai `true`. Login PIC, Host, dan SPV/Manager, lalu periksa report dan riwayatnya sebelum membagikan alamat website.

Menu **Input Penyerapan Stok Free** pada halaman publik dibuka dengan kode `TeamGudang26`; login akun PIC tidak diperlukan. Kode ini hanya memberi akses terbatas pada konfigurasi alokasi dan penyimpanan penyerapan Free. Bila `CIOMY_FREE_STOCK_ACCESS_CODE` diisi di hPanel, gunakan nilai penggantinya.

## Akses dari HP

Setelah status aplikasi berjalan dan domain HTTPS aktif, buka browser di HP lalu masukkan alamat domain website. Login dengan username dan password akun masing-masing. HP dapat memakai jaringan seluler atau Wi-Fi apa pun yang memiliki internet; tidak perlu menghubungkan HP ke laptop/server lokal atau memasang sertifikat lokal.

## Migrasi state dan penyimpanan MySQL

ZIP deploy tidak memasukkan `data/state.json` dari paket uji lokal. File snapshot yang tersedia di sumber terakhir tidak berisi jadwal, absensi, atau report operasional, sehingga tidak dipakai sebagai database produksi.

Untuk memindahkan data operasional lama, sebelum aplikasi pertama kali dijalankan:

1. Salin `state.json` dari **instance lokal/online yang benar-benar berisi data Anda** ke folder yang ditetapkan oleh `CIOMY_DATA_DIR`.
2. Pastikan nama file tepat `state.json` dan permission-nya hanya dapat dibaca akun Node.
3. Pastikan variabel koneksi MySQL terisi. Jika tabel snapshot masih kosong, saat startup aplikasi mengimpor state lokal ke MySQL tanpa menghapus file lokal.
4. Pada startup berikutnya, snapshot database menjadi sumber pemulihan utama. File lokal tidak dihapus dan tetap tersedia sebagai cadangan runtime.
5. Deploy lalu verifikasi jumlah Host, akun live, studio, jadwal, target, dan report melalui login PIC. Jangan menguji dengan menghapus atau mengubah data produksi.

Jika server sebelumnya berjalan langsung dari `server.js` tanpa `CIOMY_DATA_DIR`, cek apakah data lama berada di `data/` dalam folder aplikasi. Versi ini menyalin `state.json`, konfigurasi email/WhatsApp privat, serta kunci enkripsi lama ke penyimpanan privat saat file tujuan belum ada. File tujuan yang sudah ada tidak ditimpa. Tetap pertahankan backup sampai data hasil migrasi sudah diperiksa.

Aplikasi membuat tabel `ciomy_state_snapshot_meta`, `ciomy_state_snapshot_chunks`, dan `ciomy_private_config` pada database yang dipilih. Snapshot state dikompresi, dipecah menjadi chunk, ditulis dalam transaksi, lalu dicek dengan SHA-256 saat dibaca. Tabel `ciomy_private_config` menyimpan konfigurasi dan kredensial SMTP/WhatsApp terenkripsi AES-256-GCM; kunci dekripsi berada di folder privat aplikasi. Ini mempertahankan format data dan kontrak API lama tanpa migrasi skema bisnis. Karena data operasional berbentuk snapshot, Anda tidak akan melihat setiap report sebagai satu baris tabel terpisah di phpMyAdmin. Satu instance Node.js harus menjadi satu-satunya penulis untuk database tersebut.

Perubahan yang sudah disimpan melalui website menunggu konfirmasi MySQL sebelum API mengembalikan sukses. Jika database gagal menerima perubahan, aplikasi mengembalikan error agar input bisa dicoba ulang; salinan privat lokal tetap tersedia untuk pemulihan. Draft yang belum dikonfirmasi, token sesi login, file sementara parser, dan backup berkala bukan data utama website: draft sementara dapat tetap berada di browser sampai disimpan, sesi dibuat ulang setelah login, file parser dibersihkan setelah dipakai, dan backup disimpan terpisah di folder privat.

Endpoint `GET /api/health` menampilkan driver penyimpanan aktif. Saat MySQL aktif, respons menunjukkan `persistence.driver: "mysql"` dan status kesehatan tanpa membocorkan kredensial. Jika penyimpanan MySQL gagal saat menyimpan perubahan, API mengembalikan status error dan menyatakan bahwa file lokal tersimpan; periksa koneksi sebelum mengulang input yang sama.

Jika Anda tidak mempunyai `state.json` produksi, aplikasi memulai dari baseline yang tersedia: jadwal, absensi, dan report awal dapat kosong. Jangan menganggap baseline sebagai data produksi; pulihkan state dari backup yang benar atau masukkan data melalui aplikasi.

## Cron untuk pengingat dan backup

Hostinger menjalankan tugas terjadwal dalam zona waktu UTC. Endpoint cron dilindungi `CIOMY_CRON_SECRET` dan hanya menerima HTTPS serta token Bearer.

1. Buka **Websites → Manage → Advanced → Cron Jobs**.
2. Buat tugas pengingat setiap menit dengan perintah berikut. Ganti domain dan token dengan nilai Anda:

   ```sh
   curl -fsS -X POST 'https://domain-anda.com/api/cron/tasks?task=reminders' -H 'Authorization: Bearer TOKEN_ACAK_ANDA'
   ```

   Atur jadwal `* * * * *`. Aplikasi hanya mengirim pengingat saat melewati jam yang PIC atur dan tidak mengirim ulang pengingat yang sudah tercatat.

3. Buat tugas backup harian, misalnya pukul 18:15 UTC (01:15 WIB hari berikutnya):

   ```sh
   curl -fsS -X POST 'https://domain-anda.com/api/cron/tasks?task=backup' -H 'Authorization: Bearer TOKEN_ACAK_ANDA'
   ```

   Atur jadwal `15 18 * * *`. Backup JSON credential-safe disimpan di folder `CIOMY_RESET_BACKUP_DIR` dan dibatasi mengikuti retensi aplikasi.

4. Setelah Cron backup harian tersimpan, set `CIOMY_DISABLE_SCHEDULED_BACKUP=true`, lalu Restart. Ini mencegah timer backup proses berjalan ganda. Jangan aktifkan variabel ini sebelum Cron backup berfungsi.

Jika Cron belum dibuat, jangan set `CIOMY_DISABLE_SCHEDULED_BACKUP=true`. Backup unduhan PIC tetap tersedia, tetapi tidak menggantikan backup terjadwal.

## Pemeriksaan setelah deploy

1. Buka `https://domain-anda.com/api/health`. Pastikan respons menunjukkan `ok: true`, `onlineOnly: true`, dan `secure: true`.
2. Login lewat HTTPS dengan akun PIC yang memang disiapkan untuk instance tersebut. Gunakan password kuat sebelum membagikan alamat website.
3. Coba login Host dan Manager, pemuatan state, perubahan jadwal PIC, target GMV otomatis, input report, dan pembaruan target Host.
4. Jalankan kedua Cron sekali dari hPanel dan periksa status/output Cron serta daftar backup PIC.
5. Uji file yang biasa dipakai (gambar/PDF/Excel/video) pada domain staging lebih dulu. Server membatasi request dan beberapa proses pembacaan file berat dapat melewati batas waktu hosting.
6. Uji dari HP dan komputer melalui domain HTTPS. Pastikan perubahan dari PIC muncul di Host dan SPV/Manager.

## Catatan batas platform

- Hostinger Cloud Startup mencantumkan dukungan sampai 10 aplikasi Node.js dan batas request 120 detik. Batas akun/proses dibagi dengan website lain di paket yang sama.
- Node.js Web App Hostinger tidak menerima koneksi WebSocket masuk dan tidak menjamin timer/background worker terus berjalan. Ciomy memakai Server-Sent Events untuk pembaruan langsung; browser akan menyambung ulang bila koneksi diputus. Cron di atas menjalankan pengingat dan backup terjadwal secara eksplisit.
- Pembacaan CSV, XLSX, dan tautan Google Sheets ditangani kode aplikasi. Pembacaan foto/PDF hasil scan memanggil Tesseract/Poppler, dan konversi `.xls` memanggil LibreOffice. Node.js Web App tidak menjamin program sistem tersebut tersedia; pada plan ini gunakan CSV/XLSX atau PDF berbasis teks. Untuk OCR gambar/PDF scan dan konversi `.xls` yang wajib selalu tersedia, gunakan VPS yang dapat dipasangi dependensi tersebut atau verifikasi dulu ketersediaan binarinya pada akun Hostinger.
- Server memakai satu proses dan file JSON persisten. Jalankan satu instance aplikasi saja dan jangan memakai beberapa replika yang menulis folder data yang sama.
- Aplikasi membuat tabel internal `ciomy_state_snapshot_meta`, `ciomy_state_snapshot_chunks`, `ciomy_private_config`, dan `ciomy_auth_sessions`; model data aplikasi dan tabel bisnis tidak diubah. Data lama ikut tampil jika state instance yang benar disalin ke folder privat sebelum startup pertama.
- Setelah situs publik, batasi distribusi akun PIC, gunakan HTTPS, dan rutin unduh/simpan backup di luar akun hosting.

## Rujukan resmi Hostinger

- [Menambahkan Node.js Web App](https://www.hostinger.com/support/how-to-deploy-a-nodejs-website-in-hostinger/)
- [Batas Node.js untuk paket Web dan Cloud](https://www.hostinger.com/support/hostinger-node-js-limits-for-web-and-cloud-plans/)
- [Cron untuk website Node.js](https://www.hostinger.com/support/how-to-run-cron-jobs-for-node-js-websites-at-hostinger/)
- [Menghubungkan aplikasi Node.js ke database MySQL Hostinger](https://www.hostinger.com/support/how-to-connect-a-nodejs-website-with-a-mysql-database-at-hostinger/)
