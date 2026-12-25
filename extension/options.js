const $ = (s) => document.querySelector(s);

// id elemen = nama kunci di storage (kecuali "lang"); nilai = default.
const FIELDS = {
  serverUrl: "http://127.0.0.1:5566",
  processor: "browser",
  vision: false,
  hoverPill: true,
  engine: "deepl",
  sourceLang: "ja",
  lang: "id",
  deeplKey: "",
  geminiKey: "",
  geminiModel: "gemini-flash-latest",
  siliconflowKey: "",
  siliconflowRegion: "com",
  siliconflowModel: "Qwen/Qwen3-8B",
  deepseekKey: "",
  deepseekModel: "deepseek-flash",
  customUrl: "http://127.0.0.1:11434/v1",
  customModel: "",
  customKey: "",
  claudeModel: "haiku",
  adultEngine: "deepl",
};
const storageKey = (id) => (id === "lang" ? "targetLang" : id);

(async () => {
  const s = await chrome.storage.local.get(Object.keys(FIELDS).map(storageKey));
  for (const [id, def] of Object.entries(FIELDS)) {
    if (typeof def === "boolean") $(`#${id}`).checked = s[id] ?? def;
    else $(`#${id}`).value = s[storageKey(id)] || def;
  }
  openEngineCard();
  showPreset();
  warnKeys();
  openHash();
})();

// Peringatan mengikuti isian yang sedang tampil, jadi hilang begitu key-nya ditempel.
function warnKeys() {
  const s = Object.fromEntries(KEY_SETTINGS.map((k) => [k, $(`#${k}`).value.trim()]));
  const engine = $("#engine").value;
  warnKey($("#engineWarn"), engine, s);
  warnKey($("#adultWarn"), $("#adultEngine").value, s);
  const blind = $("#vision").checked && engine !== "gemini" && engine !== "custom";
  $("#visionWarn").hidden = !blind;
  if (blind) $("#visionWarn").textContent = "Belum berlaku: penerjemah utamanya harus Gemini atau Server AI.";
}
document.querySelector("main").addEventListener("input", warnKeys);

// options.html#gemini: buka kartunya dan siapkan kolom key.
function openHash() {
  const id = location.hash.slice(1);
  const card = document.querySelector(`details[data-engine="${id === "openrouter" ? "custom" : CSS.escape(id)}"]`);
  if (!id || !card) return;
  card.open = true;
  card.scrollIntoView({ block: "center" });
  $(`#${id === "custom" ? "customModel" : KEYS[id]?.key}`)?.focus({ preventScroll: true });
}
window.addEventListener("hashchange", openHash);
window.addEventListener("panelready", openHash);

// Panel ini bisa terbuka bersamaan dengan popup: ikuti perubahan di sana, supaya "Simpan" tidak mengembalikan nilai lama.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  for (const [id, def] of Object.entries(FIELDS)) {
    const change = changes[storageKey(id)];
    if (!change) continue;
    if (typeof def === "boolean") $(`#${id}`).checked = change.newValue ?? def;
    else $(`#${id}`).value = change.newValue || def;
  }
  if (changes.engine) openEngineCard();
  if (changes.customUrl) showPreset();
  warnKeys();
  if (changes.sourceLang) showModel(); // tiap bahasa memakai model yang berbeda
});

// Card penerjemah yang dipilih ikut terbuka; card lain tetap bisa dibuka/tutup manual.
function openEngineCard() {
  const card = document.querySelector(`details[data-engine="${$("#engine").value}"]`);
  if (card) card.open = true;
}
$("#engine").addEventListener("change", openEngineCard);

$("#save").addEventListener("click", async () => {
  const out = {};
  for (const [id, def] of Object.entries(FIELDS)) {
    out[storageKey(id)] = typeof def === "boolean" ? $(`#${id}`).checked : $(`#${id}`).value.trim() || def;
  }
  out.serverUrl = out.serverUrl.replace(/\/+$/, "");
  await chrome.storage.local.set(out);
  $("#saved").textContent = "Tersimpan.";
  setTimeout(() => ($("#saved").textContent = ""), 2000);
});

