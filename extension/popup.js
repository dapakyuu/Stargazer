const $ = (s) => document.querySelector(s);
const statusEl = $("#status");

const READER_NOTE = [
  [/(^|\.)nhentai\.net$/, "Hanya di halaman baca (/g/…/nomor/)"],
  [/(^|\.)rawkuma\.(net|com)$/, "Hanya di halaman chapter"],
];

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function send(msg) {
  const tab = await activeTab();
  try {
    return await chrome.tabs.sendMessage(tab.id, msg);
  } catch {
    statusEl.textContent = "Halaman ini belum siap. Muat ulang halaman lalu coba lagi.";
    return null;
  }
}

async function showEngineHint() {
  const engine = $("#engine").value;
  showService($("#engineService"), engine === "plamo" || engine === "claude" ? engine : "");
  const s = await chrome.storage.local.get([...KEY_SETTINGS, "adultEngine"]);
  if ($("#engine").value !== engine) return; // sudah diganti lagi
  const warned = warnKey($("#keyWarn"), engine, s);
  const adultEngine = s.adultEngine || "deepl";
  const adultName = $(`#engine option[value="${adultEngine}"]`).textContent;
  $("#adultNote").textContent = `Claude dan Gemini diganti ${missingKey(adultEngine, s) ? `${standIn({ ...s, geminiKey: "" })}, karena key ${adultName} belum dipasang` : adultName}`;
  $("#engineHint").hidden = warned;
  if (engine === "custom") {
    $("#engineHint").textContent = `Model: ${s.customModel}`;
    return;
  }
  if (engine === "plamo") {
    $("#engineHint").textContent = "Model lokal di CPU, tanpa internet dan tanpa key.";
    return;
  }
  if (engine === "claude") {
    $("#engineHint").textContent = "Memakai paket Claude-mu.";
    return;
  }
  $("#engineHint").textContent = "Kalau gagal, otomatis pindah ke penerjemah lain yang punya key, lalu Google.";
}

function setMode(value) {
  document.querySelectorAll(".seg button[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === value)));
}

document.querySelectorAll(".seg button[data-mode]").forEach((b) =>
  b.addEventListener("click", () => {
    setMode(b.dataset.mode);
    chrome.storage.local.set({ nhMode: b.dataset.mode });
    // Mode baca hanya bekerja bersama mode otomatis: nyalakan sekalian.
    if (!$("#auto").checked) $("#auto").click();
  }),
);

$("#to").addEventListener("change", () => chrome.storage.local.set({ targetLang: $("#to").value }));
$("#from").addEventListener("change", async () => {
  $("#glossary").lang = $("#from").value;
  await chrome.storage.local.set({ sourceLang: $("#from").value });
  checkEngine(); // tiap bahasa memakai model yang berbeda
});

$("#engine").addEventListener("change", async () => {
  await chrome.storage.local.set({ engine: $("#engine").value });
  showEngineHint();
});

$("#fontSize").addEventListener("input", () => {
  const v = Number($("#fontSize").value);
  $("#fontSizeOut").textContent = `${v} px`;
  chrome.storage.local.set({ fontSize: v });
});

$("#translate").addEventListener("click", async () => {
  const res = await send({ type: "translatePage", lang: $("#to").value });
  if (!res) return;
  if (!res.found) statusEl.textContent = "Tidak ada gambar manga yang terdeteksi di halaman ini.";
  else if (!res.added) statusEl.textContent = `${res.found} gambar sudah diterjemahkan.`;
  else statusEl.textContent = `Menerjemahkan ${res.added} gambar…`;
  if (res.added && !$("#keyWarn").hidden) statusEl.textContent += ` ${$("#keyWarn p").textContent}`;
});

$("#toggle").addEventListener("click", async () => {
  const res = await send({ type: "toggle" });
  if (res) $("#toggle").textContent = res.hidden ? "Tampilkan" : "Sembunyikan";
});

$("#clear").addEventListener("click", async () => {
  if (await send({ type: "clear" })) statusEl.textContent = "Terjemahan dihapus dari halaman.";
});

// ---------- Unduh semua (ZIP) ----------
let zipTab = null; // tab yang ZIP-nya sedang disusun
$("#zip").addEventListener("click", async () => {
  zipTab = (await activeTab()).id; // sebelum meminta: gambar yang sedikit bisa selesai lebih dulu
  $("#zip").disabled = true;
  const res = await send({ type: "downloadAll" });
  if (!res?.total) {
    zipTab = null;
    $("#zip").disabled = false;
    if (res) statusEl.textContent = "Belum ada gambar yang selesai diterjemahkan di halaman ini.";
    return;
  }
  if (zipTab === null) return; // sudah selesai
  statusEl.textContent = `Menyusun ZIP dari ${res.total} gambar…${res.pending ? ` ${res.pending} gambar belum selesai diterjemahkan, jadi tidak ikut.` : ""}`;
});
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type !== "zipProgress" || sender.tab?.id !== zipTab) return;
  if (!msg.finished) {
    statusEl.textContent = `Menyusun ZIP: ${msg.done} dari ${msg.total} gambar.`;
    return;
  }
  zipTab = null;
  $("#zip").disabled = false;
  if (msg.error) statusEl.textContent = `ZIP gagal dibuat. ${msg.error}`;
  else statusEl.textContent = `ZIP berisi ${msg.saved} gambar diunduh.${msg.failed ? ` ${msg.failed} gambar gagal diambil.` : ""}`;
});

