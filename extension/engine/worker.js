// Deteksi balon, OCR, dan penghapusan teks di browser (ONNX Runtime Web, CPU).
import * as ort from "../vendor/ort/ort.wasm.min.mjs";
import { createDecoder } from "./decoder.js";
import { parseDict, readBlocks } from "./lines.js";
import * as models from "./models.js";
import {
  area, clampBox, cleanOcr, dedupe, eraseText, groupUnits, hasWords, isSource, planTiles, readingOrder, textArea, tone,
} from "./pipeline.js";

ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;
// Setengah dari thread CPU, paling banyak 4: laptop tetap enak dipakai selama menerjemahkan.
ort.env.wasm.numThreads = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) >> 1));

const DET_SIZE = 640;
const DET_CONF = 0.3;
const OCR_SIZE = 224;
const OCR_BATCH = 12;
const OCR_MAX_STEPS = 120;
const [BOS, EOS] = [2, 3];
// Teks Jepang yang jelas bernilai di atas 0,95; huruf Korea atau garis gambar sekitar 0,6-0,75.
// Di dalam balon ambangnya longgar: dialog yang terlewat lebih merugikan daripada satu kotak salah.
const MIN_CONF = { bubble: 0.6, free: 0.8 };

const OPTIONS = { executionProviders: ["wasm"], enableCpuMemArena: false };
const loaded = {};
const load = (name, make) =>
  (loaded[name] ??= models
    .read(name)
    .then(make)
    .catch((e) => {
      delete loaded[name]; // boleh dicoba lagi setelah model diunduh
      throw e;
    }));
const session = (name) => load(name, (data) => ort.InferenceSession.create(data, OPTIONS));
const asText = (data) => new TextDecoder().decode(data);

// ---------- Gambar ----------
async function openImage(blob) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    const err = new Error("Format gambar tidak didukung.");
    err.code = "DECODE";
    throw err;
  }
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; // gambar transparan
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

const scratch = new OffscreenCanvas(DET_SIZE, DET_SIZE).getContext("2d", { willReadFrequently: true });
scratch.imageSmoothingQuality = "high";
function resized(canvas, x, y, w, h, size) {
  scratch.drawImage(canvas, x, y, w, h, 0, 0, size, size);
  return scratch.getImageData(0, 0, size, size).data;
}

async function toDataUrl(canvas, type, quality) {
  return new FileReaderSync().readAsDataURL(await canvas.convertToBlob({ type, quality }));
}

// ---------- Deteksi ----------
async function detect(canvas) {
  const { width: W, height: H } = canvas;
  const det = await session("detector");
  const bubbles = [], texts = [];
  for (const t of planTiles(W, H)) {
    const px = resized(canvas, 0, t.y, W, t.h, DET_SIZE);
    const n = DET_SIZE * DET_SIZE;
    const x = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[c * n + i] = px[i * 4 + c] / 255;
    const out = await det.run({
      images: new ort.Tensor("float32", x, [1, 3, DET_SIZE, DET_SIZE]),
      orig_target_sizes: new ort.Tensor("int64", BigInt64Array.from([BigInt(W), BigInt(t.h)]), [1, 2]),
    });
    const { labels, boxes, scores } = out;
    for (let i = 0; i < scores.data.length; i++) {
      if (scores.data[i] < DET_CONF) continue;
      const [x0, y0, x1, y1] = boxes.data.subarray(i * 4, i * 4 + 4);
      const box = clampBox([x0, y0 + t.y, x1, y1 + t.y], W, H);
      const mid = (box[1] + box[3]) / 2;
      if (area(box) < 64 || mid < t.top || mid >= t.bottom) continue;
      const label = Number(labels.data[i]); // 0 balon, 1 teks dalam balon, 2 teks di luar balon
      const score = scores.data[i];
      if (label === 0) bubbles.push({ box, score });
      else texts.push({ box, score, kind: label === 2 ? "free" : "bubble" });
    }
  }
  return dedupe(bubbles, texts);
}

// ---------- OCR Jepang (manga-ocr) ----------
const padded = ([x0, y0, x1, y1], W, H) => {
  const x = Math.max(0, Math.floor(x0 - 4)), y = Math.max(0, Math.floor(y0 - 4));
  return [x, y, Math.min(W, Math.ceil(x1 + 4)) - x, Math.min(H, Math.ceil(y1 + 4)) - y];
};

