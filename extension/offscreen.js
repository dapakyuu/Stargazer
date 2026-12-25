// Dokumen tersembunyi tempat pekerjaan berat berjalan: mengambil gambar, menjalankan worker model,
// menerjemahkan, dan menyimpan hasil. Ditutup sendiri setelah menganggur supaya memorinya kembali.
import * as models from "./engine/models.js";
import * as store from "./engine/store.js";
import { listModels, NAMES, translateTexts, translateVision, visionReady } from "./engine/translate.js";

const IDLE_MS = 3 * 60_000;

const fail = (code, message) => Object.assign(new Error(message), { code });

// ---------- Worker model ----------
let worker = null;
let nextId = 1;
const calls = new Map();

function callWorker(op, args, onPart) {
  if (!worker) {
    worker = new Worker("engine/worker.js", { type: "module" });
    worker.onmessage = ({ data }) => {
      const call = calls.get(data.id);
      if (!call) return;
      if (data.part) return call.onPart?.(data.part);
      calls.delete(data.id);
      if (data.error) call.reject(fail(data.code || "ENGINE", data.error));
      else call.resolve(data.result);
    };
    worker.onerror = (e) => {
      for (const c of calls.values()) c.reject(fail("ENGINE", `Mesin gambar berhenti: ${e.message || "tidak diketahui"}`));
      calls.clear();
      worker.terminate();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = nextId++;
    calls.set(id, { resolve, reject, onPart });
    worker.postMessage({ id, op, args });
  });
}

