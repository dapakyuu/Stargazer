// Stargazer content script: pilih gambar manga, minta terjemahan, tempel di atas balon.
(() => {
  if (window.__stargazerLoaded) return;
  window.__stargazerLoaded = true;

  const MIN_NATURAL = 300; // px, gambar lebih kecil dianggap bukan halaman manga
  const MIN_RENDERED = 200;
  const CONCURRENCY = 2;

  const jobs = new Map(); // img -> { layer, status, lang, src, result: { key, regions, patches, engine } }
  let hidden = false;
  let fontSize = 18; // px, sama untuk semua balon (diatur user)
  let hoverPill = true;
  let fromLang = "ja"; // bahasa asli gambar, dipilih di popup
  let root = null;

  // ---------- Overlay root (shadow DOM supaya CSS situs tidak bentrok) ----------
  const CSS = `
    :host { all: initial; }
    .layer { position: absolute; pointer-events: none; }
    .patch { position: absolute; display: block; pointer-events: none; user-select: none; }
    .bubble {
      position: absolute; box-sizing: border-box; pointer-events: auto; cursor: pointer;
      display: flex; align-items: center; justify-content: center; text-align: center;
      padding: 3%;
      color: #111;
      font-family: var(--sg-font, "Anime Ace"), "Anime Ace", "Comic Neue", "Comic Sans MS", "Segoe UI", sans-serif;
      font-weight: 700; line-height: 1.2;
      overflow-wrap: break-word; hyphens: auto; overflow: visible;
    }
    .bubble.dark { color: #fff; }
    /* Teks di luar balon: garis tepi supaya terbaca di atas gambar. */
    .bubble.free { color: #111; text-shadow: 0 0 2px #fff, 0 0 2px #fff, 0 0 3px #fff, 0 0 4px #fff; }
    .bubble.free.dark { color: #fff; text-shadow: 0 0 2px #000, 0 0 2px #000, 0 0 3px #000, 0 0 4px #000; }
    /* Di atas raster atau gambar (busy), atau melewati garis balonnya (over): alas lembut di belakang teks,
       supaya titik dan garisnya tidak menyaru dengan huruf. */
    .bubble span { border-radius: 4px; }
    .bubble:is(.busy, .over) span { background: rgba(255,255,255,.85); box-shadow: 0 0 3px 3px rgba(255,255,255,.85); }
    .bubble.dark:is(.busy, .over) span { background: rgba(0,0,0,.8); box-shadow: 0 0 3px 3px rgba(0,0,0,.8); }
    .patch, .bubble { transition: opacity .15s; }
    .layer.peek .patch, .layer.peek .bubble { opacity: 0; }
    .layer.off .patch, .layer.off .bubble { display: none; }
    .badge {
      position: absolute; top: 8px; left: 8px; pointer-events: none;
      font: 600 12px/1.3 "Segoe UI", system-ui, sans-serif;
      padding: 5px 9px; border-radius: 6px; max-width: 80%;
      background: #1d2433; color: #f4f1e8; box-shadow: 0 1px 3px rgba(0,0,0,.3);
    }
    .badge.error { background: #8a1f1f; cursor: pointer; pointer-events: auto; }
    .pill {
      position: fixed; display: flex; gap: 2px; padding: 3px; border-radius: 8px;
      background: #1d2433; box-shadow: 0 1px 4px rgba(0,0,0,.35);
    }
    .pill[hidden] { display: none; }
    .pill button {
      font: 600 12px/1.3 "Segoe UI", system-ui, sans-serif; color: #f4f1e8;
      background: none; border: 0; border-radius: 6px; padding: 6px 10px; cursor: pointer;
      display: flex; align-items: center; justify-content: center;
    }
    .pill button:hover { background: #34405c; }
    .pill button:focus-visible { outline: 2px solid #f0b443; outline-offset: -2px; }
  `;

  function getRoot() {
    if (root?.host.isConnected) return root;
    const host = document.createElement("stargazer-overlay");
    host.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "closed" }); // closed: skrip situs tidak boleh menekan tombol atau membaca hasilnya
    const style = document.createElement("style");
    style.textContent = CSS;
    shadow.appendChild(style);
    document.documentElement.appendChild(host);
    root = { host, shadow };
    if (fontFamily) host.style.setProperty("--sg-font", fontFamily);
    return root;
  }

  // Font pilihan user (file TTF/OTF/WOFF dari Pengaturan).
  let fontFamily = "";
  async function loadFont(data) {
    fontFamily = "";
    try {
      if (data) {
        const face = new FontFace("Stargazer Kustom", dataUrlToBytes(data).buffer);
        document.fonts.add(await face.load());
        fontFamily = '"Stargazer Kustom"';
      }
    } catch {} // file font rusak: pakai font bawaan
    if (!root) return;
    if (fontFamily) root.host.style.setProperty("--sg-font", fontFamily);
    else root.host.style.removeProperty("--sg-font");
    for (const job of jobs.values()) fitAll(job.layer);
  }

  function dataUrlToBytes(url) {
    return Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0));
  }

  // ---------- Posisi layer mengikuti gambar ----------
  function placeLayer(img, layer) {
    const r = img.getBoundingClientRect();
    const visible = r.width > 0 && r.height > 0 && img.isConnected;
    layer.style.display = visible ? "" : "none";
    if (!visible) return false;
    const changed = layer._w !== r.width || layer._h !== r.height;
    layer.style.left = `${r.left + window.scrollX}px`;
    layer.style.top = `${r.top + window.scrollY}px`;
    layer.style.width = `${r.width}px`;
    layer.style.height = `${r.height}px`;
    layer._w = r.width;
    layer._h = r.height;
    return changed;
  }

  let placeQueued = false;
  function placeAll() {
    if (placeQueued) return;
    placeQueued = true;
    requestAnimationFrame(() => {
      placeQueued = false;
      for (const [img, job] of jobs) {
        if (!img.isConnected) {
          job.layer.remove();
          jobs.delete(img);
          continue;
        }
        if (placeLayer(img, job.layer)) fitAll(job.layer);
      }
    });
  }
  window.addEventListener("scroll", placeAll, { passive: true, capture: true });
  window.addEventListener("resize", placeAll);
  const ro = new ResizeObserver(placeAll);
  let lastHref = location.href;
  setInterval(() => {
    if (jobs.size) placeAll(); // pembaca yang menggeser layout tanpa event
    if (location.href !== lastHref) {
      lastHref = location.href; // navigasi SPA: cek ulang apakah ini halaman baca
      syncAuto();
    }
  }, 1000);

  // ---------- Ukuran font: sama untuk semua balon ----------
  const fits = (el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1;

  // Pakai ukuran pilihan user. Hanya balon yang tidak muat yang dikecilkan, paling kecil 70% dari ukuran itu;
  // kalau masih tidak muat, teks dibiarkan sedikit keluar balon daripada terpotong.
  function fit(el) {
    const size = fontSize * (el._scale || 1); // skala per balon diatur di editor
    el.style.fontSize = `${size}px`;
    if (el.clientWidth < 4 || fits(el)) return;
    let lo = Math.max(8, size * 0.7);
    let hi = size;
    while (hi - lo > 0.5) {
      const mid = (lo + hi) / 2;
      el.style.fontSize = `${mid}px`;
      if (fits(el)) lo = mid;
      else hi = mid;
    }
    el.style.fontSize = `${lo}px`;
  }
  function fitAll(layer) {
    const bubbles = [...layer.querySelectorAll(".bubble")];
    bubbles.forEach((el) => {
      fit(el);
      el.classList.toggle("over", !fits(el));
    });
    separate(bubbles, layer.getBoundingClientRect());
  }

  // Menjalankan fn selagi layer punya ukuran dan teksnya pas, walau terjemahan disembunyikan
  // atau gambarnya sedang tidak tampil (mode per halaman nhentai).
  function withLayout(img, job, fn) {
    const { layer } = job;
    if (!layer.isConnected) throw new Error("Terjemahannya sudah dihapus dari halaman.");
    const off = layer.classList.contains("off");
    const away = !img.getBoundingClientRect().width;
    layer.classList.remove("off");
    if (away) {
      const shown = [...jobs.keys()].find((i) => i.parentElement === img.parentElement && i.getBoundingClientRect().width);
      const width = layer._w || Math.min(img.naturalWidth, shown?.getBoundingClientRect().width || document.documentElement.clientWidth);
      layer.style.display = "";
      layer.style.visibility = "hidden";
      layer.style.width = `${width}px`;
      layer.style.height = `${(width * img.naturalHeight) / img.naturalWidth}px`;
    }
    try {
      fitAll(layer);
      return fn();
    } finally {
      layer.classList.toggle("off", off);
      if (away) {
        layer.style.display = "none";
        layer.style.visibility = "";
        layer._w = 0; // dipaskan ulang saat tampil
      }
    }
  }

  // Terjemahan tidak boleh saling menumpuk: yang bersinggungan dikecilkan sedikit demi sedikit (paling kecil 60%
  // dari ukuran pilihan) sambil digeser menjauh, tetap di dalam gambar.
  const GAP = 6; // px, termasuk alas dan garis tepi huruf
  function separate(bubbles, page) {
    const items = bubbles.map((el) => ({ el, text: el.firstChild, dx: 0, dy: 0 }));
    const measure = (t) => (t.r = t.text.getBoundingClientRect());
    items.forEach((t) => {
      t.text.style.transform = "";
      measure(t);
    });
    const move = (t, x, y) => {
      const { r } = t;
      const keep = (d, lo, hi) => (d < 0 ? Math.max(d, Math.min(0, lo)) : Math.min(d, Math.max(0, hi)));
      const mx = keep(x, page.left - r.left, page.right - r.right);
      const my = keep(y, page.top - r.top, page.bottom - r.bottom);
      t.dx += mx;
      t.dy += my;
      t.text.style.transform = `translate(${t.dx}px, ${t.dy}px)`;
      measure(t);
      return [x - mx, y - my]; // sisa yang tertahan tepi gambar
    };
    const shrink = (t) => {
      const size = parseFloat(t.el.style.fontSize);
      const least = Math.max(8, fontSize * (t.el._scale || 1) * 0.6);
      if (size <= least) return;
      t.el.style.fontSize = `${Math.max(least, size * 0.94)}px`;
      measure(t);
    };
    for (let round = 0; round < 200; round++) {
      let clash = false;
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const [a, b] = [items[i], items[j]];
          const over = () => [
            Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) + GAP,
            Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) + GAP,
          ];
          if (!a.r.width || !b.r.width || Math.min(...over()) <= 0.5) continue;
          clash = true;
          shrink(a);
          shrink(b);
          const [w, h] = over();
          if (Math.min(w, h) <= 0) continue;
          // Geser lewat sisi yang paling sedikit bertumpuk; urutan kiri-kanan dan atas-bawahnya tetap.
          const side = w < h;
          const mid = (r) => (side ? r.left + r.right : r.top + r.bottom);
          const dir = mid(a.r) <= mid(b.r) ? -1 : 1;
          const push = (t, d) => (side ? move(t, d, 0)[0] : move(t, 0, d)[1]);
          const half = (dir * Math.min(w, h)) / 2;
          const rest = push(a, half);
          const left = push(b, -half - rest);
          if (left) push(a, -left);
        }
      }
      if (!clash) return;
    }
  }

  // ---------- Render ----------
  function setBadge(job, text, isError) {
    let badge = job.layer.querySelector(".badge");
    if (!text) return badge?.remove();
    if (!badge) {
      badge = document.createElement("div");
      badge.className = "badge";
      badge.addEventListener("click", () => badge.classList.contains("error") && badge.remove());
      job.layer.appendChild(badge);
    }
    badge.classList.toggle("error", !!isError);
    badge.textContent = text;
    badge.title = isError ? "Klik untuk menutup" : "";
  }

  function placeBox(el, r) {
    el.style.left = `${r.x * 100}%`;
    el.style.top = `${r.y * 100}%`;
    el.style.width = `${r.w * 100}%`;
    el.style.height = `${r.h * 100}%`;
  }

  function render(job) {
    const { regions, patches, engine } = job.result;
    job.layer.querySelectorAll(".patch, .bubble").forEach((el) => el.remove());
    // Tambalan gambar yang teks aslinya sudah dihapus.
    for (const p of patches) {
      const im = document.createElement("img");
      im.className = "patch";
      im.src = p.src;
      im.alt = "";
      placeBox(im, p);
      job.layer.appendChild(im);
    }
    for (const r of regions) {
      if (r.skip || !r.translation) continue;
      const b = document.createElement("div");
      b.className = "bubble" + (r.dark ? " dark" : "") + (r.kind === "free" ? " free" : "")
        + (r.busy ?? r.kind === "free" ? " busy" : ""); // halaman simpanan lama belum punya tanda busy
      b.lang = job.lang;
      b._scale = r.scale;
      placeBox(b, r);
      const text = document.createElement("span");
      text.textContent = r.translation;
      b.appendChild(text);
      b.title = `${r.original}\n\n${engine ? `(${engine}) ` : ""}klik untuk lihat aslinya`;
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        job.layer.classList.toggle("peek");
      });
      job.layer.appendChild(b);
    }
    job.layer.classList.toggle("off", hidden);
    fitAll(job.layer);
  }

  // ---------- Ambil gambar ----------
  function srcOf(img) {
    return img.currentSrc || img.src;
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = reject;
      fr.readAsDataURL(blob);
    });
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = url;
    });
  }

  // Cadangan bila gambar tidak bisa di-fetch: screenshot tab lalu crop area gambar.
  // Satu per satu, karena halamannya digulir dan overlay-nya disembunyikan selama memotret.
  let shooting = Promise.resolve();
  function captureCrop(img) {
    const shot = shooting.then(() => cropNow(img));
    shooting = shot.catch(() => {});
    return shot;
  }
  async function cropNow(img) {
    if (window.top !== window) throw new Error("Gambar ini tidak bisa diambil (ada di dalam iframe).");
    img.scrollIntoView({ block: "center" });
    await new Promise((r) => setTimeout(r, 400));
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height) throw new Error("Gambar tidak bisa diambil karena sedang tidak tampil.");
    if (r.top < 0 || r.left < 0 || r.bottom > window.innerHeight || r.right > window.innerWidth) {
      throw new Error("Gambar tidak bisa diambil dan terlalu besar untuk di-screenshot.");
    }
    const host = getRoot().host;
    host.style.visibility = "hidden";
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: "capture" });
    } finally {
      host.style.visibility = "";
    }
    if (!res?.ok) throw new Error(res?.error || "Screenshot gagal.");
    const shot = await loadImage(res.dataUrl);
    const scale = shot.naturalWidth / window.innerWidth;
    const c = document.createElement("canvas");
    c.width = Math.round(r.width * scale);
    c.height = Math.round(r.height * scale);
    c.getContext("2d").drawImage(shot, r.left * scale, r.top * scale, c.width, c.height, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  }

  // Kirim pesan ke mesin beserta gambarnya. Error dari sana dilempar lengkap dengan kodenya.
  async function ask(type, img, extra) {
    const src = srcOf(img);
    const from = jobs.get(img)?.from || fromLang;
    const base = { type, from, pageUrl: location.href, series: seriesInfo(), ...extra };
    const send = async (msg) => {
      let res;
      try {
        res = await chrome.runtime.sendMessage(msg);
      } catch {
        throw new Error("Extension baru diperbarui. Muat ulang halaman ini.");
      }
      if (!res?.ok) throw Object.assign(new Error(res?.error || "Mesin tidak menjawab. Coba lagi."), { code: res?.code });
      return res.result;
    };
    const shot = shots.get(img);
    if (shot?.src === src) return send({ ...base, dataUrl: shot.dataUrl });
    if (src.startsWith("blob:") || src.startsWith("data:")) {
      return send({ ...base, dataUrl: await blobToDataUrl(await (await fetch(src)).blob()) });
    }
    try {
      return await send({ ...base, src });
    } catch (e) {
      if (e.code !== "FETCH_FAILED") throw e;
      const dataUrl = await captureCrop(img);
      if (srcOf(img) === src) shots.set(img, { src, dataUrl }); // editor butuh gambar yang sama lagi
      return send({ ...base, dataUrl });
    }
  }
  const shots = new WeakMap(); // img -> { src, dataUrl } hasil screenshot

  // ---------- Seri dan konteks ----------
  // Glosarium dan judul disimpan per seri. Kuncinya alamat tanpa bagian chapter.
  const ADULT_SITE = /(^|\.)(nhentai\.net|e-hentai\.org|exhentai\.org|hitomi\.la)$/;
  function seriesInfo() {
    const segs = location.pathname.split("/").filter(Boolean);
    let keep = null;
    for (let i = 0; i < segs.length && !keep; i++) {
      const m = segs[i].match(/^(.*?)[-_.]?(?:chapter|chap|ch|episode|ep|volume|vol)[-_.]?\d.*$/i);
      if (m) keep = [...segs.slice(0, i), ...(m[1] ? [m[1]] : [])];
    }
    keep ??= segs.length > 1 && /^\d+$/.test(segs.at(-1)) ? segs.slice(0, -1) : segs;
    const title = document.title
      .split(/\s[|–—»-]\s/)[0]
      .replace(/[\s,:-]*\b(chapter|chap|ch|episode|ep|vol(ume)?|page)\b\.?\s*\d.*$/i, "")
      .trim();
    return { key: [siteHost, ...keep].join("/"), title, adult: ADULT_SITE.test(siteHost) };
  }

  // Halaman terdekat sebelum gambar ini, supaya terjemahannya nyambung: dialog terakhirnya (prev),
  // atau alamatnya kalau masih diproses (after), nanti mesin menunggu hasilnya sebentar.
  function previousPage(img) {
    let near = null;
    for (const [other, job] of jobs) {
      if (other === img || !(job.running || (job.status === "done" && job.result))) continue;
      if (!(other.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      if (!near || near.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) near = other;
    }
    if (!near) return {};
    const job = jobs.get(near);
    if (job.running) return { after: job.src };
    const lines = job.result.regions.filter((r) => r.original && r.translation).slice(-8);
    return { prev: lines.map((r) => ({ ja: r.original, tr: r.translation })) };
  }

  // ---------- Antrean ----------
  const queue = [];
  let running = 0;

  // Jarak gambar ke layar (0 = sedang terlihat): yang paling dekat dikerjakan dulu.
  function distToView(img) {
    const i = nhMode === "page" && img.parentElement === stripEl ? Number(img.dataset.sgPage) : 0;
    if (i) return i >= nhCur ? (i - nhCur) * 1000 : (nhCur - i) * 1500; // halaman tersembunyi: urut nomor
    const r = img.getBoundingClientRect();
    if (r.bottom < 0) return -r.bottom * 1.5; // yang sudah lewat kalah dari yang di bawah
    return Math.max(0, r.top - window.innerHeight);
  }

  function pump() {
    while (running < CONCURRENCY && queue.length) {
      let best = 0;
      for (let i = 1; i < queue.length; i++) {
        if (distToView(queue[i].img) < distToView(queue[best].img)) best = i;
      }
      const entry = queue.splice(best, 1)[0];
      running++;
      runJob(entry).finally(() => {
        running--;
        pump();
      });
    }
  }

  let fallbackNoted = false;
  async function runJob({ img, lang, from, src, fresh }) {
    const job = jobs.get(img);
    // Entri basi: gambar sudah diganti, bahasanya diubah, atau job sudah dihapus.
    const stale = () => jobs.get(img) !== job || job.src !== src || job.lang !== lang || job.from !== from;
    if (!job || stale()) return;
    try {
      setBadge(job, "Stargazer: menerjemahkan…");
      job.running = true;
      const result = await ask("translate", img, { lang, fresh, ...previousPage(img) });
      if (stale()) return;
      job.status = "done";
      job.result = result;
      placeLayer(img, job.layer);
      render(job);
      const empty = !result.regions.some((r) => !r.skip);
      let note = empty ? "tidak ada teks" : "";
      if (result.fallback && !fallbackNoted) {
        fallbackNoted = true; // sekali saja per halaman
        note = `memakai ${result.engine}. ${result.fallback}`;
      }
      setBadge(job, note && `Stargazer: ${note}`);
      if (note) setTimeout(() => job.result === result && setBadge(job, ""), empty ? 2500 : 6000);
      refreshPill();
    } catch (e) {
      if (stale()) return;
      job.status = "error";
      setBadge(job, `Stargazer: ${e.message}`, true);
      if (e.code === "NO_MODEL" || e.code === "NO_SERVER") {
        // Gambar lain pasti gagal dengan sebab yang sama: cukup satu pesan.
        for (const q of queue.splice(0)) {
          const other = jobs.get(q.img);
          if (other) other.status = "idle";
        }
      }
    } finally {
      job.running = false;
    }
  }

  function enqueue(img, lang, fresh = false) {
    const src = srcOf(img);
    let job = jobs.get(img);
    const same = job && job.lang === lang && job.from === fromLang && job.src === src;
    if (!fresh && same && (job.status === "pending" || job.status === "done")) {
      return false;
    }
    if (!job) {
      const layer = document.createElement("div");
      layer.className = "layer";
      getRoot().shadow.appendChild(layer);
      job = { layer };
      jobs.set(img, job);
      ro.observe(img);
    }
    if (job.src && job.src !== src) dropStale(job);
    job.src = src;
    job.lang = lang;
    job.from = fromLang;
    job.status = "pending";
    placeLayer(img, job.layer);
    const i = queue.findIndex((q) => q.img === img);
    if (i >= 0) queue.splice(i, 1); // satu entri per gambar
    queue.push({ img, lang, from: fromLang, src, fresh });
    pump();
    return true;
  }

  // Pembaca menukar src di elemen yang sama (mis. halaman berikutnya): buang terjemahan lama.
  function dropStale(job) {
    job.layer.querySelectorAll(".patch, .bubble").forEach((el) => el.remove());
    job.layer.classList.remove("peek");
    job.result = null;
    setBadge(job, "");
  }

  function isMangaImage(img) {
    if (!img.complete || img.naturalWidth < MIN_NATURAL || img.naturalHeight < MIN_NATURAL) return false;
    if (stripEl && img.parentElement === stripEl) return true; // mode per halaman: halaman berikutnya tersembunyi
    const r = img.getBoundingClientRect();
    return r.width >= MIN_RENDERED && r.height >= MIN_RENDERED;
  }

  function clearAll() {
    editor?.close();
    queue.length = 0;
    for (const [img, job] of jobs) {
      job.layer.remove();
      ro.unobserve(img);
    }
    jobs.clear();
  }

  // ---------- Mode otomatis (per situs) ----------
  // Gambar diterjemahkan saat mendekati layar, jadi urutannya mengikuti urutan baca.
  let auto = false;
  let autoLang = "id";
  let seen = new WeakSet();
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting && isMangaImage(e.target)) {
          io.unobserve(e.target);
          enqueue(e.target, autoLang);
        }
      }
    },
    { rootMargin: "150% 0px" },
  );

  // Gambar yang sudah dimuat langsung masuk antrean; IntersectionObserver menangkap
  // gambar yang baru terlihat belakangan (mis. sempat tersembunyi).
  function tryEnqueue(img) {
    if (isMangaImage(img)) enqueue(img, autoLang);
  }

  function watchImage(img) {
    if (seen.has(img)) return;
    seen.add(img);
    io.observe(img);
    tryEnqueue(img);
  }

  const mo = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === "IMG") watchImage(n);
        else n.querySelectorAll("img").forEach(watchImage);
      }
    }
  });

  // Gambar lazy-load baru punya ukuran asli setelah "load": periksa ulang.
  document.addEventListener(
    "load",
    (e) => {
      if (e.target.tagName !== "IMG") return;
      const job = jobs.get(e.target);
      if (job?.src && job.src !== srcOf(e.target)) {
        dropStale(job);
        job.status = "idle";
      }
      if (!auto) return;
      watchImage(e.target);
      io.unobserve(e.target);
      io.observe(e.target);
      tryEnqueue(e.target);
    },
    true,
  );

  function setAuto(on, lang) {
    autoLang = lang;
    if (on && auto) {
      // Mesin/bahasa diganti: cek ulang gambar yang sudah dimuat (yang gagal dicoba lagi).
      for (const img of document.images) if (seen.has(img)) tryEnqueue(img);
      return;
    }
    if (on === auto) return;
    auto = on;
    if (on) {
      [...document.images].forEach(watchImage);
      mo.observe(document.documentElement, { childList: true, subtree: true });
    } else {
      // Keluar dari halaman baca: batalkan yang belum jalan.
      for (const { img } of queue) if (jobs.get(img)) jobs.get(img).status = "idle";
      queue.length = 0;
      mo.disconnect();
      io.disconnect();
      seen = new WeakSet();
    }
  }

  // Di dalam iframe, pakai host halaman utama supaya pengaturan per situs tetap berlaku.
  const siteHost = (() => {
    const anc = location.ancestorOrigins;
    try {
      return new URL(anc?.length ? anc[anc.length - 1] : location.href).hostname;
    } catch {
      return location.hostname;
    }
  })();

  // Situs yang punya halaman daftar/judul: mode otomatis hanya di halaman baca.
  const READER_PAGES = [
    { host: /(^|\.)nhentai\.net$/, path: /^\/g\/\d+\/\d+\/?$/ }, // /g/<id>/<halaman>/
    { host: /(^|\.)rawkuma\.(net|com)$/, path: /^\/manga\/[^/]+\/chapter-[^/]+\/?$/ }, // /manga/<judul>/chapter-<n>/
  ];
  function onReaderPage() {
    const rule = READER_PAGES.find((r) => r.host.test(siteHost));
    if (!rule) return true;
    return window.top === window && rule.path.test(location.pathname); // iframe di situs ini = iklan
  }

  // ---------- nhentai: semua halaman jadi satu gulir panjang ----------
  // Halaman berikutnya sudah dimuat dan diterjemahkan sebelum dibaca, tanpa pindah halaman.
  const NH_EXT = { j: "jpg", p: "png", w: "webp", g: "gif" };
  async function nhGalleryPages(id) {
    for (const s of document.scripts) {
      const m = s.textContent.match(/_gallery\s*=\s*JSON\.parse\(("(?:[^"\\]|\\.)*")\)/);
      if (m) {
        try {
          return JSON.parse(JSON.parse(m[1])).images.pages;
        } catch {}
      }
    }
    try {
      const r = await fetch(`/api/gallery/${id}`, { signal: AbortSignal.timeout(5000) }); // halaman kosong selama menunggu
      if (r.ok) return (await r.json()).images.pages;
    } catch {}
    return null; // tanpa data: tebak ekstensi lewat onerror
  }

  // Situs nhentai berupa aplikasi Svelte: gambar dibuat setelah skrip ini jalan,
  // dan pindah halaman tidak memuat ulang. Jadi tunggu gambarnya muncul.
  const IS_NH = /(^|\.)nhentai\.net$/.test(siteHost);
  let stripId = null; // id galeri yang sudah digabung
  let stripWait = null;
  function waitNhStrip() {
    if (stripWait) return;
    const tryBuild = () => {
      if (!buildNhStrip()) return false;
      stripWait?.disconnect();
      stripWait = null;
      return true;
    };
    if (tryBuild()) return;
    stripWait = new MutationObserver(tryBuild);
    stripWait.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  }
  function stopNhStrip() {
    stripWait?.disconnect();
    stripWait = null;
    stripGuard.disconnect();
    stripEl?.remove(); // keluar dari halaman baca / mode mati
    stripEl = null;
    hideNhReader(false);
    stripId = null;
  }

  // Hidrasi Svelte setelah halaman dimuat membuang elemen asing: pasang lagi strip yang sama
  // (gambar yang sudah dimuat tidak perlu diunduh ulang).
  let stripEl = null;
  const stripGuard = new MutationObserver(keepStrip);
  function keepStrip() {
    if (!stripEl) return;
    if (!document.getElementById("stargazer-strip-css")) hideNhReader(true);
    if (stripEl.isConnected) return;
    const box = document.querySelector("#image-container");
    if (!box) return;
    box.after(stripEl);
    showNhPage(Number(location.pathname.match(/^\/g\/\d+\/(\d+)/)?.[1]) || nhCur);
    if (auto) stripEl.querySelectorAll("img").forEach(tryEnqueue);
  }

  // Kembalikan true kalau gambar halaman sudah ada (penggabungan dimulai atau sudah jalan).
  function buildNhStrip() {
    const [, id, cur] = location.pathname.match(/^\/g\/(\d+)\/(\d+)/) || [];
    if (!id) return false;
    if (stripPending === id) return true; // masih mengambil daftar halaman
    const old = stripEl;
    if (old && stripId === id) {
      keepStrip();
      if (Number(cur) !== nhCur) showNhPage(Number(cur)); // pindah halaman lewat tombol situs
      return true;
    }
    const box = document.querySelector("#image-container");
    const first = box?.querySelector("img");
    const base = (first?.currentSrc || first?.src || "").match(/^(.*\/galleries\/\d+\/)\d+\.(\w+)/);
    if (!base) return false;
    old?.remove(); // galeri lain
    stripEl = null;
    stripId = id;
    hideNhReader(true); // sembunyikan sekarang supaya gambar asli tidak ikut diterjemahkan
    fillNhStrip(id, cur, box, base);
    return true;
  }

  let stripPending = null;
  async function fillNhStrip(id, cur, box, base) {
    stripPending = id;
    const pages = await nhGalleryPages(id).finally(() => {
      if (stripPending === id) stripPending = null;
    });
    cur = location.pathname.match(/^\/g\/\d+\/(\d+)/)?.[1] || cur; // bisa sudah pindah halaman
    const total = pages?.length || parseInt(document.querySelector(".num-pages")?.textContent, 10) || 0;
    if (!total || stripId !== id) {
      if (stripId === id) hideNhReader(false); // gagal: kembali ke pembaca asli
      return;
    }

    const strip = document.createElement("div");
    strip.id = "stargazer-strip";
    strip.style.cssText = "display:flex;flex-direction:column;align-items:center;gap:6px;margin:0 auto;";
    for (let i = 1; i <= total; i++) {
      const p = pages?.[i - 1];
      const exts = [...new Set([NH_EXT[p?.t] || base[2], "jpg", "webp", "png", "gif"])];
      let k = 0;
      const img = new Image();
      img.loading = "lazy";
      img.decoding = "async";
      img.alt = `Halaman ${i}`;
      img.dataset.sgPage = i;
      if (p?.w && p?.h) {
        img.width = p.w;
        img.height = p.h;
      } else {
        img.style.minHeight = "60vh"; // tempat sementara supaya lazy-load tidak memuat semua
      }
      img.style.display = "block";
      img.style.maxWidth = "100%";
      img.style.height = "auto";
      img.onload = () => (img.style.minHeight = "");
      img.onerror = () => {
        if (++k < exts.length) img.src = `${base[1]}${i}.${exts[k]}`;
      };
      img.src = `${base[1]}${i}.${exts[0]}`;
      strip.appendChild(img);
    }
    const live = document.querySelector("#image-container") || box; // bisa dibuat ulang saat menunggu
    if (!live.isConnected) return hideNhReader(false);
    live.after(strip);
    stripEl = strip;
    stripGuard.observe(document.documentElement, { childList: true, subtree: true });
    strip.addEventListener("click", (e) => {
      if (nhMode !== "page" || e.target.parentElement !== strip) return;
      const r = e.target.getBoundingClientRect();
      showNhPage(nhCur + (e.clientX < r.left + r.width / 3 ? -1 : 1)); // sepertiga kiri = mundur
    });
    showNhPage(Number(cur) || 1);
  }

  // Mode baca: "vertical" = semua halaman bersambung, "page" = satu halaman per layar.
  // Di mode per halaman, beberapa halaman berikutnya tetap dimuat (dan diterjemahkan) di belakang layar.
  const NH_AHEAD = 4;
  let nhMode = "vertical";
  let nhCur = 1;
  function showNhPage(n) {
    if (!stripEl) return;
    const imgs = stripEl.children;
    n = Math.min(Math.max(1, n), imgs.length);
    const paged = nhMode === "page";
    for (let i = 1; i <= imgs.length; i++) {
      const img = imgs[i - 1];
      img.style.display = !paged || i === n ? "block" : "none";
      if (paged && i >= n - 1 && i <= n + NH_AHEAD) img.loading = "eager";
    }
    const moved = n !== nhCur;
    nhCur = n;
    if (!paged) return imgs[n - 1]?.scrollIntoView();
    if (moved || stripEl.getBoundingClientRect().top < 0) stripEl.scrollIntoView();
    const url = location.pathname.replace(/^(\/g\/\d+\/)\d+/, `$1${n}`) + location.search;
    if (url !== location.pathname + location.search) {
      history.replaceState(history.state, "", url); // nomor di alamat ikut, muat ulang tetap di halaman ini
      lastHref = location.href;
    }
    placeAll();
  }
  function setNhMode(mode) {
    if (mode === nhMode) return;
    if (stripEl && nhMode === "vertical") {
      // Pindah ke per halaman: mulai dari halaman yang sedang dibaca.
      const at = [...stripEl.children].find((im) => im.getBoundingClientRect().bottom > window.innerHeight / 3);
      if (at) nhCur = Number(at.dataset.sgPage);
    }
    nhMode = mode;
    if (!stripEl) return;
    const n = nhCur;
    nhCur = 0; // paksa gulir ke halaman itu
    showNhPage(n);
  }
  window.addEventListener(
    "keydown",
    (e) => {
      if (nhMode !== "page" || !stripEl?.isConnected || e.ctrlKey || e.altKey || e.metaKey) return;
      if (editor?.active()) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
      const d = { ArrowRight: 1, ArrowLeft: -1, d: 1, a: -1, D: 1, A: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      e.stopImmediatePropagation(); // jangan sampai pembaca situs ikut pindah halaman
      showNhPage(nhCur + d);
    },
    true,
  );

  // Lewat CSS, supaya tetap tersembunyi walau Svelte membuat ulang elemennya.
  function hideNhReader(on) {
    let st = document.getElementById("stargazer-strip-css");
    if (!on) return st?.remove();
    if (st) return;
    st = document.createElement("style");
    st.id = "stargazer-strip-css";
    st.textContent = "#image-container{display:none!important}";
    document.head.appendChild(st);
  }

  async function syncAuto() {
    const s = await chrome.storage.local.get(["autoSites", "sourceLang", "targetLang", "fontSize", "nhMode", "hoverPill"]);
    if (IS_NH) setNhMode(s.nhMode || "vertical");
    fontSize = s.fontSize || 18;
    hoverPill = s.hoverPill !== false;
    fromLang = s.sourceLang || "ja";
    const on = (s.autoSites || []).includes(siteHost) && onReaderPage();
    setAuto(on, s.targetLang || "id");
    if (IS_NH && on) waitNhStrip();
    else if (IS_NH) stopNhStrip();
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const watched = ["autoSites", "sourceLang", "targetLang", "engine", "processor", "nhMode", "hoverPill", "modelReady"];
    if (watched.some((k) => changes[k])) syncAuto();
    if (changes.customFont) loadFont(changes.customFont.newValue?.data);
    if (changes.fontSize) {
      fontSize = changes.fontSize.newValue || 18;
      for (const job of jobs.values()) fitAll(job.layer);
    }
  });
  syncAuto();
  chrome.storage.local.get("customFont").then(({ customFont }) => customFont && loadFont(customFont.data));

  // ---------- Tombol melayang di atas gambar ----------
  let pill = null;
  let pillImg = null;
  let editor = null; // diisi editor.js
  let panel = null; // diisi panel.js

  function pillButton(label, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
      refreshPill();
    });
    return b;
  }

  function refreshPill() {
    if (!pill || pill.hidden || !pillImg) return;
    const img = pillImg;
    const job = jobs.get(img);
    const buttons = [];
    if (job?.status === "done" && job.src === srcOf(img)) {
      const peek = job.layer.classList.contains("peek");
      if (job.result.regions.some((r) => !r.skip)) {
        buttons.push(pillButton(peek ? "Lihat terjemahan" : "Lihat asli", () => job.layer.classList.toggle("peek")));
        buttons.push(pillButton("Simpan JPG", () => editor?.exportJpg(img, job)));
      }
      buttons.push(pillButton("Edit", () => {
        panel?.close(); // panel editor muncul di sisi yang sama
        editor?.open(img, job);
      }));
    } else if (job?.status !== "pending") {
      buttons.push(pillButton("Terjemahkan", async () => {
        const { targetLang } = await chrome.storage.local.get("targetLang");
        enqueue(img, targetLang || "id");
      }));
    }
    // Lewat background karena gambarnya bisa berada di iframe, sedangkan panel ada di halaman utama.
    buttons.push(pillButton("Panel", () => chrome.runtime.sendMessage({ type: "openPanel" })));
    pill.replaceChildren(...buttons);
    const r = img.getBoundingClientRect();
    pill.style.top = `${Math.max(8, r.top + 8)}px`;
    pill.style.right = `${Math.max(8, document.documentElement.clientWidth - r.right + 8)}px`;
  }

  function hidePill() {
    if (pill) pill.hidden = true;
    pillImg = null;
  }

  let pillWait = false;
  document.addEventListener(
    "pointermove",
    (e) => {
      if (!hoverPill || pillWait || e.pointerType === "touch") return;
      pillWait = true;
      const { clientX, clientY } = e;
      setTimeout(() => {
        pillWait = false;
        if (editor?.active()) return hidePill();
        if (pill && !pill.hidden && pill.matches(":hover")) return;
        // Banyak pembaca menaruh lapisan transparan di atas gambar, jadi cari sampai ke bawahnya.
        const img = document.elementsFromPoint(clientX, clientY).find((el) => el.tagName === "IMG" && isMangaImage(el));
        if (!img) return hidePill();
        if (img === pillImg) return;
        if (!pill?.isConnected) {
          pill = document.createElement("div");
          pill.className = "pill";
          getRoot().shadow.appendChild(pill);
        }
        pillImg = img;
        pill.hidden = false;
        refreshPill();
      }, 120);
    },
    { passive: true, capture: true },
  );
  window.addEventListener("scroll", hidePill, { passive: true, capture: true });

  // Dipakai editor.js dan panel.js (content script yang sama, file terpisah).
  window.__stargazer = {
    ask, render, getRoot, withLayout, placeBox, setBadge, seriesInfo, dataUrlToBytes,
    retry: (img, job) => enqueue(img, job.lang, true),
    setEditor: (e) => (editor = e),
    setPanel: (p) => (panel = p),
  };

  // ---------- Unduh semua (ZIP) ----------
  let zipping = false;
  async function downloadAll(list) {
    const tell = (zip) => chrome.runtime.sendMessage({ type: "zipProgress", ...zip }).catch(() => {}); // popup boleh sudah ditutup
    zipping = true;
    try {
      tell({ finished: true, ...(await editor.exportZip(list, tell)) });
    } catch (e) {
      tell({ finished: true, error: e.message });
    } finally {
      zipping = false;
    }
  }

  // ---------- Pesan dari popup / menu ----------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "translatePage") {
      const imgs = [...document.images].filter(isMangaImage);
      let added = 0;
      for (const img of imgs) if (enqueue(img, msg.lang)) added++;
      sendResponse({ found: imgs.length, added });
    } else if (msg.type === "translateImage") {
      const img = [...document.images].find((i) => srcOf(i) === msg.srcUrl || i.src === msg.srcUrl);
      if (img) {
        chrome.storage.local.get("targetLang").then(({ targetLang }) => enqueue(img, targetLang || "id"));
      }
      sendResponse({ found: img ? 1 : 0 });
    } else if (msg.type === "toggle") {
      hidden = !hidden;
      for (const job of jobs.values()) {
        job.layer.classList.toggle("off", hidden);
        if (!hidden) fitAll(job.layer); // saat tersembunyi ukurannya 0, jadi fit ulang
      }
      sendResponse({ hidden });
    } else if (msg.type === "downloadAll") {
      const list = [...jobs]
        // stripEl: gambar pembaca asli nhentai masih ada di baliknya, jangan ikut dua kali.
        .filter(([img, job]) => job.status === "done" && job.result && job.src === srcOf(img) && (!stripEl || img.parentElement === stripEl))
        .sort(([a], [b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      const pending = [...jobs.values()].filter((job) => job.status === "pending").length;
      const answer = { total: list.length, pending };
      if (!list.length) {
        // Semua frame ditanya dan jawaban pertama yang dipakai: beri kesempatan pada iframe yang berisi gambarnya.
        if (window.top !== window) return false;
        setTimeout(() => sendResponse(answer), 400);
        return true;
      }
      sendResponse(answer);
      if (!zipping) downloadAll(list);
    } else if (msg.type === "clear") {
      clearAll();
      sendResponse({ cleared: true });
    } else if (msg.type === "status") {
      sendResponse({ count: jobs.size, hidden, series: seriesInfo() });
    }
    return false;
  });
})();
