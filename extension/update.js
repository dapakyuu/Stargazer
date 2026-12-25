// Memperbarui extension dari rilis GitHub, dipakai background.js. Hanya Chrome dan Edge: di sana extension yang dipasang
// lewat "Load unpacked" tidak bisa menulis foldernya sendiri, jadi yang mengunduh dan menimpanya adalah penghubung
// (helper/helper.ps1). Firefox memperbarui sendiri lewat update_url, lihat firefox.mjs.
const LATEST = "https://api.github.com/repos/dapakyuu/Stargazer/releases/latest";
const PAUSE = 3_600_000; // jeda antar pemeriksaan

// update = { checked, version, sha, state, error }
//   state = "ready" (sudah diunduh), "helper" (penghubung belum ada atau versi lama), "error"
const load = async () => (await chrome.storage.local.get("update")).update || {};
const save = (update) => chrome.storage.local.set({ update });

// Bergiliran, supaya unduhan yang lebih baru tidak menggantikan yang sedang dipasang.
let queue = Promise.resolve();
function inTurn(job) {
  const done = queue.then(job);
  queue = done.catch(() => {});
  return done;
}

function isNewer(version) {
  const own = chrome.runtime.getManifest().version.split(".").map(Number);
  const parts = version.split(".").map(Number);
  for (let i = 0; i < Math.max(own.length, parts.length); i++) {
    const diff = (parts[i] || 0) - (own[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
}

// Tiap panggilan memakai proses penghubung sendiri, jadi layanan yang sedang jalan tidak ikut menunggu.
async function ask(cmd, { version, sha }) {
  try {
    const res = await chrome.runtime.sendNativeMessage("com.stargazer.helper", { cmd, version, sha, extension: chrome.runtime.id });
    if (res.ok) return { state: "ready" };
    return res.update ? { state: "error", error: res.error } : { state: "helper" }; // versi lama belum mengenal perintah ini
  } catch (e) {
    return /not found|forbidden/i.test(e.message) ? { state: "helper" } : { state: "error", error: `Penghubung berhenti. ${e.message}` };
  }
}

async function prepare() {
  const { version, sha, checked } = await load();
  await save({ version, sha, checked, ...(await ask("fetch", { version, sha })) });
}

async function install() {
  const update = await load();
  const res = await ask("apply", update);
  if (res.state === "ready") chrome.runtime.reload();
  else await save({ ...update, ...res });
}

async function check() {
  const last = await load();
  if (Date.now() - (last.checked || 0) < PAUSE) return;
  last.checked = Date.now();
  await save(last);
  const { tag_name = "", assets = [] } = await (await fetch(LATEST, { signal: AbortSignal.timeout(15_000) })).json();
  const version = tag_name.replace(/^v/, "");
  const sha = assets.find((a) => a.name === `Stargazer-Chrome-${version}.zip`)?.digest?.replace("sha256:", "");
  if (!sha || !isNewer(version) || (last.state === "ready" && last.sha === sha)) return;
  await save({ version, sha, checked: last.checked });
  await prepare();
}

// Dari popup. Mengembalikan pembaruan yang perlu ditampilkan, atau null.
export async function update({ cmd }) {
  if (cmd === "prepare") await inTurn(prepare);
  if (cmd === "install") await inTurn(install);
  const { version, state, error } = await load();
  return { ok: true, result: state && isNewer(version) ? { version, state, error } : null };
}

if (chrome.offscreen) {
  // Dipasang saat browser baru dibuka, karena halaman yang sedang terbuka harus dimuat ulang setelahnya.
  chrome.runtime.onStartup.addListener(() =>
    inTurn(async () => {
      const { version, state } = await load();
      if (state === "ready" && isNewer(version)) await install();
    }),
  );
  // Ditunda supaya pemasangan di atas selalu lebih dulu. Kalau sedang offline, dicoba lagi setelah PAUSE.
  setTimeout(() => inTurn(check).catch(() => {}), 3000);
}
