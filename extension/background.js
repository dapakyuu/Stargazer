// Latar belakang Stargazer (service worker di Chrome, event page di Firefox): menu, izin akses gambar, pengaturan, dan penerus pesan ke mesin (offscreen.js).
import { DEFAULTS as ENGINE_DEFAULTS, NO_ADULT, sourceOf } from "./engine/translate.js";
import { update } from "./update.js";

const DEFAULTS = {
  ...ENGINE_DEFAULTS,
  processor: "browser", // "browser" = tanpa server, "server" = server Python
  serverUrl: "http://127.0.0.1:5566",
  targetLang: "id",
};

async function getSettings() {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
  return { ...s, sourceLang: sourceOf(s.sourceLang) };
}

// ---------- Menu klik kanan ----------
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "stargazer-translate-image",
    title: "Stargazer: terjemahkan gambar ini",
    contexts: ["image"],
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "stargazer-translate-image" || !tab?.id) return;
  chrome.tabs
    .sendMessage(tab.id, { type: "translateImage", srcUrl: info.srcUrl }, { frameId: info.frameId ?? 0 })
    .catch(() => {});
});

// ---------- Header request (hanya request milik extension ini) ----------
function ruleId(text) {
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) | 0;
  return 1000 + (Math.abs(h) % 1_000_000);
}

async function setHeader(url, header) {
  const host = new URL(url).hostname;
  const id = ruleId(`${header.header} ${host}`); // satu aturan per header per host
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: [
      {
        id,
        priority: 1,
        action: { type: "modifyHeaders", requestHeaders: [header] },
        condition: {
          requestDomains: [host],
          initiatorDomains: [new URL(chrome.runtime.getURL("")).hostname], // di Firefox berbeda dari ID extension
          tabIds: [chrome.tabs.TAB_ID_NONE],
          resourceTypes: ["xmlhttprequest", "other"],
        },
      },
    ],
  });
}

// Banyak CDN manga menolak request tanpa Referer dari halaman pembaca.
async function allowImage({ src, pageUrl }) {
  if (pageUrl && /^https?:/.test(src || "")) {
    await setHeader(src, { header: "referer", operation: "set", value: pageUrl }).catch(() => {});
  }
}

// Ollama dan sejenisnya menolak Origin milik extension kecuali diatur manual. Hanya untuk komputer sendiri.
async function allowLocalAi({ engine, adultEngine, customUrl }) {
  if (engine !== "custom" && adultEngine !== "custom") return;
  try {
    if (/^(localhost|127\.0\.0\.1)$/.test(new URL(customUrl).hostname)) {
      await setHeader(customUrl, { header: "origin", operation: "remove" });
    }
  } catch {}
}

// ---------- Mesin (dokumen offscreen) ----------
// Firefox tidak punya chrome.offscreen, tapi latar belakangnya berupa halaman: di sana mesinnya berupa iframe.
let engineFrame = null;
const engineHost = chrome.offscreen ?? {
  hasDocument: async () => !!engineFrame,
  createDocument: ({ url }) =>
    new Promise((done) => {
      engineFrame = document.createElement("iframe");
      engineFrame.src = url;
      engineFrame.onload = done;
      document.body.append(engineFrame);
    }),
  closeDocument: async () => {
    engineFrame?.remove();
    engineFrame = null;
  },
};

let creating = null;
let waiting = 0;

// hasDocument() sudah bernilai true sebelum dokumennya selesai dimuat, jadi semua pemanggil menunggu janji yang sama.
function ensureEngine() {
  creating ??= (async () => {
    if (await engineHost.hasDocument()) return;
    await engineHost.createDocument({
      url: "offscreen.html",
      reasons: ["WORKERS"],
      justification: "Menjalankan model deteksi dan OCR manga di komputer pengguna.",
    });
  })().finally(() => (creating = null));
  return creating;
}

async function engine(op, args) {
  waiting++;
  try {
    for (let tries = 0; ; tries++) {
      await ensureEngine();
      try {
        return await chrome.runtime.sendMessage({ target: "engine", op, args });
      } catch (e) {
        // Mesin baru saja ditutup karena menganggur: pesannya belum sampai, aman dikirim ulang.
        if (tries || !/Receiving end does not exist/.test(e.message)) throw e;
      }
    }
  } finally {
    waiting--;
  }
}

// ---------- Konteks seri ----------
// series[kunci] = { title, glossary, cast, castOff, castPages, adult }
//   cast = karakter [{ ja, name, sex, voice, own }], own = ditulis user, jadi tidak diubah AI
//   castOff = nama yang dihapus user, castPages = jumlah halaman yang sudah dibaca AI
const MAX_CAST = 40;

