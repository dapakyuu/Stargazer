// Dipakai popup.html dan options.html: tombol untuk menyalakan model lokal, Claude, dan server Python.
// Yang menjalankannya adalah penghubung (helper/helper.ps1), karena browser tidak mengizinkan extension membuka program.
// Pemakaian: <div class="service" data-service="plamo"></div>, lalu showService(elemen, nama) kalau namanya berganti.
const HELPER_VERSION = 3; // samakan dengan $VERSION di helper/helper.ps1
const HELPER_FILES = ["helper.ps1", "claude_bridge.py", "stargazer_server.py", "requirements.txt"];
const SERVICES = {
  plamo: { name: "Model lokal" }, // nama dan ukurannya mengikuti model yang dipilih, lihat LOCAL_MODELS
  claude: { name: "Claude", first: "Jalankan" },
  server: { name: "Server Python", first: "Pasang dan jalankan (sekitar 2 GB)" },
};

// Kuncinya sama dengan $MODELS di helper/helper.ps1. note = perbandingan di laptop Core i5 generasi ke-8.
const LOCAL_DEFAULT = "plamo-0.8b";
const LOCAL_MODELS = {
  "plamo-0.8b": { name: "PLaMo 0.8B", size: "600 MB", note: "Paling cepat, tapi sering salah kata. RAM sekitar 1 GB." },
  "plamo-2b": { name: "PLaMo 2B", size: "1,8 GB", note: "Disarankan. Jauh lebih tepat, sekitar 4 kali lebih lama. RAM sekitar 3 GB." },
  "plamo-8b": { name: "PLaMo 8B", size: "5,3 GB", note: "Sedikit lebih tepat dari 2B, tapi bisa lebih dari semenit per halaman. RAM sekitar 9 GB, jadi butuh komputer 16 GB." },
};

// File pemasang untuk komputer ini: isinya helper/ milik extension dan ID extension yang boleh memakainya.
async function helperInstaller() {
  const files = await Promise.all(
    HELPER_FILES.map(async (f) => `##FILE ${f}\n${await (await fetch(chrome.runtime.getURL(`helper/${f}`))).text()}`),
  );
  const run =
    "$ErrorActionPreference='Stop';" +
    "$to=Join-Path $env:LOCALAPPDATA 'Stargazer';" +
    "[void](New-Item -ItemType Directory -Force $to);" +
    "$all=[IO.File]::ReadAllText($env:STARGAZER_SELF) -replace '\\r','';" +
    "foreach($part in ($all -split '(?m)^##FILE ' | Select-Object -Skip 1)){" +
    "$name,$text=$part -split '\\n',2;" +
    "[IO.File]::WriteAllText((Join-Path $to $name),$text,(New-Object Text.UTF8Encoding $false))};" +
    `& (Join-Path $to 'helper.ps1') -Install '${chrome.runtime.id}'`;
  const head = [
    "@echo off",
    "rem Pemasang penghubung Stargazer, cukup sekali. Tanpa hak admin; isinya disalin ke %LOCALAPPDATA%\\Stargazer.",
    "title Stargazer",
    'set "STARGAZER_SELF=%~f0"',
    `"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command "${run}"`,
    "if errorlevel 1 (echo. & echo Gagal memasang. & pause & exit /b 1)",
    "echo Penghubung Stargazer terpasang. Kembali ke browser, tombolnya sudah bisa dipakai.",
    'if not defined STARGAZER_QUIET "%SystemRoot%\\System32\\timeout.exe" /t 6',
    "exit /b 0",
  ];
  return [...head, ...files].join("\n").replace(/\r?\n/g, "\r\n");
}

async function downloadInstaller() {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([await helperInstaller()], { type: "application/octet-stream" }));
  a.download = "Pasang-Stargazer.cmd";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
const OPEN_INSTALLER = "Buka file Pasang-Stargazer.cmd yang baru diunduh (Ctrl+J). Kalau Windows bertanya, izinkan.";

const callHelper = (cmd, name, model) =>
  chrome.runtime.sendMessage({ type: "helper", cmd, name, model, version: HELPER_VERSION }).then(
    (r) => r || { ok: false, error: "Extension tidak menjawab. Tutup lalu buka lagi panelnya." },
    (e) => ({ ok: false, error: e.message }),
  );

function showService(el, name) {
  el.dataset.service = name || "";
  el.hidden = !name;
  clearTimeout(el.timer);
  if (name) refreshService(el);
}

