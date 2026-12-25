// Fungsi murni untuk satu halaman: geometri kotak, pengelompokan balon, dan penghapusan teks.
// Kotak = [x0, y0, x1, y1] dalam piksel gambar asli. Gambar = { data (RGBA), width, height }.
// Aturannya sama dengan server/stargazer_server.py supaya hasil kedua pemroses sejalan.

// ---------- Geometri ----------
export const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
export const intersection = (a, b) =>
  area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
export const clampBox = (b, W, H) => [Math.max(0, b[0]), Math.max(0, b[1]), Math.min(W, b[2]), Math.min(H, b[3])];
export function inset(b, f) {
  const mx = (b[2] - b[0]) * f;
  const my = (b[3] - b[1]) * f;
  return [b[0] + mx, b[1] + my, b[2] - mx, b[3] - my];
}

// Gambar sangat panjang (webtoon) dipotong jadi tile tumpang-tindih; deteksi dimiliki tile
// yang intinya memuat titik tengahnya.
export function planTiles(w, h) {
  if (h <= w * 2) return [{ y: 0, h, top: 0, bottom: h }];
  const tileH = Math.round(w * 1.5);
  const overlap = Math.round(w * 0.3);
  const tiles = [];
  for (let y = 0; ; y += tileH - overlap) {
    const th = Math.min(tileH, h - y);
    tiles.push({ y, h: th });
    if (y + th >= h) break;
  }
  return tiles.map((t, i) => ({
    ...t,
    top: i === 0 ? 0 : t.y + overlap / 2,
    bottom: i === tiles.length - 1 ? h : t.y + t.h - overlap / 2,
  }));
}

// Detektor bisa memberi satu teks dua kali: sebagai teks balon dan teks bebas, atau beserta bingkainya.
// Tanpa disaring, kalimatnya diterjemahkan dua kali dan bertumpuk. Masukan dan hasil: { box, score, ... }.
export function dedupe(bubbles, texts) {
  const cover = (a, b) => intersection(a, b) / (Math.min(area(a), area(b)) || 1);
  const iou = (a, b) => intersection(a, b) / (area(a) + area(b) - intersection(a, b) || 1);
  const best = (list, same) => {
    const kept = [];
    for (const d of [...list].sort((a, b) => b.score - a.score)) {
      if (!kept.some((k) => same(k.box, d.box))) kept.push(d);
    }
    return kept;
  };
  const frames = best(bubbles, (a, b) => iou(a, b) > 0.6);
  // "Teks" seluas bingkainya dibuang bila teks di dalamnya juga ditemukan, supaya garis bingkai tidak ikut terhapus.
  const isFrame = (t) => frames.some((f) => iou(f.box, t.box) > 0.8);
  const inner = texts.filter((t) => !isFrame(t));
  const real = texts.filter((t) => !isFrame(t) || !inner.some((o) => cover(o.box, t.box) > 0.8));
  // "Teks bebas" yang ternyata di dalam balon atau bingkai narasi diperlakukan sebagai isi balon itu.
  const framed = (box) => frames.some((f) => intersection(f.box, box) > 0.9 * area(box) && area(f.box) < 4 * area(box));
  return {
    bubbles: frames.map((f) => f.box),
    texts: best(real, (a, b) => cover(a, b) > 0.5).map(({ box, kind }) => ({ box, kind: framed(box) ? "bubble" : kind })),
  };
}

// Gabungkan kotak teks ke balonnya. Satu unit = satu terjemahan. rtl = dibaca dari kanan ke kiri (manga).
export function groupUnits(bubbles, texts, W, H, rtl = true) {
  const inBubble = new Map();
  const units = [];
  for (const { box, kind } of texts) {
    let best = -1;
    let bestOv = 0.5;
    if (kind === "bubble") {
      bubbles.forEach((bb, i) => {
        const ov = intersection(box, bb) / (area(box) || 1);
        if (ov > bestOv) [best, bestOv] = [i, ov];
      });
    }
    if (best >= 0) {
      if (!inBubble.has(best)) inBubble.set(best, []);
      inBubble.get(best).push(box);
      continue;
    }
    units.push({ texts: [box], area: textArea(box, kind, W, H), kind });
  }
  for (const [i, boxes] of inBubble) {
    const [x0, y0, x1, y1] = bubbles[i];
    const m = 0.06 * Math.min(x1 - x0, y1 - y0);
    const inner = [x0 + m, y0 + m, x1 - m, y1 - m]; // bagian dalam balon, tanpa garis tepinya
    // Dalam satu balon, kolom teks Jepang dibaca dari kanan ke kiri; teks mendatar dari atas ke bawah.
    boxes.sort((a, b) => (rtl ? b[2] - a[2] : a[1] - b[1]));
    units.push({ texts: boxes, area: inner, bubble: inner, kind: "bubble" });
  }
  return units;
}