async function seriesContext({ series, prev }) {
  const { series: all = {} } = await chrome.storage.local.get("series");
  const s = all[series?.key] || {};
  const pages = s.castPages || 0;
  return {
    title: s.title || series?.title || "",
    glossary: s.glossary || [],
    cast: s.cast || [],
    prev: prev || [],
    // Mencatat karakter menambah token, jadi hanya diminta di awal seri lalu sesekali.
    learn: !!series?.key && (pages < 3 || pages % 4 === 0),
    adult: s.adult ?? !!series?.adult,
  };
}

function mergeCast(s, found) {
  const cast = [...(s.cast || [])];
  for (const c of found) {
    if (s.castOff?.includes(c.ja)) continue;
    const i = cast.findIndex((x) => x.ja === c.ja);
    // Ejaan nama yang pertama dipertahankan supaya konsisten; yang boleh berubah hanya gender dan gaya bicara.
    if (i >= 0) cast[i] = cast[i].own ? cast[i] : { ...cast[i], sex: c.sex || cast[i].sex, voice: c.voice || cast[i].voice };
    else if (cast.length < MAX_CAST) cast.push(c);
  }
  return cast;
}

// Satu-satunya penulis "series", bergiliran: halaman yang selesai bersamaan, popup, dan editor tidak saling menimpa.
let writing = Promise.resolve();
function changeSeries(change) {
  const done = writing.then(async () => {
    const { series: all = {} } = await chrome.storage.local.get("series");
    if (change(all) !== false) await chrome.storage.local.set({ series: all });
  });
  writing = done.catch(() => {});
  return done;
}
const seriesIn = (all, key, title) => (all[key] = { title: title || "", glossary: [], ...all[key] });

// Dari popup dan editor. set = nilai yang diganti, term = satu istilah, cast = { list, known, off }:
// known = nama yang sudah terlihat di popup; yang di luar itu baru dicatat AI, jadi tetap disimpan.
async function updateSeries({ key, title, set, term, cast }) {
  await changeSeries((all) => {
    const s = Object.assign(seriesIn(all, key, title), set);
    if (term) s.glossary = [...s.glossary.filter((g) => g.ja !== term.ja), term];
    if (cast) {
      const seen = new Set([...cast.known, ...cast.list.map((c) => c.ja)]);
      s.cast = [...cast.list, ...(s.cast || []).filter((c) => !seen.has(c.ja))];
      s.castOff = cast.off;
    }
  });
  return { ok: true };
}

// Dari file cadangan: digabung per seri, supaya cadangan lama tidak menghapus karakter dan tanda dewasa.
async function restoreSeries({ series }) {
  await changeSeries((all) => {
    for (const [key, s] of Object.entries(series)) all[key] = { ...all[key], ...s };
  });
  return { ok: true };
}

async function learn({ series }, { cast, adult }) {
  if (!series?.key || (!cast && !adult)) return;
  await changeSeries((all) => {
    if (!cast && all[series.key]?.adult !== undefined) return false;
    const s = seriesIn(all, series.key, series.title);
    if (adult) s.adult ??= true; // pilihan user di popup tidak diubah
    if (cast) {
      s.cast = mergeCast(s, cast);
      s.castPages = (s.castPages || 0) + 1;
    }
  }).catch(() => {});
}

async function translate(msg) {
  let res = await withSettings("translate", msg);
  // AI pembaca gambar menolak halaman dewasa: ulangi lewat OCR dan penerjemah untuk manga dewasa.
  if (res?.code === "ADULT") {
    await learn(msg, { adult: true });
    res = await withSettings("translate", { ...msg, conn: { adult: true } });
  }
  await learn(msg, res?.result || { adult: res?.adult });
  return res;
}

// Terjemahan dari editor: penolakannya juga menandai seri.
async function translateBox(op, msg) {
  const res = await withSettings(op, msg);
  await learn(msg, { adult: res?.result?.adult || res?.adult });
  return op === "retranslate" && res?.ok ? { ok: true, result: res.result.out } : res;
}

async function withSettings(op, msg) {
  const settings = { ...(await getSettings()), ...msg.conn }; // conn = isian di Pengaturan yang belum disimpan
  await Promise.all([allowImage(msg), allowLocalAi(settings)]);
  // Halaman yang sudah terbuka tetap memakai bahasa aslinya sendiri walau pilihan di popup sudah diganti.
  if (msg.from) settings.sourceLang = sourceOf(msg.from);
  const ctx = await seriesContext(msg);
  if (op !== "translate") ctx.learn = false; // satu kotak di editor tidak perlu catatan karakter
  if (ctx.adult) settings.adult = true;
  if (settings.adult && NO_ADULT.includes(settings.engine)) {
    settings.engine = settings.adultEngine;
    settings.vision = false; // dipilih untuk mesin utama; model lokal belum tentu bisa melihat gambar
  }
  const { type, series, prev, pageUrl, conn, from, ...rest } = msg;
  return engine(op, { ...rest, lang: msg.lang || settings.targetLang, settings, ctx });
}