// ---------- Kesiapan mesin ----------
function showState(ok, text) {
  $("#dot").className = "dot " + (ok ? "on" : "off");
  $("#serverText").textContent = text;
}

const engineCall = (type) => chrome.runtime.sendMessage({ type }).catch(() => null);

// Server Python hanya membaca Jepang; Korea dan China selalu memakai model di browser.
async function checkEngine() {
  const { processor } = await chrome.storage.local.get("processor");
  const server = processor === "server" && $("#from").value === "ja";
  showService($("#serverService"), server ? "server" : "");
  if (!server) return checkModel();
  $("#getModel").hidden = true;
}
$("#serverService").addEventListener("state", async ({ target, detail }) => {
  const ok = detail === "on" || !!(await engineCall("health"))?.ok;
  if (target.dataset.service !== "server") return; // bahasanya baru saja diganti
  showState(ok, ok ? "Server aktif" : detail === "busy" ? "Menyalakan…" : "Server mati");
  target.hidden = ok && detail !== "on"; // dijalankan di alamat lain, tidak ada yang perlu dinyalakan
});

let pollTimer = 0;
async function checkModel(type = "modelStatus") {
  const res = await engineCall(type);
  if (!res?.ok) return showState(false, "Mesin tidak menjawab");
  const { ready, progress, error, mb } = res.result;
  const busy = progress !== null;
  $("#getModel").hidden = ready;
  $("#download").hidden = busy;
  $("#download").textContent = `Unduh model (${mb} MB)`;
  $("#progress").hidden = !busy;
  if (busy) $("#progress").value = progress;
  if (error) $("#getText").textContent = `Unduhan gagal. ${error}`;
  showState(ready, ready ? "Siap" : busy ? `Mengunduh ${Math.round(progress * 100)}%` : "Model belum ada");
  clearTimeout(pollTimer);
  if (busy) pollTimer = setTimeout(checkModel, 500);
}
$("#download").addEventListener("click", () => {
  $("#getText").textContent = "Mengunduh model. Boleh ditutup, unduhan tetap jalan.";
  checkModel("modelDownload");
});

// ---------- Pembaruan extension, lihat update.js ----------
let waitHelper = false; // pemasang penghubungnya sudah diunduh, tinggal dibuka
async function showUpdate(cmd) {
  const res = await chrome.runtime.sendMessage({ type: "update", cmd }).catch(() => null);
  const u = res?.result;
  $("#update").hidden = !u;
  if (!u) return;
  const windows = /Windows/.test(navigator.userAgent);
  waitHelper &&= u.state === "helper";
  $("#updateLink").hidden = u.state === "ready";
  $("#updateButton").hidden = !windows;
  $("#updateButton").disabled = false;
  if (u.state === "ready") {
    $("#updateText").textContent = `Stargazer ${u.version} siap. Terpasang sendiri saat browser dibuka lagi. Kalau dipasang sekarang, muat ulang halaman manganya setelah itu.`;
    $("#updateButton").textContent = "Pasang sekarang";
    $("#updateButton").onclick = () => runUpdate("install", "Memasang");
  } else if (u.state === "error") {
    $("#updateText").textContent = `Stargazer ${u.version} belum terpasang. ${u.error}`;
    $("#updateButton").textContent = "Coba lagi";
    $("#updateButton").onclick = () => runUpdate("prepare", "Mengunduh");
  } else if (!windows) {
    $("#updateText").textContent = `Stargazer ${u.version} sudah tersedia.`;
  } else {
    $("#updateText").textContent = waitHelper
      ? `${OPEN_INSTALLER} Setelah selesai, pembaruannya diunduh sendiri.`
      : `Stargazer ${u.version} sudah tersedia. Pasang penghubung sekali saja, lalu versi baru akan terpasang sendiri.`;
    $("#updateButton").textContent = waitHelper ? "Unduh lagi" : "Pasang penghubung";
    $("#updateButton").onclick = async () => {
      await downloadInstaller();
      waitHelper = true;
      showUpdate();
    };
    if (waitHelper) setTimeout(() => waitHelper && showUpdate("prepare"), 2000);
  }
}
function runUpdate(cmd, doing) {
  $("#updateButton").disabled = true;
  $("#updateButton").textContent = `${doing}…`;
  return showUpdate(cmd);
}

