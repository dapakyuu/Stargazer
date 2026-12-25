// OCR Korea dan China (PP-OCRv5 mobile): cari baris teks di dalam tiap kotak, lalu baca baris demi baris.
import * as ort from "../vendor/ort/ort.wasm.min.mjs";

const LINE_H = 48; // tinggi masukan model pembaca
const MIN_W = 320; // baris pendek diberi ruang kosong sampai lebar ini, seperti saat modelnya dilatih
const MAX_W = 1600;
const BATCH = 8;
const [FIND_MIN, FIND_MAX] = [320, 640]; // sisi panjang kotak saat mencari baris
const PIXEL_CONF = 0.3;
const LINE_CONF = 0.6;
const GROW = 1.5; // model menandai bagian tengah baris saja, jadi hasilnya dilebarkan
const UPRIGHT = 1.5; // tinggi/lebar di atas ini = kolom vertikal

const scratch = new OffscreenCanvas(1, 1);
const g = scratch.getContext("2d", { willReadFrequently: true });

// Potongan gambar sebagai tensor BGR; upright = kolom vertikal diputar 90 derajat supaya jadi baris.
function pixels(canvas, [x0, y0, x1, y1], w, h, mean, std, upright) {
  scratch.width = w;
  scratch.height = h;
  g.imageSmoothingQuality = "high";
  if (upright) {
    g.translate(0, h);
    g.rotate(-Math.PI / 2);
    g.drawImage(canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, h, w);
  } else g.drawImage(canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  const n = w * h;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[c * n + i] = (px[i * 4 + 2 - c] / 255 - mean[c]) / std[c];
  return out;
}

// ---------- Cari baris ----------
async function findLines(finder, canvas, box) {
  const pad = Math.max(8, 0.06 * Math.max(box[2] - box[0], box[3] - box[1]));
  const area = [
    Math.max(0, box[0] - pad), Math.max(0, box[1] - pad),
    Math.min(canvas.width, box[2] + pad), Math.min(canvas.height, box[3] + pad),
  ];
  const [bw, bh] = [area[2] - area[0], area[3] - area[1]];
  const long = Math.max(bw, bh);
  const k = Math.min(3, Math.min(FIND_MAX, Math.max(FIND_MIN, long)) / long);
  const [w, h] = [bw, bh].map((v) => Math.max(32, Math.round((v * k) / 32) * 32));
  const x = pixels(canvas, area, w, h, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
  const out = await finder.run({ [finder.inputNames[0]]: new ort.Tensor("float32", x, [1, 3, h, w]) });
  const map = out[finder.outputNames[0]].data;

  const seen = new Uint8Array(w * h);
  const lines = [];
  const stack = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || map[start] < PIXEL_CONF) continue;
    let [l, t, r, b, n, sum] = [w, h, 0, 0, 0, 0];
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const o = stack.pop(), cx = o % w, cy = (o / w) | 0;
      n++;
      sum += map[o];
      if (cx < l) l = cx;
      if (cx > r) r = cx;
      if (cy < t) t = cy;
      if (cy > b) b = cy;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const X = cx + dx, Y = cy + dy, q = Y * w + X;
        if (X >= 0 && Y >= 0 && X < w && Y < h && !seen[q] && map[q] >= PIXEL_CONF) { seen[q] = 1; stack.push(q); }
      }
    }
    const [lw, lh] = [r - l + 1, b - t + 1];
    if (Math.min(lw, lh) < 3 || sum / n < LINE_CONF) continue;
    const d = (lw * lh * GROW) / (2 * (lw + lh));
    const [sx, sy] = [bw / w, bh / h];
    lines.push([
      Math.max(area[0], area[0] + (l - d) * sx), Math.max(area[1], area[1] + (t - d) * sy),
      Math.min(area[2], area[0] + (r + 1 + d) * sx), Math.min(area[3], area[1] + (b + 1 + d) * sy),
    ]);
  }
  return lines.length ? lines : [box]; // tidak ketemu: baca kotaknya sebagai satu baris
}

const size = ([x0, y0, x1, y1]) => [x1 - x0, y1 - y0];
const isUpright = (b) => size(b)[1] > UPRIGHT * size(b)[0];