async function refreshService(el, cmd = "status") {
  const name = el.dataset.service;
  const turn = (el.turn = (el.turn || 0) + 1); // jawaban lama tidak menimpa yang baru
  clearTimeout(el.timer);
  let model;
  if (name === "plamo") {
    const { localModel } = await chrome.storage.local.get("localModel");
    model = Object.hasOwn(LOCAL_MODELS, localModel) ? localModel : LOCAL_DEFAULT;
  }
  const res = await callHelper(cmd, name, model);
  if (el.turn !== turn || el.dataset.service !== name) return;
  const wait = drawService(el, name, res, model);
  el.dispatchEvent(new CustomEvent("state", { detail: res.result?.state }));
  el.timer = setTimeout(() => !document.hidden && refreshService(el), wait);
}

// Mengembalikan jeda sampai statusnya diperiksa lagi.
function drawService(el, name, res, model) {
  const { choice, select, note, text, bar, button } = (el.ui ??= buildService(el));
  const local = LOCAL_MODELS[model];
  const title = local?.name || SERVICES[name].name;
  const first = local ? `Unduh dan jalankan (${local.size})` : SERVICES[name].first;
  choice.hidden = !local;
  if (local) {
    if (select.value !== model) select.value = model;
    if (note.textContent !== local.note) note.textContent = local.note;
  }
  const show = (line, label, act, tone = "", progress = null) => {
    if (text.textContent !== line) text.textContent = line;
    el.dataset.tone = tone;
    bar.hidden = progress === null;
    if (progress !== null) bar.value = progress;
    button.hidden = !label;
    button.textContent = label || "";
    button.className = act === "start" || act === "install" ? "primary" : "";
    button.disabled = false;
    button.onclick = async () => {
      button.disabled = true;
      if (act !== "install") return refreshService(el, act);
      await downloadInstaller();
      el.waiting = true;
      refreshService(el);
    };
  };

  const s = res.result;
  if (res.code === "NO_HELPER" || (s && s.version !== HELPER_VERSION)) {
    if (!/Windows/.test(navigator.userAgent)) show(`${title} hanya bisa dijalankan dari extension di Windows.`);
    else if (el.waiting) {
      show(`${OPEN_INSTALLER} Setelah selesai, tombol Jalankan muncul di sini.`, "Unduh lagi", "install");
    } else if (s) show("Penghubung ke komputer ini perlu diperbarui.", "Perbarui penghubung", "install");
    else show(`${title} berjalan di komputermu, jadi butuh penghubung. Dipasang sekali saja.`, "Pasang penghubung", "install");
    return 2000;
  }
  el.waiting = false;
  if (!s) {
    show(res.error, "Coba lagi", "start", "bad");
    return 4000;
  }
  const other = s.model && s.model !== model; // layanannya sedang memakai model lain
  const swap = other && `Ganti ke ${title}${s.installed ? "" : ` (unduh ${local.size})`}`;
  if (s.state === "on" && other) {
    show(`Yang sedang jalan ${LOCAL_MODELS[s.model]?.name || s.model}.`, swap, "start");
    return 4000;
  }
  if (s.state === "on") {
    show(s.own ? `${title} aktif. Ikut berhenti saat browser ditutup.` : `${title} aktif, dijalankan dari luar extension.`, s.own && "Hentikan", "stop", "ok");
    return 4000;
  }
  if (s.state === "busy") {
    const percent = s.progress === null ? "" : ` ${Math.round(s.progress * 100)}%`;
    show(`${s.text || "Menyiapkan"}${percent}`, swap || "Batalkan", swap ? "start" : "stop", "", s.progress);
    return 1000;
  }
  if (s.state === "error" && !other) show(s.text, "Coba lagi", "start", "bad");
  else show(`${title} belum jalan.`, s.installed ? "Jalankan" : first, "start");
  return 4000;
}

function buildService(el) {
  const choice = document.createElement("div");
  const label = document.createElement("label");
  label.textContent = "Model";
  const select = document.createElement("select");
  select.id = label.htmlFor = `localModel-${el.id || el.dataset.service}`;
  select.append(...Object.entries(LOCAL_MODELS).map(([key, m]) => new Option(`${m.name} (${m.size})`, key)));
  select.addEventListener("change", async () => {
    await chrome.storage.local.set({ localModel: select.value });
    refreshService(el);
  });
  const note = document.createElement("p");
  note.className = "hint";
  choice.append(label, select, note);
  const text = document.createElement("p");
  text.setAttribute("role", "status");
  const bar = document.createElement("progress");
  bar.max = 1;
  bar.setAttribute("aria-label", "Kemajuan unduhan");
  const button = document.createElement("button");
  button.type = "button";
  el.append(choice, text, bar, button);
  return { choice, select, note, text, bar, button };
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  for (const el of document.querySelectorAll(".service")) if (el.dataset.service) refreshService(el);
});