// ---------- Glosarium ----------
const parseTerms = (text) =>
  text
    .split("\n")
    .map((l) => l.split(/[=＝]/).map((t) => t.trim()))
    .filter(([ja, out]) => ja && out)
    .map(([ja, out]) => ({ ja, out }));

// ---------- Karakter ----------
const SEX = { m: "laki-laki", f: "perempuan" };
const castLine = (c) => `${c.ja} = ${[c.name, SEX[c.sex], c.voice].filter(Boolean).join(" | ")}`;
const castLines = (cast = []) => cast.map(castLine).join("\n");
function parseCast(text) {
  return text.split("\n").flatMap((line) => {
    const [ja, rest = ""] = line.split(/[=＝](.*)/).map((t) => t.trim());
    const [name, ...notes] = rest.split("|").map((t) => t.trim());
    if (!ja || !name) return [];
    const sex = /^(l|lk|laki.*|pria|cowok|m)$/i.test(notes[0]) ? "m" : /^(p|pr|perempuan|wanita|cewek|f)$/i.test(notes[0]) ? "f" : "";
    return [{ ja, name, sex, voice: notes.slice(sex ? 1 : 0).filter(Boolean).join(", ") }];
  });
}

let castBase = []; // karakter yang tampil saat kolomnya diisi, untuk mengenali baris yang dihapus user
let offBase = [];
let typedNames = new Set(); // yang sudah tersimpan selagi mengetik, termasuk nama yang belum selesai
const update = (change) => chrome.runtime.sendMessage({ type: "updateSeries", key: seriesKey, title: $("#seriesTitle").value.trim(), ...change });
function saveCast() {
  const text = $("#cast").value;
  const present = new Set(text.split("\n").map((l) => l.split(/[=＝]/)[0].trim()));
  const list = parseCast(text).map((c) => castBase.find((b) => castLine(b) === castLine(c)) || { ...c, own: true });
  const base = castBase.map((c) => c.ja);
  list.forEach((c) => typedNames.add(c.ja));
  const off = [...new Set([...offBase, ...base])].filter((ja) => !present.has(ja));
  return update({ cast: { list, known: [...base, ...typedNames], off } });
}

let seriesKey = "";
let seriesNow = null;
let shown = ""; // isi yang sedang tampil, untuk mengenali perubahan dari luar
const termLines = (terms = []) => terms.map((g) => `${g.ja} = ${g.out}`).join("\n");
async function showSeries(info) {
  const { series = {} } = await chrome.storage.local.get("series");
  const saved = series[info.key];
  seriesNow = info;
  $("#adultBox").hidden = false;
  $("#adult").checked = saved?.adult ?? info.adult;
  if (info.key !== seriesKey || !document.hasFocus() || document.activeElement !== $("#cast")) {
    const half = info.key === seriesKey ? $("#cast").value.split("\n").filter((l) => l.trim() && !parseCast(l).length) : [];
    castBase = saved?.cast || [];
    offBase = saved?.castOff || [];
    typedNames = new Set();
    $("#cast").value = [castLines(castBase), ...half].filter(Boolean).join("\n");
  }
  const now = [info.key, saved?.title, termLines(saved?.glossary)].join("\n");
  if (now === shown) return;
  // Selagi mengetik, isi kolomnya lebih baru daripada yang tersimpan.
  if (info.key === seriesKey && document.hasFocus() && document.activeElement.matches("#seriesTitle, #glossary")) return;
  // Baris yang belum selesai diketik tidak ikut tersimpan, jadi dibawa ke isi yang baru.
  const draft = info.key === seriesKey ? $("#glossary").value.split("\n").filter((l) => l.trim() && !parseTerms(l).length) : [];
  shown = now;
  seriesKey = info.key;
  $("#seriesBox").hidden = false;
  $("#seriesTitle").value = saved?.title || info.title;
  $("#glossary").value = [termLines(saved?.glossary), ...draft].filter(Boolean).join("\n");
}
function saveSeries() {
  const set = { title: $("#seriesTitle").value.trim(), glossary: parseTerms($("#glossary").value) };
  shown = [seriesKey, set.title, termLines(set.glossary)].join("\n");
  return update({ set });
}
$("#seriesTitle").addEventListener("input", saveSeries);
$("#glossary").addEventListener("input", saveSeries);
$("#cast").addEventListener("input", saveCast);
$("#adult").addEventListener("change", async () => {
  await update({ set: { adult: $("#adult").checked } });
  statusEl.textContent = "Berlaku untuk halaman yang diterjemahkan setelah ini.";
});
// Panel bisa tetap terbuka selama membaca: karakter yang baru dicatat langsung tampil.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.series && seriesNow) showSeries(seriesNow);
  if (changes.update && !waitHelper) showUpdate();
  if ([...KEY_SETTINGS, "adultEngine"].some((k) => changes[k])) showEngineHint();
});

