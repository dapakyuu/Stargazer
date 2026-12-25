// Model yang diunduh sekali lewat tombol di popup/Pengaturan, lalu disimpan di Cache Storage extension.
// Revisi dan checksum dikunci: file yang berubah di server asal akan ditolak.
const HF = "https://huggingface.co";
const DET = `${HF}/ogkalu/comic-text-and-bubble-detector/resolve/16e8a622f91fabc6b5b65c96d32d1183f8843546`;
const OCR = `${HF}/l0wgear/manga-ocr-2025-onnx/resolve/e8b27bbd3f424fe3877e0bda704d6a920e4f0a33`;
const PADDLE = `${HF}/PaddlePaddle`; // PP-OCRv5, untuk Korea dan China
const KO = `${PADDLE}/korean_PP-OCRv5_mobile_rec_onnx/resolve/5c6f574b8e2230adf4287b33e736d71b9fabd28e`;
const ZH = `${PADDLE}/PP-OCRv5_mobile_rec_onnx/resolve/ed152b8b495f84de93cda5709d768548a9127622`;
const LINE = `${PADDLE}/PP-OCRv5_mobile_det_onnx/resolve/e6f4fa85f00e168c862bc462aebca69eef9b3d3d`;
const CACHE = "stargazer-models";

export const FILES = {
  detector: {
    url: `${DET}/detector-v4-s_int8.onnx`,
    size: 11_120_765,
    sha: "5fe9e4f576e49d4e7e8b0e029d6d3cdc252abd4694113e1cae120e62c931ea79",
  },
  encoder: {
    url: `${OCR}/encoder_model.onnx`,
    size: 22_356_885,
    sha: "f87668ae0f62d6f032dac6b213e8c0fea84cd15895ac8cab624cc9a2f49d4a27",
  },
  decoder: {
    url: `${OCR}/decoder_model.onnx`,
    size: 118_053_454,
    sha: "6b1fb216d542c4b2a4fa5b9d7ae3522081eb85fb959d2cecd28055af956a8a5e",
  },
  vocab: {
    url: `${OCR}/vocab.txt`,
    size: 24_072,
    sha: "344fbb6b8bf18c57839e924e2c9365434697e0227fac00b88bb4899b78aa594d",
  },
  finder: {
    url: `${LINE}/inference.onnx`,
    size: 4_826_518,
    sha: "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d",
  },
  koReader: {
    url: `${KO}/inference.onnx`,
    size: 13_418_787,
    sha: "92f0b7785e64fc9090106a241cf4c1eb97472824558272751b88a2a4476d3a08",
  },
  koDict: {
    url: `${KO}/inference.yml`,
    size: 96_039,
    sha: "f757fa1c40e99edcf27e9cce879b93eb2a51fa46f5ef39095689b8c37dd75998",
  },
  zhReader: {
    url: `${ZH}/inference.onnx`,
    size: 16_534_782,
    sha: "da72dc72ca4dc220df0dfde68c1dedc31c58d3e76a25871122e5056227d50092",
  },
  zhDict: {
    url: `${ZH}/inference.yml`,
    size: 148_345,
    sha: "5dfeb2777f6d0db8177d8128a8acfcf6e6276dc4ac73ea3bf0dc06d6a5e85d8e",
  },
};
// Yang dibutuhkan tiap bahasa asli.
const NEEDS = {
  ja: ["detector", "encoder", "decoder", "vocab"],
  ko: ["detector", "finder", "koReader", "koDict"],
  zh: ["detector", "finder", "zhReader", "zhDict"],
};
export const sizeOf = (names) => names.reduce((n, k) => n + FILES[k].size, 0);

export async function missing(from = "ja") {
  const cache = await caches.open(CACHE);
  const out = [];
  for (const name of NEEDS[from]) if (!(await cache.match(FILES[name].url))) out.push(name);
  return out;
}

export async function read(name) {
  const res = await (await caches.open(CACHE)).match(FILES[name].url);
  if (!res) {
    const err = new Error("Model untuk bahasa ini belum diunduh. Buka popup Stargazer, lalu klik Unduh model.");
    err.code = "NO_MODEL";
    throw err;
  }
  return new Uint8Array(await res.arrayBuffer());
}

export const remove = () => caches.delete(CACHE);

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

// Unduh yang belum ada saja, jadi unduhan yang terputus dilanjutkan per file.
export async function download(from, onProgress) {
  const cache = await caches.open(CACHE);
  const todo = await missing(from);
  const total = sizeOf(todo);
  let done = 0;
  for (const name of todo) {
    const f = FILES[name];
    const res = await fetch(f.url, { credentials: "omit" });
    if (!res.ok) throw new Error(`Unduhan ditolak (HTTP ${res.status}).`);
    const data = new Uint8Array(f.size);
    let at = 0;
    for (const reader = res.body.getReader(); ; ) {
      const { done: end, value } = await reader.read();
      if (end) break;
      if (at + value.length > f.size) throw new Error("Ukuran model tidak cocok.");
      data.set(value, at);
      at += value.length;
      onProgress((done + at) / total);
    }
    if (at !== f.size || hex(await crypto.subtle.digest("SHA-256", data)) !== f.sha) {
      throw new Error("Model yang diunduh rusak. Coba lagi.");
    }
    await cache.put(f.url, new Response(data));
    done += f.size;
  }
}
