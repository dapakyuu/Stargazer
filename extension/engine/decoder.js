// Decoder manga-ocr dengan ingatan (KV cache): tiap huruf hanya menghitung dirinya sendiri, bukan mengulang dari awal.
// File model aslinya tidak punya jalur ini. Di sini dibuat dua graf ONNX kecil yang memakai bobot dari file yang sama
// (posisi byte-nya tetap karena checksum model dikunci di models.js), jadi tidak ada unduhan tambahan.
import * as ort from "../vendor/ort/ort.wasm.min.mjs";

const HEADS = 12;
const HEAD_DIM = 64;
const DIM = HEADS * HEAD_DIM;
const VOCAB = 6144;
const FILE = "decoder.onnx"; // nama bobot luar di dalam graf

// ---------- Bobot: nama -> [posisi byte, bentuk] ----------
const WEIGHTS = {
  words: [115615, [VOCAB, DIM]],
  positions: [18990051, [512, DIM]],
  types: [20562982, [2, DIM]],
  "embed.norm.w": [20569179, [DIM]],
  "embed.norm.b": [20572302, [DIM]],
  "proj.w": [20731493, [192, DIM]],
  "proj.b": [20728387, [DIM]],
  "head.dense.w": [96819545, [DIM, DIM]],
  "head.dense.b": [20719014, [DIM]],
  "head.norm.w": [20722149, [DIM]],
  "head.norm.b": [20725282, [DIM]],
  "head.out.w": [99178877, [DIM, VOCAB]],
  "head.out.b": [20694381, [VOCAB]],
};
// Per lapis: matriks (q, k, v, keluaran) perhatian diri dan silang, lalu dua matriks feed-forward.
const LAYERS = [
  {
    self: { w: [21321353, 23680685, 26040017, 28399349], b: [20575441, 20578578, 20581717, 20584858], norm: [20588005, 20591150] },
    cross: { w: [30758681, 33118013, 35477345, 37836677], b: [20594294, 20597436, 20600580, 20603726], norm: [20606878, 20610028] },
    ff: { w: [40196009, 49633229], b: [20613165, 20625512], norm: [20628649, 20631784] },
  },
  {
    self: { w: [59070449, 61429781, 63789113, 66148445], b: [20634923, 20638060, 20641199, 20644340], norm: [20647487, 20650632] },
    cross: { w: [68507777, 70867109, 73226441, 75585773], b: [20653776, 20656918, 20660062, 20663208], norm: [20666360, 20669510] },
    ff: { w: [77945105, 87382325], b: [20672647, 20684994], norm: [20688131, 20691266] },
  },
];
LAYERS.forEach((layer, n) => {
  for (const part of ["self", "cross"]) {
    ["q", "k", "v", "out"].forEach((m, i) => {
      WEIGHTS[`${n}.${part}.${m}.w`] = [layer[part].w[i], [DIM, DIM]];
      WEIGHTS[`${n}.${part}.${m}.b`] = [layer[part].b[i], [DIM]];
    });
  }
  WEIGHTS[`${n}.ff.in.w`] = [layer.ff.w[0], [DIM, DIM * 4]];
  WEIGHTS[`${n}.ff.in.b`] = [layer.ff.b[0], [DIM * 4]];
  WEIGHTS[`${n}.ff.out.w`] = [layer.ff.w[1], [DIM * 4, DIM]];
  WEIGHTS[`${n}.ff.out.b`] = [layer.ff.b[1], [DIM]];
  for (const part of ["self", "cross", "ff"]) {
    WEIGHTS[`${n}.${part}.norm.w`] = [layer[part].norm[0], [DIM]];
    WEIGHTS[`${n}.${part}.norm.b`] = [layer[part].norm[1], [DIM]];
  }
});

// ---------- Penulis ONNX (protobuf) ----------
const utf8 = new TextEncoder();
function varint(n) {
  let v = BigInt.asUintN(64, BigInt(n));
  const out = [];
  do {
    const more = v > 127n;
    out.push(Number(v & 127n) | (more ? 128 : 0));
    v >>= 7n;
  } while (v);
  return out;
}
const int = (field, n) => [...varint(field << 3), ...varint(n)];
const bytes = (field, data) => [...varint((field << 3) | 2), ...varint(data.length), ...data];
const str = (field, s) => bytes(field, utf8.encode(s));
const FLOAT = 1, INT64 = 7;