// ---------- Server AI ----------
function showPreset() {
  const url = $("#customUrl").value.trim().replace(/\/+$/, "");
  const known = [...$("#customPreset").options].some((o) => o.value === url);
  $("#customPreset").value = known ? url : "";
}
$("#customPreset").addEventListener("change", () => {
  if ($("#customPreset").value) $("#customUrl").value = $("#customPreset").value;
  else $("#customUrl").focus();
  warnKeys();
});
$("#customUrl").addEventListener("input", showPreset);

const call = (type, extra) =>
  chrome.runtime.sendMessage({ type, ...extra }).then(
    (r) => r || { ok: false, error: "Mesin tidak menjawab." },
    (e) => ({ ok: false, error: e.message }),
  );

$("#checkCustom").addEventListener("click", async () => {
  const state = $("#customState");
  state.textContent = "Menghubungi…";
  const conn = { engine: "custom", customUrl: $("#customUrl").value.trim(), customKey: $("#customKey").value.trim() };
  const res = await call("listModels", { conn });
  if (!res.ok) return (state.textContent = `Gagal: ${res.error}`);
  $("#customModels").replaceChildren(...res.result.map((m) => new Option(m, m)));
  if (!$("#customModel").value && res.result.length) $("#customModel").value = res.result[0];
  warnKeys();
  state.textContent = res.result.length
    ? `Terhubung. ${res.result.length} model tersedia, pilih di kolom Model.`
    : "Terhubung, tapi belum ada model di sana.";
});

for (const el of document.querySelectorAll(".service")) showService(el, el.dataset.service);

// ---------- Font ----------
const MAX_FONT = 15 * 1024 * 1024;
async function showFont() {
  const { customFont } = await chrome.storage.local.get("customFont");
  $("#fontState").textContent = customFont ? `Dipakai: ${customFont.name}` : "Memakai font bawaan. Terima TTF, OTF, atau WOFF.";
  $("#fontRemove").hidden = !customFont;
}
$("#fontFile").addEventListener("change", async () => {
  const file = $("#fontFile").files[0];
  if (!file) return;
  try {
    if (file.size > MAX_FONT) throw new Error("ukurannya lebih dari 15 MB");
    await new FontFace("uji", await file.arrayBuffer()).load();
  } catch (e) {
    $("#fontState").textContent = `${file.name} tidak bisa dipakai: ${e.message}`;
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    await chrome.storage.local.set({ customFont: { name: file.name, data: reader.result } });
    showFont();
  };
  reader.readAsDataURL(file);
});
$("#fontRemove").addEventListener("click", async () => {
  await chrome.storage.local.remove("customFont");
  $("#fontFile").value = "";
  showFont();
});
showFont();

// ---------- Penyimpanan ----------
let pollTimer = 0;
async function showModel(type = "modelStatus") {
  const res = await call(type);
  const button = $("#modelButton");
  if (!res.ok) return ($("#modelState").textContent = res.error);
  const { ready, progress, error, mb } = res.result;
  button.disabled = progress !== null;
  button.dataset.op = ready ? "modelRemove" : "modelDownload";
  button.textContent = ready ? "Hapus semua model" : `Unduh model (${mb} MB)`;
  clearTimeout(pollTimer);
  if (progress !== null) {
    $("#modelState").textContent = `Mengunduh ${Math.round(progress * 100)}%`;
    pollTimer = setTimeout(showModel, 500);
    return;
  }
  $("#modelState").textContent = error ? `Unduhan gagal. ${error}` : ready ? "Model siap dipakai." : "Dibutuhkan untuk pemroses Browser.";
}
$("#modelButton").addEventListener("click", () => showModel($("#modelButton").dataset.op));
showModel();

async function showCache() {
  const res = await call("cacheCount");
  $("#cacheState").textContent = res.ok ? `${res.result} halaman tersimpan.` : res.error;
  $("#cacheClear").disabled = !res.result;
}
let sure = false;
$("#cacheClear").addEventListener("click", async () => {
  if (!sure) {
    sure = true; // editan ikut terhapus, jadi minta klik kedua
    $("#cacheClear").textContent = "Klik lagi untuk menghapus";
    setTimeout(() => {
      sure = false;
      $("#cacheClear").textContent = "Hapus halaman tersimpan";
    }, 4000);
    return;
  }
  await call("cacheClear");
  showCache();
});
showCache();

