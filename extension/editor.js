// Editor terjemahan di atas halaman: geser/ubah kotak, perbaiki teks, tambah teks yang terlewat, simpan JPG.
(() => {
  const sg = window.__stargazer;
  if (!sg || sg.editorLoaded) return;
  sg.editorLoaded = true;

  const CSS = `
    .layer.editing .bubble { pointer-events: none; }
    .edit-area { position: absolute; inset: 0; pointer-events: auto; cursor: crosshair; touch-action: none; }
    .box { position: absolute; box-sizing: border-box; border: 2px solid #3c6fd1; cursor: move; touch-action: none; }
    .box.skip { border-style: dashed; border-color: #8b8fa3; }
    .box.on { border-color: #f0b443; }
    .box i { position: absolute; width: 12px; height: 12px; background: #f0b443; display: none; }
    .box.on i { display: block; }
    .box i[data-c=nw] { left: -7px; top: -7px; cursor: nwse-resize; }
    .box i[data-c=ne] { right: -7px; top: -7px; cursor: nesw-resize; }
    .box i[data-c=sw] { left: -7px; bottom: -7px; cursor: nesw-resize; }
    .box i[data-c=se] { right: -7px; bottom: -7px; cursor: nwse-resize; }
    .panel {
      position: fixed; right: 16px; bottom: 16px; width: 320px; max-height: calc(100vh - 32px); overflow: auto;
      box-sizing: border-box; padding: 14px; border: 1px solid #2c376a; border-radius: 12px;
      background: #182042; color: #ece6d6; font: 14px/1.45 "Segoe UI", system-ui, sans-serif;
      display: grid; gap: 10px; box-shadow: 0 2px 10px rgba(0,0,0,.4); color-scheme: dark;
    }
    .panel.left { right: auto; left: 16px; }
    .panel p { margin: 0; color: #9c9bb2; font-size: 12px; }
    .panel p.bad { color: #ff8a7a; }
    .panel label { display: grid; gap: 4px; font-weight: 600; }
    .panel textarea, .panel input {
      font: inherit; font-weight: 400; width: 100%; box-sizing: border-box; padding: 7px 9px;
      border: 1px solid #2c376a; border-radius: 8px; background: #0f1428; color: #ece6d6; resize: vertical;
    }
    .panel input[type=range] { padding: 0; border: 0; accent-color: #f0b443; }
    .panel button {
      font: inherit; font-weight: 600; cursor: pointer; padding: 7px 10px;
      border: 1px solid #2c376a; border-radius: 8px; background: #1f2952; color: #ece6d6;
      display: flex; align-items: center; justify-content: center;
    }
    .panel button:hover:not(:disabled) { border-color: #9c9bb2; }
    .panel button:disabled { opacity: .45; cursor: default; }
    .panel button.main { background: #f0b443; border-color: #f0b443; color: #1a1405; }
    .panel :is(button, textarea, input):focus-visible { outline: 2px solid #f0b443; outline-offset: 1px; }
    .panel .row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .panel .terms { display: grid; grid-template-columns: 1fr 1fr auto; gap: 6px; }
    .panel [hidden] { display: none; }
  `;

  const MIN_BOX = 12; // px layar
  let ed = null; // { img, job, regions, patches, sel, undo, redo, area, panel, ui, busy }

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const selected = () => ed.regions.find((r) => r.id === ed.sel);

  // ---------- Riwayat ----------
  // Region dan tambalan tidak pernah diubah di tempat, jadi satu langkah cukup menyimpan daftarnya.
  function commit(regions, patches = ed.patches) {
    ed.undo.push({ regions: ed.regions, patches: ed.patches });
    ed.redo.length = 0;
    apply({ regions, patches });
  }
  function travel(from, to) {
    const state = from.pop();
    if (!state) return;
    to.push({ regions: ed.regions, patches: ed.patches });
    apply(state);
  }
  function apply(state) {
    Object.assign(ed, state);
    if (!selected()) ed.sel = null;
    draw();
  }
  const change = (id, props) => ed.regions.map((r) => (r.id === id ? { ...r, ...props } : r));

  // ---------- Tampilan ----------
  function draw() {
    ed.job.result = { ...ed.job.result, regions: ed.regions, patches: ed.patches };
    sg.render(ed.job);
    ed.job.layer.appendChild(ed.area); // selalu di atas balon
    ed.area.replaceChildren(
      ...ed.regions.map((r) => {
        const box = document.createElement("div");
        box.className = `box${r.skip ? " skip" : ""}${r.id === ed.sel ? " on" : ""}`;
        box.dataset.id = r.id;
        sg.placeBox(box, r);
        for (const c of ["nw", "ne", "sw", "se"]) {
          const h = document.createElement("i");
          h.dataset.c = c;
          box.appendChild(h);
        }
        return box;
      }),
    );
    drawPanel();
  }

  function drawPanel() {
    const { ui } = ed;
    const r = selected();
    ui.fields.hidden = !r;
    ui.hint.hidden = !!r;
    if (r) {
      if (ui.ja !== ed.focus) ui.ja.value = r.original;
      if (ui.tr !== ed.focus) ui.tr.value = r.translation || "";
      ui.scale.value = r.scale || 1;
      ui.read.textContent = r.skip ? "Terjemahkan juga" : "Baca ulang teks";
    }
    ui.undo.disabled = !ed.undo.length || ed.busy;
    ui.redo.disabled = !ed.redo.length || ed.busy;
    if (r) {
      // Panel pindah sisi kalau menutupi kotak yang dipilih.
      const b = ed.area.querySelector(".box.on").getBoundingClientRect();
      const p = ed.panel.getBoundingClientRect();
      if (b.right > p.left && b.left < p.right && b.bottom > p.top && b.top < p.bottom) ed.panel.classList.toggle("left");
    }
    for (const b of [ui.read, ui.again, ui.erase, ui.del, ui.all, ui.reset]) b.disabled = ed.busy;
  }

  function say(text, bad) {
    if (!ed) return;
    ed.ui.note.textContent = text;
    ed.ui.note.className = bad ? "bad" : "";
  }

  function el(tag, props = {}, ...kids) {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids);
    return e;
  }
  const button = (text, onclick, className = "") => el("button", { type: "button", textContent: text, onclick, className });

  function buildPanel(from) {
    const ui = {
      note: el("p", { role: "status" }),
      hint: el("p", { textContent: "Klik kotak untuk mengedit. Tarik di area kosong untuk menandai teks yang terlewat." }),
      ja: el("textarea", { rows: 2, lang: from }),
      tr: el("textarea", { rows: 3 }),
      scale: el("input", { type: "range", min: 0.5, max: 2, step: 0.05 }),
      termJa: el("input", { placeholder: "Nama asli", lang: from, ariaLabel: "Istilah asli" }),
      termOut: el("input", { placeholder: "Terjemahan", ariaLabel: "Terjemahan istilah" }),
      read: button("Baca ulang teks", readAgain),
      again: button("Terjemahkan ulang", () => translateAgain([selected()])),
      erase: button("Hapus teks asli", eraseMore),
      del: button("Hapus kotak", removeBox),
      undo: button("Urungkan", () => travel(ed.undo, ed.redo)),
      redo: button("Ulangi", () => travel(ed.redo, ed.undo)),
      all: button("Terjemahkan ulang semua", () => translateAgain(ed.regions.filter((r) => !r.skip && r.original))),
      reset: button("Buang editan", resetAll),
    };
    // Teks dicatat ke riwayat sekali per penyuntingan, tapi balonnya ikut berubah selagi mengetik.
    for (const [input, prop] of [[ui.ja, "original"], [ui.tr, "translation"], [ui.scale, "scale"]]) {
      let before = null;
      input.addEventListener("focus", () => (ed.focus = input));
      input.addEventListener("blur", () => ed && (ed.focus = null));
      input.addEventListener("input", () => {
        const value = prop === "scale" ? Number(input.value) : input.value;
        before ??= { regions: ed.regions, patches: ed.patches };
        apply({ regions: change(ed.sel, { [prop]: value, ...(prop === "translation" ? { skip: false } : {}) }) });
      });
      input.addEventListener("change", () => {
        if (!before) return;
        ed.undo.push(before);
        ed.redo.length = 0;
        before = null;
        drawPanel();
      });
    }
    ui.ja.addEventListener("select", () => {
      ui.termJa.value = ui.ja.value.slice(ui.ja.selectionStart, ui.ja.selectionEnd);
    });
    ui.fields = el("div", { style: "display:grid;gap:10px" },
      el("label", {}, "Teks asli", ui.ja),
      el("label", {}, "Terjemahan", ui.tr),
      el("label", {}, "Ukuran teks", ui.scale),
      el("div", { className: "row" }, ui.read, ui.again, ui.erase, ui.del),
      el("label", {}, "Tambah ke glosarium",
        el("div", { className: "terms" }, ui.termJa, ui.termOut, button("Tambah", addTerm))),
    );
    const panel = el("div", { className: "panel", role: "dialog", ariaLabel: "Editor terjemahan" },
      ui.hint, ui.fields,
      el("div", { className: "row" }, ui.undo, ui.redo),
      ui.all,
      el("div", { className: "row" }, ui.reset, button("Selesai", () => close(), "main")),
      ui.note,
    );
    panel.addEventListener("keydown", (e) => e.stopPropagation());
    return { ui, panel };
  }

  // ---------- Kerja mesin ----------
  async function work(label, fn) {
    if (ed.busy) return;
    const mine = ed;
    ed.busy = true;
    drawPanel();
    say(label);
    try {
      const done = await fn(mine);
      if (ed === mine) say(done || "");
    } catch (e) {
      if (ed === mine) say(e.message, true);
    } finally {
      mine.busy = false;
      if (ed === mine) drawPanel();
    }
  }

  const askBox = (box, kind, read) =>
    sg.ask("readBox", ed.img, { box: { x: box.x, y: box.y, w: box.w, h: box.h }, kind, read, lang: ed.job.lang });

  function readAgain() {
    const r = selected();
    return work("Membaca teks…", async (mine) => {
      const res = await askBox(r, r.kind, true);
      if (ed !== mine) return "";
      if (!res.original) return "Tidak ada teks yang terbaca di kotak ini.";
      // Teks aslinya sudah terhapus di halaman ini: jangan ditambal dua kali.
      const has = ed.patches.some((p) => p.rid === r.id);
      const patches = has ? ed.patches : [...ed.patches, ...res.patches.map((p) => ({ ...p, rid: r.id }))];
      commit(change(r.id, {
        original: res.original, translation: res.translation, skip: false, ...(has ? {} : { dark: res.dark, busy: res.busy }),
      }), patches);
      return "";
    });
  }

  function eraseMore() {
    const r = selected();
    return work("Menghapus teks asli…", async (mine) => {
      const res = await askBox(r, r.kind, false);
      if (ed !== mine) return;
      commit(change(r.id, { dark: res.dark, busy: res.busy }), [...ed.patches, ...res.patches.map((p) => ({ ...p, rid: r.id }))]);
    });
  }

  function translateAgain(list) {
    const items = list.filter((r) => r?.original);
    if (!items.length) return say("Tidak ada teks asli untuk diterjemahkan.", true);
    return work("Menerjemahkan…", async (mine) => {
      const out = await sg.ask("retranslate", ed.img, { texts: items.map((r) => r.original), lang: ed.job.lang });
      if (ed !== mine) return;
      const by = new Map(items.map((r, i) => [r.id, out[i]]));
      commit(ed.regions.map((r) => (by.has(r.id) ? { ...r, translation: by.get(r.id), skip: false } : r)));
    });
  }

  function addBox(rect) {
    return work("Membaca teks…", async (mine) => {
      const res = await askBox(rect, "free", true);
      if (ed !== mine) return "";
      if (!res.original) return "Tidak ada teks yang terbaca di sana.";
      const id = Math.max(0, ...ed.regions.map((r) => r.id)) + 1;
      ed.sel = id;
      commit(
        [...ed.regions, { id, ...res.place, original: res.original, translation: res.translation, kind: "free", dark: res.dark, busy: res.busy }],
        [...ed.patches, ...res.patches.map((p) => ({ ...p, rid: id }))],
      );
      return "";
    });
  }

  function removeBox() {
    const id = ed.sel;
    commit(ed.regions.filter((r) => r.id !== id), ed.patches.filter((p) => p.rid !== id));
  }

  async function addTerm() {
    const ja = ed.ui.termJa.value.trim();
    const out = ed.ui.termOut.value.trim();
    if (!ja || !out) return say("Isi istilah asli dan terjemahannya.", true);
    const { key, title } = sg.seriesInfo();
    await chrome.runtime.sendMessage({ type: "updateSeries", key, title, term: { ja, out } });
    if (!ed) return;
    ed.ui.termJa.value = ed.ui.termOut.value = "";
    say(`${ja} = ${out} tersimpan untuk seri ini.`);
  }

  function resetAll() {
    const { img, job } = ed;
    close(false);
    sg.retry(img, job);
  }

  // ---------- Geser, ubah ukuran, gambar kotak baru ----------
  function onPointerDown(e) {
    if (e.button || ed.busy) return;
    e.preventDefault();
    e.stopPropagation();
    ed.panel.querySelector(":focus")?.blur(); // catat ketikan yang belum tersimpan
    const { width: W, height: H, left, top } = ed.area.getBoundingClientRect();
    const start = { x: (e.clientX - left) / W, y: (e.clientY - top) / H };
    const corner = e.target.dataset.c;
    const boxEl = e.target.closest(".box");
    const old = boxEl && ed.regions.find((r) => r.id === Number(boxEl.dataset.id));
    let rect = old ? { x: old.x, y: old.y, w: old.w, h: old.h } : null;
    const [minW, minH] = [MIN_BOX / W, MIN_BOX / H];
    let target = boxEl;
    let moved = false;
    if (old && ed.sel !== old.id) {
      ed.sel = old.id;
      ed.area.querySelectorAll(".box").forEach((b) => b.classList.toggle("on", b === boxEl));
      drawPanel();
    }

    const onMove = (m) => {
      const x = clamp((m.clientX - left) / W, 0, 1);
      const y = clamp((m.clientY - top) / H, 0, 1);
      if (!moved && Math.hypot((x - start.x) * W, (y - start.y) * H) < 4) return;
      moved = true;
      if (!old) {
        rect = { x: Math.min(x, start.x), y: Math.min(y, start.y), w: Math.abs(x - start.x), h: Math.abs(y - start.y) };
        if (!target) ed.area.appendChild((target = el("div", { className: "box on" })));
      } else if (corner) {
        const right = old.x + old.w, bottom = old.y + old.h;
        const x0 = corner[1] === "w" ? Math.min(x, right - minW) : old.x;
        const y0 = corner[0] === "n" ? Math.min(y, bottom - minH) : old.y;
        const x1 = corner[1] === "e" ? Math.max(x, old.x + minW) : right;
        const y1 = corner[0] === "s" ? Math.max(y, old.y + minH) : bottom;
        rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      } else {
        rect = { ...rect, x: clamp(old.x + x - start.x, 0, 1 - old.w), y: clamp(old.y + y - start.y, 0, 1 - old.h) };
      }
      sg.placeBox(target, rect);
    };
    const area = ed.area;
    const onUp = () => {
      area.removeEventListener("pointermove", onMove);
      area.removeEventListener("pointerup", onUp);
      area.removeEventListener("pointercancel", onUp);
      if (!ed) return;
      if (!moved) {
        if (!old) ed.sel = null;
        return draw();
      }
      if (old) return commit(change(old.id, rect));
      target.remove();
      if (rect.w >= minW && rect.h >= minH) addBox(rect);
    };
    area.setPointerCapture(e.pointerId);
    area.addEventListener("pointermove", onMove);
    area.addEventListener("pointerup", onUp);
    area.addEventListener("pointercancel", onUp);
  }

  function onKey(e) {
    if (!ed) return;
    const typing = /^(INPUT|TEXTAREA)$/.test(e.composedPath()[0]?.tagName || "");
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (key === "escape") close();
    else if (typing) return;
    else if (ctrl && key === "z" && !e.shiftKey) travel(ed.undo, ed.redo);
    else if (ctrl && (key === "y" || (key === "z" && e.shiftKey))) travel(ed.redo, ed.undo);
    else if (key === "delete" && selected() && !ed.busy) removeBox();
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  window.addEventListener("keydown", onKey, true);

  // ---------- Buka / tutup ----------
  function open(img, job) {
    if (ed) close();
    const { shadow } = sg.getRoot();
    if (!shadow.querySelector("style[data-editor]")) {
      const st = el("style", { textContent: CSS });
      st.dataset.editor = "";
      shadow.appendChild(st);
    }
    const { regions, patches } = job.result;
    const { ui, panel } = buildPanel(job.from);
    const area = el("div", { className: "edit-area" });
    area.addEventListener("pointerdown", onPointerDown);
    area.addEventListener("click", (e) => e.stopPropagation());
    ed = { img, job, regions, patches, sel: null, undo: [], redo: [], area, panel, ui, busy: false, focus: null };
    job.layer.classList.remove("peek");
    job.layer.classList.add("editing");
    const r = img.getBoundingClientRect(); // panel di sisi yang tidak menutupi gambar
    panel.classList.toggle("left", r.left > document.documentElement.clientWidth - r.right);
    shadow.appendChild(panel);
    draw();
  }

  function close(save = true) {
    if (!ed) return;
    ed.panel.querySelector(":focus")?.blur();
    const { job, regions, patches, undo, area, panel, img } = ed;
    ed = null;
    area.remove();
    panel.remove();
    job.layer.classList.remove("editing");
    if (!save || !undo.length) return;
    sg.ask("saveEdit", img, { key: job.result.key, lang: job.lang, regions, patches })
      .catch((e) => sg.setBadge(job, `Stargazer: editan tidak tersimpan. ${e.message}`, true));
  }

  // ---------- Simpan JPG ----------
  const toBitmap = (dataUrl) =>
    createImageBitmap(new Blob([sg.dataUrlToBytes(dataUrl)], { type: dataUrl.slice(5, dataUrl.indexOf(";")) }));

  // Baris teks persis seperti yang tampil di layar, diukur dari posisi tiap huruf.
  function linesOf(bubble) {
    const node = bubble.firstChild?.firstChild; // teks di dalam alasnya
    if (!node) return [];
    const range = document.createRange();
    const lines = [];
    const text = node.data;
    for (let i = 0; i < text.length; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getClientRects()[0];
      if (!r || !r.height) continue;
      const last = lines.at(-1);
      if (last && Math.abs(last.top - r.top) < r.height / 2) {
        last.text += text[i];
        if (text[i].trim()) last.right = r.right;
      } else {
        // Kata yang dipenggal browser: tanda hubungnya tidak ada di teks aslinya.
        if (last && /\p{L}$/u.test(last.text) && /\p{L}/u.test(text[i])) last.text += "-";
        lines.push({ text: text[i], top: r.top, left: r.left, right: r.right, height: r.height });
      }
    }
    return lines;
  }

  // Gambar asli, tambalan, lalu teksnya, digambar seukuran aslinya.
  async function drawPage(img, job) {
    const { layer } = job;
    if (!layer.isConnected) throw new Error("Terjemahannya sudah dihapus dari halaman.");
    const page = await toBitmap(await sg.ask("image", img, {}));
    const patches = await Promise.all(job.result.patches.map(async (p) => ({ ...p, bitmap: await toBitmap(p.src) })));
    const canvas = document.createElement("canvas");
    canvas.width = page.width;
    canvas.height = page.height;
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(page, 0, 0);
    page.close();
    for (const p of patches) {
      g.drawImage(p.bitmap, p.x * canvas.width, p.y * canvas.height, p.w * canvas.width, p.h * canvas.height);
      p.bitmap.close();
    }
    sg.withLayout(img, job, () => {
      const box = layer.getBoundingClientRect();
      const k = canvas.width / box.width;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.lineJoin = "round";
      for (const b of layer.querySelectorAll(".bubble")) {
        const css = getComputedStyle(b);
        const size = parseFloat(css.fontSize) * k;
        const dark = b.classList.contains("dark");
        const busy = b.classList.contains("busy") || b.classList.contains("over");
        if (busy) {
          const r = b.firstChild.getBoundingClientRect();
          const m = 3 * k;
          g.fillStyle = dark ? "rgba(0,0,0,.8)" : "rgba(255,255,255,.85)";
          g.beginPath();
          g.roundRect((r.left - box.left) * k - m, (r.top - box.top) * k - m, r.width * k + 2 * m, r.height * k + 2 * m, 5 * k);
          g.fill();
        }
        g.font = `${css.fontWeight} ${size}px ${css.fontFamily}`;
        for (const l of linesOf(b)) {
          const x = ((l.left + l.right) / 2 - box.left) * k;
          const y = (l.top + l.height / 2 - box.top) * k;
          if (busy || b.classList.contains("free")) {
            g.strokeStyle = dark ? "#000" : "#fff";
            g.lineWidth = size / 5;
            g.strokeText(l.text.trim(), x, y);
          }
          g.fillStyle = css.color;
          g.fillText(l.text.trim(), x, y);
        }
      }
    });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (!blob) throw new Error("Gambar terlalu besar untuk disimpan.");
    return blob;
  }

  function save(blob, name) {
    const a = el("a", { href: URL.createObjectURL(blob), download: name.replace(/[\\/:*?"<>|]+/g, " ").trim() });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  }

  async function exportJpg(img, job) {
    sg.setBadge(job, "Stargazer: menyimpan gambar…");
    try {
      const blob = await drawPage(img, job);
      save(blob, `${sg.seriesInfo().title || "stargazer"} ${img.dataset.sgPage || [...document.images].indexOf(img) + 1}.jpg`);
      sg.setBadge(job, "");
    } catch (e) {
      sg.setBadge(job, `Stargazer: gambar tidak tersimpan. ${e.message}`, true);
    }
  }

  // ---------- Unduh semua (ZIP) ----------
  const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  function crc32(bytes) {
    let c = -1;
    for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return ~c >>> 0;
  }

  // ZIP tanpa kompresi, karena JPG sudah terkompresi. files = [{ name (ASCII), blob }]
  async function zip(files) {
    const now = new Date();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const record = (fields) => {
      const v = new DataView(new ArrayBuffer(fields.reduce((n, [size]) => n + size, 0)));
      let at = 0;
      for (const [size, value] of fields) {
        if (size === 4) v.setUint32(at, value, true);
        else v.setUint16(at, value, true);
        at += size;
      }
      return v.buffer;
    };
    const body = [];
    const index = [];
    let offset = 0;
    let indexSize = 0;
    for (const { name, blob } of files) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      // versi, tanda, metode 0 (disimpan apa adanya), waktu, tanggal, CRC, ukuran 2x, panjang nama, panjang tambahan
      const common = [[2, 20], [2, 0], [2, 0], [2, time], [2, date], [4, crc32(bytes)], [4, bytes.length], [4, bytes.length], [2, name.length], [2, 0]];
      const head = record([[4, 0x04034b50], ...common]);
      const entry = record([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]);
      body.push(head, name, blob);
      index.push(entry, name);
      offset += head.byteLength + name.length + bytes.length;
      indexSize += entry.byteLength + name.length;
    }
    const end = record([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, indexSize], [4, offset], [2, 0]]);
    return new Blob([...body, ...index, end], { type: "application/zip" });
  }

  // list = [[img, job]] sesuai urutan baca. Yang gagal dilewati dan dihitung.
  async function exportZip(list, onProgress) {
    const files = [];
    let next = 0;
    let done = 0;
    let failed = 0;
    const digits = Math.max(3, String(list.length).length);
    const worker = async () => {
      while (next < list.length) {
        const i = next++;
        const [img, job] = list[i];
        try {
          files[i] = { name: `${String(Number(img.dataset.sgPage) || i + 1).padStart(digits, "0")}.jpg`, blob: await drawPage(img, job) };
        } catch {
          failed++;
        }
        onProgress({ done: ++done, total: list.length });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const ready = files.filter(Boolean);
    if (!ready.length) throw new Error("Tidak ada gambar yang bisa disimpan.");
    const chapter = location.pathname.match(/(?:^|[/_.-])(?:chapter|chap|ch|episode|ep)[-_.]?(\d+(?:[-_.]\d+)?)/i)?.[1];
    save(await zip(ready), `${sg.seriesInfo().title || "stargazer"}${chapter ? ` chapter ${chapter}` : ""}.zip`);
    return { saved: ready.length, failed };
  }

  sg.setEditor({ open, close, exportJpg, exportZip, active: () => !!ed });
})();