// Area terjemahan untuk teks tanpa balon.
export function textArea(box, kind, W, H) {
  const [x0, y0, x1, y1] = box;
  if (kind === "free" && y1 - y0 > 2.5 * (x1 - x0)) {
    // Teks vertikal sempit: lebarkan supaya terjemahan horizontal muat.
    const cx = (x0 + x1) / 2;
    const half = (y1 - y0) / 5;
    return clampBox([cx - half, y0, cx + half, y1], W, H);
  }
  if (kind === "bubble") return clampBox(inset(box, -0.1), W, H);
  return clampBox(box, W, H);
}

export function readingOrder(units, H, rtl = true) {
  const row = H < 4000 ? H / 12 : 300; // webtoon: baris tetap supaya urutannya tetap atas ke bawah
  return units.sort(
    (a, b) => Math.round(a.area[1] / row) - Math.round(b.area[1] / row) || (rtl ? b.area[2] - a.area[2] : a.area[0] - b.area[0]),
  );
}

// ---------- Teks hasil OCR ----------
const NO_WORDS = /^[^\p{L}\p{N}]*$/u;
export const hasWords = (text) => !NO_WORDS.test(text) && !/^[ー〜～]*$/.test(text);

// Teks Latin atau angka saja (mis. "OK!") sudah bisa dibaca apa adanya, dan tiap model OCR hanya mengerti bahasanya.
const SCRIPT = { ja: /[\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}]/u, ko: /\p{sc=Hangul}/u, zh: /\p{sc=Han}/u };
export const isSource = (text, from = "ja") => SCRIPT[from].test(text);

export function cleanOcr(text) {
  return text
    .replace(/\s+/g, "")
    .replace(/[．.・…‥]{2,}/g, "…")
    .replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)); // lebar penuh, seperti manga-ocr
}

// ---------- Penghapusan teks ----------
function ringPixels(img, box, clip, ring) {
  const { data, width: W, height: H } = img;
  const [x0, y0, x1, y1] = box;
  const out = [];
  for (let y = Math.max(0, y0 - ring); y < Math.min(H, y1 + ring); y++) {
    for (let x = Math.max(0, x0 - ring); x < Math.min(W, x1 + ring); x++) {
      if (x >= x0 && x < x1 && y >= y0 && y < y1) continue;
      if (clip && (x < clip[0] || x >= clip[2] || y < clip[1] || y >= clip[3])) continue;
      const i = (y * W + x) * 4;
      out.push([x, y, data[i], data[i + 1], data[i + 2]]);
    }
  }
  return out;
}

const median = (arr) => arr.sort((a, b) => a - b)[arr.length >> 1];

// Warna latar bila cincin piksel di sekeliling kotak polos (balon biasa); null bila bertekstur.
// clip = bagian dalam balon, supaya garis tepinya tidak ikut dihitung.
function flatColor(px) {
  if (px.length < 20) return null;
  const bg = [2, 3, 4].map((c) => median(px.map((p) => p[c])));
  const off = px.filter((p) => Math.max(...bg.map((v, c) => Math.abs(p[c + 2] - v))) > 40).length;
  return off / px.length > 0.02 ? null : bg; // toleransi noise JPEG
}

// Bidang warna a + bx + cy bila latarnya gradasi halus; null bila tidak cocok.
function planeColor(px) {
  if (px.length < 40) return null;
  const n = px.length;
  const mx = px.reduce((s, p) => s + p[0], 0) / n;
  const my = px.reduce((s, p) => s + p[1], 0) / n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of px) {
    const dx = p[0] - mx, dy = p[1] - my;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  const det = sxx * syy - sxy * sxy;
  if (Math.abs(det) < 1e-6) return null;
  const planes = [2, 3, 4].map((c) => {
    const m = px.reduce((s, p) => s + p[c], 0) / n;
    let sx = 0, sy = 0;
    for (const p of px) {
      sx += (p[0] - mx) * (p[c] - m);
      sy += (p[1] - my) * (p[c] - m);
    }
    const b = (sx * syy - sy * sxy) / det;
    const k = (sy * sxx - sx * sxy) / det;
    return (x, y) => m + b * (x - mx) + k * (y - my);
  });
  const off = px.filter((p) => planes.some((f, c) => Math.abs(p[c + 2] - f(p[0], p[1])) > 14)).length;
  return off / n > 0.03 ? null : planes;
}

