# Stargazer

Extension Chrome, Edge, dan Firefox untuk menerjemahkan raw manga Jepang, manhwa Korea, dan manhua China ke bahasa Indonesia atau Inggris. Teks asli di gambar dihapus, lalu terjemahannya ditulis langsung di balon kata.

Semuanya berjalan di browser. Tidak perlu server, dan bisa dipakai tanpa API key lewat Google Translate.

**[Unduh versi terbaru](https://github.com/dapakyuu/Stargazer/releases/latest)**

## Cara pasang

Hanya untuk komputer.

### Chrome dan Edge

Butuh versi 116 ke atas.

1. Buka [halaman rilis](https://github.com/dapakyuu/Stargazer/releases/latest), lalu unduh `Stargazer-Chrome-x.x.x.zip` di bagian **Assets**. Jangan pilih "Source code".
2. Ekstrak ke folder tetap, misalnya di Documents. Jangan dipindah atau dihapus setelah dipasang.
3. Buka `chrome://extensions` (di Edge: `edge://extensions`), lalu nyalakan **Developer mode**.
4. Klik **Load unpacked**, lalu pilih folder **Stargazer** hasil ekstrak (yang berisi `manifest.json`).
5. Buka halaman manga. Kalau tabnya sudah terbuka sebelum extension dipasang, refresh dulu.
6. Klik ikon Stargazer, pilih bahasa asli di **Dari**, lalu klik **Unduh model**. Ukurannya 152 MB untuk Jepang, atau sekitar 30 MB untuk Korea atau China, dan cukup sekali.
7. Klik **Terjemahkan halaman ini**.

### Firefox

Butuh versi 140 ke atas.

1. Buka [halaman rilis](https://github.com/dapakyuu/Stargazer/releases/latest) di Firefox, lalu klik `Stargazer-Firefox-x.x.x.xpi` di bagian **Assets**. File ini sudah ditandatangani Mozilla.
2. Kalau Firefox bertanya, izinkan pemasangannya, lalu klik **Add**. Kalau filenya hanya terunduh, seret file itu ke jendela Firefox.
3. Lanjutkan dari langkah 5 di atas.

Di Firefox, satu halaman butuh sekitar dua kali lebih lama daripada di Chrome, karena Firefox hanya memberi extension satu thread untuk membaca gambar.

### Memperbarui

Mulai versi 0.6.0, Stargazer memperbarui dirinya dari halaman rilis. Versi sebelumnya perlu diperbarui manual sekali.

- **Firefox:** tidak ada yang perlu dilakukan. Firefox memeriksanya sendiri kira-kira sekali sehari.
- **Chrome dan Edge di Windows:** butuh [penghubung](#penghubung-windows), karena extension tidak bisa menulis foldernya sendiri. Kalau belum ada, popup menawarkannya saat versi baru muncul. Setelah itu versi baru diunduh di latar belakang dan terpasang saat browser dibuka lagi. Tombol **Pasang sekarang** di popup memasangnya saat itu juga; muat ulang halaman manga yang sedang terbuka setelahnya.
- **Chrome dan Edge di Mac atau Linux:** popup hanya memberi tahu. Pasang manual.

Cara manual di Chrome dan Edge: unduh zip terbaru, timpa isi folder yang lama, lalu klik ikon muat ulang di kartu Stargazer pada halaman extensions. Pakai folder yang sama: kalau foldernya berbeda, Chrome menganggapnya extension baru dan pengaturannya kosong lagi. Kalau memang harus pindah folder, pakai **Simpan cadangan** di Pengaturan lebih dulu.

Cara manual di Firefox: pasang `.xpi` terbaru dengan cara yang sama, tanpa menghapus yang lama.

## Memilih penerjemah

Penerjemah dipilih di popup. Kalau pilihanmu butuh API key yang belum diisi, Stargazer memberi peringatan. Langkah mendapatkannya ada di link **Cara mendapatkan key**.

| Penerjemah | Yang dibutuhkan | Catatan |
|---|---|---|
| Google Translate | Tidak ada | Langsung bisa dipakai. |
| DeepL | API key | Paket API Free: 500.000 karakter per bulan. |
| Gemini | API key | Ada free tier. Teks yang dikirim lewat free tier boleh dipakai Google untuk melatih model. |
| SiliconFlow | API key | Model gratisnya terutama di siliconflow.cn, yang pendaftarannya butuh nomor HP China. |
| DeepSeek | API key | Berbayar per token. |
| PLaMo lokal | Windows dan [penghubung](#penghubung-windows) | Berjalan di CPU. Ada tiga ukuran, lihat [Model PLaMo](#model-plamo). |
| Claude | Windows, [penghubung](#penghubung-windows), dan [Claude Code](https://code.claude.com/docs) yang sudah login | Memakai batas paket Claude milikmu sendiri, tanpa API key. |
| Server AI | Ollama, LM Studio, llama.cpp, KoboldCpp, Jan, OpenRouter, atau server lain yang kompatibel dengan OpenAI | Alamatnya diisi di Pengaturan. |

Kalau penyedia menolak karena terlalu banyak permintaan, Stargazer menunggu lalu mencoba lagi. Kalau tetap gagal, ia beralih ke penerjemah lain yang punya key, lalu ke Google Translate.

### Model PLaMo

| Model | Unduhan | RAM | Waktu per balon | Hasil |
|---|---|---|---|---|
| 0.8B | 600 MB | 1 GB | 0,4 detik | Paling cepat, tapi sering salah kata dan tertukar "aku" dengan "kamu". |
| 2B (disarankan) | 1,8 GB | 3 GB | 1,5 detik | Jauh lebih tepat. |
| 8B | 5,3 GB | 9 GB | 6 sampai 8 detik | Sedikit lebih tepat dari 2B. Butuh komputer dengan RAM 16 GB. |

Waktunya diukur di laptop Core i5-8300H tanpa GPU. Bawaannya 0.8B.

Modelnya dipilih di popup atau di Pengaturan, lalu diunduh dan dinyalakan lewat tombol di bawahnya. Model yang sudah diunduh tersimpan di `%LOCALAPPDATA%\Stargazer\plamo` dan boleh dihapus dari sana.

## Cara pakai

- **Satu halaman:** klik **Terjemahkan halaman ini** di popup.
- **Satu gambar:** arahkan kursor ke gambar lalu klik **Terjemahkan**, atau klik kanan gambar dan pilih **Stargazer: terjemahkan gambar ini**.
- **Otomatis:** nyalakan **Otomatis di situs ini**. Halaman diterjemahkan saat mendekati layar.
- **Lihat aslinya:** klik terjemahannya. Klik sekali lagi untuk kembali.
- **Edit:** arahkan kursor ke gambar yang sudah diterjemahkan, lalu klik **Edit**. Kotak bisa digeser, diubah ukurannya, dan diperbaiki teksnya. Teks yang terlewat bisa ditandai dengan menarik kursor di area kosong. Ctrl+Z mengurungkan, Delete menghapus kotak, Esc menutup editor.
- **Simpan JPG:** tombolnya muncul di gambar yang sudah diterjemahkan.
- **Unduh semua gambar (ZIP):** di popup, menyimpan semua gambar di halaman itu yang sudah selesai diterjemahkan ke satu file.
- **Panel melayang:** klik ikon lepas di kanan atas popup. Panel bisa digeser, ditempel ke tepi kiri atau kanan layar, dan dikembalikan ke tombol extension.
- **Ukuran teks:** atur dengan slider di popup.
- **Glosarium:** isi nama dan istilah per seri, misalnya `魔王 = Raja Iblis`.
- **Karakter:** penerjemah AI mencatat nama, gender, dan gaya bicara tokoh supaya konsisten di halaman berikutnya. Catatannya bisa diperbaiki, misalnya `健太 = Kenta | laki-laki | santai, kakaknya Yuki`.
- **Mode baca nhentai:** **Vertikal** atau **Per halaman** (panah kiri/kanan, A/D, atau klik gambar). Halaman berikutnya dimuat dan diterjemahkan lebih dulu.
- **Manga dewasa:** Claude dan Gemini tidak menerima konten seksual, jadi seri yang ditandai **Manga dewasa** diterjemahkan penerjemah lain sesuai pilihan di Pengaturan (bawaan: DeepL).

## Penghubung (Windows)

Browser tidak mengizinkan extension menjalankan program. PLaMo, Claude, dan server Python dinyalakan oleh penghubung kecil lewat jalur resmi browser, *native messaging*. Di Chrome dan Edge, penghubung juga yang memperbarui folder extension. Selain untuk itu, penghubung tidak diperlukan.

1. Pilih PLaMo atau Claude di popup, lalu klik **Pasang penghubung**.
2. Buka `Pasang-Stargazer.cmd` yang terunduh. Windows bisa menampilkan peringatan karena file itu tidak ditandatangani secara digital.
3. Tombol untuk menjalankan layanannya muncul di popup.

Tidak butuh hak admin atau Python. Data disimpan di `%LOCALAPPDATA%\Stargazer`. Layanan berhenti saat tombol **Hentikan** diklik, extension dimuat ulang, atau browser ditutup. Pasang sekali di tiap browser yang dipakai. Di Chrome dan Edge, kalau folder extension dipindah, pasang penghubung sekali lagi.

Kalau PLaMo gagal menyala di komputer yang masih baru, pasang dulu [Microsoft Visual C++ Redistributable](https://aka.ms/vs/17/release/vc_redist.x64.exe).

Untuk menghapusnya, hapus folder tersebut dan kunci registry `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.stargazer.helper` (Firefox: `HKCU\Software\Mozilla\NativeMessagingHosts\com.stargazer.helper`).

## Data dan privasi

- Deteksi dan pembacaan teks berjalan di komputermu.
- Teks halaman dikirim ke penerjemah yang kamu pilih, atau ke penerjemah cadangan kalau pilihanmu gagal. PLaMo dan Server AI di komputer sendiri memprosesnya secara lokal.
- Gambar halaman hanya dikirim keluar kalau **AI membaca langsung dari gambar** dinyalakan di Pengaturan.
- Di Chrome dan Edge, extension memeriksa versi terbaru di GitHub paling sering sejam sekali. Unduhannya dicocokkan dengan SHA-256 dari GitHub sebelum dipasang. Untuk menemukan folder extension, penghubung mencari alamat foldernya di berkas pengaturan browser (`Preferences`), dan tidak ada yang dikirim keluar.
- API key disimpan di penyimpanan extension di browser. File dari **Simpan cadangan** ikut memuat API key, jadi jangan dibagikan.

## Batasan

- Bahasa asli dipilih manual. Halaman Korea yang dibaca dengan pilihan Jepang tidak akan diterjemahkan dengan benar.
- Kecepatannya sekitar 2–3 detik per halaman di laptop i5-8300H (Firefox sekitar 4–5 detik), ditambah waktu penerjemah.
- Efek suara (SFX) yang besar biasanya tidak dideteksi sebagai teks, jadi dibiarkan.
- Hanya membaca gambar `<img>`. Situs yang menggambar halaman ke `<canvas>` belum didukung.
- Gambar yang tidak bisa diambil langsung akan diambil lewat screenshot tab. Cara ini hanya berhasil untuk gambar yang muat di layar dan tidak berada di dalam iframe.
- Tebakan AI soal karakter bisa salah, terutama gender di halaman-halaman awal.

## Untuk pengembang

Untuk Chrome tidak ada proses build. Clone repo ini, lalu **Load unpacked** folder `extension/`.

Untuk Firefox, jalankan `node firefox.mjs` (Node 20.11+). Kode yang sama disalin ke `dist/firefox/` dengan `manifest.json` yang disesuaikan, lalu bisa dimuat lewat `about:debugging`.

Alurnya: deteksi balon dan teks, OCR, penghapusan teks, lalu satu halaman diterjemahkan sekaligus bersama glosarium, catatan karakter, dan dialog terakhir halaman sebelumnya.

| File | Isi |
|---|---|
| `extension/background.js` | Menu, pengaturan, header request, penerus pesan ke mesin. |
| `extension/offscreen.*` | Mesin: mengambil gambar, menerjemahkan, menyimpan hasil. |
| `extension/engine/` | Worker deteksi dan OCR, penghapusan teks, penerjemah, unduhan model, simpanan halaman. |
| `extension/content.js` | Deteksi gambar manga, mode otomatis, mode baca, antrean, dan overlay terjemahan. |
| `extension/editor.js` | Editor kotak dan teks, simpan JPG dan ZIP. |
| `extension/popup.*`, `extension/options.*` | Popup dan pengaturan. |
| `extension/panel.js`, `extension/panel-frame.js` | Panel melayang. |
| `extension/panduan.*`, `extension/keys.js` | Panduan API key dan peringatan key yang belum diisi. |
| `extension/update.js` | Pembaruan otomatis di Chrome dan Edge. |
| `extension/service.js` | Tombol layanan dan pembuat file pemasang penghubung. |
| `firefox.mjs` | Pembuat paket Firefox. |
| `extension/helper/` | Penghubung (`helper.ps1`), jembatan Claude, dan server Python opsional. |

Server Python opsional memakai model yang lebih besar, tapi hanya untuk bahasa Jepang dan jauh lebih lambat di CPU. Aktifkan lewat **Pemroses gambar: Server Python** di Pengaturan.

Supaya data penghubung tersimpan di folder proyek (`server/`, tidak ikut di-commit):

```powershell
powershell -ExecutionPolicy Bypass -File extension\helper\helper.ps1 -Data server -Install <ID extension>
```

ID di Firefox selalu `stargazer@dapakyuu.github.io`.

Untuk merilis, naikkan `version` di `extension/manifest.json`, lalu push tag dengan nomor yang sama (misalnya `v0.6.0`). GitHub Actions membuat zip kedua browser, `firefox-updates.json` (daftar versi yang dibaca Firefox), dan halaman rilisnya. Sejak saat itu pengguna Chrome dan Edge mulai menerima versi barunya.

Zip Firefox dari Actions belum ditandatangani. Unggah ke [addons.mozilla.org/developers](https://addons.mozilla.org/developers/) sebagai versi baru dengan pilihan **On your own**, sertakan "Source code (zip)" dari halaman rilis sebagai kode sumbernya, lalu lampirkan `.xpi` hasilnya ke rilis dengan nama `Stargazer-Firefox-x.x.x.xpi`. Namanya harus tepat, karena alamat itulah yang diunduh Firefox pengguna saat memperbarui.

## Kredit

- Cara kerjanya terinspirasi dari [MangaTranslator](https://github.com/meangrinch/MangaTranslator).
- Deteksi: [ogkalu/comic-text-and-bubble-detector](https://huggingface.co/ogkalu/comic-text-and-bubble-detector).
- OCR: [manga-ocr-2025-onnx](https://huggingface.co/l0wgear/manga-ocr-2025-onnx) untuk Jepang, [PP-OCRv5](https://huggingface.co/PaddlePaddle) untuk Korea dan China.
- Penghapusan teks di server Python: [LaMa versi manga](https://github.com/Sanster/models/releases/tag/AnimeMangaInpainting).
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (Microsoft, lisensi MIT), disertakan di `extension/vendor/ort/`.
- Penerjemah lokal: [PLaMo 3 Translate](https://huggingface.co/pfnet/plamo-3-translate-2b-GGUF) (lisensi PLaMo Community) lewat [llama.cpp](https://github.com/ggml-org/llama.cpp).