const modelOp = async (op) => engine(op, { from: (await getSettings()).sourceLang });

// ---------- Penghubung ke komputer (helper/helper.ps1): menyalakan model lokal, Claude, dan server Python ----------
// Selama ada layanan yang jalan, sambungannya dibiarkan terbuka; layanan ikut mati saat browser ditutup.
let helperPort = null;
let helperId = 0;
let helperRest = 0;
const helperWaits = new Map();
const helperOwn = new Set(); // layanan yang dinyalakan lewat sambungan ini

function helperOpen() {
  const port = chrome.runtime.connectNative("com.stargazer.helper");
  port.onMessage.addListener((m) => {
    helperWaits.get(m.id)?.(m);
    helperWaits.delete(m.id);
  });
  port.onDisconnect.addListener(() => {
    const why = (port.error || chrome.runtime.lastError)?.message || ""; // port.error hanya ada di Firefox
    const code = /not found|forbidden|no such native/i.test(why) ? "NO_HELPER" : "HELPER";
    if (helperPort === port) helperPort = null;
    helperOwn.clear();
    for (const done of helperWaits.values()) done({ ok: false, code, error: `Penghubung berhenti. ${why}` });
    helperWaits.clear();
  });
  return port;
}

// Hanya halaman milik extension; content script berada di halaman situs.
function onlyOwnPage(sender) {
  if (!sender.url?.startsWith(chrome.runtime.getURL(""))) throw new Error("ditolak");
}

async function helper({ cmd, name, model, version }, sender) {
  onlyOwnPage(sender);
  helperPort ??= helperOpen();
  const id = ++helperId;
  const res = await new Promise((done) => {
    helperWaits.set(id, done);
    helperPort.postMessage({ id, cmd, name, model });
  });
  if (res.ok) helperOwn[res.result.own ? "add" : "delete"](name);
  clearTimeout(helperRest);
  const rest = () => {
    if (helperOwn.size || helperWaits.size) return;
    helperPort?.disconnect(); // onDisconnect tidak dipanggil untuk sisi yang memutus
    helperPort = null;
  };
  // Penghubung versi lama langsung dilepas, supaya yang baru dipasang terpakai di panggilan berikutnya.
  if (res.ok && res.result.version !== version) rest();
  else helperRest = setTimeout(rest, 20_000);
  return res;
}

// ---------- Pesan dari content script / popup / pengaturan ----------
const HANDLERS = {
  translate,
  readBox: (msg) => translateBox("readBox", msg),
  retranslate: (msg) => translateBox("retranslate", msg),
  updateSeries,
  restoreSeries,
  image: (msg) => withSettings("image", msg),
  listModels: (msg) => withSettings("listModels", msg),
  saveEdit: ({ type, ...args }) => engine("saveEdit", args),
  modelStatus: () => modelOp("modelStatus"),
  modelDownload: () => modelOp("modelDownload"),
  modelRemove: () => modelOp("modelRemove"),
  cacheCount: () => engine("cacheCount"),
  cacheClear: () => engine("cacheClear"),
  modelReady: () => chrome.storage.local.set({ modelReady: Date.now() }), // halaman yang menunggu mencoba lagi
  editKeys: () => engine("editKeys"),
  editGet: ({ key }) => engine("editGet", { key }),
  editPut: ({ page }) => engine("editPut", { page }),
  openPanel: (_msg, sender) => chrome.tabs.sendMessage(sender.tab.id, { type: "openPanel" }, { frameId: 0 }),
  // Untuk panel melayang di Firefox, lihat panel-frame.js.
  tabs: async ({ call, args }, sender) => {
    onlyOwnPage(sender);
    return { ok: true, result: call === "sendMessage" ? await chrome.tabs.sendMessage(sender.tab.id, ...args) : sender.tab };
  },
  openPopup: async (_msg, sender) => {
    await chrome.action.openPopup({ windowId: sender.tab.windowId });
    return { ok: true };
  },
  capture: async (_msg, sender) => ({
    ok: true,
    dataUrl: await chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: "png" }),
  }),
  helper,
  update: async (msg, sender) => {
    onlyOwnPage(sender);
    return update(msg);
  },
  health: async () => ({ ok: (await fetch(`${(await getSettings()).serverUrl}/health`)).ok }),
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "engineIdle") {
    if (!waiting) engineHost.closeDocument().catch(() => {});
    return false;
  }
  const handler = !msg?.target && HANDLERS[msg?.type];
  if (!handler) return false;
  handler(msg, sender).then(sendResponse, (e) => sendResponse({ ok: false, code: "ERROR", error: e.message }));
  return true;
});