async function openPanel(page) {
  try {
    return await chrome.tabs.sendMessage((await activeTab()).id, { type: "openPanel", page }, { frameId: 0 });
  } catch {
    return false; // halaman tanpa content script, mis. tab baru
  }
}

async function pageStatus() {
  try {
    return await chrome.tabs.sendMessage((await activeTab()).id, { type: "status" });
  } catch {
    return null; // tidak ada tab aktif, atau halamannya tidak memuat content script
  }
}
// Panel melayang tetap terbuka saat halaman pindah seri atau istilah ditambah lewat editor.
window.addEventListener("focus", async () => {
  const res = await pageStatus();
  if (res?.series) showSeries(res.series);
});

// Popup dilepas menjadi panel di atas halaman, yang bisa digeser atau ditempel ke sisi layar.
$("#detach").addEventListener("click", async () => {
  if (await openPanel("popup.html")) window.close();
  else statusEl.textContent = "Halaman ini tidak bisa dipasangi panel. Muat ulang halaman lalu coba lagi.";
});

// Dari popup, pengaturan dan panduan key dibuka di panel melayang di atas halaman. Di dalam panel, atau di halaman
// yang tidak bisa dipasangi panel (mis. tab baru), dibuka di tempat yang sama.
document.addEventListener("click", async (e) => {
  const page = e.target.closest?.("a:not([target])")?.getAttribute("href");
  if (!page || window.top !== window) return;
  e.preventDefault();
  if (await openPanel(page)) window.close();
  else location.href = page;
});

(async () => {
  const s = await chrome.storage.local.get(["sourceLang", "targetLang", "autoSites", "engine", "fontSize", "nhMode"]);
  $("#from").value = $("#glossary").lang = s.sourceLang || "ja";
  $("#to").value = s.targetLang || "id";
  setMode(s.nhMode || "vertical");
  $("#engine").value = s.engine || "deepl";
  $("#fontSize").value = s.fontSize || 18;
  $("#fontSizeOut").textContent = `${s.fontSize || 18} px`;
  showEngineHint();

  checkEngine();
  showUpdate();

  const tab = await activeTab();
  let host = "";
  try {
    const u = new URL(tab.url);
    if (/^https?:$/.test(u.protocol)) host = u.hostname;
  } catch {}
  const autoBox = $("#auto");
  if (host) {
    $("#host").textContent = host;
    autoBox.checked = (s.autoSites || []).includes(host);
    $("#autoNote").textContent = READER_NOTE.find(([re]) => re.test(host))?.[1] || "";
    $("#nhModeBox").hidden = !/(^|\.)nhentai\.net$/.test(host);
  } else {
    autoBox.disabled = true;
  }
  autoBox.addEventListener("change", async () => {
    const { autoSites: list = [] } = await chrome.storage.local.get("autoSites");
    const next = list.filter((h) => h !== host);
    if (autoBox.checked) next.push(host);
    await chrome.storage.local.set({ autoSites: next });
    statusEl.textContent = autoBox.checked ? `Mode otomatis aktif di ${host}.` : "Mode otomatis dimatikan.";
  });

  const res = await pageStatus();
  if (res?.hidden) $("#toggle").textContent = "Tampilkan";
  if (res?.series) showSeries(res.series);
})();