class Graph {
  nodes = [];
  tensors = [];
  used = new Set();
  count = 0;
  op(type, inputs, attrs = {}, outputs = [`t${++this.count}`]) {
    const attr = Object.entries(attrs).flatMap(([name, v]) =>
      bytes(5, [
        ...str(1, name),
        ...(Array.isArray(v) ? [...v.flatMap((n) => int(8, n)), ...int(20, 7)]
          : Number.isInteger(v) ? [...int(3, v), ...int(20, 2)]
          : [...varint((2 << 3) | 5), ...new Uint8Array(new Float32Array([v]).buffer), ...int(20, 1)]),
      ]),
    );
    this.nodes.push(...bytes(1, [...inputs.flatMap((i) => str(1, i)), ...outputs.flatMap((o) => str(2, o)), ...str(4, type), ...attr]));
    return outputs[0];
  }
  weight(name) {
    if (!this.used.has(name)) {
      this.used.add(name);
      const [offset, dims] = WEIGHTS[name];
      const place = { location: FILE, offset, length: dims.reduce((a, b) => a * b, 4) };
      this.tensors.push(...bytes(5, [
        ...dims.flatMap((d) => int(1, d)), ...int(2, FLOAT), ...str(8, name),
        ...Object.entries(place).flatMap(([k, v]) => bytes(13, [...str(1, k), ...str(2, String(v))])),
        ...int(14, 1), // data_location = EXTERNAL
      ]));
    }
    return name;
  }
  value(type, dims, data) {
    const name = `c${++this.count}`;
    this.tensors.push(...bytes(5, [...dims.flatMap((d) => int(1, d)), ...int(2, type), ...str(8, name), ...bytes(9, new Uint8Array(data.buffer))]));
    return name;
  }
  scalar = (v) => this.value(FLOAT, [], new Float32Array([v]));
  shape = (...dims) => this.value(INT64, [dims.length], BigInt64Array.from(dims, BigInt));

  linear = (x, name) => this.op("Add", [this.op("MatMul", [x, this.weight(`${name}.w`)]), this.weight(`${name}.b`)]);
  norm = (x, name) => this.op("LayerNormalization", [x, this.weight(`${name}.w`), this.weight(`${name}.b`)], { axis: -1, epsilon: 1e-12 });
  gelu(x) {
    const erf = this.op("Erf", [this.op("Div", [x, this.scalar(Math.SQRT2)])]);
    return this.op("Mul", [this.op("Mul", [x, this.op("Add", [erf, this.scalar(1)])]), this.scalar(0.5)]);
  }
  split = (x) => this.op("Transpose", [this.op("Reshape", [x, this.shape(0, -1, HEADS, HEAD_DIM)])], { perm: [0, 2, 1, 3] });
  // q, k, v sudah terbagi per kepala. Tanpa masker: yang diingat hanya huruf-huruf sebelumnya.
  attend(q, k, v) {
    const score = this.op("Div", [this.op("MatMul", [q, this.op("Transpose", [k], { perm: [0, 1, 3, 2] })]), this.scalar(Math.sqrt(HEAD_DIM))]);
    const mix = this.op("MatMul", [this.op("Softmax", [score], { axis: -1 }), v]);
    return this.op("Reshape", [this.op("Transpose", [mix], { perm: [0, 2, 1, 3] }), this.shape(0, -1, DIM)]);
  }

  build(inputs, outputs) {
    const io = (field, [name, type, dims]) =>
      bytes(field, [...str(1, name), ...bytes(2, bytes(1, [...int(1, type), ...bytes(2, dims.flatMap((d) => bytes(1, typeof d === "number" ? int(1, d) : str(2, d))))]))]);
    const graph = [...this.nodes, ...str(2, "stargazer"), ...this.tensors, ...inputs.flatMap((i) => io(11, i)), ...outputs.flatMap((o) => io(12, o))];
    return new Uint8Array([...int(1, 8), ...bytes(8, [...str(1, ""), ...int(2, 17)]), ...bytes(7, graph)]);
  }
}

const KEEP = LAYERS.flatMap((_, n) => [`k${n}`, `v${n}`]); // ingatan huruf sebelumnya
const LOOK = LAYERS.flatMap((_, n) => [`ck${n}`, `cv${n}`]); // hasil baca gambar, tetap selama satu kelompok