// Balon atau latar polos: hapus hanya goresan hurufnya, supaya garis balon dan gambar di sudut kotak tetap utuh.
// Huruf = gumpalan yang warnanya beda dari latar dan seluruhnya ada di dalam kotak teks; garis balon selalu
// menembus keluar kotak. Mengembalikan false bila latarnya tidak polos.
const NEAR = 40; // selisih warna yang masih dianggap latar (noise JPEG)
function wipeStrokes(img, box, bubble) {
  const { data, width: W, height: H } = img;
  const pad = 16;
  const x0 = Math.max(0, box[0] - pad), y0 = Math.max(0, box[1] - pad);
  const w = Math.min(W, box[2] + pad) - x0, h = Math.min(H, box[3] + pad) - y0;
  const inBox = (x, y, grow) =>
    x + x0 >= box[0] - grow && x + x0 < box[2] + grow && y + y0 >= box[1] - grow && y + y0 < box[3] + grow;
  const at = (x, y) => ((y + y0) * W + x + x0) * 4;

  // Warna latar = warna terbanyak di kotak teks.
  const bins = Array.from({ length: 32 }, () => [0, 0, 0, 0]);
  let total = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!inBox(x, y, 0)) continue;
      const i = at(x, y);
      const b = bins[(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) >> 3];
      b[0]++;
      for (let c = 0; c < 3; c++) b[c + 1] += data[i + c];
      total++;
    }
  }
  const top = bins.reduce((a, b) => (b[0] > a[0] ? b : a));
  const bg = [1, 2, 3].map((c) => top[c] / top[0]);
  const plain = new Uint8Array(w * h);
  let share = 0, ring = 0, ringPlain = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = at(x, y);
      const ok = Math.abs(data[i] - bg[0]) <= NEAR && Math.abs(data[i + 1] - bg[1]) <= NEAR && Math.abs(data[i + 2] - bg[2]) <= NEAR;
      plain[y * w + x] = ok ? 1 : 0;
      if (inBox(x, y, 0)) share += ok;
      else { ring++; ringPlain += ok; }
    }
  }
  if (share / total < 0.45) return false;
  if (!bubble && ringPlain / (ring || 1) < 0.85) return false; // tanpa balon, sekitarnya juga harus polos

  // Beri nomor tiap gumpalan (latar: tetangga 4 arah, goresan: 8 arah).
  const label = new Int32Array(w * h);
  const comps = [null];
  const stack = [];
  for (let start = 0; start < w * h; start++) {
    if (label[start]) continue;
    const kind = plain[start], id = comps.length;
    const c = { kind, n: 0, x0: w, y0: h, x1: 0, y1: 0, touch: false };
    comps.push(c);
    label[start] = id;
    stack.push(start);
    while (stack.length) {
      const o = stack.pop(), x = o % w, y = (o / w) | 0;
      c.n++;
      if (x < c.x0) c.x0 = x;
      if (x > c.x1) c.x1 = x;
      if (y < c.y0) c.y0 = y;
      if (y > c.y1) c.y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((!dx && !dy) || (kind && dx && dy)) continue;
          const X = x + dx, Y = y + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const q = Y * w + X;
          if (!label[q] && plain[q] === kind) { label[q] = id; stack.push(q); }
        }
      }
    }
  }
  let inside = 0; // latar di dalam balon = gumpalan latar terbesar
  for (let i = 1; i < comps.length; i++) if (comps[i].kind && (!inside || comps[i].n > comps[inside].n)) inside = i;
  if (comps[inside].n < total * 0.3) return false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (label[y * w + x] !== inside) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const X = x + dx, Y = y + dy;
        if (X >= 0 && Y >= 0 && X < w && Y < h) comps[label[Y * w + X]].touch = true;
      }
    }
  }

  // Huruf yang menempel ke garis balon ikut terhapus bila letaknya jelas di tengah balon.
  const mid = bubble && [(bubble[0] + bubble[2]) / 2 - x0, (bubble[1] + bubble[3]) / 2 - y0];
  const rad = bubble && [(bubble[2] - bubble[0]) / 2, (bubble[3] - bubble[1]) / 2];
  const central = (x, y) => bubble && ((x - mid[0]) / rad[0]) ** 2 + ((y - mid[1]) / rad[1]) ** 2 < 0.65;
  const isText = (c) => inBox(c.x0, c.y0, 5) && inBox(c.x1, c.y1, 5);
  const wipe = new Uint8Array(w * h); // 1 = huruf, 2 = garis atau gambar yang harus tetap ada
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = comps[label[y * w + x]];
      if (c.kind) continue;
      wipe[y * w + x] = (c.touch && isText(c)) || central(x, y) ? 1 : 2;
    }
  }
  const keepOut = (x, y) => { // jangan menggerus tepi halus garis yang dipertahankan
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X >= 0 && Y >= 0 && X < w && Y < h && wipe[Y * w + X] === 2) return true;
      }
    }
    return false;
  };
  const G = 3; // tepi huruf yang samar (antialias, JPEG) ikut dihapus
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (wipe[y * w + x] !== 1) continue;
      for (let dy = -G; dy <= G; dy++) {
        for (let dx = -G; dx <= G; dx++) {
          const X = x + dx, Y = y + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h || wipe[Y * w + X] === 2) continue;
          if (!inBox(X, Y, 0)) continue; // tambalan hanya seluas kotak
          if (wipe[Y * w + X] !== 1 && keepOut(X, Y)) continue;
          const i = at(X, Y);
          for (let c = 0; c < 3; c++) data[i + c] = bg[c];
        }
      }
    }
  }
  return true;
}