// Mengembalikan [{ text, conf }] per kotak; conf = rata-rata keyakinan model per huruf.
async function readJapanese(canvas, boxes) {
  const [enc, dec] = [await session("encoder"), await load("decoder", (data) => createDecoder(data, OPTIONS))];
  const vocab = await load("vocab", (data) => asText(data).split("\n").map((t) => t.replace(/^##/, "").trim()));
  const out = [];
  for (let at = 0; at < boxes.length; at += OCR_BATCH) {
    const part = boxes.slice(at, at + OCR_BATCH);
    const n = OCR_SIZE * OCR_SIZE;
    const x = new Float32Array(part.length * 3 * n);
    part.forEach((b, k) => {
      const px = resized(canvas, ...padded(b, canvas.width, canvas.height), OCR_SIZE);
      for (let i = 0; i < n; i++) {
        const l = (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 127.5 - 1;
        x[k * 3 * n + i] = x[(k * 3 + 1) * n + i] = x[(k * 3 + 2) * n + i] = l;
      }
    });
    const { last_hidden_state: h } = await enc.run({
      pixel_values: new ort.Tensor("float32", x, [part.length, 3, OCR_SIZE, OCR_SIZE]),
    });
    out.push(...(await decode(dec, h, vocab)));
  }
  return out;
}

async function decode(dec, states, vocab) {
  const result = Array.from({ length: states.dims[0] }, () => ({ ids: [], logp: 0 }));
  let live = result.map((_, i) => i); // baris yang belum selesai; yang selesai dibuang supaya makin cepat
  await dec.start(states);
  for (let step = 0; step < OCR_MAX_STEPS && live.length; step++) {
    const { data, size: V } = await dec.step(live.map((r) => result[r].ids.at(-1) ?? BOS), step);
    const keep = [];
    live.forEach((r, k) => {
      const row = data.subarray(k * V, (k + 1) * V);
      let best = 0;
      for (let i = 1; i < V; i++) if (row[i] > row[best]) best = i;
      let sum = 0;
      for (let i = 0; i < V; i++) sum += Math.exp(row[i] - row[best]);
      result[r].logp -= Math.log(sum);
      if (best === EOS) return;
      result[r].ids.push(best);
      const tail = result[r].ids.slice(-12);
      if (tail.length < 12 || new Set(tail).size > 1) keep.push(k); // huruf yang berulang terus = macet
    });
    if (keep.length !== live.length) {
      if (keep.length) dec.keep(keep);
      live = keep.map((k) => live[k]);
    }
  }
  return result.map(({ ids, logp }) => ({
    text: cleanOcr(ids.filter((i) => i > 4).map((i) => vocab[i] || "").join("")),
    conf: Math.exp(logp / (ids.length + 1)),
  }));
}

// Baca kotak-kotak teks dalam bahasa asli yang dipilih.
async function ocr(canvas, boxes, from) {
  if (!boxes.length) return [];
  if (from === "ja") return readJapanese(canvas, boxes);
  const [finder, reader] = [await session("finder"), await session(`${from}Reader`)];
  const dict = await load(`${from}Dict`, (data) => parseDict(asText(data)));
  return readBlocks({ finder, reader, dict }, canvas, boxes, from === "ko" ? " " : "");
}

// ---------- Halaman ----------
const rel = ([x0, y0, x1, y1], W, H) => ({ x: x0 / W, y: y0 / H, w: (x1 - x0) / W, h: (y1 - y0) / H });

async function erase(canvas, img, unit, rid) {
  const patches = [];
  for (const t of unit.texts) {
    const [x0, y0, x1, y1] = eraseText(img, t, unit.bubble);
    const c = new OffscreenCanvas(x1 - x0, y1 - y0);
    c.getContext("2d").putImageData(img, -x0, -y0, x0, y0, x1 - x0, y1 - y0);
    patches.push({ rid, ...rel([x0, y0, x1, y1], canvas.width, canvas.height), src: await toDataUrl(c, "image/webp", 0.92) });
  }
  return patches;
}

const readPixels = (canvas) => canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);

const OPS = {
  // Dua tahap: teksnya dikirim dulu (emit) supaya terjemahan bisa jalan selagi teks asli dihapus.
  async analyze({ blob, vision, from }, emit) {
    const ms = [performance.now()];
    const lap = () => ms.push(performance.now());
    const canvas = await openImage(blob);
    const { width: W, height: H } = canvas;
    lap();
    const { bubbles, texts } = await detect(canvas);
    lap();
    const group = (rtl) => readingOrder(groupUnits(bubbles, texts, W, H, rtl), H, rtl);
    let units;
    if (vision) {
      units = group(from === "ja");
      emit({ regions: toRegions(units, W, H), ...(await visionInput(canvas, units)) });
    } else {
      const boxes = texts.map((t) => t.box);
      const reads = new Map((await ocr(canvas, boxes, from)).map((r, i) => [boxes[i], r]));
      // Manhwa dan manhua modern dibaca dari kiri; manhua bertulisan vertikal dari kanan seperti manga.
      const upright = [...reads.values()].filter((r) => r.upright).length;
      units = group(from === "ja" || upright > reads.size / 2);
      for (const u of units) {
        const mine = u.texts.map((b) => reads.get(b)).filter((r) => r.text);
        u.original = mine.map((r) => r.text).join(from === "ko" ? " " : "");
        u.conf = Math.min(...mine.map((r) => r.conf));
      }
      units = units.filter((u) => hasWords(u.original) && (u.kind === "bubble" || u.original.length > 1));
      units.forEach((u) => (u.skip = u.conf < MIN_CONF[u.kind] || !isSource(u.original, from)));
      emit({ regions: toRegions(units, W, H) });
    }
    lap();
    const img = readPixels(canvas);
    const patches = [], tones = {};
    for (const [i, u] of units.entries()) {
      if (u.skip) continue; // teks aslinya tidak diterjemahkan, jadi jangan dihapus
      patches.push(...(await erase(canvas, img, u, i + 1)));
      tones[i + 1] = tone(img, u.area);
    }
    lap();
    const [open, find, read, wipe] = ms.slice(1).map((t, i) => Math.round(t - ms[i]));
    return { patches, tones, log: `${W}x${H}, ${units.length} teks: buka ${open}, deteksi ${find}, baca ${read}, hapus ${wipe} ms` };
  },

  // Satu kotak yang digambar atau diubah di editor.
  async readBox({ blob, box, kind, read, from }) {
    const canvas = await openImage(blob);
    const { width: W, height: H } = canvas;
    const b = clampBox([box.x * W, box.y * H, (box.x + box.w) * W, (box.y + box.h) * H], W, H);
    const original = read ? (await ocr(canvas, [b], from))[0].text : "";
    const img = readPixels(canvas);
    const patches = await erase(canvas, img, { texts: [b] }, 0);
    const place = textArea(b, kind, W, H);
    return { original, patches, ...tone(img, place), place: rel(place, W, H) };
  },

  async toJpeg({ blob }) {
    return (await openImage(blob)).convertToBlob({ type: "image/jpeg", quality: 0.95 });
  },
};

const toRegions = (units, W, H) =>
  units.map((u, i) => ({
    id: i + 1, ...rel(u.area, W, H), original: u.original || "", kind: u.kind, ...(u.skip ? { skip: true } : {}),
  }));

// Gambar untuk AI yang membaca sendiri: satu halaman diperkecil + potongan per balon.
async function visionInput(canvas, units) {
  const { width: W, height: H } = canvas;
  const shrink = async (x, y, w, h, max) => {
    const k = Math.min(1, max / Math.max(w, h));
    const c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(canvas, x, y, w, h, 0, 0, c.width, c.height);
    return (await toDataUrl(c, "image/jpeg", 0.85)).split(",")[1];
  };
  const around = units.map((u) => [
    Math.min(...u.texts.map((t) => t[0])), Math.min(...u.texts.map((t) => t[1])),
    Math.max(...u.texts.map((t) => t[2])), Math.max(...u.texts.map((t) => t[3])),
  ]);
  return {
    page: { b64: await shrink(0, 0, W, H, 1600), boxes: around.map(([a, b, c, d]) => [a / W, b / H, c / W, d / H]) },
    crops: await Promise.all(around.map((b) => shrink(...padded(b, W, H), 768))),
  };
}

// Satu pekerjaan pada satu waktu: sesi ONNX tidak boleh dipakai bersamaan.
let tail = Promise.resolve();
self.onmessage = ({ data: { id, op, args } }) => {
  tail = tail.then(async () => {
    try {
      const result = await OPS[op](args, (part) => self.postMessage({ id, part }));
      self.postMessage({ id, result });
    } catch (e) {
      self.postMessage({ id, error: e.message, code: e.code });
    }
  });
};