// Dari keluaran encoder ke kunci/nilai perhatian silang. Cukup sekali per kelompok.
function lookGraph() {
  const g = new Graph();
  const x = g.linear("states", "proj");
  LAYERS.forEach((_, n) => {
    for (const m of ["k", "v"]) g.op("Identity", [g.split(g.linear(x, `${n}.cross.${m}`))], {}, [`c${m}${n}`]);
  });
  return g.build([["states", FLOAT, ["b", "s", 192]]], LOOK.map((n) => [n, FLOAT, ["b", HEADS, "s", HEAD_DIM]]));
}

// Satu huruf masuk, satu baris skor keluar.
function stepGraph() {
  const g = new Graph();
  const words = g.op("Gather", [g.weight("words"), "ids"], { axis: 0 });
  const type = g.op("Gather", [g.weight("types"), g.shape(0)], { axis: 0 });
  const place = g.op("Gather", [g.weight("positions"), "at"], { axis: 0 });
  let x = g.norm(g.op("Add", [g.op("Add", [words, type]), place]), "embed.norm");
  LAYERS.forEach((_, n) => {
    const own = (m) => g.split(g.linear(x, `${n}.self.${m}`));
    const k = g.op("Concat", [`k${n}`, own("k")], { axis: 2 }, [`new_k${n}`]);
    const v = g.op("Concat", [`v${n}`, own("v")], { axis: 2 }, [`new_v${n}`]);
    x = g.norm(g.op("Add", [g.linear(g.attend(own("q"), k, v), `${n}.self.out`), x]), `${n}.self.norm`);
    const seen = g.attend(g.split(g.linear(x, `${n}.cross.q`)), `ck${n}`, `cv${n}`);
    x = g.norm(g.op("Add", [g.linear(seen, `${n}.cross.out`), x]), `${n}.cross.norm`);
    x = g.norm(g.op("Add", [g.linear(g.gelu(g.linear(x, `${n}.ff.in`)), `${n}.ff.out`), x]), `${n}.ff.norm`);
  });
  g.op("Identity", [g.linear(g.norm(g.gelu(g.linear(x, "head.dense")), "head.norm"), "head.out")], {}, ["logits"]);
  const cache = (name, len) => [name, FLOAT, ["b", HEADS, len, HEAD_DIM]];
  return g.build(
    [["ids", INT64, ["b", 1]], ["at", INT64, [1]], ...KEEP.map((n) => cache(n, "past")), ...LOOK.map((n) => cache(n, "s"))],
    [["logits", FLOAT, ["b", 1, VOCAB]], ...KEEP.map((n) => cache(`new_${n}`, "now"))],
  );
}

// ---------- Pemakaian ----------
// Ambil baris tertentu saja dari tensor [baris, ...].
function pick(t, rows) {
  const size = t.data.length / t.dims[0];
  const data = new Float32Array(rows.length * size);
  rows.forEach((r, i) => data.set(t.data.subarray(r * size, (r + 1) * size), i * size));
  return new ort.Tensor("float32", data, [rows.length, ...t.dims.slice(1)]);
}

// weights = isi file decoder (Uint8Array). Mengembalikan { start(states), step(ids, at), keep(rows) }.
export async function createDecoder(weights, options) {
  const open = (graph) => ort.InferenceSession.create(graph, { ...options, externalData: [{ path: FILE, data: weights }] });
  const [look, step] = [await open(lookGraph()), await open(stepGraph())];
  let feeds = {};
  return {
    async start(states) {
      feeds = await look.run({ states });
      for (const n of KEEP) feeds[n] = new ort.Tensor("float32", new Float32Array(0), [states.dims[0], HEADS, 0, HEAD_DIM]);
    },
    // ids = huruf terakhir tiap baris; at = urutannya. Mengembalikan skor [baris x VOCAB].
    async step(ids, at) {
      const out = await step.run({
        ...feeds,
        ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [ids.length, 1]),
        at: new ort.Tensor("int64", BigInt64Array.of(BigInt(at)), [1]),
      });
      for (const n of KEEP) feeds[n] = out[`new_${n}`];
      return { data: out.logits.data, size: VOCAB };
    },
    keep(rows) {
      for (const n of [...KEEP, ...LOOK]) feeds[n] = pick(feeds[n], rows);
    },
  };
}