// Hapus teks asli di satu kotak, langsung di img.data. Mengembalikan kotak tambalan (bilangan bulat).
export function eraseText(img, textBox, bubble) {
  const { data, width: W, height: H } = img;
  const box = [
    Math.max(0, Math.floor(textBox[0] - 4)), Math.max(0, Math.floor(textBox[1] - 4)),
    Math.min(W, Math.ceil(textBox[2] + 4)), Math.min(H, Math.ceil(textBox[3] + 4)),
  ];
  if (wipeStrokes(img, box, bubble)) return box;
  const px = ringPixels(img, box, bubble, 6);
  const flat = flatColor(px);
  const plane = flat ? null : planeColor(px);
  // Yang diisi hanya bagian dalam balon, supaya garis tepinya tetap utuh.
  const fill = bubble
    ? [Math.max(box[0], Math.floor(bubble[0])), Math.max(box[1], Math.floor(bubble[1])),
       Math.min(box[2], Math.floor(bubble[2])), Math.min(box[3], Math.floor(bubble[3]))]
    : box;
  if (flat || plane) {
    // Latar polos atau gradasi: cukup diisi warnanya.
    const [x0, y0, x1, y1] = fill;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * W + x) * 4;
        for (let c = 0; c < 3; c++) data[i + c] = flat ? flat[c] : plane[c](x, y);
      }
    }
    return box;
  }
  textureFill(img, fill, bubble);
  return box;
}

// Latar di belakang terjemahan. busy = raster atau gambar: teksnya butuh alas supaya terbaca.
export function tone(img, box) {
  const { data, width: W, height: H } = img;
  const b = clampBox(inset(box, 0.2), W, H).map(Math.floor);
  let sum = 0, sq = 0, n = 0;
  for (let y = b[1]; y < Math.max(b[3], b[1] + 1) && y < H; y += 2) {
    for (let x = b[0] + ((y >> 1) & 1); x < Math.max(b[2], b[0] + 1) && x < W; x += 2) {
      const i = (y * W + x) * 4;
      const l = (data[i] + data[i + 1] + data[i + 2]) / 3;
      sum += l;
      sq += l * l;
      n++;
    }
  }
  if (!n) return { dark: false, busy: false };
  const mean = sum / n;
  const busy = Math.sqrt(Math.max(0, sq / n - mean * mean)) > 30;
  return { dark: mean < (busy ? 80 : 110), busy }; // raster abu-abu: huruf hitam di alas putih, seperti aslinya
}

// ---------- Isi tekstur (PatchMatch bertingkat) ----------
// Lubang diisi dengan menyalin potongan 7x7 yang paling mirip dari sekitarnya, dari skala kecil ke besar.
// Cocok untuk raster (screentone) dan arsiran manga, yang jadi buram kalau hanya dirata-rata.
const R = 3; // jari-jari potongan
const MAX_REGION = 220_000; // piksel area kerja; lebih besar dari ini diperkecil dulu