// ---------- Cadangan ----------
const BACKUP_KEYS = [...Object.keys(FIELDS).map(storageKey), "localModel", "fontSize", "autoSites", "nhMode", "customFont", "series"];
const backupSay = (text) => ($("#backupState").textContent = text);

// Isi file: baris pertama pengaturan, lalu satu halaman editan per baris. Gambarnya besar, jadi halaman
// diminta, ditulis, dan dibaca satu per satu supaya tidak pernah menjadi satu teks raksasa.
async function editsOf(keys) {
  const out = [];
  for (const [i, key] of keys.entries()) {
    backupSay(`Mengumpulkan editan ${i + 1} dari ${keys.length}…`);
    const res = await call("editGet", { key });
    if (!res.ok) throw new Error(res.error);
    if (res.result) out.push(new Blob(["\n", JSON.stringify(res.result)]));
  }
  return out;
}

async function* linesOf(file) {
  let rest = "";
  for (const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    const parts = value.split("\n");
    while (parts.length > 1) {
      yield rest + parts.shift();
      rest = "";
    }
    rest += parts[0];
  }
  yield rest;
}
const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

$("#backupSave").addEventListener("click", async () => {
  try {
    const settings = await chrome.storage.local.get(BACKUP_KEYS);
    const keys = await call("editKeys");
    if (!keys.ok) throw new Error(keys.error);
    const edits = await editsOf(keys.result);
    const file = new Blob([JSON.stringify({ app: "stargazer", version: 1, settings }), ...edits], { type: "application/jsonl" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = `stargazer-cadangan-${new Date().toLocaleDateString("sv")}.jsonl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    backupSay(`Tersimpan di folder unduhan: pengaturan, glosarium, dan ${edits.length} halaman editan.`);
  } catch (e) {
    backupSay(`Cadangan gagal dibuat: ${e.message}`);
  }
});

// Isi file tidak dipercaya begitu saja: hanya kunci yang dikenal, pilihan yang memang ada, dan gambar yang tertanam di file.
function goodSetting([key, value]) {
  if (!BACKUP_KEYS.includes(key)) return false;
  const id = Object.keys(FIELDS).find((f) => storageKey(f) === key);
  if (!id) return true;
  if (typeof value !== typeof FIELDS[id]) return false;
  const el = $(`#${id}`);
  return el.tagName !== "SELECT" || [...el.options].some((o) => o.value === value);
}
const goodPage = (p) =>
  typeof p?.key === "string" &&
  [p, ...Object.values(p.edits || {})].every(
    (v) => Array.isArray(v?.regions) && Array.isArray(v.patches) && v.patches.every((x) => /^data:image\//.test(x?.src)),
  );

$("#backupLoad").addEventListener("click", () => $("#backupFile").click());
$("#backupFile").addEventListener("change", async () => {
  const file = $("#backupFile").files[0];
  $("#backupFile").value = "";
  if (!file) return;
  try {
    const lines = linesOf(file);
    const head = parse((await lines.next()).value);
    if (head?.app !== "stargazer" || head.version !== 1 || !head.settings) throw new Error("ini bukan file cadangan Stargazer");
    const settings = Object.fromEntries(Object.entries(head.settings).filter(goodSetting));
    const { series = {}, ...rest } = settings;
    await chrome.storage.local.set(rest);
    const merged = await call("restoreSeries", { series });
    if (!merged.ok) throw new Error(merged.error);
    showFont();
    let [pages, skipped] = [0, 0];
    for await (const line of lines) {
      const page = parse(line);
      if (!goodPage(page)) {
        skipped++;
        continue;
      }
      backupSay(`Memulihkan editan ${++pages}…`);
      const res = await call("editPut", { page });
      if (!res.ok) throw new Error(res.error);
    }
    showCache();
    backupSay(`Dipulihkan: pengaturan, glosarium, dan ${pages} halaman editan.${skipped ? ` ${skipped} editan rusak dilewati.` : ""}`);
  } catch (e) {
    backupSay(`Gagal memulihkan: ${e.message}`);
  }
});