// Urutan baca: baris mendatar atas ke bawah, kolom vertikal kanan ke kiri.
// Potongan yang sejajar dianggap satu baris, dan yang berdekatan disatukan supaya spasinya ikut terbaca.
function arrange(lines) {
  const total = (test) => lines.filter(test).reduce((n, b) => n + size(b)[0] * size(b)[1], 0);
  const upright = total(isUpright) > total((b) => !isUpright(b));
  const [a0, a1, b0] = upright ? [0, 2, 1] : [1, 3, 0]; // sumbu antarbaris, lalu sumbu sepanjang baris
  const rows = [];
  for (const line of [...lines].sort((p, q) => (upright ? q[2] - p[2] : p[1] - q[1]))) {
    const same = rows.find(([first]) => {
      const shared = Math.min(first[a1], line[a1]) - Math.max(first[a0], line[a0]);
      return shared > 0.5 * Math.min(first[a1] - first[a0], line[a1] - line[a0]);
    });
    if (same) same.push(line);
    else rows.push([line]);
  }
  const joined = rows.flatMap((row) =>
    row.sort((p, q) => p[b0] - q[b0]).reduce((out, b) => {
      const last = out.at(-1);
      if (last && b[b0] - last[b0 + 2] < last[a1] - last[a0]) {
        out[out.length - 1] = [Math.min(last[0], b[0]), Math.min(last[1], b[1]), Math.max(last[2], b[2]), Math.max(last[3], b[3])];
      } else out.push(b);
      return out;
    }, []),
  );
  return { upright, lines: joined };
}

// ---------- Baca baris ----------
// Isi inference.yml -> daftar huruf. Nomor 0 = kosong, nomor terakhir = spasi.
export function parseDict(yml) {
  const lines = yml.split("\n");
  const out = [""];
  for (let i = lines.findIndex((l) => l.trim() === "character_dict:") + 1; lines[i]?.startsWith("  - "); i++) {
    const v = lines[i].slice(4).replace(/\r$/, "");
    if (v[0] === "'") out.push(v.slice(1, -1).replaceAll("''", "'"));
    else out.push(v[0] === '"' ? JSON.parse(v) : v);
  }
  return [...out, " "];
}

async function readLines(reader, dict, canvas, lines) {
  const jobs = lines.map((box, i) => {
    const upright = isUpright(box);
    const [w, h] = upright ? size(box).reverse() : size(box);
    return { i, box, upright, w: Math.min(MAX_W, Math.max(16, Math.round((w / h) * LINE_H))) };
  });
  jobs.sort((a, b) => a.w - b.w); // yang selebar dikerjakan bersama supaya ruang kosongnya sedikit
  const out = [];
  for (let at = 0; at < jobs.length; at += BATCH) {
    const part = jobs.slice(at, at + BATCH);
    const W = Math.max(MIN_W, part.at(-1).w);
    const x = new Float32Array(part.length * 3 * LINE_H * W);
    part.forEach((job, k) => {
      const px = pixels(canvas, job.box, job.w, LINE_H, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5], job.upright);
      for (let c = 0; c < 3; c++) {
        for (let y = 0; y < LINE_H; y++) {
          const from = (c * LINE_H + y) * job.w;
          x.set(px.subarray(from, from + job.w), ((k * 3 + c) * LINE_H + y) * W);
        }
      }
    });
    const res = (await reader.run({ [reader.inputNames[0]]: new ort.Tensor("float32", x, [part.length, 3, LINE_H, W]) }))[reader.outputNames[0]];
    const [, T, V] = res.dims;
    if (V !== dict.length) throw new Error("Kamus OCR tidak cocok dengan modelnya.");
    part.forEach((job, k) => {
      let text = "", conf = 0, n = 0, prev = 0;
      for (let t = 0; t < T; t++) {
        const row = res.data.subarray((k * T + t) * V, (k * T + t + 1) * V);
        let best = 0;
        for (let i = 1; i < V; i++) if (row[i] > row[best]) best = i;
        if (best && best !== prev) {
          text += dict[best];
          conf += row[best];
          n++;
        }
        prev = best;
      }
      out[job.i] = { text: text.trim(), conf: n ? conf / n : 0, n };
    });
  }
  return out;
}

const tidy = (text) =>
  text
    .replace(/\s+/g, " ")
    .replace(/[.・…‥·]{2,}/g, "…")
    .replace(/([,.!?…])(?=\p{sc=Hangul})/gu, "$1 ") // spasi setelah tanda baca sering hilang
    .trim();

// Mengembalikan [{ text, conf, upright }] per kotak. glue = penghubung antarbaris (spasi untuk Korea).
export async function readBlocks({ finder, reader, dict }, canvas, boxes, glue) {
  const blocks = [];
  for (const box of boxes) blocks.push(arrange(await findLines(finder, canvas, box)));
  const reads = await readLines(reader, dict, canvas, blocks.flatMap((b) => b.lines));
  let at = 0;
  return blocks.map(({ upright, lines }) => {
    const mine = lines.map(() => reads[at++]).filter((r) => r.text);
    const n = mine.reduce((s, r) => s + r.n, 0);
    return {
      text: tidy(mine.map((r) => r.text).join(glue)),
      conf: n ? mine.reduce((s, r) => s + r.conf * r.n, 0) / n : 0,
      upright,
    };
  });
}