// clip = bagian dalam balon: raster di luar garisnya jangan ikut disalin ke dalam.
function textureFill(img, box, clip) {
  const { data, width: W, height: H } = img;
  const m = Math.round(Math.min(96, Math.max(28, 0.35 * Math.max(box[2] - box[0], box[3] - box[1]))));
  const [cx0, cy0, cx1, cy1] = clip ? clip.map(Math.floor) : [0, 0, W, H];
  const x0 = Math.max(cx0, box[0] - m), y0 = Math.max(cy0, box[1] - m);
  const x1 = Math.min(cx1, box[2] + m), y1 = Math.min(cy1, box[3] + m);
  const step = Math.max(1, Math.ceil(Math.sqrt(((x1 - x0) * (y1 - y0)) / MAX_REGION)));
  const w = Math.floor((x1 - x0) / step), h = Math.floor((y1 - y0) / step);

  // Halaman manga hampir selalu abu-abu: satu kanal cukup, tiga kali lebih cepat.
  let gray = true;
  for (let y = y0; y < y1 && gray; y += 3) {
    for (let x = x0; x < x1; x += 3) {
      const i = (y * W + x) * 4;
      if (Math.abs(data[i] - data[i + 1]) > 10 || Math.abs(data[i] - data[i + 2]) > 10) { gray = false; break; }
    }
  }
  const C = gray ? 1 : 3;
  const px = new Float32Array(w * h * C);
  const hole = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = x0 + x * step, sy = y0 + y * step;
      const i = (sy * W + sx) * 4;
      for (let c = 0; c < C; c++) px[(y * w + x) * C + c] = data[i + c];
      if (sx + step > box[0] && sx < box[2] && sy + step > box[1] && sy < box[3]) hole[y * w + x] = 1;
    }
  }
  const out = inpaint({ px, hole, w, h, C });
  for (let y = box[1]; y < box[3]; y++) {
    for (let x = box[0]; x < box[2]; x++) {
      const j = Math.min(h - 1, Math.floor((y - y0) / step)) * w + Math.min(w - 1, Math.floor((x - x0) / step));
      const i = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) data[i + c] = out[j * C + (C === 1 ? 0 : c)];
    }
  }
}

function halve({ px, hole, w, h, C }) {
  const nw = w >> 1, nh = h >> 1;
  const np = new Float32Array(nw * nh * C), nhole = new Uint8Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      let n = 0;
      const o = y * nw + x;
      for (let k = 0; k < 4; k++) {
        const j = (y * 2 + (k >> 1)) * w + x * 2 + (k & 1);
        if (hole[j]) continue;
        n++;
        for (let c = 0; c < C; c++) np[o * C + c] += px[j * C + c];
      }
      if (n) for (let c = 0; c < C; c++) np[o * C + c] /= n;
      else nhole[o] = 1;
    }
  }
  return { px: np, hole: nhole, w: nw, h: nh, C };
}

// Isi awal: rata-rata tetangga yang sudah terisi, dari tepi ke tengah.
function spread({ px, hole, w, h, C }) {
  const left = Uint8Array.from(hole);
  for (;;) {
    const done = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = y * w + x;
        if (!left[o]) continue;
        const sum = [0, 0, 0];
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const X = x + dx, Y = y + dy;
            if (X < 0 || Y < 0 || X >= w || Y >= h || left[Y * w + X]) continue;
            n++;
            for (let c = 0; c < C; c++) sum[c] += px[(Y * w + X) * C + c];
          }
        }
        if (n) done.push([o, sum.map((v) => v / n)]);
      }
    }
    if (!done.length) return;
    for (const [o, v] of done) {
      left[o] = 0;
      for (let c = 0; c < C; c++) px[o * C + c] = v[c];
    }
  }
}

// Acak yang bisa diulang, supaya gambar yang sama selalu menghasilkan tambalan yang sama.
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function inpaint(base) {
  const levels = [base];
  for (;;) {
    const l = levels[levels.length - 1];
    if (Math.min(l.w, l.h) < 40 || levels.length > 5) break;
    levels.push(halve(l));
  }
  const rand = rng(7);
  let prev = null; // { nnf, w, h } dari skala di bawahnya
  for (let li = levels.length - 1; li >= 0; li--) {
    const L = levels[li];
    if (!prev) spread(L);
    const next = solveLevel(L, prev, rand, li === 0 ? 2 : 4, li === 0);
    if (next) prev = next;
    else if (prev) spread(L);
  }
  return levels[0].px;
}