// ---------- Gambar ----------
async function loadBlob({ src, dataUrl }) {
  try {
    const res = await fetch(dataUrl || src, dataUrl ? {} : { credentials: "include" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.blob();
  } catch (e) {
    throw fail("FETCH_FAILED", `Gambar tidak bisa diambil (${e.message}).`);
  }
}

function toDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

async function pageKey(blob, mode) {
  const sum = await crypto.subtle.digest("SHA-1", await blob.arrayBuffer());
  return `${mode}:${[...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

// ---------- Server Python (opsional, kualitas penghapusan lebih tinggi) ----------
async function askServer(settings, path, blob) {
  let res;
  try {
    res = await fetch(settings.serverUrl + path, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob });
  } catch {
    throw fail("NO_SERVER", "Server belum jalan. Klik Jalankan di panel Stargazer, atau pilih pemroses Browser di Pengaturan.");
  }
  if (res.ok) return res;
  const body = await res.json().catch(() => ({}));
  throw fail(body.code || "SERVER", body.error || `Server error HTTP ${res.status}.`);
}

// Jawaban /analyze berupa dua baris JSON: teks dulu, lalu tambalan gambar.
async function serverAnalyze(settings, blob, onPart) {
  const res = await askServer(settings, "/analyze", await callWorker("toJpeg", { blob }));
  let text = "";
  let sent = false;
  for (const reader = res.body.pipeThrough(new TextDecoderStream()).getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    text += value;
    const cut = text.indexOf("\n");
    if (!sent && cut >= 0) {
      sent = true;
      onPart(JSON.parse(text.slice(0, cut)));
      text = text.slice(cut + 1);
    }
  }
  const last = text.trim() ? JSON.parse(text) : null;
  if (!last || last.error) throw fail("SERVER", last?.error || "Server berhenti di tengah jalan.");
  return last;
}

// ---------- Terjemahan satu halaman ----------
const MODEL_OF = { gemini: "geminiModel", siliconflow: "siliconflowModel", deepseek: "deepseekModel", custom: "customModel", claude: "claudeModel", plamo: "localModel" };

// Terjemahan tersimpan berlaku selama mesin, model, bahasa, dan istilah glosarium di halaman itu sama.
function translationKey(regions, lang, s, ctx) {
  const terms = (ctx.glossary || []).filter((g) => regions.some((r) => r.original.includes(g.ja)));
  return [s.engine, s[MODEL_OF[s.engine]] || "", lang, JSON.stringify(terms.map((g) => [g.ja, g.out]))].join("|");
}

// Halaman yang disimpan sebelum deteksi ganda disaring (tanpa v) dan memang bertumpuk: baca ulang sekali.
const PAGE_V = 2;
function stacked({ v, regions }) {
  if (v) return false;
  const live = regions.filter((r) => !r.skip);
  return live.some((a, i) => live.slice(i + 1).some((b) => {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 && w * h > 0.5 * Math.min(a.w * a.h, b.w * b.h);
  }));
}

const recent = new Map(); // alamat gambar -> janji berisi dialog terakhirnya (50 halaman terakhir)
const WAIT_PREV_MS = 8000;

function translate(args) {
  const result = translatePage(args);
  const lines = result.then(
    ({ regions }) => regions.filter((r) => r.original && r.translation).slice(-8).map((r) => ({ ja: r.original, tr: r.translation })),
    () => null,
  );
  recent.delete(args.src);
  recent.set(args.src, lines);
  if (recent.size > 50) recent.delete(recent.keys().next().value);
  return result;
}

async function translatePage({ lang, settings: s, ctx: base, fresh, after, ...image }) {
  const withPrevious = async () => {
    const wait = after && recent.get(after);
    const prev = wait && (await Promise.race([wait, new Promise((r) => setTimeout(r, WAIT_PREV_MS))]));
    return prev ? { ...base, prev } : base;
  };
  const blob = await loadBlob(image);
  const from = s.sourceLang;
  const processor = from === "ja" ? s.processor : "browser"; // server Python hanya membaca Jepang
  const vision = processor === "browser" && visionReady(s);
  // Hasil baca AI bergantung pada mesin dan bahasanya, jadi disimpan terpisah dari hasil OCR.
  const mode = (vision ? `vision-${s.engine}-${s[MODEL_OF[s.engine]]}-${lang}` : processor) + (from === "ja" ? "" : `-${from}`);
  const key = await pageKey(blob, mode);
  const saved = await store.get(key).catch(() => null);
  if (saved && fresh) delete saved.edits?.[lang];
  if (saved?.edits?.[lang]) {
    store.put(saved).catch(() => {});
    return { key, edited: true, engine: "Editan kamu", ...saved.edits[lang] };
  }

  let page = saved && !stacked(saved) ? saved : null;
  let translating;
  const begin = (part) => {
    if (vision) {
      translating = part.regions.length
        ? withPrevious().then((ctx) => translateVision(part, lang, s, ctx)).then((r) => {
            part.regions.forEach((region, i) => (region.original = r.originals[i]));
            return r;
          })
        : Promise.resolve({ out: [], engine: s.engine });
    } else {
      const live = part.regions.filter((r) => !r.skip);
      const old = !fresh && page?.tr?.[translationKey(part.regions, lang, s, base)];
      translating = old
        ? Promise.resolve({ out: old, engine: s.engine, old: true })
        : withPrevious().then((ctx) => translateTexts(live.map((r) => r.original), lang, s, ctx));
    }
    translating.catch(() => {}); // ditangani di bawah, setelah tambalan selesai
    return part.regions;
  };

  if (page && !(vision && fresh)) {
    if (vision) translating = Promise.resolve({ out: page.tr.vision, engine: s.engine, old: true });
    else begin(page);
  } else {
    let regions;
    const onPart = (part) => (regions = begin(part));
    const rest = processor === "server"
      ? await serverAnalyze(s, blob, onPart)
      : await callWorker("analyze", { blob, vision, from }, onPart);
    regions.forEach((r) => Object.assign(r, rest.tones?.[r.id]));
    if (rest.log) console.debug(`[stargazer] ${rest.log}`);
    page = { key, v: PAGE_V, regions, patches: rest.patches, tr: {}, edits: saved?.edits || {} };
    // Teksnya sudah terbaca: simpan sekarang supaya tidak hilang kalau penerjemahnya gagal.
    if (!vision) await store.put(page).catch(() => {});
  }

  const { out, engine, old, errors, cast, adult } = await translating;
  if (vision && !old) {
    // Kotak yang ternyata bukan teks: buang, dan biarkan gambar aslinya.
    const keep = page.regions.map((r) => !!r.original);
    page.tr.vision = out.filter((_, i) => keep[i]);
    page.patches = page.patches.filter((p) => keep[p.rid - 1]);
    page.regions = page.regions.filter((_, i) => keep[i]);
  } else if (!vision && !old && engine === s.engine) {
    page.tr[translationKey(page.regions, lang, s, base)] = out; // hasil mesin cadangan tidak disimpan
  }
  store.put(page).catch(() => {});

  let i = 0;
  const lines = vision ? page.tr.vision : out;
  const regions = page.regions.map((r) => (r.skip ? { ...r, translation: "" } : { ...r, translation: lines[i++] || "" }));
  // Tanpa terjemahan, teks aslinya lebih berguna daripada balon kosong.
  const blank = new Set(regions.filter((r) => !r.skip && !r.translation).map((r) => r.id));
  return {
    key,
    regions,
    patches: page.patches.filter((p) => !blank.has(p.rid)),
    engine: NAMES[engine],
    fallback: engine !== s.engine ? errors?.[0] : undefined,
    cast,
    adult,
  };
}

// ---------- Operasi editor ----------
async function readBox({ box, kind, read, lang, settings: s, ctx, ...image }) {
  const blob = await loadBlob(image);
  let r;
  if (s.processor === "server" && s.sourceLang === "ja") {
    const q = new URLSearchParams({ x: box.x, y: box.y, w: box.w, h: box.h, kind, read: read ? 1 : 0 });
    r = await (await askServer(s, `/box?${q}`, await callWorker("toJpeg", { blob }))).json();
  } else {
    r = await callWorker("readBox", { blob, box, kind, read, from: s.sourceLang });
  }
  if (!read || !r.original) return { ...r, translation: "" };
  const { out, adult } = await translateTexts([r.original], lang, s, ctx);
  return { ...r, translation: out[0], adult };
}

async function saveEdit({ key, lang, regions, patches }) {
  const page = (await store.get(key)) || { key, regions, patches, tr: {} };
  page.edits = { ...page.edits, [lang]: { regions, patches } };
  await store.put(page);
}

// ---------- Unduhan model ----------
const downloads = {}; // bahasa asli -> { progress: 0..1 selama mengunduh, error }
function downloadModels(from) {
  if (downloads[from]?.progress != null) return;
  const state = (downloads[from] = { progress: 0, error: "" });
  busy(
    models
      .download(from, (p) => (state.progress = p))
      .then(() => chrome.runtime.sendMessage({ type: "modelReady" }))
      .catch((e) => (state.error = e.message))
      .finally(() => (state.progress = null)),
  );
}
async function modelStatus({ from }) {
  const missing = await models.missing(from);
  const { progress = null, error = "" } = downloads[from] || {};
  return { ready: !missing.length, progress, error, mb: Math.round(models.sizeOf(missing) / 1e6) };
}

const OPS = {
  translate,
  readBox,
  saveEdit,
  retranslate: ({ texts, lang, settings, ctx }) => translateTexts(texts, lang, settings, ctx),
  image: async (msg) => toDataUrl(await loadBlob(msg)),
  modelStatus,
  modelDownload: ({ from }) => (downloadModels(from), modelStatus({ from })),
  modelRemove: async ({ from }) => {
    worker?.terminate();
    worker = null;
    await models.remove();
    return modelStatus({ from });
  },
  cacheCount: store.count,
  cacheClear: store.clear,
  editKeys: store.editKeys,
  editGet: ({ key }) => store.get(key),
  // Dari file cadangan. Editan yang sudah ada di sini mungkin lebih baru, jadi tidak ditimpa.
  editPut: async ({ page }) => {
    const mine = await store.get(page.key);
    await store.put(mine ? { ...mine, edits: { ...page.edits, ...mine.edits } } : page);
  },
  listModels: ({ settings }) => listModels(settings),
};

// ---------- Masa hidup ----------
// Latar belakang dimatikan browser setelah 30 detik tanpa kejadian: selama ada pekerjaan, ia disapa berkala.
// Di Firefox mesin ini iframe di dalamnya, jadi disapa terus sampai masa menganggurnya habis.
const inBackground = window.top !== window;
let active = 0;
let idleTimer = 0;
setInterval(() => (active || inBackground) && chrome.runtime.sendMessage({ type: "ping" }).catch(() => {}), 20_000);
function busy(promise) {
  active++;
  clearTimeout(idleTimer);
  return promise.finally(() => {
    if (--active) return;
    idleTimer = setTimeout(() => chrome.runtime.sendMessage({ type: "engineIdle" }).catch(() => {}), IDLE_MS);
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== "engine") return false;
  busy(Promise.resolve().then(() => OPS[msg.op](msg.args || {}))).then(
    (result) => sendResponse({ ok: true, result }),
    (e) => sendResponse({ ok: false, code: e.code || "ERROR", error: e.message, adult: e.adult }),
  );
  return true;
});