function solveLevel(L, prev, rand, rounds, final) {
  const { px, hole, w, h, C } = L;
  // Titik sumber: potongan utuh tanpa lubang. Titik sasaran: potongan yang menyentuh lubang.
  const integral = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    for (let x = 0, row = 0; x < w; x++) {
      row += hole[y * w + x];
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
    }
  }
  const isSource = new Uint8Array(w * h);
  const sources = [], targets = [];
  for (let y = R; y < h - R; y++) {
    for (let x = R; x < w - R; x++) {
      const W1 = w + 1;
      const n = integral[(y + R + 1) * W1 + x + R + 1] - integral[(y - R) * W1 + x + R + 1]
        - integral[(y + R + 1) * W1 + x - R] + integral[(y - R) * W1 + x - R];
      if (n) targets.push(y * w + x);
      else { isSource[y * w + x] = 1; sources.push(y * w + x); }
    }
  }
  if (!sources.length || !targets.length) return null;

  const nnf = new Int32Array(w * h).fill(-1);
  const pick = () => sources[(rand() * sources.length) | 0];
  for (const t of targets) {
    let s = -1;
    if (prev) {
      const x = t % w, y = (t / w) | 0;
      const px2 = Math.min(prev.w - 1, x >> 1), py2 = Math.min(prev.h - 1, y >> 1);
      const q = prev.nnf[py2 * prev.w + px2];
      if (q >= 0) {
        const sx = (q % prev.w) * 2 + (x & 1), sy = ((q / prev.w) | 0) * 2 + (y & 1);
        if (sx < w && sy < h && isSource[sy * w + sx]) s = sy * w + sx;
      }
    }
    nnf[t] = s >= 0 ? s : pick();
  }

  const dist = (t, s, best) => {
    let d = 0;
    for (let dy = -R; dy <= R; dy++) {
      let a = (t + dy * w - R) * C, b = (s + dy * w - R) * C;
      for (const end = a + (2 * R + 1) * C; a < end; a++, b++) {
        const e = px[a] - px[b];
        d += e * e;
      }
      if (d >= best) return d;
    }
    return d;
  };

  const cost = new Float32Array(w * h);
  const vote = (sharp) => {
    const sum = new Float32Array(w * h * C), weight = new Float32Array(w * h);
    const mid = Math.max(1, median(targets.map((t) => cost[t])));
    for (const t of targets) {
      const s = nnf[t];
      const wt = Math.exp(-cost[t] / (sharp ? mid * 0.35 : mid)) + 1e-6;
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          const o = t + dy * w + dx;
          if (!hole[o]) continue;
          const q = s + dy * w + dx;
          // Bagian tengah potongan paling dipercaya: tepi raster jadi tetap tajam.
          const k = sharp ? wt / (1 + 4 * (dx * dx + dy * dy)) : wt;
          weight[o] += k;
          for (let c = 0; c < C; c++) sum[o * C + c] += k * px[q * C + c];
        }
      }
    }
    for (let o = 0; o < hole.length; o++) {
      if (hole[o] && weight[o]) for (let c = 0; c < C; c++) px[o * C + c] = sum[o * C + c] / weight[o];
    }
  };

  if (prev) {
    for (const t of targets) cost[t] = 1;
    vote(false); // isi awal dari hasil skala sebelumnya
  }
  for (let r = 0; r < rounds; r++) {
    for (const t of targets) cost[t] = dist(t, nnf[t], Infinity);
    for (let pass = 0; pass < 2; pass++) {
      const dir = pass ? -1 : 1;
      for (let k = 0; k < targets.length; k++) {
        const t = targets[pass ? targets.length - 1 - k : k];
        let best = cost[t], at = nnf[t];
        const attempt = (s) => {
          if (s < 0 || s >= isSource.length || !isSource[s] || s === at) return;
          const d = dist(t, s, best);
          if (d < best) { best = d; at = s; }
        };
        const a = nnf[t - dir], b = nnf[t - dir * w];
        if (a >= 0) attempt(a + dir);
        if (b >= 0) attempt(b + dir * w);
        const cx = at % w, cy = (at / w) | 0;
        for (let rad = Math.max(w, h) >> (final ? 3 : 1); rad >= 1; rad >>= 1) {
          const x = Math.round(cx + (rand() * 2 - 1) * rad), y = Math.round(cy + (rand() * 2 - 1) * rad);
          if (x >= R && y >= R && x < w - R && y < h - R) attempt(y * w + x);
        }
        cost[t] = best;
        nnf[t] = at;
      }
    }
    vote(final && r === rounds - 1);
  }
  return { nnf, w, h };
}
